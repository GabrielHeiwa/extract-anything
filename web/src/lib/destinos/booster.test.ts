import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  celula,
  csvDoBooster,
  ehPublico,
  enviarAoBooster,
  jsonDoBooster,
  lerNomesDoBooster,
  MAX_CELULA,
  montarPlanilha,
  nomeDoArquivo,
  nomeNoEscopo,
  problemaDoEscopo,
  SIGILOS,
} from "./booster";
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
  // O resumo (que a tela pede a cada 8 s) só conta: as trocas de nome saem no download.
  assert.deepEqual(resumo.grupos, [
    { escopo: "cliente=acme, projeto=demo", publico: false, conteudos: 2, registros: 5, excede: false, bloqueio: null },
    { escopo: "projeto=demo, sigilo=publico", publico: true, conteudos: 1, registros: 1, excede: false, bloqueio: null },
  ]);
  assert.equal(resumo.fora, 0);
  assert.equal(resumo.esperando, 0);
  assert.equal(resumo.limite, 10000);

  const r = await baixar(d.id, `?escopo=${encodeURIComponent("cliente=acme, projeto=demo")}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "text/csv; charset=utf-8");
  assert.equal(r.headers.get("content-disposition"), 'attachment; filename="booster-vendas-cliente_acme_projeto_demo-5dcc2765.csv"');
  assert.equal(r.headers.get("x-registros"), "5");
  assert.equal(r.headers.get("x-nomes-trocados"), "0");
  // Byte a byte (o text() tiraria o BOM).
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.deepEqual(bytes, fs.readFileSync(EXEMPLO));
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.doesNotMatch(bytes.toString("utf8"), /Versão antiga|sigilo=publico/);

  const rPub = await baixar(d.id, `?escopo=${encodeURIComponent("projeto=demo, sigilo=publico")}&formato=json`);
  assert.equal(rPub.headers.get("x-nomes-trocados"), "2");
  assert.equal(rPub.headers.get("content-disposition"), 'attachment; filename="booster-vendas-projeto_demo_sigilo_publico-f8658f89.json"');
  const pub = await rPub.json();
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


// ---------- regras que a revisão pediu ----------

const pedidoDe = (escopo: Record<string, string>, registros: Record<string, unknown>[] = [{ vendedor: "Fulano Demo" }]) => ({
  registros,
  escopo,
  fonte: { id: "f1", nome: "vendas.txt", origem: "vendas.txt", tipo: "extract-anything" },
});

test("sigilo escrito de outro jeito bloqueia o envio, como no Galileu; conteúdo sem escopo também", async () => {
  for (const sigilo of ["público", "Publico", "PUBLICO", "publica", " publico", "cliente", "toString"]) {
    assert.match(problemaDoEscopo({ projeto: "demo", sigilo }) ?? "", /não existe/, sigilo);
    await assert.rejects(
      enviarAoBooster(pedidoDe({ projeto: "demo", sigilo }), campos("booster-vendas"), comLista),
      (e) => e instanceof EnvioBloqueado && e.message.includes(`sigilo "${sigilo}" não existe`),
      sigilo,
    );
  }
  for (const sigilo of SIGILOS) assert.equal(problemaDoEscopo({ projeto: "demo", sigilo }), null, sigilo);
  for (const sigilo of SIGILOS.filter((s) => s !== "publico")) {
    const ok = await enviarAoBooster(pedidoDe({ projeto: "demo", sigilo }), campos("booster-vendas"), {});
    assert.equal(ok.trocas, 0, sigilo);
  }
  await assert.rejects(enviarAoBooster(pedidoDe({}), campos("booster-vendas"), comLista), /sem escopo/);
});

test("corte de 2.000 caracteres: o filtro passa antes, e nenhum pedaço do nome sobra no ponto do corte", () => {
  const lista = lerNomesDoBooster(comLista);
  assert.ok("nomes" in lista);
  // O nome começa em `inicio` (antes, no meio e depois do corte, que fica em 1.999 + "…").
  for (const inicio of [1984, 1988, 1990, 1992, 1994, 1996, 1998, 2000]) {
    const texto = `${"x ".repeat(inicio / 2)}Fulano Demo e mais texto`;
    const p = montarPlanilha(campos("booster-vendas"), [{ produto: texto }], { sigilo: "publico" }, lista.nomes);
    const c = p.linhas[0][3];
    assert.equal(c.length, MAX_CELULA, `${inicio}`);
    assert.ok(c.endsWith("…"), `${inicio}`);
    assert.doesNotMatch(c, /Fula|Fu…|F…|Demo/, `${inicio}`);
    assert.equal(p.trocas, 1, `${inicio}`);
  }
});

test("sigilo público: o filtro passa também nas colunas de número e de data", () => {
  const lista = lerNomesDoBooster(comLista);
  assert.ok("nomes" in lista);
  const p = montarPlanilha(campos("booster-vendas"), [{ quantidade: "Fulano Demo", data: "Acme Ltda", valor: "R$ 5 (Fulano Demo)" }], { sigilo: "publico" }, lista.nomes);
  assert.deepEqual([p.linhas[0][1], p.linhas[0][5], p.linhas[0][6]], ["o cliente", "(nome removido)", "R$ 5 ((nome removido))"]);
  assert.equal(p.trocas, 3);
});

test("célula: 15 algarismos como as planilhas, -0 vira 0 e data que não existe sai como veio", () => {
  const numero: CampoDoDestino = { nome: "valor", titulo: "Valor", tipo: "numero", obrigatorio: true };
  const data: CampoDoDestino = { nome: "data", titulo: "Data", tipo: "data", obrigatorio: true };
  assert.equal(celula(0.1 + 0.2, numero), "0,3");
  assert.equal(celula(-0, numero), "0");
  assert.equal(celula(1e21, numero), "1000000000000000000000");
  assert.equal(celula(Infinity, numero), "");
  assert.equal(celula("2026-13-45", data), "2026-13-45");
  assert.equal(celula("2026-02-30", data), "2026-02-30");
  assert.equal(celula("2024-02-29", data), "29/02/2024");
});

test("nome do arquivo: escopos que viram o mesmo texto não dão o mesmo nome", () => {
  const ab = nomeDoArquivo("vendas", { cliente: "a/b" }, "csv");
  const aPontoB = nomeDoArquivo("vendas", { cliente: "a.b" }, "csv");
  assert.equal(ab, "booster-vendas-cliente_a_b-76592f22.csv");
  assert.equal(aPontoB, "booster-vendas-cliente_a_b-028407d7.csv");
  assert.equal(nomeDoArquivo("vendas", { cliente: "a/b" }, "json"), "booster-vendas-cliente_a_b-76592f22.json");
});

test("catálogo: Volumes e Peso do romaneio são número, e o contracheque acha proventos e descontos pelos sinônimos", () => {
  const tipoDe = (tipo: keyof typeof TIPOS, nome: string) => TIPOS[tipo].campos.find((c) => c.nome === nome)?.tipo;
  assert.equal(tipoDe("booster-romaneio", "volumes"), "numero");
  assert.equal(tipoDe("booster-romaneio", "peso"), "numero");
  assert.equal(tipoDe("booster-contracheque", "proventos"), "numero");
  assert.equal(tipoDe("booster-contracheque", "descontos"), "numero");
  const schema = {
    type: "object",
    properties: {
      itens: {
        type: "array",
        items: {
          type: "object",
          properties: Object.fromEntries(
            ["funcionario", "cargo", "codigo", "descricao", "referencia", "vencimentos", "debitos"].map((k) => [k, { type: k === "vencimentos" || k === "debitos" ? "number" : "string" }]),
          ),
        },
      },
    },
  };
  const q = repo.loadQuestionnaire(repo.getVersion(repo.getProject(repo.createProject(`Folha ${Math.random()}`, "", schema).id)!.active_version_id!)!);
  const s = sugerirMapa(campos("booster-contracheque"), camposDaResposta(q));
  const par = Object.fromEntries(s.mapa.itens.map((i) => [i.destino, i.origens]));
  assert.deepEqual(par.proventos, ["itens[].vencimentos"]);
  assert.deepEqual(par.descontos, ["itens[].debitos"]);
});

test("resposta da extração: só entra o que foi respondido", () => {
  const p = repo.createProject(`Vendas ${Math.random()}`, "", SCHEMA_VENDAS);
  const versao = repo.getVersion(repo.getProject(p.id)!.active_version_id!)!;
  const fonte = repo.insertSource({ projectId: p.id, kind: "document", name: "x.txt", origin: "x.txt" });
  const run = repo.createRun(fonte.id, versao.id, "full");
  const hash = repo.loadQuestionnaire(versao).byKey.get("vendas")!.definitionHash;
  repo.insertAnswer({
    run_id: run.id,
    source_id: fonte.id,
    version_id: versao.id,
    question_key: "vendas",
    definition_hash: hash,
    status: "not_found",
    value: JSON.stringify(VENDA_1),
    original_value: null,
    evidence: "[]",
    confidence: "low",
    confidence_reasons: "[]",
    reused_from: null,
    reviewed: 0,
  });
  assert.deepEqual(envio.respostaDaExecucao(run.id), {});
});

async function destinoDeVendas() {
  process.env.GALILEU_NOMES_PROIBIDOS_FILE = LISTA;
  const p = repo.createProject(`Vendas ${Math.random()}`, "", SCHEMA_VENDAS);
  const versao = repo.getVersion(repo.getProject(p.id)!.active_version_id!)!;
  const d = dest.createDestination(p.id, { tipo: "booster-vendas", nome: "Vendas", enviar_quando: "concluido" });
  dest.salvarMapa(d, versao.id, dest.mapaDaVersao(d, versao.id)!.sugestao.mapa);
  const avaliar = () => {
    for (const r of db().prepare("SELECT id FROM runs WHERE project_id = ? AND status = 'done'").all(p.id) as { id: string }[])
      envio.avaliarEnviosDaExecucao(r.id);
  };
  return { p, versao, d, avaliar };
}

test("dataset: sigilo que hoje está escrito de outro jeito bloqueia o arquivo, e o envio dele também", async () => {
  const { p, versao, d, avaliar } = await destinoDeVendas();
  const certo = conteudo(p.id, versao.id, "certo.txt", { projeto: "demo", sigilo: "publico" }, [VENDA_1[0]]);
  conteudo(p.id, versao.id, "errado.txt", { projeto: "demo", sigilo: "Publico" }, [VENDA_1[1]]);
  avaliar();
  await enviarTudo(d.id);
  const estados = Object.fromEntries(dest.listSends(d.id).map((e) => [e.conteudo, e.estado]));
  assert.deepEqual(estados, { "certo.txt": "enviado", "errado.txt": "bloqueado" });

  // Escopo mudado depois do envio para um sigilo que não existe: o arquivo não sai.
  db().prepare("UPDATE sources SET scope = ? WHERE id = ?").run(JSON.stringify({ projeto: "demo", sigilo: "público" }), certo.fonte.id);
  const resumo = await (await baixar(d.id)).json();
  assert.equal(resumo.grupos.length, 1);
  assert.equal(resumo.grupos[0].publico, false);
  assert.match(resumo.grupos[0].bloqueio, /sigilo "público" não existe/);
  const r = await baixar(d.id, `?escopo=${encodeURIComponent("projeto=demo, sigilo=público")}`);
  assert.equal(r.status, 409);
});

test("dataset: extração nova ainda não enviada tira o conteúdo do arquivo e o resumo avisa", async () => {
  const { p, versao, d, avaliar } = await destinoDeVendas();
  const acme = { cliente: "acme", projeto: "demo" };
  const a = conteudo(p.id, versao.id, "a.txt", acme, [{ ...VENDA_1[0], produto: "Extração 1" }]);
  conteudo(p.id, versao.id, "b.txt", acme, [VENDA_2[0]]);
  avaliar();
  await enviarTudo(d.id);

  const nova = extrair(a.fonte.id, versao.id, [{ ...VENDA_1[0], produto: "Extração 2" }]);
  envio.avaliarEnviosDaExecucao(nova.id); // fica na fila: ainda não foi enviada
  const antes = await (await baixar(d.id)).json();
  assert.deepEqual(antes.grupos.map((g: { escopo: string; conteudos: number; registros: number }) => [g.escopo, g.conteudos, g.registros]), [["cliente=acme, projeto=demo", 1, 1]]);
  assert.equal(antes.esperando, 1);
  assert.equal(antes.fora, 0);
  const txt = Buffer.from(await (await baixar(d.id, `?escopo=${encodeURIComponent("cliente=acme, projeto=demo")}`)).arrayBuffer()).toString("utf8");
  assert.doesNotMatch(txt, /Extração 1/);

  await enviarTudo(d.id);
  const depois = await (await baixar(d.id)).json();
  assert.equal(depois.esperando, 0);
  assert.equal(depois.grupos[0].conteudos, 2);
  const txt2 = Buffer.from(await (await baixar(d.id, `?escopo=${encodeURIComponent("cliente=acme, projeto=demo")}`)).arrayBuffer()).toString("utf8");
  assert.match(txt2, /Extração 2/);
  assert.doesNotMatch(txt2, /Extração 1/);
});

test("dataset: com duas versões do questionário, o conteúdo entra uma vez, pela extração mais nova", async () => {
  const { p, versao, d, avaliar } = await destinoDeVendas();
  const a = conteudo(p.id, versao.id, "a.txt", { cliente: "acme" }, [{ ...VENDA_1[0], produto: "Versão 1" }]);
  avaliar();
  await enviarTudo(d.id);
  const v2 = repo.createVersion(p.id, { ...SCHEMA_VENDAS, title: "Vendas v2" }, "título novo");
  dest.salvarMapa(d, v2.id, dest.mapaDaVersao(d, v2.id)!.sugestao.mapa);
  extrair(a.fonte.id, v2.id, [{ ...VENDA_1[0], produto: "Versão 2" }]);
  avaliar();
  await enviarTudo(d.id);
  assert.equal(dest.listSends(d.id).filter((e) => e.estado === "enviado").length, 2);

  const resumo = await (await baixar(d.id)).json();
  assert.deepEqual(resumo.grupos.map((g: { conteudos: number; registros: number }) => [g.conteudos, g.registros]), [[1, 1]]);
  const txt = Buffer.from(await (await baixar(d.id, "?escopo=cliente%3Dacme")).arrayBuffer()).toString("utf8");
  assert.match(txt, /Versão 2/);
  assert.doesNotMatch(txt, /Versão 1/);
});

test("dataset: mapa que não fecha mais com a versão tira o conteúdo, e mais de 10.000 linhas liga o aviso", async () => {
  const { p, versao, d, avaliar } = await destinoDeVendas();
  const muitas = Array.from({ length: 10001 }, (_, i) => ({ ...VENDA_1[0], cliente: `Mercado ${i}` }));
  conteudo(p.id, versao.id, "grande.txt", { cliente: "acme" }, muitas);
  avaliar();
  await enviarTudo(d.id);
  const resumo = await (await baixar(d.id)).json();
  assert.deepEqual(resumo.grupos.map((g: { registros: number; excede: boolean }) => [g.registros, g.excede]), [[10001, true]]);
  const r = await baixar(d.id, "?escopo=cliente%3Dacme");
  assert.equal(r.headers.get("x-registros"), "10001");

  const invalido = { itens: [{ destino: "vendedor", origens: ["vendas[].nao_existe"] }], fixos: {} };
  db().prepare("UPDATE destination_maps SET mapping = ? WHERE destination_id = ?").run(JSON.stringify(invalido), d.id);
  const depois = await (await baixar(d.id)).json();
  assert.deepEqual(depois.grupos, []);
  assert.equal(depois.fora, 1);
  assert.equal((await baixar(d.id, "?escopo=cliente%3Dacme")).status, 404);
});

test("escopo com cliente nunca é público, como no Galileu: cliente=acme com sigilo publico bloqueia", async () => {
  const escopo = { cliente: "acme", sigilo: "publico" };
  assert.match(problemaDoEscopo(escopo)!, /escopo com cliente nunca é público/);
  assert.equal(ehPublico(escopo), false);
  assert.equal(ehPublico({ projeto: "demo", sigilo: "publico" }), true);
  assert.equal(problemaDoEscopo({ cliente: "acme", sigilo: "kaisen" }), null);
  const pedido = { registros: [VENDA_1[0]], escopo, fonte: { id: "f1", nome: "v.txt", origem: "v.txt", tipo: "extract-anything" } };
  await assert.rejects(enviarAoBooster(pedido, campos("booster-vendas"), comLista), (e) => e instanceof EnvioBloqueado && /cliente nunca é público/.test(e.message));
});

test("dataset: cliente=acme com sigilo publico não vira arquivo público (envio bloqueado; escopo mudado depois, 409)", async () => {
  const { p, versao, d, avaliar } = await destinoDeVendas();
  conteudo(p.id, versao.id, "acme-publico.txt", { cliente: "acme", sigilo: "publico" }, [VENDA_1[0]]);
  const certo = conteudo(p.id, versao.id, "demo-publico.txt", { projeto: "demo", sigilo: "publico" }, [VENDA_1[1]]);
  avaliar();
  await enviarTudo(d.id);
  const estados = Object.fromEntries(dest.listSends(d.id).map((e) => [e.conteudo, e.estado]));
  assert.deepEqual(estados, { "acme-publico.txt": "bloqueado", "demo-publico.txt": "enviado" });
  const resumo = await (await baixar(d.id)).json();
  assert.deepEqual(resumo.grupos.map((g: { escopo: string }) => g.escopo), ["projeto=demo, sigilo=publico"]);
  assert.doesNotMatch(JSON.stringify(resumo), /acme/);

  // Cliente posto no escopo depois do envio: o arquivo não sai e o grupo deixa de ser público.
  db().prepare("UPDATE sources SET scope = ? WHERE id = ?").run(JSON.stringify({ cliente: "acme", projeto: "demo", sigilo: "publico" }), certo.fonte.id);
  const depois = await (await baixar(d.id)).json();
  assert.equal(depois.grupos[0].publico, false);
  assert.match(depois.grupos[0].bloqueio, /cliente nunca é público/);
  const r = await baixar(d.id, `?escopo=${encodeURIComponent("cliente=acme, projeto=demo, sigilo=publico")}&formato=csv`);
  assert.equal(r.status, 409);
  assert.equal(r.headers.get("content-disposition"), null);
});

test("fórmulas: célula que começa com = + - @ sai neutralizada no CSV e no JSON; número negativo não", () => {
  const registro = { vendedor: '=HYPERLINK("http://exemplo.invalid";"clique")', cliente: "+55 11 0000", produto: "-1+1", regiao: "@SUM(1)", quantidade: -3, valor: -12.5 };
  const p = montarPlanilha(campos("booster-vendas"), [registro], { cliente: "acme" });
  const csv = csvDoBooster(p);
  assert.equal(csv.split("\r\n")[1], `"'=HYPERLINK(""http://exemplo.invalid"";""clique"")";;'+55 11 0000;'-1+1;'@SUM(1);-3;-12,5;cliente=acme`);
  const json = JSON.parse(jsonDoBooster(p)).registros[0];
  assert.equal(json.Vendedor, `'=HYPERLINK("http://exemplo.invalid";"clique")`);
  assert.equal(json.Região, "'@SUM(1)");
  assert.equal(json.Valor, "-12,5");
  // O apóstrofo não passa do limite de 2.000 caracteres do Booster.
  const longa = montarPlanilha(campos("booster-vendas"), [{ produto: `=${"x".repeat(3000)}` }], { cliente: "acme" });
  const produto = JSON.parse(jsonDoBooster(longa)).registros[0].Produto as string;
  assert.equal(produto.length, MAX_CELULA);
  assert.ok(produto.startsWith("'="));
});

test("nome da lista no escopo público, em qualquer chave (projeto=acme), bloqueia como o cliente; sem o nome, sai", async () => {
  const listaAcme = path.join(pasta, "nomes-acme.txt");
  fs.writeFileSync(listaAcme, "# lista fictícia\nFulano Demo\nAcme\n");
  const env = { GALILEU_NOMES_PROIBIDOS_FILE: listaAcme };
  const { nomes } = lerNomesDoBooster(env) as { nomes: Parameters<typeof nomeNoEscopo>[1] };
  const bloqueado = (e: unknown) => e instanceof EnvioBloqueado && /nome da lista proibida/.test(e.message) && !/acme/i.test(e.message);
  const comNome: Record<string, string>[] = [
    { projeto: "acme", sigilo: "publico" },
    { empresa: "ACME", sigilo: "publico" },
    { projeto: "acme-vendas", sigilo: "publico" },
    { area: "Ácme.sul", sigilo: "publico" },
  ];
  for (const escopo of comNome) {
    assert.equal(nomeNoEscopo(escopo, nomes), true, JSON.stringify(escopo));
    await assert.rejects(enviarAoBooster(pedidoDe(escopo), campos("booster-vendas"), env), bloqueado);
  }
  // Nome de duas palavras da lista ("Acme Ltda") escrito com hífen, ponto ou sublinhado no escopo também pega.
  const ltda = (lerNomesDoBooster(comLista) as { nomes: Parameters<typeof nomeNoEscopo>[1] }).nomes;
  for (const projeto of ["acme-ltda", "Acme.Ltda", "acme_ltda"]) assert.equal(nomeNoEscopo({ projeto, sigilo: "publico" }, ltda), true, projeto);
  // Permitido: escopo público sem nome da lista, e o nome num escopo que não é público.
  assert.equal(nomeNoEscopo({ projeto: "demo", sigilo: "publico" }, nomes), false);
  assert.equal((await enviarAoBooster(pedidoDe({ projeto: "demo", sigilo: "publico" }), campos("booster-vendas"), env)).trocas, 1);
  assert.equal((await enviarAoBooster(pedidoDe({ projeto: "acme", sigilo: "kaisen" }), campos("booster-vendas"), env)).trocas, 0);

  // Do envio ao arquivo: o bloqueado não vira arquivo; nome posto no escopo depois do envio dá 409 sem nome de arquivo.
  const { p, versao, d, avaliar } = await destinoDeVendas();
  process.env.GALILEU_NOMES_PROIBIDOS_FILE = listaAcme;
  conteudo(p.id, versao.id, "outra-chave.txt", { projeto: "acme", sigilo: "publico" }, [VENDA_1[0]]);
  const certo = conteudo(p.id, versao.id, "demo-publico.txt", { projeto: "demo", sigilo: "publico" }, [VENDA_1[1]]);
  avaliar();
  await enviarTudo(d.id);
  const envios = dest.listSends(d.id);
  assert.deepEqual(Object.fromEntries(envios.map((e) => [e.conteudo, e.estado])), { "outra-chave.txt": "bloqueado", "demo-publico.txt": "enviado" });
  assert.doesNotMatch(envios.map((e) => e.nota).join("\n"), /acme/i);
  const resumo = await (await baixar(d.id)).json();
  assert.deepEqual(resumo.grupos.map((g: { escopo: string; bloqueio: string | null }) => [g.escopo, g.bloqueio]), [["projeto=demo, sigilo=publico", null]]);
  assert.equal((await baixar(d.id, `?escopo=${encodeURIComponent("projeto=demo, sigilo=publico")}`)).status, 200);

  db().prepare("UPDATE sources SET scope = ? WHERE id = ?").run(JSON.stringify({ projeto: "acme", sigilo: "publico" }), certo.fonte.id);
  const depois = await (await baixar(d.id)).json();
  assert.match(depois.grupos[0].bloqueio, /nome da lista proibida/);
  const r = await baixar(d.id, `?escopo=${encodeURIComponent("projeto=acme, sigilo=publico")}`);
  assert.equal(r.status, 409);
  assert.equal(r.headers.get("content-disposition"), null);
  process.env.GALILEU_NOMES_PROIBIDOS_FILE = LISTA;
});
