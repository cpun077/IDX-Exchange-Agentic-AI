// orchestrator agent: intent classifier (router) -> directed to expert agent (dispatcher)
import { type UserSession, getSession } from "../../skills/property-search/scripts/user_session.js";
import { routes } from "./routes.js";
import type { Intent, AgentRequest } from "./types.js";
import { RouterSchema } from "./types.js";
import { PROMPT } from "./prompt.js";

import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";

import { appendFileSync } from "node:fs";
import { sendApprovedEmail } from "../../skills/property-search/scripts/email.js";
import type { EmailTransport } from "../../skills/property-search/scripts/email.js";

const client = new OpenAI();

export async function route(query: string, session: UserSession): Promise<Intent[]> {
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
                RouterSchema,
                "intent"
            )
        }
    });

    if (!response.output_parsed) {
        throw new Error("Intent classification failed");
    }

    return response.output_parsed.intents;
}

async function dispatch(intents: Intent[], request: AgentRequest) {
    return Promise.all(
        [...new Set(intents)].map(async intent => {
            try {
                return {
                    intent,
                    result: await routes[intent](request)
                };
            } catch {
                return {
                    intent,
                    result: {
                        status: "error",
                        message: `Unable to complete the ${intent} request.`
                    }
                };
            }
        })
    );
}

export function isApprovalCommandAttempt(query: string): boolean {
    return /^\s*APPROVE\b/.test(query);
}

export async function orchestrate(
    query: string,
    sessionId: string,
    mailer?: EmailTransport
) {
    // Approval attempts bypass classification and are never written to query logs.
    if (isApprovalCommandAttempt(query)) {
        return [{
            intent: "email",
            result: await sendApprovedEmail(sessionId, query, mailer)
        }];
    }

    const session = getSession(sessionId);
    // logging
    appendFileSync("/tmp/property-mcp.log",
        JSON.stringify({
            event: "SESSION",
            pid: process.pid,
            resultCount: session.lastResults.length,
            conversationStep: session.conversationStep
        }) + "\n"
    );

    const intents = await route(query, session);

    if (!intents.length) {
        return {
            response: "I'm not sure how to help with that."
        };
    }

    return await dispatch(intents, { query, sessionId });
}
