import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";

import { SearchOperationSchema } from "./types.js";
import { PROMPT } from "./prompt.js";

import type { AgentRequest } from "../orchestrator/types.js";
import {
    getSession,
    updateSession,
    saveResults,
    clearSession
} from "../../skills/property-search/scripts/user_session.js";

import { pool, searchActiveListings } from "../../skills/property-search/scripts/query_db.js";
import type { ListingRow } from "../../skills/property-search/scripts/query_db.js";
import { semanticSearch } from "../../skills/property-search/scripts/embeddings.js";

const client = new OpenAI();

export async function selectOperation({ query, sessionId }: AgentRequest) {
    const session = getSession(sessionId);

    const response = await client.responses.parse({
        model: process.env.CLASSIFIER_MODEL ?? "gpt-4.1-mini",
        instructions: PROMPT,
        input: JSON.stringify({
            query,
            session: {
                filters: session.filters,
                hasResults: session.lastResults.length > 0,
                conversationStep: session.conversationStep
            }
        }),
        text: {
            format: zodTextFormat(
                SearchOperationSchema,
                "search_operation"
            )
        }
    });

    if (!response.output_parsed) {
        throw new Error("Search operation selection failed");
    }

    return response.output_parsed;
}

export async function propertySearchAgent(request: AgentRequest) {
    const { sessionId } = request;
    const task = await selectOperation(request);

    switch (task.operation) {
        case "structured_search": {
            const session = updateSession(sessionId, {
                status: "complete",
                filters: task.filters,
                remove: task.remove
            });
            if (Object.keys(session.filters).length === 0) {
                return {
                    status: "clarification",
                    message: "Could you specify a city, budget, or property preference?"
                };
            }

            const listings = await searchActiveListings(
                session.filters,
                1,
                task.limit
            );
            saveResults(sessionId, listings);

            return {
                status: "success",
                operation: task.operation,
                filters: { ...session.filters },
                listings
            };
        }
        case "semantic_search": {
            const listings = await semanticSearch(
                pool,
                task.queryText,
                task.city ?? undefined,
                task.limit
            );
            saveResults(sessionId, listings as unknown as ListingRow[]);

            return {
                status: "success",
                operation: task.operation,
                listings
            };
        }
        case "paginate": {
            const session = getSession(sessionId);
            
            const listings = await searchActiveListings(
                session.filters,
                task.page,
                task.limit
            );
            saveResults(sessionId, listings);

            return {
                status: "success",
                operation: task.operation,
                page: task.page,
                listings
            };
        }
        case "clear_session": {
            clearSession(sessionId);

            return {
                status: "success",
                message: "Search session cleared."
            };
        }
        case "clarify": {
            return {
                status: "clarification",
                message: task.clarification ??
                    "Could you clarify your search?"
            };
        }
    }
}
