import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod/v4";
import { appendFileSync } from "node:fs";
import { searchActiveListings, getSoldComps, pool } from "../../skills/property-search/scripts/query_db.js";
import { getSession, updateSession, clearSession, saveResults } from "../../skills/property-search/scripts/user_session.js";
import { parsePropertyQuery } from "../../skills/property-search/scripts/text_parser.js";
import { getCityMarketSummary, getPriceTrend } from "../../skills/property-search/scripts/market_stats.js";
import { semanticSearch, validateWithComps, recommendSimilarListings } from "../../skills/property-search/scripts/embeddings.js";
import { ragSearch } from "../../skills/property-search/scripts/rag.js";

const server = new McpServer({ name: "property-search", version: "1.0.0" });
const log = (event: string) =>
  appendFileSync("/tmp/property-mcp.log", `${event} PID=${process.pid}\n`);
const success = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
});
const failure = (err: unknown) => ({
  isError: true as const,
  content: [{
    type: "text" as const,
    text: err instanceof Error ? err.message : "Unknown error",
  }],
});

server.registerTool("search_active_listings", {
  description: "Search active MLS listings using session filters and save results.",
  inputSchema: z.object({
    sessionId: z.string(),
    page: z.number().int().positive().default(1),
    limit: z.number().int().positive().max(50).default(10),
  }),
}, async ({ sessionId, page, limit }) => {
  try {
    const rows = await searchActiveListings(getSession(sessionId).filters, page, limit);
    saveResults(sessionId, rows);
    return success(rows);
  } catch (err) { return failure(err); }
});

server.registerTool("get_sold_comps", {
  description: "Get recently sold residential comps for a city, ordered by close date (max 50 rows).",
  inputSchema: z.object({
    city: z.string(),
    months: z.number().int().positive().max(60).default(12),
  }),
}, async ({ city, months }) => {
  try { return success(await getSoldComps(city, months)); }
  catch (err) { return failure(err); }
});

server.registerTool("get_session", {
  description: "Get or initialize a user session with filters and search results.",
  inputSchema: z.object({ sessionId: z.string() }),
}, async ({ sessionId }) => {
  try {
    log("GET_SESSION");
    return success(getSession(sessionId));
  } catch (err) { return failure(err); }
});

server.registerTool("update_session", {
  description: "Update session filters using a natural-language query.",
  inputSchema: z.object({ sessionId: z.string(), queryText: z.string() }),
}, async ({ sessionId, queryText }) => {
  try {
    log("UPDATE_SESSION");
    return success(updateSession(sessionId, parsePropertyQuery(queryText)));
  } catch (err) { return failure(err); }
});

server.registerTool("clear_session", {
  description: "Clear and delete a user session.",
  inputSchema: z.object({ sessionId: z.string() }),
}, async ({ sessionId }) => {
  try {
    clearSession(sessionId);
    return success({ message: `Session ${sessionId} cleared successfully.` });
  } catch (err) { return failure(err); }
});

server.registerTool("get_city_market_summary", {
  description: "Get a city's 12-month residential market summary.",
  inputSchema: z.object({ city: z.string() }),
}, async ({ city }) => {
  try { return success(await getCityMarketSummary(pool, city)); }
  catch (err) { return failure(err); }
});

server.registerTool("get_price_trend", {
  description: "Get monthly price trends and month-over-month changes for a city.",
  inputSchema: z.object({
    city: z.string(),
    months: z.number().int().positive().max(60).default(24),
  }),
}, async ({ city, months }) => {
  try { return success(await getPriceTrend(pool, city, months)); }
  catch (err) { return failure(err); }
});

server.registerTool("semantic_property_search", {
  description: "Semantic MLS search. Call once with original user query; do not rewrite or rerank results.",
  inputSchema: z.object({
    query: z.string().min(1),
    city: z.string().optional(),
    limit: z.number().int().positive().max(50).default(5),
  }),
}, async ({ query, city, limit }) => {
  try { return success(await semanticSearch(pool, query, city, limit)); }
  catch (err) { return failure(err); }
});

server.registerTool("validate_with_comps", {
  description: "Estimate property value using residential sold comps in the same city, within ±20% sqft, over the last 6 months.",
  inputSchema: z.object({
    city: z.string().min(1),
    sqft: z.number().positive(),
    price: z.number().positive(),
  }),
}, async ({ city, sqft, price }) => {
  try { return success(await validateWithComps(pool, city, sqft, price)); }
  catch (err) { return failure(err); }
});

server.registerTool("recommend_similar_listings", {
  description: "Find similar active MLS listings by listing ID or address. Resolves the reference and ranks matches internally.",
  inputSchema: z.object({
    reference: z.string().min(1),
    limit: z.number().int().positive().max(20).default(5),
  }),
}, async ({ reference, limit }) => {
  try { return success(await recommendSimilarListings(pool, reference, limit)); }
  catch (err) { return failure(err); }
});

server.registerTool("rag_search", {
  description: "Use for every real-estate or MLS terminology, abbreviation, conceptual, metric, field-definition, or schema question—including ambiguous terms. Retrieve evidence before answering; never answer these from memory. For an exact table/column enumeration request, this tool returns the complete matching documented section in one call and ignores semantic topK. topK is silently clamped to 1-20 and each session has a cumulative retrieval budget.",
  inputSchema: z.object({
    query: z.string().min(1),
    topK: z.number().int().positive().transform(value => Math.min(value, 20)).default(4),
    sessionId: z.string().optional().default("default"),
  }),
}, async ({ query, topK, sessionId }) => {
  try { return success(await ragSearch(pool, query, topK, sessionId)); }
  catch (err) { return failure(err); }
});


async function main() {
  log("START");
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("property-search MCP server running on stdio");
}

main().catch(err => {
  console.error("Fatal:", err);
  process.exit(1);
});
