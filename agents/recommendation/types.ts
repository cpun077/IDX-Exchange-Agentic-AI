import { z } from "zod";

export const RecommendationOperationSchema = z.object({
    operation: z.enum([
        "similar_listings",
        "price_validation",
        "clarify"
    ]),
    reference: z.string().nullable(),
    listingIndex: z.number().int().min(1).nullable(),
    city: z.string().nullable(),
    sqft: z.number().positive().nullable(),
    price: z.number().positive().nullable(),
    limit: z.number().int().min(1).max(20),
    clarification: z.string().nullable()
});

export type RecommendationOperation = z.infer<typeof RecommendationOperationSchema>;