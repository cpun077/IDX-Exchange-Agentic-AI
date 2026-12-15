import { z } from "zod";

export const MarketOperationSchema = z.object({
    operation: z.enum([
        "market_summary",
        "price_trend",
        "sold_comps",
        "clarify"
    ]),
    city: z.string().nullable(),
    months: z.number().int().min(1).max(60).nullable(),
    clarification: z.string().nullable()
});

export type MarketOperation = z.infer<
    typeof MarketOperationSchema
>;