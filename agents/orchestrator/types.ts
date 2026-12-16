import { z } from "zod";

export const IntentSchema = z.enum([
    "search",
    "market",
    "recommend",
    "knowledge",
    "email"
]);

export type Intent = z.infer<typeof IntentSchema>;

export const RouterSchema = z.object({
    intents: z.array(IntentSchema)
});

export interface AgentRequest {
    query: string;
    sessionId: string;
}

export type ExpertAgent = (
    request: AgentRequest
) => Promise<unknown>;
