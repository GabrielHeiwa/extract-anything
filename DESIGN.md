---
name: extract-anything
description: Extração de dados de qualquer conteúdo guiada por questionários, com evidência e confiança por resposta.
colors:
  accent: "#4f46e5"
  accent-dark: "#818cf8"
  accent-strong: "#4f46e5"
  accent-strong-hover: "#4338ca"
  accent-strong-hover-dark: "#6366f1"
  canvas: "#f7f7f8"
  canvas-dark: "#0f0f12"
  surface: "#ffffff"
  surface-dark: "#18181c"
  ink: "#18181b"
  ink-dark: "#f4f4f5"
  ink-muted: "#71717a"
  ink-muted-dark: "#a1a1aa"
  hairline: "#e4e4e7"
  hairline-dark: "#2e2e35"
  signal-ok: "#10b981"
  signal-attention: "#f59e0b"
  signal-fault: "#dc2626"
  signal-fault-chart: "#f43f5e"
  ok-text: "#047857"
  ok-text-dark: "#6ee7b7"
  warn-text: "#b45309"
  warn-text-dark: "#fcd34d"
  fault-text: "#b91c1c"
  fault-text-dark: "#fca5a5"
typography:
  headline:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.33
  title:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.5
  body:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  label:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.33
  table-header:
    fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    letterSpacing: "0.03em"
  code:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.875rem"
    fontWeight: 400
rounded:
  control: "8px"
  panel: "10px"
  pill: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "20px"
  2xl: "24px"
components:
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
  button-primary:
    backgroundColor: "{colors.accent-strong}"
    textColor: "{colors.surface}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "6px 12px"
  button-primary-hover:
    backgroundColor: "{colors.accent-strong-hover}"
  button-danger-hover:
    textColor: "{colors.fault-text}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "6px 10px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.panel}"
    padding: "16px"
  badge:
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: "2px 8px"
  tab:
    typography: "{typography.body}"
    padding: "8px 16px"
  table-cell:
    typography: "{typography.body}"
    padding: "8px 10px"
---

# Design System: extract-anything

## Overview

**Creative North Star: "A Mesa do Auditor"**

Uma mesa de trabalho onde a conclusão nunca aparece sozinha: cada resposta fica ao lado da evidência que a
sustenta, e o que precisa de atenção salta aos olhos antes do que já está resolvido. O sistema é calmo e
rigoroso. A cor existe para sinalizar estado (confiança, status de processamento, erro), não para decorar;
o resto da tela é papel neutro, linhas finas e texto.

A densidade é de ferramenta de trabalho: corpo em 14px, rótulos em 12px, tabelas compactas, muita informação
por tela sem virar ruído. A hierarquia vem de peso tipográfico, cor de texto (principal vs. apagado) e
agrupamento em painéis, não de tamanho ou volume. Claro e escuro seguem a preferência do sistema operacional.

A sensação desejada dos controles é **firme e tátil**: alvos claros, estados de hover, foco e pressionado
inconfundíveis, feedback imediato a cada ação. Hoje isso está só parcialmente implementado (o hover muda
apenas a cor da borda); é a direção para onde os componentes devem evoluir.

**Key Characteristics:**
- Neutros zinc frios com um único acento índigo, provisório até existir marca.
- Sem sombras; profundidade por superfície branca sobre fundo cinza e borda de 1px.
- Cor semântica reservada a sinais: verde ok, âmbar atenção, vermelho falha, índigo em andamento/revisado.
- Fonte do sistema, sem fonte de marca.
- Denso e operacional: 14px no corpo, 12px nos rótulos e badges.

## Colors

Paleta neutra fria com um único acento e um trio de sinais semânticos; tudo o que não é sinal é cinza.

### Primary
- **Índigo provisório** (`accent` / `accent-dark`): aba ativa, contorno de foco, hover de botões, ponto do
  logotipo e a cor única dos gráficos de barras.
- **Índigo de preenchimento** (`accent-strong`, hover `accent-strong-hover`): fundo do botão primário nos
  dois temas. O índigo claro do tema escuro não segura texto branco (≈3:1); o preenchimento usa sempre o tom
  forte (6,3:1). **Provisória:** não há identidade visual
  definida; documentada como está, para ser substituída quando a marca existir.

### Neutral
- **Papel cinza** (`canvas` / `canvas-dark`): fundo da página.
- **Folha branca** (`surface` / `surface-dark`): painéis, cabeçalho, campos e botões secundários.
- **Tinta** (`ink` / `ink-dark`): texto principal.
- **Grafite apagado** (`ink-muted` / `ink-muted-dark`): texto secundário, descrições, cabeçalhos de tabela,
  metadados, abas inativas.
- **Linha fina** (`hairline` / `hairline-dark`): bordas de painéis, campos, tabelas e divisórias.

### Sinais (semânticos)
- **Verde conferido** (`signal-ok`): concluído, respondida, confiança alta, serviço ok, "Sim".
- **Âmbar atenção** (`signal-attention`): confiança média, "não encontrada".
- **Vermelho falha** (`signal-fault`): erro, confiança baixa em texto, ação destrutiva, validação.
- **Rosa falha de gráfico** (`signal-fault-chart`): o mesmo papel de falha, mas nos gráficos ("Não",
  confiança baixa). É uma divergência do vermelho de interface, não uma escolha; deve ser unificada.

**Texto de sinal** (`ok-text`, `warn-text`, `fault-text`, com variantes escuras): mensagens de sucesso,
aviso e erro escritas como texto corrido (classes `.text-ok`, `.text-warn`, `.text-fault`). Os tons de sinal
puros (`signal-*`) não passam de 4,5:1 como texto; nunca use `text-emerald-600`/`text-amber-600`/`text-red-600`.

Badges usam o sinal a 15% de opacidade como fundo e, como texto, o tom 800 (verde e âmbar) ou 700 (demais) no claro e 300 no escuro, da mesma família do
Tailwind. Índigo em badge significa "em andamento" (convertendo, extraindo) ou "revisada".

**The Signal-Only Rule.** Verde, âmbar e vermelho só aparecem para comunicar estado. Nunca como decoração,
ícone de categoria ou destaque de seção.

**The One Accent Rule.** O índigo marca a ação ou seleção atual. Se dois elementos índigo competem na mesma
área, um deles está errado.

## Typography

**Display Font:** nenhuma (não há display)
**Body Font:** fonte do sistema (`ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif`)
**Label/Mono Font:** monoespaçada do sistema, só no editor de JSON Schema

**Character:** Utilitária e invisível; a fonte do sistema deixa os dados falarem.

### Hierarchy
- **Headline** (700, 1.5rem): título da página (nome do projeto, "Projetos"). Um por tela.
- **Title** (600, 1rem): título de painel/cartão.
- **Body** (400, 0.875rem): texto corrente, células de tabela, campos, botões, abas.
- **Label** (500, 0.75rem): badges, metadados, indicadores do cabeçalho, links de navegação de volta.
- **Table header** (600, 0.75rem, maiúsculas, 0.03em): cabeçalhos de coluna, em grafite apagado.
- **Code** (mono, 0.875rem): textarea do JSON Schema.

**The Weight-Not-Size Rule.** Hierarquia dentro de um painel se faz com peso (400 → 600) e cor (tinta →
grafite apagado), não aumentando o tamanho. O salto de tamanho é reservado ao título da página.

## Layout

Coluna única centralizada com largura máxima de 80rem (`max-w-7xl`) e respiro lateral de 16px; cabeçalho
global em faixa branca com borda inferior. Dentro do projeto, um cabeçalho (voltar, nome, versão ativa,
ação destrutiva) e abas sublinhadas (Conteúdos, Questionário, Dashboard).

O conteúdo é organizado em grades de painéis que se reorganizam por breakpoint do Tailwind: 1 coluna no
celular, 2 a partir de `md` (768px), 3 a partir de `xl` (1280px) no dashboard. Espaçamento em passos de 4px;
os mais usados são 8px e 12px entre itens, 16px de respiro interno de painel e 20–24px entre blocos.

## Elevation & Depth

Sistema totalmente plano: não existe nenhuma sombra. A profundidade vem de camadas tonais (folha branca sobre
papel cinza; no escuro, cinza levemente mais claro sobre quase preto) e de bordas de 1px na linha fina.

**The Flat Desk Rule.** Nada flutua. Uma superfície se distingue da outra pela cor e pela borda; se algo
precisar se destacar, use o acento ou um sinal, não uma sombra.

## Shapes

Cantos suavemente arredondados e consistentes: 8px em controles (botões, campos, caixas de erro), 10px em
painéis, pílula completa em badges e pontos de status. Bordas sempre de 1px, inclusive no recuo de grupos
aninhados do formulário gerado (linha fina à esquerda + 12px de recuo).

## Components

### Buttons
Firmes no contorno, discretos no preenchimento.
- **Shape:** cantos de controle (8px), borda de 1px, ícone e texto com 6px de espaço.
- **Secundário (padrão):** folha branca, texto tinta, borda linha fina; 6px × 12px, corpo 14px.
- **Primário:** fundo e borda índigo, texto branco.
- **Perigo:** como o secundário; no hover, borda e texto viram vermelho falha.
- **Hover / Focus / Active:** hover troca a borda para índigo (primário: fundo `accent-strong-hover`);
  foco visível com contorno índigo de 2px afastado 2px (vale para todo link, botão, `summary` e `select`);
  pressionado desce 1px. Transições de 80–120ms, desligadas com `prefers-reduced-motion`.
- **Alternância (`aria-pressed`):** botão secundário selecionado ganha borda índigo, fundo índigo a 12% e
  peso 600. Usado nos filtros da tabela do dashboard.
- **Desabilitado:** opacidade 50% e cursor bloqueado.

### Chips (badges de status e confiança)
- **Style:** pílula, 2px × 8px, rótulo 12px/500; fundo do sinal a 15%, texto no tom forte da mesma família.
- **Variantes:** cinza (na fila, não se aplica), índigo (convertendo, extraindo, revisada), verde
  (pronto, concluído, respondida, confiança alta), âmbar (não encontrada, confiança média), vermelho (erro,
  confiança baixa). Os motivos da confiança aparecem no tooltip nativo.

### Cards / Containers
- **Corner Style:** cantos de painel (10px).
- **Background:** folha branca.
- **Shadow Strategy:** nenhuma (ver Elevation & Depth).
- **Border:** 1px linha fina.
- **Internal Padding:** 16px; cabeçalho opcional com título (Title) e ações à direita, 12px acima do conteúdo.

### Inputs / Fields
- **Style:** folha branca, borda de 1px linha fina, cantos de controle, 6px × 10px, corpo 14px. Os campos do
  formulário gerado pelo schema (react-jsonschema-form) repetem o mesmo estilo.
- **Focus:** contorno índigo de 2px sobreposto à borda.
- **Error:** mensagens em vermelho falha a 13px; caixa de erro com borda vermelha a 40% e fundo a 10%.

### Navigation
- **Abas do projeto:** texto 14px, 8px × 16px, sublinhado de 2px. Ativa: sublinhado índigo e peso 600.
  Inativa: grafite apagado, sem sublinhado.
- **Cabeçalho global:** logotipo em texto ("extract·anything", com o ponto em índigo) e indicador de saúde à
  direita. Quando faltar espaço, o indicador passa para a linha de baixo. As abas rolam só na horizontal.
- **Ordem das abas:** Conteúdos, Questionário, Dashboard, Fontes conectadas, Destinos.

### Destinos (mapa de/para e envios)
Três cartões empilhados: a lista de destinos, o mapa de/para do destino escolhido e o registro de envios. Destino
do Booster Reports ganha um quarto cartão, Arquivos, entre o mapa e os envios.
- **Novo destino:** seletor Tipo com Galileu e um grupo “Booster Reports (arquivo para baixar)” com os modelos;
  uma linha de 12px em texto secundário diz o que o tipo faz.
- **Lista:** o destino escolhido é um botão com contorno índigo (`aria-pressed`), seguido de um badge de estado
  (verde “ativo”, âmbar “mapa a conferir”, cinza “pausado”) e de uma linha de 12px com tipo e contagem de envios.
  “Quando enviar”, Pausar e Excluir ficam à direita no computador e embaixo no celular.
- **Mapa:** grade de quatro colunas (Campo do destino, Vem da resposta, Valor fixo, Situação). No celular cada
  campo vira um bloco com o badge de situação ao lado do título (sem quebrar linha) e rótulos visíveis nos campos.
  Situação: cinza para o que veio do mapa conferido, do mesmo nome ou de sinônimo; âmbar para nome parecido e
  para campo obrigatório sem par; azul para “escolhido por você”. Campo protegido (sigilo, domínio) mostra
  “Nunca da resposta” em texto secundário, não um seletor. Problemas aparecem numa lista “Antes de salvar:”
  acima da ação primária, que fica desativada enquanto houver problema.
- **Envios:** tabela no computador e lista no celular. Estado em badge: azul “na fila”, verde “enviado”,
  âmbar para o que espera alguém (sem escopo, esperando o mapa, esperando revisão), vermelho para bloqueado e
  erro. O detalhe diz o que destrava o envio; só o erro oferece “Tentar de novo”.
- **Arquivos (Booster Reports):** um arquivo por escopo, em tabela no computador e lista no celular. O escopo em
  peso 500; se for público, uma linha de 12px em texto secundário dizendo que os nomes da lista saem trocados
  (sem badge: não é estado; o número de trocas vai só no download, porque o resumo só conta).
  Contagem de registros e conteúdos em números tabulares. “Baixar CSV” e “Baixar JSON” são links com estilo de
  botão secundário, como Exportar CSV. A coluna Detalhe só aparece quando algum arquivo tem aviso: bloqueio em
  vermelho falha (sigilo escrito de outro jeito, ou público com cliente ou com nome da lista no escopo),
  passar do limite de linhas do Booster em âmbar.
  Conteúdo que ficou fora vira uma linha âmbar de 12px com o link “Decidir o escopo”; conteúdo com extração nova
  ainda não enviada vira outra linha âmbar de 12px que manda olhar Envios. O texto do cartão diz qual modelo
  abrir no Booster. O cartão fica em `components/arquivos-do-booster.tsx`.
- **Mapa, campo numérico:** o detalhe do campo diz “número”, como já diz “lista” e “data AAAA-MM-DD”.

### Escopo em Fontes conectadas
As regras ficam junto da edição da fonte, com o padrão acima dos pares de rótulo e escopo.
Em Conteúdos e no Dashboard, mostre o escopo sob o nome em texto secundário de 12px.
Use o badge âmbar “precisa de escopo” para pendências. Junto de Exportar CSV, indique a exclusão
e ofereça o link para decidir. Em Fontes conectadas, cada pendência traz o motivo, um campo
chave=valor e a ação primária Aplicar escopo, em tabela no computador e lista no celular.

### Tabelas de dados
Linhas separadas só por linha fina inferior, 8px × 10px por célula, alinhadas ao topo; cabeçalho no estilo
Table header.

### Indicador de saúde (assinatura)
Pontos de 8px verdes/vermelhos com rótulo de 12px em grafite apagado: OpenAI, Ingestão (GPU/CPU) e tamanho da
fila. É o "painel de instrumentos" sempre visível no cabeçalho.

## Do's and Don'ts

### Do:
- **Do** usar os tokens de cor (`var(--accent)`, `var(--muted)` etc.) em vez de cores literais do Tailwind
  para qualquer coisa que não seja um sinal semântico.
- **Do** mostrar estado sempre com badge de sinal + rótulo em texto em português; nunca só a cor.
- **Do** manter o corpo em 14px e rótulos em 12px; hierarquia por peso e cor.
- **Do** separar superfícies por borda de 1px e camada tonal.
- **Do** dar a todo controle interativo hover, foco visível e estado desabilitado.

### Don't:
- **Don't** adicionar sombras, gradientes ou brilho para criar hierarquia.
- **Don't** usar verde, âmbar ou vermelho fora de significado de estado.
- **Don't** introduzir um segundo acento enquanto a marca não estiver definida.
- **Don't** escrever novos hex de sinal nos gráficos; use os tokens de sinal (e unifique o vermelho).
