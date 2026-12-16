# Schema Annotation

Field usage follows the workflow in [`workflow_diagram.png`](workflow_diagram.png):

- **`rets_property`** — active listing fields for search, recommendations, and listing emails.
- **`california_sold`** — closed-sale fields for market analysis, comparable sales, and email reports.
- **`listing_embeddings`** — vector representations used for semantic property search and similar-listing ranking.
- **`document_embeddings`** — extracted PDF chunks and metadata used for grounded terminology and MLS-schema answers.
- **Email delivery** — uses the drafted recipient, subject, and body only after exact approval; no MLS schema fields are used by SMTP itself.

RAG field definitions describe the source documents; they do not guarantee that a field exists in the local MySQL schema.
