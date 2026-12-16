import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { EmailOperationSchema } from "./types.js";
import { PROMPT } from "./prompt.js";
import type { AgentRequest } from "../orchestrator/types.js";

import { getSession } from "../../skills/property-search/scripts/user_session.js";
import { 
    getSoldComps, 
    pool, 
    searchActiveListings 
} from "../../skills/property-search/scripts/query_db.js";
import { getCityMarketSummary } from "../../skills/property-search/scripts/market_stats.js";
import {
    recommendSimilarListings,
    referenceLookup,
    validateWithComps
} from "../../skills/property-search/scripts/embeddings.js";

import {
    cancelDraft,
    draftEmail,
    getPendingDraft
} from "../../skills/property-search/scripts/email.js";

import {
    formatListingAlert,
    formatMarketReport,
    formatPropertySummary,
    formatRecommendationDigest,
    normalizeListing
} from "./templates.js";

const client = new OpenAI();
const MAX_RECORDS = 50;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// detects send requests so they cannot be mistaken for cancellation
export function isEmailSendRequest(query: string): boolean {
    return /\b(send|deliver|transmit|approve|approval)\b/i.test(query);
}

export async function selectOperation({ query, sessionId }: AgentRequest) {
    const session = getSession(sessionId);

    const response = await client.responses.parse({
        model: process.env.CLASSIFIER_MODEL ?? "gpt-4.1-mini",
        instructions: PROMPT,
        input: JSON.stringify({
            query,
            session: {
                filters: session.filters,
                city: session.filters.city ?? null,
                listings: session.lastResults.map((listing, index) => ({
                    index: index + 1,
                    id: listing.L_ListingID,
                    address: listing.L_Address,
                    city: listing.L_City
                }))
            }
        }),
        text: { format: zodTextFormat(EmailOperationSchema, "email_operation") }
    });

    if (!response.output_parsed) throw new Error("Email operation selection failed");
    return response.output_parsed;
}

export async function emailAgent(request: AgentRequest) {
    try {
        if (isEmailSendRequest(request.query)) {
            return {
                status: "approval_required",
                message: "Email delivery requires the exact approval command shown in the draft preview. Any pending draft was left unchanged."
            };
        }

        const task = await selectOperation(request);
        const { sessionId, query } = request;

        if (task.operation === "clarify") {
            return { 
                status: "clarification", 
                message: task.clarification ?? "What would you like included?" 
            };
        }
        if (task.operation === "preview") {
            const draft = getPendingDraft(sessionId);
            return draft
                ? { 
                    status: draft.status, 
                    recipient: draft.to, 
                    subject: draft.subject, 
                    body: draft.body, 
                    draftId: draft.id, 
                    approvalCommand: `APPROVE ${draft.id}` 
                }
                : { 
                    status: "clarification", 
                    message: "There is no pending email draft to preview." 
                };
        }
        if (task.operation === "cancel") {
            return cancelDraft(sessionId)
                ? { 
                    status: "cancelled", 
                    message: "The pending email draft was cancelled." 
                }
                : { 
                    status: "clarification", 
                    message: "There is no pending email draft to cancel." 
                };
        }

        // a draft recipient must appear explicitly in the user's current message
        const recipient = task.recipient?.trim() ?? "";
        if (!emailPattern.test(recipient) || !query.toLowerCase().includes(recipient.toLowerCase())) {
            return { 
                status: "clarification", 
                message: "Provide the recipient's email address to create this draft." 
            };
        }

        let email: { subject: string; body: string };
        switch (task.operation) {
            case "listing_alert": {
                const sessionFilters = getSession(sessionId).filters;

                // explicit query constraints take priority over session filters
                const filters = { ...sessionFilters } as Record<string, unknown>;
                for (const [key, value] of Object.entries(task.filters)) {
                    if (value !== null) filters[key] = value;
                }
                if (task.city && task.filters.city === null && filters.city == null) filters.city = task.city;

                const hasConstraint = Object.values(filters).some(value => value !== undefined && value !== null && value !== "");
                if (!hasConstraint) return {
                    status: "clarification", 
                    message: "Specify a city or another property filter for the listing alert."
                };

                const listings = await searchActiveListings(filters, 1, Math.min(task.limit, MAX_RECORDS));
                email = formatListingAlert({
                    listings: listings.slice(0, MAX_RECORDS), 
                    city: String(filters.city ?? task.city ?? ""), 
                    filters 
                });

                break;
            }
            case "market_report": {
                const city = task.city ?? getSession(sessionId).filters.city;
                if (!city) return { 
                    status: "clarification", 
                    message: "Which city should the market report cover?" 
                };

                const [summary, comps] = await Promise.all([
                    getCityMarketSummary(pool, city),
                    getSoldComps(city, task.months ?? 12, Math.min(10, Math.max(5, task.limit)))
                ]);
                email = formatMarketReport({ 
                    summary, 
                    cadence: task.cadence,
                    recentSalesPeriod: `past ${task.months ?? 12} months`,
                    comps: comps.slice(0, 10)
                });

                break;
            }
            case "property_summary": {
                const session = getSession(sessionId);
                const reference = task.listingIndex !== null
                    ? session.lastResults[task.listingIndex - 1]?.L_ListingID
                    : task.reference;
                if (!reference) return { 
                    status: "clarification", 
                    message: "Which property should the summary cover?" 
                };

                const rawListing = await referenceLookup(pool, String(reference));
                const listing = normalizeListing(rawListing);
                const sqft = Number(rawListing.LM_Int2_3);
                const price = Number(rawListing.L_SystemPrice);
                const valuation = rawListing.L_City && sqft > 0 && price > 0
                    ? await validateWithComps(pool, rawListing.L_City, sqft, price)
                    : null;
                email = formatPropertySummary({ 
                    listing, 
                    valuation
                });

                break;
            }
            case "recommendation_digest": {
                const session = getSession(sessionId);
                const reference = task.listingIndex !== null
                    ? session.lastResults[task.listingIndex - 1]?.L_ListingID
                    : task.reference;
                if (!reference) return { 
                    status: "clarification", 
                    message: "Which property should the recommendations be based on?" 
                };

                const referenceListing = await referenceLookup(pool, String(reference));
                const recommendations = await recommendSimilarListings(
                    pool,
                    String(reference),
                    Math.min(task.limit, MAX_RECORDS),
                    referenceListing
                );
                const enriched = await Promise.all(recommendations.slice(0, MAX_RECORDS).map(async listing => ({
                    ...listing,
                    valuation: listing.L_City && listing.sqft && listing.L_SystemPrice
                        ? await validateWithComps(
                            pool, 
                            listing.L_City, 
                            Number(listing.sqft), 
                            Number(listing.L_SystemPrice)
                        )
                        : null
                })));
                const referenceAddress = [referenceListing.L_Address, referenceListing.L_City]
                    .filter(Boolean)
                    .join(", ") || String(reference);
                email = formatRecommendationDigest({ 
                    recommendations: enriched, 
                    reference: referenceAddress,
                    valuationPeriod: "past 6 months"
                });

                break;
            }
        }

        const draft = draftEmail(sessionId, recipient, email.subject, email.body);
        return {
            status: "pending_approval",
            recipient: draft.to,
            subject: draft.subject,
            body: draft.body,
            preview: { subject: draft.subject, body: draft.body },
            draftId: draft.id,
            approvalCommand: `APPROVE ${draft.id}`
        };
    } catch {
        // hide database mail configuration and provider errors from the user
        return { 
            status: "error", 
            message: "I couldn't prepare that email. Please check the request and try again." 
        };
    }
}
