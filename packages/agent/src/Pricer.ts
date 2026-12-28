import type { AiUsage } from "@agent-harness/core/Authoring";

export interface IAiPricer {
  cost(address: string, usage: AiUsage, at: Date): Promise<string | null>;
}
