# IDXExchange Agentic AI Eng. Intern — Capstone Project

An agentic real-estate assistant built for the Fall 2026 Agentic AI Engineering Internship capstone. It searches MLS listings, reports market trends, recommends comparable properties, answers document-grounded questions, and prepares email drafts for approval.

## How it works

WhatsApp messages enter OpenClaw, which calls the project’s single stdio MCP tool, `orchestrate`. The orchestrator routes each request to one or more expert agents: property search, market analytics, recommendations, document retrieval (RAG), or email. The agents use MySQL listing and sold-sale data, plus separate listing and document embedding indexes.

```mermaid
flowchart LR
  U[WhatsApp / OpenClaw] --> M[orchestrate MCP tool]
  M --> O[Intent routing]
  O --> S[Search]
  O --> A[Market]
  O --> R[Recommendations]
  O --> K[Document RAG]
  O --> E[Email]
  S --> DB[(MySQL MLS data)]
  A --> DB
  R --> DB
  S --> V[(Listing embeddings)]
  R --> V
  K --> D[(Document embeddings)]
  E --> DB
  E --> SMTP[Gmail after exact approval]
```

## Setup

Requires Node.js 20.6+, Python with pip for PDF extraction, MySQL source tables named `rets_property` and `california_sold`, and an OpenAI API key. Email delivery additionally requires Gmail credentials. The repository does not provide the MLS data/schema, source PDFs, or OpenClaw/WhatsApp configuration.

Install and build:

```bash
npm install
npm run build
```

Create a root `.env` file (never commit credentials):

```dotenv
OPENAI_API_KEY=...
MYSQL_HOST=127.0.0.1
MYSQL_USER=...
MYSQL_PASSWORD=...
MYSQL_DATABASE=...
EMAIL_USER=...
EMAIL_PASSWORD=...
# Optional; defaults to gpt-4.1-mini
CLASSIFIER_MODEL=gpt-4.1-mini
```

Put the reference PDFs in `rag/docs/` (PDFs are Git-ignored), then extract and index them:

```bash
python3 -m venv rag/.venv
rag/.venv/bin/python -m pip install -r rag/requirements.txt
rag/.venv/bin/python rag/scripts/extract.py
```

Build first, then generate listing and document embeddings with the existing indexers:

```bash
node --env-file=.env --input-type=module <<'NODE'
import { pool } from "./dist/skills/property-search/scripts/query_db.js";
import { embedAllListings } from "./dist/skills/property-search/scripts/embeddings.js";
import { indexDocumentEmbeddings } from "./dist/skills/property-search/scripts/rag.js";
try {
  await embedAllListings(pool);
  await indexDocumentEmbeddings(pool, "rag/cache/chunks.json");
} finally {
  await pool.end();
}
NODE
```

Configure OpenClaw’s MCP client to run `node --env-file=/path/to/.env /path/to/repo/dist/mcp-server/src/server.js` over stdio, with the repository as its working directory. Make `skills/property-search/SKILL.md` available to OpenClaw. For a local launch, use `npm run start:mcp`.

## Example requests

- “Find condos in Irvine under $900k.”
- “Lower my budget to $800k.”
- “Show Berkeley price trends over the last 12 months.”
- “Find three properties similar to 181 Streamwood.”
- “What does DOM mean in real estate?”
- “Find homes in Pasadena under $1M and tell me whether prices are rising.”
- “Draft a weekly market report for Irvine to recipient@example.com.”

Email requests create a draft, not a scheduled report. Review the full preview, then send only by replying with its exact `APPROVE <draft-uuid>` command. Natural-language consent does not authorize sending.

## Tests

```bash
npm test
```

The suite includes deterministic email/approval tests (SMTP mocked), session and retrieval unit tests, plus MySQL and OpenAI integration tests. The latest local run: build passed; deterministic tests passed 21/21; overall 23 passed and 30 failed because MySQL and OpenAI integration connections were unavailable. `npm test` exits nonzero when any test fails.
