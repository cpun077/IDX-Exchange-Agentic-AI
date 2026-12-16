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