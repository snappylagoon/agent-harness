import type { AiCaller } from "@agent-harness/core";
import type { AiQuestionAsk } from "@agent-harness/core/ask/index";

import type { CouncilReference, Member } from "./Config";
import type { CouncilRunMode, Reply } from "./Run";

export interface CouncilOrigin {
  readonly sessionId: string;
  readonly timelineId: string;
  readonly turnId: string | null;
  readonly caller: AiCaller;
}

export interface CouncilBrief {
  readonly origin: CouncilOrigin;
  readonly context: string;
  readonly model: string | null;
  readonly sessionType?: string;
  readonly skillInstructions?: string;
}

export interface CouncilInvocation {
  readonly runId: string;
  readonly origin: CouncilOrigin;
  readonly member: Member;
  readonly instructions: string;
  readonly prompt: string;
  readonly signal: AbortSignal;
  /** After this many seconds the member gets no tools and must write up what it found; it is not stopped. */
  readonly wrapUpSeconds?: number;
  readonly mode?: CouncilRunMode;
  /** The resolved read only flag (memberReadOnly of the member and the roster); false runs the member with the full Assistant toolset. */
  readonly readOnly?: boolean;
  readonly parent?: CouncilOrigin;
  readonly callId?: string;
  readonly onSession?: (childSessionId: string) => void;
  readonly ask?: (form: AiQuestionAsk, model: string | null, afterTurnId: string | null, signal: AbortSignal) => Promise<string>;
}

export interface CouncilDelivery {
  readonly runId: string;
  readonly origin: CouncilOrigin;
  readonly topic: string;
  readonly answer: string;
}

export interface CouncilPort {
  snapshotMember?(member: Member, userId: string): Promise<Member>;
  prepare(input: { readonly sessionId: string; readonly caller: AiCaller; readonly context?: string; readonly references?: readonly CouncilReference[]; readonly focus?: string; readonly turnId?: string }): Promise<CouncilBrief>;
  invoke(input: CouncilInvocation): Promise<Reply>;
  coordinate(input: CouncilInvocation, prepare: (parent: CouncilOrigin) => Promise<string>): Promise<Reply>;
  deliver(input: CouncilDelivery): Promise<void>;
}
