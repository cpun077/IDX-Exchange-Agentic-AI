---
name: property-search
description: Default skill for real-estate and MLS questions, including ambiguous terminology, abbreviations, concepts, metrics, field definitions, schema questions, listing search, recommendations, and market analytics; use rag_search for knowledge answers before responding.
---

# Property Search

Use this skill by default when a user appears to be asking about real estate, MLS, property data, or market concepts—even when the terminology is ambiguous. For ambiguous terms, assume the real-estate meaning in this project and call `rag_search` before answering. Do not use web search, JavaScript, or direct MySQL access to answer these requests.

## Choose a tool

| User intent | Tool |
|---|---|
| Explicit listing filters | `search_active_listings` |
| Broad descriptive listing search | `semantic_property_search` |
| Find listings similar to a known listing | `recommend_similar_listings` |
| Read or change saved filters/results | `get_session`, `update_session`, `clear_session` |
| Recent sold rows | `get_sold_comps` |
| City market overview | `get_city_market_summary` |
| Monthly price trends | `get_price_trend` |
| Compare an asking price with sold comps | `validate_with_comps` |
| Explain real-estate terms, MLS fields, metrics, or documented schema | `rag_search` |

Use `rag_search` before answering any real-estate terminology, abbreviation, conceptual, metric, MLS-field, or schema question—for example DOM, CDOM, list-to-close ratio, `L_SystemPrice`, or `StandardStatus`. Do not answer these from memory. Pass the conversation ID as `sessionId`; `topK` defaults to 4 and is capped at 20. For an exact table/column question, make one `rag_search` call; it returns every chunk in the matching documented section and ignores semantic `topK`, so do not repeat the call to paginate. For a question combining definitions with live records, call `rag_search` for definitions and the appropriate live-data tool for records; distinguish the two sources.

## Workflows

- **Structured search:** `get_session` → `update_session` when filters change → `search_active_listings`. Preserve unspecified filters and use the conversation ID as `sessionId`.
- **Semantic search:** Call `semantic_property_search` once with the user's original query, optional city, and requested limit; preserve its ranking. Semantic similarity does not guarantee hard constraints.
- **Similarity:** For “more like X”, call `recommend_similar_listings` once with the user's original address or listing ID. If the reference is missing or ambiguous, ask for clarification.
- **Market/valuation:** Call the corresponding market or valuation tool directly; do not modify the session.

For a knowledge question, call `rag_search` before answering and use only its retrieved evidence. Use source/page metadata internally to verify grounding, but do not append citations, source footers, or raw provenance to the response unless the user explicitly asks for sources. State when the evidence is insufficient; never invent a definition.

## Filters and data rules

Supported filters are `city`, `maxPrice`, `beds`, `baths`, `sqft`, `type`, `pool`, and `hasView`. Beds, baths, and sqft are minimums; `maxPrice` is a maximum. Supported types are `Condominium`, `Townhouse`, `SingleFamilyResidence`, and `UnimprovedLand`; pool/view requirements use `"1"`.

Address normalization and listing-ID resolution are handled by the MCP tools. Never invent listing IDs. If a tool reports ambiguity, ask the user to clarify; if a search has no matches, suggest relaxing constraints.

## Response rules

- Preserve tool ranking and report only returned listings, scores, and statistics.
- For listings, show address, price, beds, baths, sqft, and relevant features when available.
- For recommendations, explain the important similarities and differences.
- State when data is unavailable or insufficient.
- Do not expose SQL, credentials, internal calls, or unnecessary tool details.
