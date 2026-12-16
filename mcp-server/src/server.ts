import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod/v4";
import { appendFileSync } from "node:fs";
import { orchestrate } from "../../agents/orchestrator/agent.js";

const server = new McpServer({
    name: "property-search",
    version: "2.0.0"
});

const log = (event: string) =>
    appendFileSync(
        "/tmp/property-mcp.log",
        `${event} PID=${process.pid}\n`
    );

const success = (data: unknown) => ({
    content: [{
        type: "text" as const,
        text: JSON.stringify(data, null, 2)
    }]
});

const failure = (err: unknown) => ({
    isError: true as const,
    content: [{
        type: "text" as const,
        text: "Unable to process the real estate request."
    }]
});

server.registerTool("orchestrate", {
    description: "Process real estate and MLS requests, including property searches, market analytics, recommendations, terminology, schema questions, mixed intents, and conversational follow-ups.",
    inputSchema: z.object({
        query: z.string().trim().min(1),
        sessionId: z.string().trim().min(1)
    })
}, async ({ query, sessionId }) => {
    try {
        log(`ORCHESTRATE sessionId=${sessionId} query=${JSON.stringify(query)}`);
        return success(await orchestrate(query, sessionId));
    } catch (err) {
        log("ORCHESTRATE_ERROR");
        return failure(err);
    }
});

async function main() {
    log("START");
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("property-search MCP server running on stdio");
}

main().catch(() => {
    console.error("Fatal MCP server error");
    process.exit(1);
});