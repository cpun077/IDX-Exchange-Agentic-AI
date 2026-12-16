import { z } from "zod";

// defines structured draft preview cancellation and clarification operations
export const EmailOperationSchema = z.object({
    operation: z.enum([
        "listing_alert",
        "market_report",
        "property_summary",
        "recommendation_digest",
        "preview",
        "cancel",
        "clarify"
    ]),
    recipient: z.string().nullable(),
    city: z.string().nullable(),
    months: z.number().int().min(1).max(60).nullable(),
    cadence: z.enum(["daily", "weekly", "monthly"]).nullable(),
    reference: z.string().nullable(),
    listingIndex: z.number().int().min(1).nullable(),
    limit: z.number().int().min(1).max(50),
    filters: z.object({
        city: z.string().nullable(),
        maxPrice: z.number().positive().nullable(),
        beds: z.number().int().nonnegative().nullable(),
        baths: z.number().nonnegative().nullable(),
        sqft: z.number().positive().nullable(),
        type: z.enum([
            "Condominium",
            "Townhouse",
            "SingleFamilyResidence",
            "UnimprovedLand"
        ]).nullable(),
        pool: z.literal("1").nullable(),
        hasView: z.literal("1").nullable()
    }),
    clarification: z.string().nullable()
});

export type EmailOperation = z.infer<typeof EmailOperationSchema>;
