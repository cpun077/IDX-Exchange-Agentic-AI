import assert from "node:assert/strict";
import { getSession, updateSession, saveResults, clearSession } from "../skills/property-search/scripts/user_session.js";
import { cosineSimilarity, semanticSearch } from "../skills/property-search/scripts/embeddings.js";
import { getCityMarketSummary, getPriceTrend } from "../skills/property-search/scripts/market_stats.js";
import { ragSearch, resetRagSession } from "../skills/property-search/scripts/rag.js";

let passed = 0;
let failed = 0;

async function test(name: string, run: () => void | Promise<void>) {
  try {
    await run();
    passed++;
    console.log(`[PASS] ${name}`);
  } catch (error) {
    failed++;
    console.error(`[FAIL] ${name}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  }
}

function fakeDb(handler: (sql: string, params: unknown[]) => unknown[]) {
  return { execute: async (sql: string, params: unknown[] = []) => [handler(sql, params)] } as never;
}

await test("session filters and listing references persist and clear", () => {
  const id = `unit-session-${process.pid}`;
  clearSession(id);
  updateSession(id, { filters: { city: "Irvine", maxPrice: 900000 }, remove: [] } as never);
  saveResults(id, [{ L_ListingID: "abc" } as never]);
  assert.equal(getSession(id).filters.city, "Irvine");
  assert.equal(getSession(id).lastResults[0].L_ListingID, "abc");
  clearSession(id);
  assert.deepEqual(getSession(id), { filters: {}, lastResults: [], conversationStep: 0 });
  clearSession(id);
});

await test("semantic search ranks cosine matches and omits stored vectors", async () => {
  const db = fakeDb(() => [
    { L_ListingID: "lower", L_City: "Irvine", embedding: "[0,1]" },
    { L_ListingID: "best", L_City: "Irvine", embedding: "[1,0]" }
  ]);
  const rows = await semanticSearch(db, "sunny kitchen", "Irvine", 2, [1, 0]);
  assert.deepEqual((rows as any[]).map(row => row.L_ListingID), ["best", "lower"]);
  assert.equal("embedding" in rows[0], false);
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
});

await test("market summary and trend return calculated, scoped values", async () => {
  const db = fakeDb((sql) => {
    if (sql.includes("sold_count")) return [{ sold_count: 12, avg_close_price: 500000, avg_price_per_sqft: 400, avg_dom: 20, list_to_close_pct: 98 }];
    if (sql.includes("median_close_price")) return [{ median_close_price: 480000 }];
    if (sql.includes("active_count")) return [{ active_count: 24 }];
    if (sql.includes("yoy_price_change_pct")) return [{ yoy_price_change_pct: 5 }];
    return [
      { month: "2026-01", sales: 2, avg_price: 400000, avg_dom: 20 },
      { month: "2026-02", sales: 3, avg_price: 440000, avg_dom: 18 }
    ];
  });
  const summary = await getCityMarketSummary(db, "Irvine");
  assert.equal(summary.city, "Irvine");
  assert.equal((summary as any).sold_count, 12);
  assert.equal(summary.inventory_to_sales_ratio, 24);
  const trend = await getPriceTrend(db, "Irvine", 2);
  assert(Math.abs(Number(trend[1].price_change_pct) - 10) < 1e-9);
});

await test("RAG exhaustive section lookup returns all matching fields regardless of topK", async () => {
  resetRagSession("rag-enumeration-unit");
  const fields = Array.from({ length: 7 }, (_, i) => ({
    chunk_id: `schema-${i}`, text: `Field${i}: description`, source: "schema.pdf", page: 1,
    section_name: "california_sold", field_name: `Field${i}`, embedding: "[1,0]"
  }));
  const other = { chunk_id: "other", text: "Other", source: "schema.pdf", page: 1, section_name: "rets_property", field_name: "Other", embedding: "[1,0]" };
  const db = fakeDb(() => [...fields, other]);
  const rows = await ragSearch(db, "What columns are in california_sold?", 1, "rag-enumeration-unit", [1, 0]);
  assert.equal(rows.length, 7);
  assert.deepEqual(rows.map(row => row.field_name), fields.map(row => row.field_name));
  assert(rows.every(row => row.section_name === "california_sold"));
  resetRagSession("rag-enumeration-unit");
});

await test("RAG clamps topK and enforces the cumulative per-session chunk budget", async () => {
  const id = "rag-budget-unit";
  resetRagSession(id);
  const rows = Array.from({ length: 55 }, (_, i) => ({
    chunk_id: `chunk-${String(i).padStart(2, "0")}`, text: `evidence ${i}`, source: "primer.pdf", page: i + 1,
    section_name: "Primer", field_name: null, embedding: "[1,0]"
  }));
  const db = fakeDb(() => rows);
  assert.equal((await ragSearch(db, "real estate evidence", 100, id, [1, 0])).length, 20);
  assert.equal((await ragSearch(db, "real estate evidence", 100, id, [1, 0])).length, 20);
  assert.equal((await ragSearch(db, "real estate evidence", 100, id, [1, 0])).length, 10);
  assert.equal((await ragSearch(db, "real estate evidence", 100, id, [1, 0])).length, 0);
  resetRagSession(id);
});

console.log(`\nCore unit tests: ${passed} passed, ${failed} failed.`);
if (failed) process.exitCode = 1;
