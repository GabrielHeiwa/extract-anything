# extract-anything

Extração de dados de **qualquer conteúdo** (PDF, Office, imagens, áudio, vídeo e sites) guiada por um
**questionário em JSON Schema**, com **perguntas condicionais**, **versionamento com reprocessamento**,
**evidência + confiança** por resposta e **dashboard** gerado automaticamente.

```
Upload / URL ─► Ingestão (Python) ─► Motor de perguntas (Next.js + OpenAI) ─► Respostas ─► Dashboard
                Docling / Whisper     camadas por dependência, if/then/else     SQLite      por tipo
```

## Componentes

| Pasta | O que é |
|---|---|
| `ingest/` | Serviço FastAPI que converte tudo em texto segmentado com localização (`página 3`, `00:01:00–00:01:30`, `trecho 2`). Docling para documentos, faster-whisper (GPU) para áudio/vídeo, trafilatura para sites. |
| `web/` | Next.js (UI + BFF em `src/app/api`) e o worker da fila (`src/worker`). |
| `data/` | Banco SQLite e arquivos enviados (fora do git). |

## Pré-requisitos

- Node.js 22+ e npm
- [uv](https://docs.astral.sh/uv/) (gerencia o Python 3.12 do serviço de ingestão)
- Driver NVIDIA com CUDA 12.8+ (RTX 50xx / Blackwell). Sem GPU, o Whisper cai para CPU automaticamente.
- Não precisa de `ffmpeg`: o áudio dos vídeos é decodificado pelo PyAV.

## Rodando

```bash
cp web/.env.example web/.env      # e preencha OPENAI_API_KEY
(cd ingest && uv sync)             # baixa PyTorch cu128, Docling, faster-whisper (~5 GB)
(cd web && npm install)
./dev.sh                           # ingestão :8001 + web :3000 + worker
```

Abra http://localhost:3000. No primeiro uso, o Docling e o Whisper baixam os modelos (alguns GB).

Testes de unidade do motor: `cd web && npm test`.

### Trabalhando em vários worktrees (sessões paralelas)

Em um `git worktree` novo, rode uma vez:

```bash
scripts/setup-worktree.sh          # copia web/.env, instala dependências e reserva portas livres
./dev.sh                           # sobe nas portas gravadas em .worktree.env (ex.: web :3001, ingestão :8002)
```

Cada worktree usa um banco próprio em `data/`. Com `--shared-data`, ele usa o banco do worktree principal;
nesse caso, não rode os dois workers ao mesmo tempo.

## Questionário (JSON Schema)

- Cada propriedade é uma pergunta. `description` é o texto da pergunta; `type`/`enum`/`items`/`properties` definem o formato da resposta.
- Condicionais usam `if/then/else` padrão, na raiz ou dentro de `allOf`, e podem ser aninhadas:

```json
{
  "type": "object",
  "properties": {
    "tipo_documento": { "type": "string", "enum": ["contrato", "nota_fiscal", "outro"], "description": "Que tipo de documento é este?" }
  },
  "allOf": [{
    "if":   { "properties": { "tipo_documento": { "const": "contrato" } }, "required": ["tipo_documento"] },
    "then": { "properties": { "tem_multa": { "type": "boolean", "description": "Prevê multa por rescisão?" } } }
  }]
}
```

- Coloque `required` no `if`: sem ele, uma resposta ausente satisfaz a condição (regra do JSON Schema).
- Extensões: `"x-critical": true` (sempre faz a checagem por segunda execução) e `"x-instructions": "..."`.
- O `description` da raiz é enviado como contexto em todas as perguntas.
- O mesmo schema gera o formulário de pré-visualização e de revisão (react-jsonschema-form).

## Versionamento e reprocessamento

- Cada alteração salva uma **nova versão imutável**. Qualquer versão (inclusive anterior) pode ser ativada ou usada para reprocessar.
- Cada resposta guarda o **hash da definição da pergunta** (texto, tipo, opções, instruções e contexto; não inclui título nem condição).
- **Incremental**: reaproveita respostas de mesmo hash sobre o mesmo conteúdo (revisões humanas têm prioridade) e só pergunta o que é novo/alterado. Condições são sempre reavaliadas, então perguntas que passaram a se aplicar são feitas e as que deixaram de se aplicar ficam como "não se aplica".
- **Completo**: refaz todas as perguntas (útil ao trocar de modelo).
- A transcrição/conversão fica em cache pelo hash do arquivo: reprocessar nunca transcreve de novo.

## Confiança

Calculada a partir de sinais verificáveis:

1. A evidência citada existe na fonte? (exata / aproximada / não encontrada)
2. O valor aparece na evidência? (textos curtos e números, com formatos pt-BR e en)
3. O valor respeita o schema (min/max/format/pattern)?
4. Uma segunda execução concorda? Feita só para perguntas `x-critical` ou com algum sinal ruim.

Resultado: alta / média / baixa, sempre com os motivos.

## Limitações conhecidas (MVP)

- Conteúdo acima de `MAX_CONTENT_CHARS` é truncado (com aviso). Ainda não divide em partes.
- Sites: só a página informada, sem executar JavaScript e sem navegar por links.
- Upload carrega o arquivo inteiro na memória do Next.js.
- Sem autenticação: um único usuário.
- `docker-compose.yml` e Dockerfiles ainda não foram testados.
