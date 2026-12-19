/**
 * `AiGraphStep`: what the graph hands a node besides its input: everything that is not the conversation.
 *
 * One per node run. `AiCancellation` is the part of `control` built so far, so `run.cancel()` reaches a model call in
 * flight. The approval gate's hold waits on an `AiApprover` (`tools/Approval`): the person who approves a write-capable
 * call, while they are there. Without one, every call that needs approval is denied.
 *
 * Python's `AiGraphStep` is a mutable dataclass whose copies (`dataclasses.replace`) share its lists and dicts; here it is
 * a plain mutable object, `aiGraphStep({...})` fills the defaults, and a copy is `{ ...step, enteredBy: "edge" }`, which
 * shares the same `deferred`, `background`, `unforcedModels`, `resolutions` and `outstanding` the same way.
 */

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
} from "@agent-harness/core";
import { AiTurnOutcome } from "../records/Outcome";
import type { AiUsage } from "@agent-harness/core/generation/index";
import type { AiApprover } from "../tools/Approval";
import type { AiToolAccess, IAiToolRuntime } from "../tools/Contract";
import type { IAiJobHost } from "../tools/Jobs";
import type { AiPermissionSettings } from "../tools/Permissions";
import { emptyToolSet } from "../tools/Toolset";
import type { AiCatalog } from "../Catalog";
import type { SkillsTaken } from "../SkillResources";
import type { AiToolSet } from "../tools/Toolset";
import type { AiAgentIdentity } from "../AgentIdentity";
import type { IAiDelegateRunner } from "../Delegates";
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

/**
 * A cancel request, and the model call it must reach. The gates read `requested`; `generate` registers its `AiCall` here
 * while it runs, so a cancel stops the model rather than waiting for an answer nobody reads.
 */
export class AiCancellation {
  private reason: string | null = null;
  private call: AiCall | null = null;
  private readonly asked: Promise<string>;
  private resolveAsked: (reason: string) => void = () => undefined;
  // asks after the first, not yet announced as `control.rejected`
  private repeats = 0;
  /** Drawn when the first gate announces the cancel. */
  commandId: string | null = null;

  constructor() {
    this.asked = new Promise<string>((resolve) => {
      this.resolveAsked = resolve;
    });
  }

  /** The reason given, once a cancel has been asked for. */
  get requested(): string | null {
    return this.reason;
  }

  /** Ask once; a second ask is ignored and returns `false`, and is announced as `control.rejected`. */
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

  /** The asks after the first that the graph has not yet announced; they count once. */
  takeRepeats(): number {
    const repeats = this.repeats;
    this.repeats = 0;
    return repeats;
  }

  /** Until a cancel is asked for; then its reason. What a wait races, so a cancel ends it now. */
  async wait(): Promise<string> {
    return this.asked;
  }

  /**
   * `generate` hands its call in before it runs; anything that is not an `AiCall` cannot be stopped mid-call, and is
   * stopped at the next gate instead.
   */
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

/**
 * How a turn ends, for the closer: one value, not two flags. `Failed` is the executor's fault (`-> failed`); `Canceled` ends
 * the turn `canceled`, and the closer leaves the person an assistant message that says so; `Closed` is any other end (the
 * turn abandoned its calls: completed, exhausted, redirected).
 */
export const AiEndingKind = {
  Closed: "closed",
  Failed: "failed",
  Canceled: "canceled",
} as const;
export type AiEndingKind = (typeof AiEndingKind)[keyof typeof AiEndingKind];

/** The ending kind of a turn outcome: the one place both the graph and the harness driver read it. */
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

/** Why the turn ends, for the closer: every call still open is answered with `reason`. */
export type AiEnding = {
  readonly reason: string;
  readonly kind: AiEndingKind;
};

export function aiEnding(reason: string, kind: AiEndingKind = AiEndingKind.Closed): AiEnding {
  return { reason, kind };
}

/**
 * A side call running (`Alongside`): its label (`alongside:title`) and its promise. JavaScript cannot cancel a promise, so
 * the graph stops what runs alongside through the turn's `cancellation`, which every copy of the step shares.
 */
export type AiBackgroundTask = {
  readonly name: string;
  readonly promise: Promise<AiNodeOutput>;
};

/**
 * A task from a node's promise. A rejection nobody has awaited yet is not an unhandled one: the graph joins every task
 * (`AiGraph.run`), and it is there that a failure is read.
 */
export function aiBackgroundTask(name: string, promise: Promise<AiNodeOutput>): AiBackgroundTask {
  // the join reads the failure; this only keeps it from being reported before then
  promise.catch(() => undefined);
  return { name, promise };
}

/**
 * One node run's frame: who, which edge led here, and every service a node may use.
 *
 * `toolset` is written once, by `start`, from what the runtime serves of the enabled list. The graph hands each node its
 * own copy, with `enteredBy` (and for the closer, `ending`) set.
 */
export type AiGraphStep = {
  agent: AiAgentIdentity;
  generator: IAiGenerator;
  /** Who follows a `stored_file` reference on the way to the model (`callModel`); none: a reference is refused. */
  files: IAiFileResolver | null;
  clock: Clock;
  ids: IdFactory;
  emit: AiEmitter;
  /** Whether `generate` streams; events flow either way. */
  stream: boolean;
  cancellation: AiCancellation;
  /** Messages that change the turn in flight, applied at the boundaries. */
  steering: AiSteering;
  tools: IAiToolRuntime | null;
  /** The lazy catalog of MCP tools (`Catalog.ts`): the agent's, shared by every copy of the step; none: every tool is offered. */
  catalog: AiCatalog | null;
  /** The skills the model took, per conversation (`SkillResources.ts`): a turn binds what its transcript shows; none: nothing is tracked. */
  skillsTaken: SkillsTaken | null;
  /** What a node calls to fire a hook event of this turn (`hooks/TurnHooks.ts`); the default does nothing. */
  hooks: TurnHooks;
  /** Where a background tool starts its jobs, for this turn (`agent/Jobs.ts`); none: it runs inline. */
  jobs: IAiJobHost | null;
  /** What runs a delegate in a child session; none: the delegate runs in memory. */
  delegates: IAiDelegateRunner | null;
  /** Seconds a person has to answer questions; `null` waits as long as it takes. */
  askTimeout: number | null;
  /** The person, for any ask; none withholds every tool that needs a yes nobody can give. */
  approver: AiApprover | null;
  /** Seconds a person has to answer; `null` waits as long as it takes. */
  approvalTimeout: number | null;
  /** Per turn. */
  maxConcurrentTools: number;
  /** A tool call and the repairs asked for it: the first, and two more. */
  maxToolAttempts: number;
  /** Written once, by `start`, from the request. */
  caller: AiCaller | null;
  /** What the operation nodes pass what they send through (a PII scrubber). */
  redact: ((text: string) => string) | null;
  /** Where an operation's prompt comes from when its settings carry none (the host's `config/prompts`). */
  prompts: IPromptSource | null;
  /** What a call cost (`price`): none, and no call has a cost. */
  pricer: IAiPricer | null;
  /** Written once, by the agent: a cache point on each request (`engine/Caching`). */
  promptCaching: boolean;
  /** Written once, by the agent: also a cache point after the system block and after the tool list (`engine/Caching`); `null` is what the model's capabilities say (`cachePrefixPointsDefault`). */
  cachePrefixPoints: boolean | null;
  /** Written once, by the agent: the lifetime the cache points ask for; `null` is the provider's default. */
  cacheTtl: AiCacheTtl | null;
  /** Written once, by the agent: `<thinking>` text streams as reasoning (`engine/Thinking`). */
  thinkingTags: boolean;
  /** Written once, by the agent: what `generate` does with a call stopped on a cap (`engine/Recovery`). */
  recovery: AiResolvedRecoverySettings;
  /** Written once, by `start`: calls up to this access run unasked. */
  autoApprove: AiToolAccess | null;
  /** Written once, by `start`: the turn's mode and rules. */
  permissions: AiPermissionSettings | null;
  /** Written once, by `start`: maximum tool access ceiling (e.g. `read` for read-only agents). */
  toolAccess: AiToolAccess | null;
  /** Written once, by the agent: what a person's no does (`tell_model`: the loop goes on). */
  onDeny: string;
  /** Side calls still running after the turn ended. */
  deferred: Promise<AiNodeOutput>[];
  /**
   * Side calls running alongside the loop (`Alongside`): the graph joins them, their messages on the record, before the
   * turn ends or suspends, and stops them if it raises. Shared by every copy of the step, as `deferred` is.
   */
  background: AiBackgroundTask[];
  /** Written once, by `start`, from what the runtime serves. */
  toolset: AiToolSet;
  /** Written once, by `start`. */
  routing: AiGraphRouting;
  /** The model that routes under `assistant`; none: the agent's own. */
  routingModel: string | null;
  /** For `assistant_routing` only: what is available after the node that finished. */
  offers: readonly AiOffer[];
  /** Models that refused a forced tool call: the agent's memory. */
  unforcedModels: Set<string>;
  /** For `assistant_routing` only: the node that finished. */
  routedFrom: string | null;
  /** The edge that led to this node, for the trace. */
  enteredBy: string | null;
  /** For the closer only. */
  ending: AiEnding | null;
  /** Written once, by `start`: a person who cannot be held for is waited for, by suspending. */
  suspend: boolean;
  /** How long a suspended ask lives, from the suspension (none: as long as it takes). */
  waitSeconds: number | null;
  /** A resume's answers, by ask id. */
  resolutions: Map<string, AiAnswer | AiExpired>;
  /** What the turn already waited on, by ask id. */
  outstanding: Map<string, AiWaitingOn>;
};

/** What a step needs and has no default for. */
export type AiGraphStepInit = Pick<AiGraphStep, "agent" | "generator" | "clock" | "ids" | "emit"> &
  Partial<Omit<AiGraphStep, "agent" | "generator" | "clock" | "ids" | "emit">>;

/** A step from its required parts, with every other field at its default. */
export function aiGraphStep(init: AiGraphStepInit): AiGraphStep {
  return {
    stream: true,
    cancellation: new AiCancellation(),
    steering: new AiSteering(),
    files: null,
    tools: null,
    catalog: null,
    skillsTaken: null,
    hooks: TurnHooks.none,
    jobs: null,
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

/** What a call to `address` that used `usage` cost now, by the agent's pricer; none without one, or a price. */
export async function aiGraphStepPrice(step: AiGraphStep, address: string, usage: AiUsage): Promise<string | null> {
  return step.pricer !== null ? step.pricer.cost(address, usage, aiGraphStepNow(step)) : null;
}

/**
 * Report an event: `await emitEvent(step, AiTurnStartedEvent, { step: 1 })`. The emitter fills in what a node never knows
 * (`agentId`, `turnId`, `seq`, `at`); this is Python's `await step.emit(AiTurnStartedEvent, step=1)`.
 */
export async function emitEvent<D extends AiAnyEventDefinition>(
  step: AiGraphStep,
  definition: D,
  payload: AiEventPayload<D>,
): Promise<z.infer<D["schema"]>> {
  return step.emit.emit(definition, payload);
}
