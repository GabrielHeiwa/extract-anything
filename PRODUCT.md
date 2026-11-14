# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Produto destinado a clientes (terceiros), não a uso interno.

- **Em aberto:** quem opera a ferramenta no dia a dia ainda não foi definido: se analistas sem conhecimento
  de JSON Schema, usuários técnicos, ou uma divisão (técnicos montam questionários; não técnicos revisam
  respostas e consomem o dashboard). Decisões de UX que dependam do nível técnico de quem edita o
  questionário devem tratar isso como hipótese, não como fato.
- Hoje o app é de usuário único, sem autenticação (limitação do MVP, não decisão de produto).

## Product Purpose

Extrair dados estruturados de qualquer conteúdo (PDF, Office, imagens, áudio, vídeo e sites) a partir de um
questionário definido em JSON Schema. Cada resposta vem com evidência citada da fonte e um nível de confiança
justificado; pessoas revisam o que precisa de revisão; o projeto agrega tudo em um dashboard.

Sucesso: o cliente confia nas respostas o bastante para usá-las, sabe exatamente quais precisam de revisão e
consegue evoluir o questionário sem pagar de novo por tudo o que já foi respondido.

## Positioning

Três mecanismos com o mesmo peso; nenhum deve dominar a interface:

1. **Confiança verificável:** cada resposta aponta a evidência na fonte (página, trecho, intervalo de tempo) e
   uma confiança alta/média/baixa calculada por sinais checáveis, sempre com os motivos. Revisão humana tem
   prioridade sobre a resposta do modelo.
2. **Questionário versionado:** perguntas condicionais (`if/then/else`), versões imutáveis, reprocessamento
   incremental que só pergunta o que é novo ou mudou (via hash da definição da pergunta).
3. **Qualquer formato:** documentos, mídia e sites entram pelo mesmo fluxo e viram texto segmentado com
   localização.

## Operating Context

Fluxo principal de um projeto:

1. Criar projeto e escrever/editar o questionário (JSON Schema), com pré-visualização do formulário.
2. Enviar arquivos ou URLs; a fila converte (Docling, Whisper, trafilatura) e extrai (OpenAI).
3. Abrir cada fonte: ver respostas, evidência, confiança e revisar manualmente pelo mesmo formulário gerado
   do schema.
4. Salvar nova versão do questionário e reprocessar (incremental ou completo).
5. Consultar o dashboard gerado automaticamente por tipo de resposta.

Telas existentes: lista de projetos (`/`), projeto e fontes (`/projects/[id]`), editor do questionário
(`/projects/[id]/questionnaire`), página da fonte (`/projects/[id]/sources/[sourceId]`) e dashboard
(`/projects/[id]/dashboard`).

Prioridade atual de UI/UX: **editor do questionário** e **dashboard**.

## Capabilities and Constraints

- Interface e mensagens em português (pt-BR); números e datas no formato pt-BR.
- Processamento é assíncrono (fila no SQLite): estados `na fila`, `convertendo`, `pronto`, `extraindo`,
  `concluído`, `erro`; respostas `respondida`, `não encontrada`, `não se aplica`, `revisada`.
- Versões do questionário são imutáveis; qualquer versão pode ser ativada ou usada para reprocessar.
- Extensões do schema: `x-critical` (sempre faz segunda execução) e `x-instructions`.
- Formulários de pré-visualização e revisão são gerados do schema (react-jsonschema-form).
- Limitações do MVP: conteúdo longo é truncado (com aviso); sites só a página informada; sem autenticação.

## Brand Commitments

Nada definido. "extract-anything" é nome provisório; não há identidade visual, logotipo nem voz fixados.

## Evidence on Hand

Nenhuma prova social, cliente, depoimento, benchmark ou preço existe. Não inventar nenhum desses em telas,
estados vazios ou páginas de apresentação.

## Product Principles

1. **Toda resposta prova de onde veio.** Evidência e motivos da confiança ficam a um passo da resposta, nunca
   escondidos.
2. **Revisão humana é o caminho principal, não exceção.** A interface deve mostrar o que precisa de atenção
   primeiro e tornar a correção rápida.
3. **Mudar o questionário é seguro.** Versionar, comparar e reprocessar não pode dar medo; o custo e o
   alcance de cada reprocessamento devem ficar claros antes de executar.
4. **Estado do processamento sempre visível.** Trabalho assíncrono nunca deixa a pessoa sem saber o que está
   acontecendo ou o que falhou.
