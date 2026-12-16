import { performance } from "node:perf_hooks";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

type ToolResult = { intent: string; result: Record<string, any> }[];

const transport = new StdioClientTransport({
  command: "node",
  args: ["--env-file=.env", "dist/mcp-server/src/server.js"],
});
const client = new Client({ name: "mcp-regression-test", version: "1.0.0" });
let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function payload(response: any): any {
  assert(!response.isError, `MCP returned an error: ${response.content?.[0]?.text ?? "unknown"}`);
  const text = response.content?.find((part: any) => part.type === "text")?.text;
  assert(text, "MCP response did not contain JSON text");
  return JSON.parse(text);
}

async function call(query: string, sessionId: string): Promise<any> {
  return payload(await client.callTool({ name: "orchestrate", arguments: { query, sessionId } }));
}

function results(value: unknown, expected: string[]): ToolResult {
  assert(Array.isArray(value), `expected agent result array, received ${JSON.stringify(value)}`);
  const output = value as ToolResult;
  assert(expected.every(intent => output.some(item => item.intent === intent)), `missing expected intent result: ${expected.join(", ")}`);
  for (const item of output) assert(item.result?.status, `missing result status for ${item.intent}`);
  return output;
}

async function test(name: string, query: string, sessionId: string, check: (value: any) => void) {
  const started = performance.now();
  try {
    const value = await call(query, sessionId);
    check(value);
    passed++;
    console.log(`[PASS] ${name} | ${Math.round(performance.now() - started)}ms`);
  } catch (error) {
    failed++;
    console.error(`[FAIL] ${name} | ${Math.round(performance.now() - started)}ms | ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function main() {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert(tools.length === 1 && tools[0].name === "orchestrate", `expected only orchestrate tool; found ${tools.map(tool => tool.name).join(", ")}`);
  console.log("[PASS] tool discovery | only orchestrate is exposed");
  passed++;

  const fresh = (label: string) => `mcp-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  await test("property search", "Find condos in Irvine under $900k", fresh("search"), value => {
    const [item] = results(value, ["search"]);
    assert(item.result.status === "success", `search did not succeed: ${JSON.stringify(item.result)}`);
    assert(Array.isArray(item.result.listings), "search result has no listings array");
    assert(item.result.filters?.city === "Irvine" && item.result.filters?.type === "Condominium", "search response omitted expected filters");
  });

  await test("market analytics", "Show Berkeley price trends over the last 12 months", fresh("market"), value => {
    const item = results(value, ["market"]).find(entry => entry.intent === "market")!;
    assert(item.result.status === "success" && item.result.city === "Berkeley", `unexpected market result: ${JSON.stringify(item.result)}`);
    assert(item.result.data !== undefined, "market result has no data");
  });

  await test("knowledge retrieval", "What does DOM mean?", fresh("knowledge"), value => {
    const item = results(value, ["knowledge"]).find(entry => entry.intent === "knowledge")!;
    assert(item.result.status === "success" && Array.isArray(item.result.data) && item.result.data.length > 0, "knowledge result has no retrieved text");
    assert(item.result.data.some((chunk: { text: string }) => /days on market/i.test(chunk.text)), "retrieved evidence does not define DOM as Days on Market");
    for (const chunk of item.result.data) {
      assert(typeof chunk.text === "string" && chunk.text.length > 0, "knowledge chunk has no text");
      assert(Object.keys(chunk).every(key => key === "text"), `knowledge response leaked metadata keys: ${Object.keys(chunk)}`);
    }
  });

  await test("mixed intents", "Find homes in Pasadena under $1M and tell me whether prices are rising", fresh("mixed"), value => {
    const output = results(value, ["search", "market"]);
    assert(output.length === 2, `expected two results, received ${output.length}`);
    assert(output.every(item => item.result.status === "success" || item.result.status === "clarification"), "mixed request returned an unexpected status");
  });

  const sessionId = fresh("turns");
  await test("turn 1: initial search", "Find condos in Irvine under $900k", sessionId, value => {
    const item = results(value, ["search"])[0].result;
    assert(item.status === "success" && item.filters?.city === "Irvine" && item.filters?.maxPrice === 900000, `initial session filters wrong: ${JSON.stringify(item)}`);
  });
  await test("turn 2: refine budget", "Lower my budget to $800k", sessionId, value => {
    const item = results(value, ["search"])[0].result;
    assert(item.status === "success" && item.filters?.city === "Irvine" && item.filters?.type === "Condominium" && item.filters?.maxPrice === 800000, `refinement did not preserve filters: ${JSON.stringify(item.filters)}`);
  });
  await test("turn 3: positional recommendation", "Find 3 properties similar to the first listing", sessionId, value => {
    const item = results(value, ["recommend"]).find(entry => entry.intent === "recommend")!.result;
    assert(item.status === "success" && item.reference && Array.isArray(item.listings), `first listing reference did not resolve: ${JSON.stringify(item)}`);
  });
  await test("turn 4: contextual market", "How is the market here?", sessionId, value => {
    const item = results(value, ["market"]).find(entry => entry.intent === "market")!.result;
    assert(item.status === "success" && item.city === "Irvine", `market city was not inferred: ${JSON.stringify(item)}`);
  });
  await test("turn 5: clear session", "Clear my search", sessionId, value => {
      const item = results(value, ["search"])[0].result;
      assert(
          item.status === "success",
          `clear operation failed: ${JSON.stringify(item)}`
      );
  });
  await test("turn 6: verify cleared session", "Show me properties", sessionId, value => {
      const item = results(value, ["search"])[0].result;
      assert(
          item.status === "clarification",
          `cleared session should require new filters: ${JSON.stringify(item)}`
      );
      assert(
          !item.listings?.length,
          "cleared session unexpectedly returned listings"
      );
  });

  await test("empty-filter safeguard", "Show me properties", fresh("empty"), value => {
    const item = results(value, ["search"])[0].result;
    assert(item.status === "clarification", `empty-filter request should clarify, got ${JSON.stringify(item)}`);
    assert(!Array.isArray(item.listings) || item.listings.length === 0, "empty-filter request unexpectedly returned broad listings");
  });

  const semanticSession = fresh("semantic-positional");
  let semanticFirstId = "";
  await test("semantic search saves results for follow-up", "Find an Irvine home with a sunlit open-plan kitchen, vaulted ceilings, and a garden", semanticSession, value => {
    const item = results(value, ["search"]).find(entry => entry.intent === "search")!.result;
    assert(item.status === "success" && item.operation === "semantic_search", `expected semantic search: ${JSON.stringify(item)}`);
    assert(Array.isArray(item.listings) && item.listings.length > 0, "semantic search returned no listings");
    semanticFirstId = String(item.listings[0].L_ListingID ?? "");
    assert(semanticFirstId, `top semantic result lacks listing ID: ${JSON.stringify(item.listings[0])}`);
  });
  await test("semantic result resolves positional recommendation", "Find 3 properties similar to the first listing", semanticSession, value => {
    const item = results(value, ["recommend"]).find(entry => entry.intent === "recommend")!.result;
    assert(item.status === "success" && String(item.reference) === semanticFirstId, `recommendation did not use first semantic result ${semanticFirstId}: ${JSON.stringify(item)}`);
    assert(Array.isArray(item.listings) && item.listings.length > 0, "positional recommendation returned no comparable listings");
  });

  const started = performance.now();
  try {
    const response = await client.callTool({ name: "orchestrate", arguments: { query: "   ", sessionId: fresh("invalid") } });
    assert(response.isError, "blank query should fail MCP schema validation");
    passed++;
    console.log(`[PASS] invalid arguments | ${Math.round(performance.now() - started)}ms | blank query rejected`);
  } catch (error) {
    failed++;
    console.error(`[FAIL] invalid arguments | ${Math.round(performance.now() - started)}ms | ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  }

  console.log(`\nMCP tests: ${passed} passed, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

main().catch(error => {
  failed++;
  console.error("MCP test setup failed:", error);
  process.exitCode = 1;
}).finally(async () => {
  await client.close().catch(() => undefined);
  await transport.close().catch(() => undefined);
});
