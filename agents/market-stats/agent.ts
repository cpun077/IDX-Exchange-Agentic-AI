import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { MarketOperationSchema } from "./types.js";
import { PROMPT } from "./prompt.js";
import type { AgentRequest } from "../orchestrator/types.js";

import { getSession } from "../../skills/property-search/scripts/user_session.js";
import { pool, getSoldComps } from "../../skills/property-search/scripts/query_db.js";
import {
    getCityMarketSummary,
    getPriceTrend
} from "../../skills/property-search/scripts/market_stats.js";

const client = new OpenAI();

export async function selectOperation({ query, sessionId }: AgentRequest) {
    const session = getSession(sessionId);

    const response = await client.responses.parse({
        model: process.env.CLASSIFIER_MODEL ?? "gpt-4.1-mini",
        instructions: PROMPT,
        input: JSON.stringify({
            query,
            session: {
                city: session.filters.city
            }
        }),
        text: {
            format: zodTextFormat(
                MarketOperationSchema,
                "market_operation"
            )
        }
    });

    if (!response.output_parsed) {
        throw new Error("Market operation selection failed");
    }

    return response.output_parsed;
}

export async function marketStatsAgent(request: AgentRequest) {
    const task = await selectOperation(request);

    if (task.operation === "clarify" || !task.city) {
        return {
            status: "clarification",
            message: task.clarification ?? "Which city?"
        };
    }

    const { city, months, operation } = task;

    switch (operation) {
        case "market_summary":
            return {
                status: "success",
                operation,
                city,
                data: await getCityMarketSummary(pool, city)
            };
        case "price_trend":
            return {
                status: "success",
                operation,
                city,
                data: await getPriceTrend(
                    pool, city, months ?? 24
                )
            };
        case "sold_comps":
            return {
                status: "success",
                operation,
                city,
                data: await getSoldComps(
                    city, months ?? 12
                )
            };
    }
}