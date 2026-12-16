import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type { AgentRequest } from "../orchestrator/types.js";
import { RagOperationSchema, type RagResponse } from "./types.js";
import { PROMPT } from "./prompt.js";
import { pool } from "../../skills/property-search/scripts/query_db.js";
import { ragSearch } from "../../skills/property-search/scripts/rag.js";

const client = new OpenAI();

export async function selectOperation({ query }: AgentRequest) {
    const response = await client.responses.parse({
        model: process.env.CLASSIFIER_MODEL ?? "gpt-4.1-mini",
        instructions: PROMPT,
        input: JSON.stringify({ query }),
        text: {
            format: zodTextFormat(RagOperationSchema, "rag_operation")
        }
    });

    if (!response.output_parsed) {
        throw new Error("RAG retrieval selection failed");
    }

    return response.output_parsed;
}

export async function ragAgent(request: AgentRequest): Promise<RagResponse> {
    const { queryText, topK } = await selectOperation(request);
    const data = await ragSearch(pool, queryText, topK, request.sessionId);

    return {
        status: "success",
        operation: "knowledge_retrieval",
        topK,
        data: data.map(chunk => ({
            text: chunk.text
        }))
    };
}