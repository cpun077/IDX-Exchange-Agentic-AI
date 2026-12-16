import { z } from "zod";
import type { ragSearch } from "../../skills/property-search/scripts/rag.js";

export const RagOperationSchema = z.object({
    queryText: z.string().min(1),
    topK: z.number().int().min(1).max(20)
});
export type RagOperation = z.infer<typeof RagOperationSchema>;

export type RagResult = Awaited<ReturnType<typeof ragSearch>>;

export interface RagResponse {
    status: "success";
    operation: "knowledge_retrieval";
    topK: number;
    data: { text: string }[];
}