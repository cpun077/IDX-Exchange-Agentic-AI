import { performance } from "node:perf_hooks";
import { orchestrate } from "../agents/orchestrator/agent.js";
import { getSession } from "../skills/property-search/scripts/user_session.js";
import { pool } from "../skills/property-search/scripts/query_db.js";
import type { Intent } from "../agents/orchestrator/types.js";

type Dispatch = { intent: Intent; result: any };
type Case = { query: string; expected: Intent[] | "unsupported" };

const cases: Case[] = [
  { query: "Find condos in Irvine under $900k", expected: ["search"] },
  { query: "Show Berkeley price trends over the last 12 months", expected: ["market"] },
  { query: "Find 3 properties similar to 181 Streamwood", expected: ["recommend"] },
  { query: "What does DOM mean?", expected: ["knowledge"] },
  { query: "Find homes in Pasadena under $1M and tell me whether prices are rising", expected: ["search", "market"] },
  { query: "Find condos in Irvine under $900k and explain what HOA means", expected: ["search", "knowledge"] },
  { query: "Explain DOM and tell me the average DOM in Irvine", expected: ["knowledge", "market"] },
  { query: "What is the weather today?", expected: "unsupported" },
];

let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function intentsOf(output: unknown): Intent[] | "unsupported" {
  if (!Array.isArray(output)) return "unsupported";
  return (output as Dispatch[]).map(item => item.intent);
}

function assertExecution(output: unknown, expected: Intent[] | "unsupported") {
  if (expected === "unsupported") {
    assert(intentsOf(output) === "unsupported", "expected unsupported response");
    return;
  }
  assert(Array.isArray(output), "expected dispatched agent results");
  const actual = intentsOf(output) as Intent[];
  assert(expected.every(intent => actual.includes(intent)), `missing execution result for ${expected.filter(i => !actual.includes(i)).join(", ")}`);
  for (const item of output as Dispatch[]) {
    assert(item.result !== undefined, `${item.intent} returned no result`);
    assert(["success", "clarification"].includes(item.result.status), `${item.intent} returned unexpected status: ${item.result.status}`);
  }
}

async function run(label: string, query: string, sessionId: string, check: (output: unknown) => void) {
  const started = performance.now();
  try {
    const output = await orchestrate(query, sessionId);
    check(output);
    passed++;
    console.log(`[PASS] ${label} | ${Math.round(performance.now() - started)}ms | ${JSON.stringify({ query, actualIntents: intentsOf(output), output })}`);
    return output;
  } catch (error) {
    failed++;
    console.error(`[FAIL] ${label} | ${Math.round(performance.now() - started)}ms | query=${JSON.stringify(query)} | ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    return undefined;
  }
}

async function main() {
  for (const [index, test] of cases.entries()) {
    const sessionId = `orchestrator-case-${index}-${Date.now()}`;
    await run(`single/mixed ${index + 1}`, test.query, sessionId, output => {
      const actual = intentsOf(output);
      if (test.expected === "unsupported") {
        assert(actual === "unsupported", `expected unsupported, received ${JSON.stringify(actual)}`);
      } else {
        assert(Array.isArray(actual), `expected intents ${test.expected}, received unsupported`);
        assert(test.expected.length === actual.length && test.expected.every(intent => actual.includes(intent)), `expected intents ${test.expected}, received ${actual}`);
        assertExecution(output, test.expected);
      }
    });
  }

  const sessionId = `orchestrator-multiturn-${Date.now()}`;
  await run("turn 1: initial search", "Find condos in Irvine under $900k", sessionId, output => {
    assertExecution(output, ["search"]);
    const session = getSession(sessionId);
    assert(session.filters.city === "Irvine" && session.filters.maxPrice === 900000, `initial filters not stored: ${JSON.stringify(session.filters)}`);
  });

  await run("turn 2: preserve filters and lower budget", "Lower my budget to $800k", sessionId, output => {
    assertExecution(output, ["search"]);
    const filters = getSession(sessionId).filters;
    assert(filters.city === "Irvine" && filters.type === "Condominium" && filters.maxPrice === 800000, `filters not preserved/updated: ${JSON.stringify(filters)}`);
  });

  await run("turn 3: recommend from first result", "Find 3 properties similar to the first listing", sessionId, output => {
    assertExecution(output, ["recommend"]);
    assert(getSession(sessionId).lastResults.length > 0, "no prior search results available for positional reference");
    const result = (output as Dispatch[]).find(item => item.intent === "recommend")?.result;
    assert(result?.status === "success" && result.reference, `recommendation did not resolve first listing: ${JSON.stringify(result)}`);
  });

  await run("turn 4: validate second listing", "Is the second listing overpriced?", sessionId, output => {
    assertExecution(output, ["recommend"]);
    const result = (output as Dispatch[]).find(item => item.intent === "recommend")?.result;
    assert(result?.status === "success" && result.reference, `second listing was not resolved: ${JSON.stringify(result)}`);
  });

  await run("turn 5: infer contextual city", "How is the market here?", sessionId, output => {
    assertExecution(output, ["market"]);
    const result = (output as Dispatch[]).find(item => item.intent === "market")?.result;
    assert(result?.status === "success" && result.city === "Irvine", `market city was not inferred as Irvine: ${JSON.stringify(result)}`);
  });

  await run("turn 6: knowledge follow-up", "What does DOM mean?", sessionId, output => assertExecution(output, ["knowledge"]));

  await run("turn 7: clear search", "Clear my search", sessionId, output => {
    assertExecution(output, ["search"]);
    const session = getSession(sessionId);
    assert(Object.keys(session.filters).length === 0 && session.lastResults.length === 0, `session was not cleared: ${JSON.stringify(session)}`);
  });

  console.log(`\nOrchestrator tests: ${passed} passed, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

main().catch(error => {
  failed++;
  console.error("Orchestrator test harness failed:", error);
  process.exitCode = 1;
}).finally(async () => {
  await pool.end();
});
