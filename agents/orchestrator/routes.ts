import type { Intent, ExpertAgent } from "./types.js";

import { propertySearchAgent } from "../property-search/agent.js";
import { marketStatsAgent } from "../market-stats/agent.js";
import { recommendationAgent } from "../recommendation/agent.js";
import { ragAgent } from "../rag/agent.js";
import { emailAgent } from "../email/agent.js";

export const routes: Record<Intent, ExpertAgent> = {
    search: propertySearchAgent,
    market: marketStatsAgent,
    recommend: recommendationAgent,
    knowledge: ragAgent,
    email: emailAgent
};
