/** Sobe a pilha real (ingestão Python + Next.js de produção + worker) em portas livres e um banco temporário. */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const WEB_DIR = path.resolve(import.meta.dirname, "..", "..");
const INGEST_DIR = path.resolve(WEB_DIR, "..", "ingest");

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

export interface Proc {
  name: string;
  child: ChildProcess;
  output: () => string;
}

function start(name: string, cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }): Proc {
  const child = spawn(cmd, args, { ...opts, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let out = "";
  const collect = (chunk: Buffer) => {
    out += chunk.toString();
    if (process.env.E2E_VERBOSE) process.stderr.write(`[${name}] ${chunk}`);
  };
  child.stdout!.on("data", collect);
  child.stderr!.on("data", collect);
  return { name, child, output: () => out };
}

async function stop(p: Proc) {
  if (p.child.exitCode !== null || !p.child.pid) return;
  const exited = new Promise((r) => p.child.once("exit", r));
  try {
    process.kill(-p.child.pid, "SIGTERM"); // grupo inteiro (npx/uv criam subprocessos)
  } catch {
    return;
  }
  const timeout = setTimeout(() => {
    try {
      process.kill(-p.child.pid!, "SIGKILL");
    } catch {}
  }, 5000);
  await exited;
  clearTimeout(timeout);
}

export async function waitForHttp(url: string, proc: Proc, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.child.exitCode !== null) {
      throw new Error(`${proc.name} terminou com código ${proc.child.exitCode} antes de responder:\n${proc.output()}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${proc.name} não respondeu em ${url} após ${timeoutMs / 1000}s:\n${proc.output()}`);
}

/** Servidor estático com as páginas usadas como fontes do tipo "site". */
export async function startSite(pages: Record<string, { type: string; body: string | Buffer }>) {
  const server = http.createServer((req, res) => {
    const page = pages[req.url ?? ""];
    if (!page) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": page.type }).end(page.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

export interface Stack {
  web: string;
  dataDir: string;
  procs: Proc[];
  stop: () => Promise<void>;
}

/** `env` acrescenta ou troca variáveis (ex.: a configuração de um destino). */
export async function startStack(opts: { openaiUrl: string; env?: Record<string, string | undefined> }): Promise<Stack> {
  if (!fs.existsSync(path.join(WEB_DIR, ".next", "BUILD_ID"))) {
    throw new Error("Build de produção não encontrado: rode `npm run build` antes de `npm run test:e2e`.");
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-e2e-"));
  const [webPort, ingestPort] = [await freePort(), await freePort()];
  const ingestUrl = `http://127.0.0.1:${ingestPort}`;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATA_DIR: dataDir,
    INGEST_URL: ingestUrl,
    OPENAI_API_KEY: "sk-e2e-fake",
    OPENAI_BASE_URL: opts.openaiUrl,
    OPENAI_MODEL: "gpt-e2e",
    EXTRACT_CONCURRENCY: "2",
    PORT: String(webPort),
    NODE_ENV: "production",
    // Ingestão em CPU com o menor modelo do Whisper: roda em qualquer máquina de CI.
    WHISPER_MODEL: "tiny",
    WHISPER_DEVICE: "cpu",
    WHISPER_COMPUTE: "int8",
    ...opts.env,
  };

  const bin = (name: string) => path.join(WEB_DIR, "node_modules", ".bin", name);
  const procs = [
    start("ingest", "uv", ["run", "--frozen", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", String(ingestPort)], {
      cwd: INGEST_DIR,
      env,
    }),
    start("web", bin("next"), ["start", "-H", "127.0.0.1", "-p", String(webPort)], { cwd: WEB_DIR, env }),
    start("worker", bin("tsx"), ["src/worker/index.ts"], { cwd: WEB_DIR, env }),
  ];
  const stack: Stack = {
    web: `http://127.0.0.1:${webPort}`,
    dataDir,
    procs,
    stop: async () => {
      await Promise.all(procs.map(stop));
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
  try {
    await waitForHttp(`${ingestUrl}/health`, procs[0], 300_000);
    await waitForHttp(`${stack.web}/api/templates`, procs[1]);
    return stack;
  } catch (err) {
    await stack.stop();
    throw err;
  }
}
