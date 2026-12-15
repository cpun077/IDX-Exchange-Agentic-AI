import { z } from "zod";

export const PropertyFilterSchema = z.object({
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
});

export const SearchOperationSchema = z.object({
    operation: z.enum([
        "structured_search",
        "semantic_search",
        "paginate",
        "clear_session",
        "clarify"
    ]),
    queryText: z.string(),
    city: z.string().nullable(),
    page: z.number().int().min(1),
    limit: z.number().int().min(1).max(50),
    clarification: z.string().nullable(),
    filters: PropertyFilterSchema,
    remove: z.array(z.enum([
        "city", "maxPrice", "beds", "baths",
        "sqft", "type", "pool", "hasView"
    ])),
});

export type SearchOperation = z.infer<typeof SearchOperationSchema>;