import type { AiApprovalDuration } from "@agent-harness/plugin-sdk";

export type ConsentAction = "create_collection" | "create_reaction" | "purge";
export type ConsentInitiator = "person" | "unattended";

export interface ConsentInput {
  readonly action: ConsentAction;
  readonly initiator: ConsentInitiator;
  readonly alreadyGranted: boolean;
}

export function needsAsk(input: ConsentInput): boolean {
  return input.initiator === "person" && !input.alreadyGranted;
}

export interface ConsentRequest {
  readonly plugin: string;
  readonly action: ConsentAction;
  readonly collection: string;
}

export type ConsentAsk = (request: ConsentRequest) => Promise<AiApprovalDuration | null>;
