
import {
  type AiCaller,
  assertNever,
  type AiCacheTtl,
  type IAiFileResolver,
  type Clock,
  type IAiGenerator,
  type IdFactory,
  type AiAnswer,
  AiCall,
} from "@agent-harness/core/Authoring";
import { AiTurnOutcome } from "../records/Outcome";
import type { AiUsage } from "@agent-harness/core/Authoring";
import type { AiApprover } from "../tools/Approval";
import type { AiToolAccess, IAiToolRuntime } from "../tools/Contract";
import type { IAiJobHost } from "../tools/Jobs";
import type { AiPermissionSettings } from "../tools/Permissions";
import { emptyToolSet } from "../tools/Toolset";
import type { AiCatalog } from "../Catalog";
import type { SkillsTaken } from "../SkillResources";
import type { AiToolSet } from "../tools/Toolset";
import type { AiAgentIdentity } from "../AgentIdentity";
import type { IAgentAssignmentRunner, LegacyAssignmentRunner } from "../AgentAssignments";
import type { z } from "zod";

import type { AiAnyEventDefinition, AiEmitter, AiEventPayload } from "../events/Emitter";
import { TurnHooks } from "../hooks/TurnHooks";
import type { IAiPricer } from "../Pricer";
import { AI_APPROVAL_DEFAULTS, AI_TOOL_DEFAULTS, resolveRecoverySettings } from "../records/AgentConfig";
import type { AiResolvedRecoverySettings } from "../records/AgentConfig";
import { AiGraphRouting } from "../records/Routing";
import type { AiOffer } from "../records/Routing";
import type { AiExpired, AiWaitingOn } from "../records/Suspension";
import type { IPromptSource } from "../prompts/Source";
import type { AiNodeOutput } from "./Node";
import { AiSteering } from "./Steering";
import type { IAiCompactionHost } from "../default/compaction/Host";
import type { IAiSteerDelivery } from "../harness/Services";
import type { AiServeTools } from "../tools/ServeContract";

export class AiCancellation {
  private reason: string | null = null;
  private call: AiCall | null = null;
  private readonly asked: Promise<string>;
  private resolveAsked: (reason: string) => void = () => undefined;
  private repeats = 0;
  commandId: string | null = null;

  constructor() {
    this.asked = new Promise<string>((resolve) => {
      this.resolveAsked = resolve;
    });
  }

  get requested(): string | null {
    return this.reason;
  }

  cancel(reason: string): boolean {
    if (this.reason !== null) {
      this.repeats += 1;
      return false;
    }
    this.reason = reason;
    this.resolveAsked(reason || "canceled");
    if (this.call !== null) {
      this.call.cancel(reason);
    }
    return true;
  }

  takeRepeats(): number {
    const repeats = this.repeats;
    this.repeats = 0;
    return repeats;
  }

  async wait(): Promise<string> {
    return this.asked;
  }

  holding(call: unknown): void {
    this.call = call instanceof AiCall ? call : null;
    if (this.call !== null && this.reason !== null) {
      this.call.cancel(this.reason);
    }
  }

  released(): void {
    this.call = null;
  }
}

export const AiEndingKind = {
  Closed: "closed",
  Failed: "failed",
  Canceled: "canceled",
} as const;
export type AiEndingKind = (typeof AiEndingKind)[keyof typeof AiEndingKind];

export function aiEndingKindOf(status: AiTurnOutcome): AiEndingKind {
  switch (status) {
    case AiTurnOutcome.Failed:
      return AiEndingKind.Failed;
    case AiTurnOutcome.Canceled:
      return AiEndingKind.Canceled;
    case AiTurnOutcome.Completed:
    case AiTurnOutcome.Exhausted:
    case AiTurnOutcome.Suspended:
      return AiEndingKind.Closed;
    default:
      return assertNever(status);
  }
}

export type AiEnding = {
  readonly reason: string;
  readonly kind: AiEndingKind;
};

export function aiEnding(reason: string, kind: AiEndingKind = AiEndingKind.Closed): AiEnding {
  return { reason, kind };
}

export type AiBackgroundTask = {
  readonly name: string;
  readonly promise: Promise<AiNodeOutput>;
};

export function aiBackgroundTask(name: string, promise: Promise<AiNodeOutput>): AiBackgroundTask {
  promise.catch(() => undefined);
  return { name, promise };
}

export type AiGraphStep = {
  agent: AiAgentIdentity;
  generator: IAiGenerator;
  files: IAiFileResolver | null;
  clock: Clock;
  ids: IdFactory;
  emit: AiEmitter;
  stream: boolean;
  cancellation: AiCancellation;
  steering: AiSteering;
  steerDelivery: IAiSteerDelivery | null;
  compaction: IAiCompactionHost | null;
  serveTools: AiServeTools | null;
  tools: IAiToolRuntime | null;
  catalog: AiCatalog | null;
  progressive: boolean;
  clientQuestions: boolean;
  skillsTaken: SkillsTaken | null;
  hooks: TurnHooks;
  jobs: IAiJobHost | null;
  assignments: IAgentAssignmentRunner | null;
  /** @deprecated Use assignments. */
  delegates: LegacyAssignmentRunner | null;
  askTimeout: number | null;
  approver: AiApprover | null;
  approvalTimeout: number | null;
  maxConcurrentTools: number;
  maxToolAttempts: number;
  caller: AiCaller | null;
  redact: ((text: string) => string) | null;
  prompts: IPromptSource | null;
  pricer: IAiPricer | null;
  promptCaching: boolean;
  cachePrefixPoints: boolean | null;
  cacheTtl: AiCacheTtl | null;
  thinkingTags: boolean;
  recovery: AiResolvedRecoverySettings;
  autoApprove: AiToolAccess | null;
  permissions: AiPermissionSettings | null;
  toolAccess: AiToolAccess | null;
  onDeny: string;
  deferred: Promise<AiNodeOutput>[];
  background: AiBackgroundTask[];
  toolset: AiToolSet;
  routing: AiGraphRouting;
  routingModel: string | null;
  offers: readonly AiOffer[];
  unforcedModels: Set<string>;
  routedFrom: string | null;
  enteredBy: string | null;
  ending: AiEnding | null;
  suspend: boolean;
  waitSeconds: number | null;
  resolutions: Map<string, AiAnswer | AiExpired>;
  outstanding: Map<string, AiWaitingOn>;
};

export type AiGraphStepInit = Pick<AiGraphStep, "agent" | "generator" | "clock" | "ids" | "emit"> &
  Partial<Omit<AiGraphStep, "agent" | "generator" | "clock" | "ids" | "emit">>;

export function aiGraphStep(init: AiGraphStepInit): AiGraphStep {
  return {
    stream: true,
    cancellation: new AiCancellation(),
    steering: new AiSteering(),
    steerDelivery: null,
    compaction: null,
    serveTools: null,
    files: null,
    tools: null,
    catalog: null,
    progressive: false,
    clientQuestions: true,
    skillsTaken: null,
    hooks: TurnHooks.none,
    jobs: null,
    assignments: null,
    delegates: null,
    askTimeout: null,
    approver: null,
    approvalTimeout: AI_APPROVAL_DEFAULTS.approvalTimeout,
    maxConcurrentTools: AI_TOOL_DEFAULTS.maxConcurrent,
    maxToolAttempts: AI_TOOL_DEFAULTS.maxAttempts,
    caller: null,
    redact: null,
    prompts: null,
    pricer: null,
    promptCaching: true,
    cachePrefixPoints: null,
    cacheTtl: null,
    thinkingTags: false,
    recovery: resolveRecoverySettings(),
    autoApprove: null,
    permissions: null,
    toolAccess: null,
    onDeny: "end_turn",
    deferred: [],
    background: [],
    toolset: emptyToolSet(),
    routing: AiGraphRouting.Rules,
    routingModel: null,
    offers: [],
    unforcedModels: new Set<string>(),
    routedFrom: null,
    enteredBy: null,
    ending: null,
    suspend: false,
    waitSeconds: null,
    resolutions: new Map<string, AiAnswer | AiExpired>(),
    outstanding: new Map<string, AiWaitingOn>(),
    ...init,
  };
}

export function aiGraphStepNow(step: AiGraphStep): Date {
  return step.clock.now();
}

export async function aiGraphStepPrice(step: AiGraphStep, address: string, usage: AiUsage): Promise<string | null> {
  return step.pricer !== null ? step.pricer.cost(address, usage, aiGraphStepNow(step)) : null;
}

export async function emitEvent<D extends AiAnyEventDefinition>(
  step: AiGraphStep,
  definition: D,
  payload: AiEventPayload<D>,
): Promise<z.infer<D["schema"]>> {
  return step.emit.emit(definition, payload);
}
