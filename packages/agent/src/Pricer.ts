import type { AiUsage } from "@agent-harness/core/generation/index";

export interface IAiPricer {
  cost(address: string, usage: AiUsage, at: Date): Promise<string | null>;
}
