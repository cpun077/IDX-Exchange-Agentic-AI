import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { route } from "../agents/orchestrator/agent.js";
import type { UserSession } from "../skills/property-search/scripts/user_session.js";

async function testRouter(query: string) {
  const session: UserSession = { filters: {}, lastResults: [], conversationStep: 0 };
  console.log(await route(query, session));
}

const terminal = createInterface({ input, output });
try {
  const query = (await terminal.question("Enter a router query: ")).trim();
  if (!query) throw new Error("Query cannot be empty");
  await testRouter(query);
} catch (error) {
  console.error("Router test failed:", error);
  process.exitCode = 1;
} finally {
  terminal.close();
}

/*
Query	Expected intents
Find condos in Irvine under $900k	"[""search""]"
Are prices rising in Berkeley?	"[""market""]"
Find homes similar to the first listing	"[""recommend""]"
What does DOM mean?	"[""knowledge""]"
Show recently sold homes in Irvine	"[""market""]"
Is this property overpriced?	"[""recommend""]"
Find homes in Irvine and explain HOA fees	"[""search"", ""knowledge""]"
What is DOM and what is the average DOM in Irvine?	"[""knowledge"", ""market""]"
Write me a sorting algorithm	[]
*/
