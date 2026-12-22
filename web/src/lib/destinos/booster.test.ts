import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { celula, csvDoBooster, enviarAoBooster, jsonDoBooster, lerNomesDoBooster, montarPlanilha } from "./booster";
import { MODELOS_DO_BOOSTER, TIPOS } from "./catalogo";
import { EnvioBloqueado } from "./galileu";
import { aplicarMapa, camposDaResposta, sugerirMapa, validarMapa, type CampoDoDestino } from "./mapa";

// Destino Booster Reports: o arquivo que um modelo do Booster lê. Dados fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-destinos-booster-"));
const repo = await import("../repo");
const dest = await import("./repo");
const envio = await import("./envio");
const rota = await import("../../app/api/destinations/[id]/dataset/route");
const { db } = await import("../db");

const EXEMPLO = new URL("../../../../docs/destinos/booster-exemplo.csv", import.meta.url);

const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "ea-booster-nomes-"));
const LISTA = path.join(pasta, "nomes.txt");
fs.writeFileSync(LISTA, "# lista fictícia\nFulano Demo\nAcme Ltda => o cliente\n");
const comLista = { GALILEU_NOMES_PROIBIDOS_FILE: LISTA };

// Cabeçalho da planilha de exemplo de cada modelo do Booster (templates.ts, commit 7861c8a).
const CABECALHOS = {
  romaneio: "Destino;Pedido;Cliente;Endereço;Volumes;Peso",
  contracheque: "Funcionário;Cargo;Código;Descrição;Referência;Proventos;Descontos",
  vendas: "Vendedor;Data;Cliente;Produto;Região;Quantidade;Valor",
  resumo: "Mês;Área;Receita;Despesa",
};

// Questionário fictício de vendas: os nomes não são os do Booster em tudo (qtd, valor_total).
const SCHEMA_VENDAS = {
  type: "object",
  properties: {
    vendas: {
      type: "array",
      title: "Vendas",
      items: {
        type: "object",
        properties: {
          vendedor: { type: "string" },
          data: { type: "string", format: "date" },
          cliente: { type: "string" },
          produto: { type: "string" },
          regiao: { type: "string" },
          qtd: { type: "number" },
          valor_total: { type: "number" },
        },
      },
    },
  },
};

const VENDA_1 = [
  { vendedor: "Ana Exemplo", data: "2026-12-02", cliente: "Mercado Aurora", produto: "Café em grãos 1 kg", regiao: "Sul", qtd: 24, valor_total: 1533.6 },
  { vendedor: "Ana Exemplo", data: "2026-12-03", cliente: "Padaria Trigo Bom", produto: "Farinha especial 5 kg", regiao: "Sul", qtd: 40, valor_total: 1196 },
  { vendedor: "Bruno Modelo", data: "2026-12-04", cliente: "Empório Paulista", produto: "Café em grãos 1 kg", regiao: "Sudeste", qtd: 80, valor_total: 5112 },
];
const VENDA_2 = [
  { vendedor: "Carla Amostra", data: "2026-12-08", cliente: "Empório Paulista", produto: "Chocolate 70%", regiao: "Sudeste", qtd: 90, valor_total: 1701 },
  { vendedor: "Carla Amostra", data: "2026-12-11", cliente: "Mercado do Porto; Centro", produto: "Azeite \"extra\" 500 ml", regiao: "Nordeste", qtd: 36, valor_total: 1436.4 },
];

const campos = (tipo: keyof typeof TIPOS) => TIPOS[tipo].campos;

test("catálogo: cada modelo do Booster tem as colunas da planilha de exemplo, na mesma ordem", () => {
  for (const [modelo, cabecalho] of Object.entries(CABECALHOS)) {
    const tipo = `booster-${modelo}` as keyof typeof TIPOS;
    assert.equal(TIPOS[tipo].campos.map((c) => c.titulo).join(";"), cabecalho, modelo);
    assert.equal(TIPOS[tipo].booster?.modelo, modelo);
    assert.ok(TIPOS[tipo].titulo.startsWith("Booster Reports · "));
    assert.ok(TIPOS[tipo].campos.every((c) => c.obrigatorio && !c.protegido));
  }
  assert.deepEqual(Object.keys(MODELOS_DO_BOOSTER), Object.keys(CABECALHOS));
});

test("mapa: a sugestão usa os sinônimos do Booster e o número continua número", () => {
  const q = repo.loadQuestionnaire(repo.getVersion(repo.getProject(repo.createProject("Vendas demo", "", SCHEMA_VENDAS).id)!.active_version_id!)!);
  const resposta = camposDaResposta(q);
  const s = sugerirMapa(campos("booster-vendas"), resposta);
  const par = Object.fromEntries(s.mapa.itens.map((i) => [i.destino, i.origens]));
  assert.deepEqual(par.quantidade, ["vendas[].qtd"]);
  assert.deepEqual(par.valor, ["vendas[].valor_total"]);
  assert.equal(s.motivos.quantidade, "sinonimo");
  assert.deepEqual(s.semPar, []);
  assert.deepEqual(validarMapa(campos("booster-vendas"), resposta, s.mapa), []);
  const [r] = aplicarMapa(campos("booster-vendas"), resposta, s.mapa, { vendas: [VENDA_1[0]] });
  assert.equal(r.quantidade, 24);
  assert.equal(r.valor, 1533.6);
  assert.equal(r.data, "2026-12-02");
});

test("célula: número com vírgula e sem milhar, data DD/MM/AAAA, texto longo cortado", () => {
  const numero: CampoDoDestino = { nome: "valor", titulo: "Valor", tipo: "numero", obrigatorio: true };
  const data: CampoDoDestino = { nome: "data", titulo: "Data", tipo: "data", obrigatorio: true };
  const texto: CampoDoDestino = { nome: "cliente", titulo: "Cliente", tipo: "texto", obrigatorio: true };
  assert.equal(celula(1533.6, numero), "1533,6");
  assert.equal(celula(1234567.25, numero), "1234567,25");
  assert.equal(celula(-0.5, numero), "-0,5");
  assert.equal(celula(Number.NaN, numero), "");
  // Texto da resposta fica como veio: o Booster lê "R$ 1.234,50" e "1234.5".
  assert.equal(celula("R$ 1.234,50", numero), "R$ 1.234,50");
  assert.equal(celula("2026-12-02", data), "02/12/2026");
  assert.equal(celula("2026-12-02T10:00:00Z", data), "02/12/2026");
  assert.equal(celula("02/12/2026", data), "02/12/2026");
  assert.equal(celula(undefined, texto), "");
  assert.equal(celula(["a", "b"], texto), "a, b");
  const longo = celula("x".repeat(2500), texto);
  assert.equal(longo.length, 2000);
  assert.ok(longo.endsWith("…"));
});

test("arquivo: CSV igual ao do Booster (BOM, ';', CRLF, aspas só quando precisa) e JSON com a lista de registros", () => {
  const p = montarPlanilha(campos("booster-vendas"), [{ vendedor: "Ana", cliente: 'Mercado "Sol"; Centro', produto: "Linha 1\nLinha 2", quantidade: 2, valor: 10.5 }], {
    projeto: "demo",
    cliente: "acme",
  });
  assert.deepEqual(p.colunas, [...CABECALHOS.vendas.split(";"), "Escopo"]);
  const csv = csvDoBooster(p);
  assert.ok(csv.startsWith("\uFEFFVendedor;Data;"));
  assert.equal(csv, '\uFEFFVendedor;Data;Cliente;Produto;Região;Quantidade;Valor;Escopo\r\nAna;;"Mercado ""Sol""; Centro";"Linha 1\nLinha 2";;2;10,5;cliente=acme, projeto=demo\r\n');
  assert.deepEqual(JSON.parse(jsonDoBooster(p)).registros[0], {
    Vendedor: "Ana",
    Data: "",
    Cliente: 'Mercado "Sol"; Centro',
    Produto: "Linha 1\nLinha 2",
    Região: "",
    Quantidade: "2",
    Valor: "10,5",
    Escopo: "cliente=acme, projeto=demo",
  });
});

test("sigilo público: o filtro de nomes passa em toda coluna do modelo; sem lista, nada sai", async () => {
  const lista = lerNomesDoBooster(comLista);
  assert.ok("nomes" in lista);
  const registro = { vendedor: "Fulano Demo", cliente: "Acme Ltda", produto: "Kit do Fulano Demo", quantidade: 1, valor: 2 };
  const escopo = { projeto: "demo", sigilo: "publico" };
  const p = montarPlanilha(campos("booster-vendas"), [registro], escopo, lista.nomes);
  assert.deepEqual(p.linhas[0].slice(0, 4), ["(nome removido)", "", "o cliente", "Kit do (nome removido)"]);
  assert.equal(p.trocas, 3);
  assert.equal(p.linhas[0].at(-1), "projeto=demo, sigilo=publico");

  const pedido = { registros: [registro], escopo, fonte: { id: "f1", nome: "vendas.txt", origem: "vendas.txt", tipo: "extract-anything" } };
  await assert.rejects(enviarAoBooster(pedido, campos("booster-vendas"), {}), (e) => e instanceof EnvioBloqueado && /GALILEU_NOMES_PROIBIDOS_FILE/.test(e.message));
  const vazia = path.join(pasta, "vazia.txt");
  fs.writeFileSync(vazia, "# só comentário\n");
  await assert.rejects(enviarAoBooster(pedido, campos("booster-vendas"), { GALILEU_NOMES_PROIBIDOS_FILE: vazia }), /lista de nomes proibidos vazia/);
  const ok = await enviarAoBooster(pedido, campos("booster-vendas"), comLista);
  assert.equal(ok.trocas, 3);
  assert.equal(ok.nota, "1 registro(s) no arquivo do escopo projeto=demo, sigilo=publico");
  // Escopo que não é público não precisa da lista e sai como está.
  const interno = await enviarAoBooster({ ...pedido, escopo: { cliente: "acme" } }, campos("booster-vendas"), {});
  assert.equal(interno.trocas, 0);
});

// ---------- do envio ao arquivo, com o banco ----------

function conteudo(projectId: string, versionId: string, nome: string, escopo: Record<string, string> | null, vendas: unknown[]) {
  const fonte = repo.insertSource({
    projectId,
    kind: "document",
    name: nome,
    origin: nome,
    scope: escopo ? { status: "resolved", escopo, note: "escopo padrão da fonte" } : undefined,
  });
  return { fonte, run: extrair(fonte.id, versionId, vendas) };
}

function extrair(sourceId: string, versionId: string, vendas: unknown[]) {
  const run = repo.createRun(sourceId, versionId, "full");
  const hash = repo.loadQuestionnaire(repo.getVersion(versionId)!).byKey.get("vendas")!.definitionHash;
  repo.insertAnswer({
    run_id: run.id,
    source_id: sourceId,
    version_id: versionId,
    question_key: "vendas",
    definition_hash: hash,
    status: "answered",
    value: JSON.stringify(vendas),
    original_value: null,
    evidence: "[]",
    confidence: "high",
    confidence_reasons: "[]",
    reused_from: null,
    reviewed: 0,
  });
  repo.updateRun(run.id, { status: "done", finished_at: new Date().toISOString() });
  return run;
}

async function enviarTudo(destinationId: string) {
  for (const e of dest.listSends(destinationId).filter((x) => x.estado === "na_fila")) await envio.executarEnvio(e.id);
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const baixar = (id: string, query = "") => rota.GET(new Request(`http://teste/api/destinations/${id}/dataset${query}`), ctx(id));

test("dataset de exemplo: do envio ao arquivo, um por escopo, igual a docs/destinos/booster-exemplo.csv", async () => {
  process.env.GALILEU_NOMES_PROIBIDOS_FILE = LISTA;
  const p = repo.createProject(`Vendas ${Math.random()}`, "", SCHEMA_VENDAS);
  const versao = repo.getVersion(repo.getProject(p.id)!.active_version_id!)!;
  const d = dest.createDestination(p.id, { tipo: "booster-vendas", nome: "Vendas de dezembro", enviar_quando: "concluido" });
  dest.salvarMapa(d, versao.id, dest.mapaDaVersao(d, versao.id)!.sugestao.mapa);

  const acme = { cliente: "acme", projeto: "demo" };
  const antiga = conteudo(p.id, versao.id, "vendas-semana-1.txt", acme, [{ ...VENDA_1[0], cliente: "Versão antiga" }]);
  extrair(antiga.fonte.id, versao.id, VENDA_1); // extração nova do mesmo conteúdo: só ela entra
  conteudo(p.id, versao.id, "vendas-semana-2.txt", acme, VENDA_2);
  conteudo(p.id, versao.id, "vendas-publicas.txt", { projeto: "demo", sigilo: "publico" }, [
    { vendedor: "Fulano Demo", data: "2026-12-09", cliente: "Acme Ltda", produto: "Chá de hortelã", regiao: "Sul", qtd: 35, valor_total: 416.5 },
  ]);
  conteudo(p.id, versao.id, "sem-escopo.txt", null, VENDA_1);
  for (const r of db().prepare("SELECT id FROM runs WHERE project_id = ? AND status = 'done'").all(p.id) as { id: string }[])
    envio.avaliarEnviosDaExecucao(r.id);
  await enviarTudo(d.id);

  const estados = dest.listSends(d.id).map((e) => `${e.conteudo}: ${e.estado}`).sort();
  assert.deepEqual(estados, [
    "sem-escopo.txt: sem_escopo",
    "vendas-publicas.txt: enviado",
    "vendas-semana-1.txt: enviado",
    "vendas-semana-2.txt: enviado",
  ]);
  const publica = dest.listSends(d.id).find((e) => e.conteudo === "vendas-publicas.txt")!;
  assert.equal(publica.nota, "1 registro(s) no arquivo do escopo projeto=demo, sigilo=publico; 2 nome(s) trocado(s)");

  const resumo = await (await baixar(d.id)).json();
  assert.deepEqual(resumo.modelo, { id: "vendas", nome: "Vendas com subtotais" });
  assert.deepEqual(resumo.grupos, [
    { escopo: "cliente=acme, projeto=demo", publico: false, conteudos: 2, registros: 5, trocas: 0, excede: false, bloqueio: null },
    { escopo: "projeto=demo, sigilo=publico", publico: true, conteudos: 1, registros: 1, trocas: 2, excede: false, bloqueio: null },
  ]);
  assert.equal(resumo.fora, 0);
  assert.equal(resumo.limite, 10000);

  const r = await baixar(d.id, `?escopo=${encodeURIComponent("cliente=acme, projeto=demo")}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(r.headers.get("content-disposition"), 'attachment; filename="booster-vendas-cliente_acme_projeto_demo.csv"');
  // Byte a byte (o text() tiraria o BOM).
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.deepEqual(bytes, fs.readFileSync(EXEMPLO));
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.doesNotMatch(bytes.toString("utf8"), /Versão antiga|sigilo=publico/);

  const pub = await (await baixar(d.id, `?escopo=${encodeURIComponent("projeto=demo, sigilo=publico")}&formato=json`)).json();
  assert.deepEqual(pub.registros, [
    {
      Vendedor: "(nome removido)",
      Data: "09/12/2026",
      Cliente: "o cliente",
      Produto: "Chá de hortelã",
      Região: "Sul",
      Quantidade: "35",
      Valor: "416,5",
      Escopo: "projeto=demo, sigilo=publico",
    },
  ]);

  // Sem a lista de nomes, o arquivo público não sai (e o resumo diz por quê); o outro escopo continua saindo.
  delete process.env.GALILEU_NOMES_PROIBIDOS_FILE;
  const semLista = await (await baixar(d.id)).json();
  assert.match(semLista.grupos[1].bloqueio, /GALILEU_NOMES_PROIBIDOS_FILE/);
  assert.equal(semLista.grupos[0].bloqueio, null);
  const bloqueado = await baixar(d.id, `?escopo=${encodeURIComponent("projeto=demo, sigilo=publico")}`);
  assert.equal(bloqueado.status, 409);
  assert.equal((await baixar(d.id, `?escopo=${encodeURIComponent("cliente=acme, projeto=demo")}`)).status, 200);

  // Escopo desfeito depois do envio: o conteúdo sai do arquivo.
  db().prepare("UPDATE sources SET scope_status = 'needs_scope' WHERE name = 'vendas-semana-2.txt' AND project_id = ?").run(p.id);
  const depois = await (await baixar(d.id)).json();
  assert.equal(depois.grupos[0].registros, 3);
  assert.equal(depois.fora, 1);
});

test("dataset: escopo que não existe é 404, formato errado é 400 e destino do Galileu não gera arquivo", async () => {
  const p = repo.createProject(`Vendas ${Math.random()}`, "", SCHEMA_VENDAS);
  const d = dest.createDestination(p.id, { tipo: "booster-resumo", nome: "Resumo" });
  assert.deepEqual((await (await baixar(d.id)).json()).grupos, []);
  assert.equal((await baixar(d.id, "?escopo=cliente%3Dacme")).status, 404);
  assert.equal((await baixar(d.id, "?escopo=cliente%3Dacme&formato=xlsx")).status, 400);
  const g = dest.createDestination(p.id, { tipo: "galileu", nome: "Cartões" });
  assert.equal((await baixar(g.id)).status, 400);
  assert.equal((await baixar("nao-existe")).status, 404);
});

