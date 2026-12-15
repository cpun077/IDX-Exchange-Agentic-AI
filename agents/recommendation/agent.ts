import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { RecommendationOperationSchema } from "./types.js";
import { PROMPT } from "./prompt.js";
import type { AgentRequest } from "../orchestrator/types.js";

import { getSession } from "../../skills/property-search/scripts/user_session.js";
import { pool } from "../../skills/property-search/scripts/query_db.js";
import {
    referenceLookup,
    recommendSimilarListings,
    validateWithComps
} from "../../skills/property-search/scripts/embeddings.js";

const client = new OpenAI();

export async function selectOperation({ query, sessionId }: AgentRequest) {
    const session = getSession(sessionId);

    const response = await client.responses.parse({
        model: process.env.CLASSIFIER_MODEL ?? "gpt-4.1-mini",
        instructions: PROMPT,
        input: JSON.stringify({
            query,
            session: {
                listings: session.lastResults.map((listing, i) => ({
                    index: i + 1,
                    id: listing.L_ListingID,
                    address: listing.L_Address,
                    city: listing.L_City,
                    price: listing.price,
                    sqft: listing.sqft
                }))
            }
        }),
        text: {
            format: zodTextFormat(
                RecommendationOperationSchema,
                "recommendation_operation"
            )
        }
    });

    if (!response.output_parsed) {
        throw new Error("Recommendation operation selection failed");
    }

    return response.output_parsed;
}

export async function recommendationAgent(request: AgentRequest) {
    const task = await selectOperation(request);
    const session = getSession(request.sessionId);

    if (task.operation === "clarify") {
        return {
            status: "clarification",
            message: task.clarification
        };
    }

    // Resolve references to previous search results
    const reference = task.listingIndex !== null
        ? session.lastResults[task.listingIndex - 1]?.L_ListingID
        : task.reference;

    switch (task.operation) {
        case "similar_listings": {
            if (!reference) {
                return {
                    status: "clarification",
                    message: "Which property?"
                };
            }

            const listings = await recommendSimilarListings(
                pool, String(reference), task.limit
            );
            const validated = await Promise.all(
                listings.map(async listing => ({
                    ...listing,
                    valuation: await validateWithComps(
                        pool,
                        listing.L_City,
                        listing.sqft,
                        listing.L_SystemPrice
                    )
                }))
            );

            return {
                status: "success",
                operation: task.operation,
                reference,
                listings: validated
            };
        }
        case "price_validation": {
            let { city, sqft, price } = task;

            if (reference) {
                const listing = await referenceLookup(
                    pool, String(reference)
                );

                city = listing.L_City;
                sqft = Number(listing.LM_Int2_3);
                price = Number(listing.L_SystemPrice);
            }

            if (!city || !sqft || !price || sqft <= 0 || price <= 0) {
                return {
                    status: "clarification",
                    message: "Please provide a valid city, square footage, and price."
                };
            }

            return {
                status: "success",
                operation: task.operation,
                reference,
                city,
                sqft,
                price,
                data: await validateWithComps(
                    pool, city, sqft, price
                )
            };
        }
    }
}