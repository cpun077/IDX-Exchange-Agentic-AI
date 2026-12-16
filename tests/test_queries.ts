import assert from "node:assert/strict";
import { getSoldComps, pool, searchActiveListings } from "../skills/property-search/scripts/query_db.js";

let passed = 0;
let failed = 0;

async function test(name: string, run: () => Promise<void>) {
  try {
    await run();
    passed++;
    console.log(`[PASS] ${name}`);
  } catch (error) {
    failed++;
    console.error(`[FAIL] ${name}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  }
}

await test("active listing query applies Irvine, price, bed, and result bounds", async () => {
  const rows = await searchActiveListings({ city: "Irvine", maxPrice: 1_500_000, beds: 3 }, 1, 3);
  assert(rows.length <= 3, `returned ${rows.length} rows despite limit 3`);
  assert(rows.length > 0, "database contains no matching listings");
  assert(rows.every(row => row.L_City === "Irvine" && Number(row.price) <= 1_500_000 && Number(row.beds) >= 3), "a row violates the requested filters");
});

await test("sold comparable query is scoped to Irvine and capped", async () => {
  const rows = await getSoldComps("Irvine", 12, 10);
  assert(rows.length <= 10, `returned ${rows.length} rows despite limit 10`);
  assert(rows.length > 0, "database contains no recent Irvine sold comparables");
  assert(rows.every(row => row.City === "Irvine" && Number(row.ClosePrice) > 0), "a comparable is outside the requested city or lacks a close price");
});

console.log(`\nDatabase query tests: ${passed} passed, ${failed} failed.`);
await pool.end();
if (failed) process.exitCode = 1;
