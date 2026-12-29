
import type { AiCaller } from "@agent-harness/core/Authoring";
import type { Clock } from "@agent-harness/core/Authoring";
import type { IAiFileResolver } from "@agent-harness/core/Authoring";
import type { IAiGenerator } from "@agent-harness/core/Authoring";
import type { IdFactory } from "@agent-harness/core/Authoring";
import type { AiSteer, AiSteering } from "../engine/Steering";
import type { AiApprover } from "../tools/Approval";
import type { IAiJobHost } from "../tools/Jobs";
import type { IAgentAssignmentRunner, LegacyAssignmentRunner } from "../AgentAssignments";
import type { AiToolAccess, IAiToolRuntime } from "../tools/Contract";
import type { AiPermissionSettings } from "../tools/Permissions";
import type { AiToolSet } from "../tools/Toolset";
import type { AiServeTools } from "../tools/ServeContract";
import type { compactStep } from "../default/nodes/Compact";
import type { IAiCompactionHost } from "../default/compaction/Host";
import type { AiEmitter } from "../events/Emitter";
import type { TurnHooks } from "../hooks/TurnHooks";
import type { IPromptSource } from "../prompts/Source";

export interface IAiCancelView {
  readonly requested: string | null;
  wait(): Promise<string>;
}

/** Why an external steer attempt may have reached the provider but cannot be proven applied. */
export const AiSteerDeliveryUncertainty = {
  Crash: "crash",
  AmbiguousWrite: "ambiguous_write",
  Deadline: "deadline",
  TerminalExit: "terminal_exit",
} as const;
export type AiSteerDeliveryUncertainty = (typeof AiSteerDeliveryUncertainty)[keyof typeof AiSteerDeliveryUncertainty];

/** One durable external steer attempt reserved by the owning journal. */
export interface IAiSteerDeliveryAttempt {
  readonly requestId: string;
  readonly attemptId: string;
  readonly turnId: string;
  readonly owner: string;
  /**
   * Revalidate the queued request, session, turn, owner and FIFO position, then persist Reserved -> Awaiting.
   * Call this immediately before writing to the external harness: `false` means do not write.
   */
  beginWrite(receipt?: string | null): Promise<boolean>;
  /** Track a protocol receipt observed while awaiting acceptance. */
  receipt(receipt: string): Promise<boolean>;
  /**
   * Persist Awaiting -> Accepted after protocol-specific acceptance evidence, then call
   * `step.steering?.acknowledge(steer)` so the driver applies the steer in order and the journal marks it Applied once.
   */
  accept(receipt?: string | null): Promise<boolean>;
  /** Persist Reserved/Awaiting -> none only after proving the input was unused. */
  release(): Promise<boolean>;
  /** Persist Reserved/Awaiting -> Uncertain on ambiguous write, deadline, terminal exit or owner loss. */
  uncertain(cause: AiSteerDeliveryUncertainty): Promise<boolean>;
}

/** The journal-owned external steer delivery service available to non-graph harnesses through `step.steerDelivery`. */
export interface IAiSteerDelivery {
  /** Reserve one steer for external dispatch. Returns null when it is stale, not FIFO, already being delivered, or the turn cannot write. */
  reserve(steer: AiSteer): Promise<IAiSteerDeliveryAttempt | null>;
}

export interface IAiHarnessServices {
  /** Starts a host-owned tool endpoint for external harnesses that expose tools over MCP. */
  readonly serveTools?: AiServeTools | null;
  readonly generator: IAiGenerator;
  readonly tools: IAiToolRuntime | null;
  readonly toolset: AiToolSet;
  readonly approver: AiApprover | null;
  readonly askTimeout: number | null;
  readonly approvalTimeout: number | null;
  readonly ids: IdFactory;
  readonly caller: AiCaller | null;
  readonly autoApprove: AiToolAccess | null;
  readonly permissions: AiPermissionSettings | null;
  readonly toolAccess?: AiToolAccess | null;
  readonly steering?: Pick<AiSteering, "observe" | "acknowledge">;
  /** Durable reservation API for external steers; absent for harnesses that do not write mid-turn. */
  readonly steerDelivery?: IAiSteerDelivery | null;
  readonly cancellation: IAiCancelView;
  readonly clock: Clock;
  readonly jobs?: IAiJobHost | null;
  readonly assignments?: IAgentAssignmentRunner | null;
  readonly delegates?: LegacyAssignmentRunner | null;
  /** For the compaction of replayed history (cli/Replay.ts). Absent `emit`: replay drops what does not fit. */
  readonly compactStep?: typeof compactStep;
  readonly compaction?: IAiCompactionHost | null;
  readonly emit?: AiEmitter;
  readonly hooks?: TurnHooks;
  readonly prompts?: IPromptSource | null;
  readonly redact?: ((text: string) => string) | null;
  /** Resolves stored file references for a prompt that carries them (a CLI harness prompt inlines the text files). */
  readonly files?: IAiFileResolver | null;
}
