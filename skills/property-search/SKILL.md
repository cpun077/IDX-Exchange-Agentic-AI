---
name: property-search
description: MLS listing search, semantic matching, recommendations, comparable sales, session memory, and market analytics.
---

# Property Search

Use property-search MCP tools exclusively for MLS data. Never substitute web search or access MySQL directly.

## Tool Selection

| Intent | MCP tool |
|---|---|
| Explicit listing filters | `search_active_listings` |
| Broad, descriptive search | `semantic_property_search` |
| More like listing X | `recommend_similar_listings` |
| Retrieve saved filters/results | `get_session` |
| Change search filters | `update_session` |
| Reset search | `clear_session` |
| Recently sold properties | `get_sold_comps` |
| City market overview | `get_city_market_summary` |
| Monthly market trends | `get_price_trend` |
| Evaluate asking price | `validate_with_comps` |

## Search Workflow

- **Structured:** `get_session` → `update_session` when filters change → `search_active_listings`.
- **Semantic:** For broad descriptions, call `semantic_property_search` once with the original query, contextual city, and requested limit (default 5). Preserve ranking.
- **Similarity:** For "more like X", call `recommend_similar_listings({reference})` once using the user's original address or MLS ID.
- **Mixed:** Enforce hard constraints through structured search; semantic similarity alone cannot guarantee them.
- Address normalization and listing ID resolution are handled internally by the MCP tool.
- Never use JavaScript, web search, or additional tools to resolve listing IDs.
- If the tool reports ambiguity, ask the user to clarify.
- For no matches, suggest relaxing constraints.

## Recommendations

- `recommend_similar_listings` resolves the reference listing and ranks active same-city properties using structured (60%) and embedding (40%) similarity.
- Use the user's original listing reference or a known MLS ID; never invent IDs.
- If the reference is missing or ambiguous, ask for clarification.
- Do not call semantic search or individual similarity tools for "more like X".
- `validate_with_comps({city, sqft, price})` compares asking price against recent sold properties in the same city within ±20% living area.
- Use valuation only when requested; estimates are not appraisals.
- Report insufficient data when no valid comps exist.

## Sessions

- Use the conversation ID as `sessionId`.
- Preserve unspecified structured filters.
- Pass original user text to `update_session`.
- Structured searches update `lastResults`; semantic and market searches do not.
- Use `lastResults` for references to earlier structured listings.
- Do not modify sessions for market or valuation questions.

## Filters

`city`, `maxPrice`, `beds`, `baths`, `sqft`, `type`, `pool`, `hasView`

- Beds, baths, sqft: minimums; price: maximum.
- Types: `Condominium`, `Townhouse`, `SingleFamilyResidence`, `UnimprovedLand`.
- Pool/view: `"1"` when required.

## Responses

- Keep responses concise and preserve tool ranking.
- Show address, price, beds, baths, sqft, and relevant features when available.
- Explain key similarities and differences for recommendations.
- Distinguish semantic relevance from verified MLS features.
- Never invent listings, scores, or market statistics.
- No tool names, source footers, or unnecessary disclaimers.
- Never expose SQL, credentials, or internal tool calls.
