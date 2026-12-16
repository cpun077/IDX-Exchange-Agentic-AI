import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const suites = [
  { name: "Email templates and agent", component: "Email", file: "test_email.js", summary: "Email tests" },
  { name: "Email approval with mocked SMTP", component: "Email safety", file: "test_email_approval.js", summary: "Email approval tests" },
  { name: "Session, market, semantic search, and RAG units", component: "Core units", file: "test_data_units.js", summary: "Core unit tests" },
  { name: "Property database queries", component: "Property search / database", file: "test_queries.js", summary: "Database query tests" },
  { name: "Direct multi-agent orchestration", component: "Orchestration / live API", file: "test_orchestrator.js", summary: "Orchestrator tests" },
  { name: "Single-tool MCP integration", component: "MCP / live API", file: "test_mcp.js", summary: "MCP tests" }
];

let totalPassed = 0;
let totalFailed = 0;
const outcomes: { name: string; component: string; passed: number; failed: number }[] = [];

for (const suite of suites) {
  console.log(`\n=== ${suite.name} ===`);
  const result = spawnSync(process.execPath, ["--env-file=.env", resolve("dist/tests", suite.file)], {
    cwd: process.cwd(), encoding: "utf8", maxBuffer: 20 * 1024 * 1024
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  process.stdout.write(output);
  const match = output.match(new RegExp(`${suite.summary}: (\\d+) passed, (\\d+) failed\\.`));
  const passed = match ? Number(match[1]) : 0;
  const failed = match ? Number(match[2]) : 1;
  if (result.error || result.status !== 0) {
    if (failed === 0) outcomes.push({ name: suite.name, component: suite.component, passed, failed: 1 });
    else outcomes.push({ name: suite.name, component: suite.component, passed, failed });
  } else {
    outcomes.push({ name: suite.name, component: suite.component, passed, failed });
  }
  totalPassed += outcomes.at(-1)!.passed;
  totalFailed += outcomes.at(-1)!.failed;
}

console.log("\n=== Regression summary by component ===");
for (const outcome of outcomes) {
  console.log(`${outcome.component}: ${outcome.passed} passed, ${outcome.failed} failed (${outcome.name})`);
}
console.log(`Overall: ${totalPassed} passed, ${totalFailed} failed.`);
if (totalFailed) process.exitCode = 1;
