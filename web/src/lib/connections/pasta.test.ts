import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  coletorPasta,
  dentroDaRaiz,
  FALTA_RAIZ,
  MAX_ARQUIVOS_NA_PASTA,
  MAX_MB_POR_ARQUIVO,
  TIPOS_DA_PASTA,
  TIPOS_PADRAO_DA_PASTA,
  validarConfigPasta,
} from "./pasta";
import { ConfigInvalida, ItemIgnorado } from "./types";
import { caminhoDaPastaValido } from "./caminho-da-pasta";

// Pastas e arquivos fictícios, criados numa pasta temporária.
function raizFalsa(arquivos: Record<string, string>) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ea-pasta-"));
  const raiz = path.join(base, "liberada");
  for (const [rel, texto] of Object.entries(arquivos)) {
    fs.mkdirSync(path.dirname(path.join(raiz, rel)), { recursive: true });
    fs.writeFileSync(path.join(raiz, rel), texto);
  }
  fs.mkdirSync(raiz, { recursive: true });
  return { base, raiz, env: { COLETOR_PASTA_RAIZ: raiz } };
}
const listar = (caminho: string, env: Record<string, string | undefined>, subpastas = true) =>
  coletorPasta.listarNovos(validarConfigPasta({ caminho, subpastas }), null, { fetch, env });

test("validarConfig: caminho relativo, obrigatório, com a raiz pedida por '.'", () => {
  assert.deepEqual(validarConfigPasta({ caminho: " atas/2026 " }), { caminho: "atas/2026", subpastas: true });
  assert.deepEqual(validarConfigPasta({ caminho: "atas//2026/", subpastas: false }), { caminho: "atas/2026", subpastas: false });
  assert.deepEqual(validarConfigPasta({ caminho: "." }), { caminho: ".", subpastas: true });
  // A saída volta a passar pela validação a cada coleta.
  assert.deepEqual(validarConfigPasta(validarConfigPasta({ caminho: "." })), { caminho: ".", subpastas: true });
  for (const config of [{}, { caminho: "" }, { caminho: "  " }, { caminho: 3 }, null]) {
    assert.throws(() => validarConfigPasta(config), (err: unknown) => err instanceof ConfigInvalida && /obrigatório/.test(err.problems[0]), JSON.stringify(config));
  }
});

test("validarConfig: recusa o que sai da raiz liberada", () => {
  const ruins = ["..", "../fora", "atas/../../fora", "atas/.", "./atas", "/etc", "//etc", "atas\\..\\fora", "C:/fora", "c:", "a/b\0", "a*", "x".repeat(301)];
  for (const caminho of ruins) {
    assert.throws(() => validarConfigPasta({ caminho }), ConfigInvalida, caminho);
  }
  assert.throws(() => validarConfigPasta({ caminho: "atas", subpastas: "sim" }), ConfigInvalida);
});

test("a tela confere o caminho com a mesma regra do servidor", () => {
  const casos = ["atas", " atas/2026 ", "atas//2026/", ".", "contratos/2026", "..", "../fora", "atas/../../fora", "atas/.", "./atas",
    "/etc", "//etc", "atas\\..\\fora", "C:/fora", "c:", "D:\\dados", "a/b\0", "a*", ".git", "visivel/.oculta", "x".repeat(301)];
  for (const caminho of casos) {
    let servidor = true;
    try {
      validarConfigPasta({ caminho });
    } catch {
      servidor = false;
    }
    assert.equal(caminhoDaPastaValido(caminho), servidor, JSON.stringify(caminho));
  }
  assert.equal(caminhoDaPastaValido("C:/fora"), false);
  assert.equal(caminhoDaPastaValido("atas/2026"), true);
});

test("coleta: lê só os formatos da ingestão, sem ocultos, em ordem, com subpastas em tags", async () => {
  const { raiz, env } = raizFalsa({
    "b.md": "# b",
    "a.txt": "a",
    "contratos/2026/c.pdf": "%PDF-falso",
    "contratos/d.docx": "docx-falso",
    "programa.exe": "binário",
    "sem-extensao": "x",
    md: "nome igual a uma extensão, sem extensão",
    ".oculto.md": "não",
    ".git/config.md": "não",
  });
  const r = await listar(".", env);
  assert.equal(r.cursor, null);
  assert.deepEqual(r.itens.map((i) => i.id_externo), ["a.txt", "b.md", "contratos/2026/c.pdf", "contratos/d.docx"]);
  const c = r.itens[2];
  assert.equal(c.titulo, "contratos/2026/c.pdf");
  assert.deepEqual(c.tags, ["contratos", "2026"]);
  assert.equal(c.arquivo!.ext, "pdf");
  const fh = await c.arquivo!.abrir();
  assert.equal((await fh.readFile()).toString(), "%PDF-falso");
  await fh.close();
  assert.equal(c.conteudo, undefined);
  assert.match(c.atualizado_em, /^\d{4}-\d{2}-\d{2}T/);
  // O endereço da fonte não mostra o caminho do disco, só o caminho dentro da raiz.
  for (const i of r.itens) {
    assert.ok(i.url.startsWith("pasta:"), i.url);
    assert.ok(!i.url.includes(raiz) && !i.titulo.includes(raiz));
  }
  assert.equal(r.itens[0].url, "pasta:a.txt");
});

test("coleta: subpasta da fonte e leitura sem subpastas", async () => {
  const { env } = raizFalsa({ "atas/x.md": "x", "atas/antigas/y.md": "y", "outra/z.md": "z" });
  const r = await listar("atas", env);
  assert.deepEqual(r.itens.map((i) => [i.id_externo, i.url, i.tags]), [
    ["antigas/y.md", "pasta:atas/antigas/y.md", ["antigas"]],
    ["x.md", "pasta:atas/x.md", []],
  ]);
  assert.deepEqual((await listar("atas", env, false)).itens.map((i) => i.id_externo), ["x.md"]);
});

test("segurança: link simbólico não é seguido, nem para arquivo nem para pasta", async () => {
  const { base, raiz, env } = raizFalsa({ "dentro.md": "ok" });
  fs.mkdirSync(path.join(base, "fora"));
  fs.writeFileSync(path.join(base, "fora", "segredo.md"), "fora da raiz");
  fs.symlinkSync(path.join(base, "fora"), path.join(raiz, "atalho"));
  fs.symlinkSync(path.join(base, "fora", "segredo.md"), path.join(raiz, "segredo.md"));
  assert.deepEqual((await listar(".", env)).itens.map((i) => i.id_externo), ["dentro.md"]);
  // Pedir a pasta-atalho direto também não sai da raiz.
  await assert.rejects(listar("atalho", env), /sai da raiz liberada/);
});

test("validarConfig: recusa pasta oculta como fonte", () => {
  for (const caminho of [".git", ".segredo", "visivel/.oculta", "...", "atas/.config/x"]) {
    assert.throws(() => validarConfigPasta({ caminho }), (err: unknown) => err instanceof ConfigInvalida && /pasta oculta/.test(err.problems[0]), caminho);
  }
});

test("segurança: link para pasta oculta dentro da raiz também é recusado", async () => {
  const { raiz, env } = raizFalsa({ ".segredo/a.md": "não", "visivel/b.md": "ok" });
  fs.symlinkSync(path.join(raiz, ".segredo"), path.join(raiz, "atalho-oculto"));
  await assert.rejects(listar("atalho-oculto", env), /pasta oculta/);
});

test("segurança: pasta vizinha com o mesmo começo de nome fica fora da raiz", async () => {
  const { base, raiz, env } = raizFalsa({ "a.md": "a" });
  // "liberada-outra" começa com "liberada": comparar só o começo do texto deixaria passar.
  fs.mkdirSync(path.join(base, "liberada-outra"));
  fs.writeFileSync(path.join(base, "liberada-outra", "segredo.md"), "fora da raiz");
  fs.symlinkSync(path.join(base, "liberada-outra"), path.join(raiz, "vizinha"));
  await assert.rejects(listar("vizinha", env), /sai da raiz liberada/);
  assert.equal(dentroDaRaiz("/srv/liberada", "/srv/liberada-outra/x"), false);
  assert.equal(dentroDaRaiz("/srv/liberada", "/srv/liberada/x"), true);
  assert.equal(dentroDaRaiz("/srv/liberada", "/srv/liberada"), true);
  assert.equal(dentroDaRaiz("/srv/liberada", "/srv"), false);
  assert.equal(dentroDaRaiz("/", "/srv/x"), true);
});

test("ordem: a lista sai em ordem de caminho, seja qual for a ordem do disco", async (t) => {
  const nomes = ["b.md", "a.md", "sub/d.md", "sub/c.md", "z.md"];
  const { env } = raizFalsa(Object.fromEntries(nomes.map((n) => [n, n])));
  // No Linux o Node já devolve a pasta em ordem; em outros sistemas não. Aqui o disco devolve ao contrário.
  const readdir = fsp.readdir;
  t.mock.method(fsp, "readdir", async (...args: Parameters<typeof fsp.readdir>) => ((await readdir(...args)) as unknown[]).reverse());
  const ids = (await listar(".", env)).itens.map((i) => i.id_externo);
  assert.deepEqual(ids, ["a.md", "b.md", "sub/c.md", "sub/d.md", "z.md"]);
});

test("teto de arquivos: padrão de 1000, configurável no ambiente, e a coleta para com erro acima dele", async () => {
  const mil = raizFalsa(Object.fromEntries(Array.from({ length: MAX_ARQUIVOS_NA_PASTA }, (_, i) => [`f${i}.txt`, "x"])));
  assert.equal((await listar(".", mil.env)).itens.length, MAX_ARQUIVOS_NA_PASTA);
  fs.writeFileSync(path.join(mil.raiz, "mais-um.txt"), "x");
  await assert.rejects(listar(".", mil.env), new RegExp(`mais de ${MAX_ARQUIVOS_NA_PASTA} arquivos`));

  const { env } = raizFalsa({ "a.md": "a", "b.md": "b", "c.md": "c" });
  assert.equal((await listar(".", { ...env, COLETOR_PASTA_MAX_ARQUIVOS: "3" })).itens.length, 3);
  await assert.rejects(listar(".", { ...env, COLETOR_PASTA_MAX_ARQUIVOS: "2" }), /mais de 2 arquivos/);
  await assert.rejects(listar(".", { ...env, COLETOR_PASTA_MAX_ARQUIVOS: "0" }), /COLETOR_PASTA_MAX_ARQUIVOS inválido/);
});

test("teto de tamanho: arquivo acima dele é pulado com aviso, e os outros entram", async () => {
  const { raiz, env } = raizFalsa({ "pequeno.md": "ok" });
  fs.writeFileSync(path.join(raiz, "grande.txt"), Buffer.alloc(1.5 * 2 ** 20, "a"));
  const r = await listar(".", { ...env, COLETOR_PASTA_MAX_MB: "1" });
  assert.deepEqual(r.itens.map((i) => i.id_externo), ["pequeno.md"]);
  assert.deepEqual(r.avisos, ["Arquivo grande.txt pulado: passou do teto de 1 MB."]);
  assert.equal(r.itens[0].arquivo!.maxBytes, 2 ** 20);
  // Padrão de 25 MB: o de 1,5 MB entra.
  assert.equal((await listar(".", env)).itens.length, 2);
  assert.equal(MAX_MB_POR_ARQUIVO, 25);
  await assert.rejects(listar(".", { ...env, COLETOR_PASTA_MAX_MB: "muito" }), /COLETOR_PASTA_MAX_MB inválido/);
});

test("tipos: lista configurável no ambiente, só com tipos que a ingestão lê", async () => {
  const { env } = raizFalsa({ "a.md": "a", "b.TXT": "b", "c.pdf": "c", "d.csv": "d" });
  const r = await listar(".", { ...env, COLETOR_PASTA_TIPOS: "md, .txt" });
  assert.deepEqual(r.itens.map((i) => [i.id_externo, i.arquivo!.ext]), [
    ["a.md", "md"],
    ["b.TXT", "txt"],
  ]);
  assert.ok(TIPOS_DA_PASTA.includes("pdf") && TIPOS_DA_PASTA.includes("csv"));
  await assert.rejects(listar(".", { ...env, COLETOR_PASTA_TIPOS: "md,exe" }), /COLETOR_PASTA_TIPOS inválido no web\/\.env: exe/);
});

test("tipos: json, xml, yaml e yml ficam fora do padrão e só entram se o ambiente pedir", async () => {
  for (const ext of ["json", "xml", "yaml", "yml"]) {
    assert.ok(!TIPOS_PADRAO_DA_PASTA.includes(ext), ext);
    assert.ok(TIPOS_DA_PASTA.includes(ext), ext);
  }
  assert.deepEqual(TIPOS_PADRAO_DA_PASTA, TIPOS_DA_PASTA.filter((e) => !["json", "xml", "yaml", "yml"].includes(e)));
  const { env } = raizFalsa({
    "ata.md": "# Ata",
    "config/chaves.json": '{"chave": "falsa"}',
    "config/credenciais.yaml": "senha: falsa",
    "config/servico.yml": "porta: 1",
    "config/mapa.xml": "<a/>",
    "dados.csv": "a,b",
  });
  // Sem COLETOR_PASTA_TIPOS: só o texto e a planilha, sem aviso (não foi pedido, não é mídia pulada).
  const padrao = await listar(".", env);
  assert.deepEqual(padrao.itens.map((i) => i.id_externo), ["ata.md", "dados.csv"]);
  assert.deepEqual(padrao.avisos, []);
  // Quem precisa liga no ambiente.
  const pedidos = await listar(".", { ...env, COLETOR_PASTA_TIPOS: "md,json,yaml,yml,xml" });
  assert.deepEqual(pedidos.itens.map((i) => i.id_externo), [
    "ata.md",
    "config/chaves.json",
    "config/credenciais.yaml",
    "config/mapa.xml",
    "config/servico.yml",
  ]);
});

test("tipos: só textos e documentos; vídeo, áudio e imagem nem pelo ambiente", async () => {
  for (const ext of ["md", "txt", "pdf", "docx", "pptx", "xlsx", "html", "csv", "json"]) assert.ok(TIPOS_DA_PASTA.includes(ext), ext);
  for (const ext of ["mp4", "mov", "mkv", "webm", "mp3", "wav", "m4a", "png", "jpg", "tiff"]) assert.ok(!TIPOS_DA_PASTA.includes(ext), ext);
  const { env } = raizFalsa({ "a.md": "a" });
  await assert.rejects(
    listar(".", { ...env, COLETOR_PASTA_TIPOS: "md,mp4,wav,png" }),
    /COLETOR_PASTA_TIPOS inválido no web\/\.env: mp4, wav, png não é lido pela pasta \(só textos e documentos\)/,
  );
});

test("tipos: vídeo é pulado com aviso, e os textos e documentos entram", async () => {
  const { env } = raizFalsa({ "ata.md": "# Ata", "aulas/gravacao.mp4": "vídeo-falso", "relatorio.pdf": "%PDF-falso" });
  const r = await listar(".", env);
  assert.deepEqual(r.itens.map((i) => i.id_externo), ["ata.md", "relatorio.pdf"]);
  assert.deepEqual(r.avisos, ["Arquivo aulas/gravacao.mp4 pulado: vídeo não é lido pela pasta (só textos e documentos)."]);
});

test("tipos: áudio e imagem também viram aviso, um por tipo, com até 5 nomes; tipo desconhecido fica de fora calado", async () => {
  const fotos = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`fotos/f${i}.jpg`, "imagem-falsa"]));
  const { env } = raizFalsa({ "a.md": "a", "reuniao.MP3": "áudio-falso", "programa.exe": "x", "video.webm": "v", ...fotos });
  const r = await listar(".", env);
  assert.deepEqual(r.itens.map((i) => i.id_externo), ["a.md"]);
  assert.deepEqual(r.avisos, [
    "7 arquivos pulados: imagem não é lida pela pasta (só textos e documentos): fotos/f0.jpg, fotos/f1.jpg, fotos/f2.jpg, fotos/f3.jpg, fotos/f4.jpg e mais 2.",
    "Arquivo reuniao.MP3 pulado: áudio não é lido pela pasta (só textos e documentos).",
    "Arquivo video.webm pulado: vídeo não é lido pela pasta (só textos e documentos).",
  ]);
  // Mídia não conta no teto de arquivos.
  assert.equal((await listar(".", { ...env, COLETOR_PASTA_MAX_ARQUIVOS: "1" })).itens.length, 1);
});

test("assinatura: muda quando o arquivo muda, e fica igual quando nada muda", async () => {
  const { raiz, env } = raizFalsa({ "a.md": "um" });
  const antes = (await listar(".", env)).itens[0].assinatura;
  assert.equal((await listar(".", env)).itens[0].assinatura, antes);
  fs.writeFileSync(path.join(raiz, "a.md"), "dois, maior");
  assert.notEqual((await listar(".", env)).itens[0].assinatura, antes);
});

test("abrir: arquivo trocado por atalho entre a listagem e a leitura é pulado, sem o caminho do disco", async () => {
  const { base, raiz, env } = raizFalsa({ "a.md": "dentro", "sub/b.md": "dentro" });
  fs.mkdirSync(path.join(base, "fora"));
  fs.writeFileSync(path.join(base, "fora", "a.md"), "SEGREDO DE FORA");
  fs.writeFileSync(path.join(base, "fora", "b.md"), "SEGREDO DE FORA");
  const [a, b] = (await listar(".", env)).itens;

  // O próprio arquivo vira um atalho para fora.
  fs.rmSync(path.join(raiz, "a.md"));
  fs.symlinkSync(path.join(base, "fora", "a.md"), path.join(raiz, "a.md"));
  await assert.rejects(a.arquivo!.abrir(), (err: unknown) => {
    assert.ok(err instanceof ItemIgnorado);
    assert.equal(err.message, "Arquivo a.md pulado: virou um atalho (link).");
    return true;
  });

  // A pasta do arquivo vira um atalho para fora (o nome final não é link: só o descritor mostra onde caiu).
  fs.rmSync(path.join(raiz, "sub"), { recursive: true });
  fs.symlinkSync(path.join(base, "fora"), path.join(raiz, "sub"));
  await assert.rejects(b.arquivo!.abrir(), (err: unknown) => {
    assert.ok(err instanceof ItemIgnorado);
    assert.equal(err.message, "Arquivo sub/b.md pulado: saiu da pasta liberada (trocado por um atalho).");
    return true;
  });
});

test("abrir: link físico, arquivo que sumiu e arquivo que virou pasta são pulados", async () => {
  const { base, raiz, env } = raizFalsa({ "a.md": "a", "b.md": "b", "c.md": "c" });
  const [a, b, c] = (await listar(".", env)).itens;
  fs.linkSync(path.join(raiz, "a.md"), path.join(base, "copia-fora.md"));
  await assert.rejects(a.arquivo!.abrir(), /Arquivo a\.md pulado: tem mais de um nome no disco \(link físico\)/);
  fs.rmSync(path.join(raiz, "b.md"));
  await assert.rejects(b.arquivo!.abrir(), /Arquivo b\.md pulado: sumiu durante a coleta\.$/);
  fs.rmSync(path.join(raiz, "c.md"));
  fs.mkdirSync(path.join(raiz, "c.md"));
  await assert.rejects(c.arquivo!.abrir(), /Arquivo c\.md pulado: não é mais um arquivo comum\./);
});

const comoRoot = process.getuid?.() === 0;

test("permissão: arquivo e subpasta sem leitura viram aviso sem o caminho do disco, e o resto segue", { skip: comoRoot && "root lê tudo" }, async () => {
  const { raiz, env } = raizFalsa({ "a.md": "a", "fechado.md": "x", "trancada/c.md": "c", "z.md": "z" });
  fs.chmodSync(path.join(raiz, "fechado.md"), 0o000);
  fs.chmodSync(path.join(raiz, "trancada"), 0o000);
  try {
    const r = await listar(".", env);
    assert.deepEqual(r.itens.map((i) => i.id_externo), ["a.md", "fechado.md", "z.md"]);
    assert.deepEqual(r.avisos, ["Subpasta trancada pulada: sem permissão de leitura."]);
    await assert.rejects(r.itens[1].arquivo!.abrir(), (err: unknown) => {
      assert.ok(err instanceof ItemIgnorado);
      assert.equal(err.message, "Arquivo fechado.md pulado: sem permissão de leitura.");
      return true;
    });
  } finally {
    fs.chmodSync(path.join(raiz, "fechado.md"), 0o644);
    fs.chmodSync(path.join(raiz, "trancada"), 0o755);
  }
});

test("segurança: a raiz precisa estar no ambiente e existir; a pasta precisa existir e ser pasta", async () => {
  const { raiz, env } = raizFalsa({ "a.md": "a" });
  await assert.rejects(listar(".", {}), new Error(FALTA_RAIZ));
  await assert.rejects(listar(".", { COLETOR_PASTA_RAIZ: " " }), new Error(FALTA_RAIZ));
  await assert.rejects(listar(".", { COLETOR_PASTA_RAIZ: path.join(raiz, "nao-existe") }), /não existe ou não pode ser lida/);
  await assert.rejects(listar("nao-existe", env), /não existe dentro da raiz liberada/);
  await assert.rejects(listar("a.md", env), /não é uma pasta/);
  // A mensagem de erro não mostra o caminho do disco.
  try {
    await listar("nao-existe", env);
  } catch (err) {
    assert.ok(!(err as Error).message.includes(raiz));
  }
});
