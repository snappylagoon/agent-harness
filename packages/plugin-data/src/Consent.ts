import { AiApprovalDuration } from "@agent-harness/core";

/** What a plugin asks to do to its data that a person must allow once (a tool run by the person, never an unattended one). */
export type ConsentAction = "create_collection" | "create_reaction" | "purge";
/** Who started the action: a reaction or an unattended run never asks (its binding fixes the tool set and the access level). */
export type ConsentInitiator = "person" | "unattended";

export interface ConsentInput {
  readonly action: ConsentAction;
  readonly initiator: ConsentInitiator;
  /** The person already granted this action to this plugin. */
  readonly alreadyGranted: boolean;
}

/** Whether the person must be asked: not for an unattended initiator, not for an action already granted. */
export function needsAsk(input: ConsentInput): boolean {
  return input.initiator === "person" && !input.alreadyGranted;
}

export interface ConsentRequest {
  readonly plugin: string;
  readonly action: ConsentAction;
  readonly collection: string;
}

/**
 * The transport: the host puts the request to the person through the ask machinery (`packages/core/src/ask`) and returns how
 * long the approval lasts, or `null` when it was refused. `once` is not remembered; any wider duration is.
 */
export type ConsentAsk = (request: ConsentRequest) => Promise<AiApprovalDuration | null>;
