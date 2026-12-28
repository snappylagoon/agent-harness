
import type { z } from "zod";

import { AiCallErrorKind } from "@agent-harness/core/Authoring";
import {
  type AiCallError,
  defaultClient,
  type IAiGenerator,
  newId,
  systemClock,
  type AiCaller,
  type Clock,
  type IAiFileResolver,
  type IdFactory,
  isAiCallError,
  AiUsageSchema,
  type AiMessage,
  AiErrorCode,
} from "@agent-harness/core";
import { aiCallError, textSelection } from "@agent-harness/core/Authoring";
import type { ModelInput } from "./records/ModelInput";
import { span, traceId } from "@agent-harness/core/Authoring";
import type { AiClassification, AiCommitSummary, AiDecision, AiFacts, AiSummary, AiTitle, AiTurnSummary } from "@agent-harness/core/Authoring";
import type { AiOperationInput } from "@agent-harness/core/Authoring";
import type { AiSkill } from "./skills/Skill";
import type { AiApprover } from "./tools/Approval";
import { startServing } from "./tools/Serve";
import { AgentAssignmentRuntime, checkAssignments, subagentDepthOf } from "./AgentAssignments";
import type { IAgentAssignmentRunner, LegacyAssignmentRunner } from "./AgentAssignments";
import { AiTurnJobs } from "./Jobs";
import { AiJobs } from "./tools/JobsMemory";
import { jobResultText } from "./tools/Jobs";
import type { AiJobRecord, IAiJobHost } from "./tools/Jobs";
import type { AgentAssignment } from "./AgentAssignments";
import { runtimeOf } from "./tools/Compose";
import type { AiTools } from "./tools/Compose";
import { AiToolsUnavailable } from "./tools/Contract";
import type { IAiToolRuntime } from "./tools/Contract";
import { withOwnTools } from "./tools/Own";
import type { AiAgentIdentity } from "./AgentIdentity";
import { AiAgentIdentitySchema } from "./AgentIdentity";
import { ByHandOperations } from "./operations/ByHand";
import type { CompactionOutcome } from "./default/compaction/Manual";
import type { IAiCompactionHost } from "./default/compaction/Host";
import { announceAbort, describe, emitRefused, isCallError, isResponse, settler, userIndexes } from "./AgentSupport";
import { CLOSE } from "./default/nodes/Close";
import { DEFAULT_GRAPH } from "./default";
import { AiCancellation, aiGraphStep } from "./engine/Step";
import { AiSteering } from "./engine/Steering";
import type { AiGraph, AiGraphResult } from "./engine/Graph";
import type { AiNode } from "./engine/Node";
import { AiEmitter } from "./events/Emitter";
import type { AiEventSink } from "./events/Emitter";
import {
  AiRefusalStage,
} from "./events/Kinds";
import type { AiAgentEvent } from "./events/Kinds";
import { AiSubscriptions } from "./events/Subscriptions";
import { InternalHarness } from "./harness/Internal";
import type { IAiHarness, IAiSuspendingHarness } from "./harness/Port";
import type { IAiSteerDelivery } from "./harness/Services";
import { recalled, remember, textOf } from "./Memory";
import type { AiAgentMemory } from "./Memory";
import type { IAiPricer } from "./Pricer";
import {
  AiAgentConfigSchema,
  aiAgentConfigKnobs,
  aiAgentConfigNarrowedBy,
  aiAgentConfigOverriddenBy,
  resolveApprovalSettings,
  resolveLoopBudget,
  resolveRecoverySettings,
  resolveRoutingSettings,
  resolveToolSettings,
} from "./records/AgentConfig";
import type { AiAgentConfig } from "./records/AgentConfig";

export type AiAgentConfigInput = z.input<typeof AiAgentConfigSchema>;
import { AiPermissionSettingsSchema, type AiPermissionSettings } from "./tools/Permissions";
import type { IPromptSource } from "./prompts/Source";
import { OperationsSettingsSchema } from "./records/Settings";
import {
  causeOfError,
  safeCause,
} from "./records/Cause";
import type { AiTurnCause } from "./records/Cause";
import {
  AiAgentContextSchema,
  AiTurnContextSchema,
  AiTurnSpendSchema,
  aiTurnSpendWithStep,
  aiTurnSpendWithToolCalls,
  aiTurnSpendWithUsage,
  named,
} from "./records/Context";
import type { AiAgentContext, AiTurnSpend } from "./records/Context";
import { AiTitledExtension, stepMessage } from "./records/Messages";
import { AiTurnOutcome } from "./records/Outcome";
import type { AiRecall } from "./records/Recall";
import { AiGraphRouting } from "./records/Routing";
import { aiContextSettingsLifted } from "./records/Settings";
import { aiResolutionKind } from "./records/Suspension";
import type { AiCancelResume, AiResolution, AiSuspension } from "./records/Suspension";
import { AiAgentRequestSchema } from "./Request";
import type { AiTurnNotes } from "./TurnNote";
import type { AiAgentDefaults, AiAgentRequest } from "./Request";
import { AiAgentDefaultsSchema } from "./Request";
import { aiAgentResponseOutputText } from "./Response";
import type { AiAgentResponse } from "./Response";
import { AiAgentRun } from "./Run";
import type { AiSettle } from "./Run";
import { AiCatalog } from "./Catalog";
import type { ICatalogSource } from "./Catalog";
import { SkillsTaken } from "./SkillResources";
import { onDemand, skillsRuntime } from "./SkillsTool";
import { abandons, conversationOf, end, isAiRefused, start } from "./Turn";
import type { AiResumption } from "./Turn";
import { AiAgentEventKind } from "./events/Kinds";
import { HookBridge } from "./hooks/Bridge";
import { HookDispatcher, HookKind, hookInputOf } from "./hooks/Dispatcher";
import type { HookHandler, HookInput, HookOptions } from "./hooks/Dispatcher";
import type { HookEventName } from "./hooks/Names";
import { HOOK_DEFAULT_TENANT } from "./hooks/Payload";
import { hookRecorderFor } from "./hooks/Recorder";
import { TurnHooks } from "./hooks/TurnHooks";
import type { HookRunScope } from "./hooks/TurnHooks";

export type AiAgentOptions = {
  readonly model: string;
  readonly client?: IAiGenerator | null;
  readonly instructions?: string | null;
  readonly note?: AiTurnNotes | null;
  readonly tools?: AiTools | null;
  readonly catalog?: ICatalogSource | null;
  readonly progressive?: boolean;
  readonly approver?: AiApprover | null;
  readonly skills?: readonly AiSkill[];
  readonly settings?: AiAgentConfig | Readonly<Record<string, unknown>> | null;
  readonly redact?: ((text: string) => string) | null;
  readonly prompts?: IPromptSource | null;
  readonly clock?: Clock;
  readonly ids?: IdFactory;
  readonly graph?: AiGraph | null;
  readonly harness?: IAiHarness | null;
  readonly commit?: AiEventSink | null;
  readonly pricer?: IAiPricer | null;
  readonly memory?: AiAgentMemory | null;
  readonly assignments?: readonly AgentAssignment[];
  /** @deprecated Use assignments. */
  readonly delegates?: readonly AgentAssignment[];
  readonly jobs?: IAiJobHost;
};

export type AiRequestOptions = {
  readonly previous?: AiAgentResponse | null;
  readonly context?: ModelInput | AiAgentResponse | null;
  readonly instructions?: string | null;
  readonly model?: string | null;
  readonly tools?: readonly string[] | null;
  readonly caller?: AiCaller | null;
  readonly conversationId?: string | null;
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>> | null;
  readonly settings?: AiAgentConfigInput | null;
  readonly turnId?: string | null;
  readonly seq?: number;
  readonly traceparent?: string | null;
  readonly approver?: AiApprover | null;
  readonly jobs?: IAiJobHost | null;
  readonly assignmentRunner?: IAgentAssignmentRunner | null;
  /** @deprecated Use assignmentRunner. */
  readonly delegateRunner?: LegacyAssignmentRunner | null;
  readonly recall?: AiRecall | null;
  readonly hooks?: HookRunScope | null;
  readonly steerDelivery?: IAiSteerDelivery | null;
  /** The session's side of compaction: turn boundaries and what is stored. */
  readonly compaction?: IAiCompactionHost | null;
  readonly knobs?: Readonly<Record<string, unknown>>;
};

export type AiResumeOptions = {
  readonly instructions?: string | null;
  readonly model?: string | null;
  readonly tools?: readonly string[] | null;
  readonly caller?: AiCaller | null;
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>> | null;
  readonly settings?: AiAgentConfigInput | null;
  readonly traceparent?: string | null;
  readonly knobs?: Readonly<Record<string, unknown>>;
  readonly hooks?: HookRunScope | null;
  readonly steerDelivery?: IAiSteerDelivery | null;
  /** The session's side of compaction: turn boundaries and what is stored. */
  readonly compaction?: IAiCompactionHost | null;
};

function isIdentity(value: string | AiAgentIdentity): value is AiAgentIdentity {
  return typeof value !== "string";
}

export class AiAgent extends AiSubscriptions<AiEventSink> {
  private readonly agentIdentity: AiAgentIdentity;

  private client: IAiGenerator | null;
  private files: IAiFileResolver | null = null;

  private readonly configured: AiAgentConfig;

  private readonly agentDefaults: AiAgentDefaults;

  private readonly clock: Clock;

  private readonly ids: IdFactory;

  private tools: IAiToolRuntime | null;

  private readonly skillsTaken = new SkillsTaken();

  private readonly catalog: AiCatalog | null;
  private readonly progressive: boolean;
  private readonly clientQuestions = true;

  private readonly unforcedModels = new Set<string>();

  private person: AiApprover | null;

  private readonly redact: ((text: string) => string) | null;
  private readonly prompts: IPromptSource | null;

  private pricer: IAiPricer | null;

  private readonly memory: AiAgentMemory | null;

  private ownGraph: AiGraph | null;

  private ownHarness: IAiHarness | null;

  private readonly commit: AiEventSink | null;

  private readonly assignmentList: readonly AgentAssignment[];

  private jobHost: IAiJobHost | null;

  private readonly ownJobHost: boolean;

  private readonly subscribers: AiEventSink[] = [];

  private readonly hookDispatcher = new HookDispatcher();

  private registered: [AiEventSink, AiEventSink][] = [];

  private readonly operations: ByHandOperations;

  constructor(identity: string | AiAgentIdentity, options: AiAgentOptions) {
    super();
    this.agentIdentity = isIdentity(identity) ? identity : AiAgentIdentitySchema.parse({ id: identity, name: identity });
    this.client = options.client ?? null;
    const settings = options.settings ?? {};
    const given = AiAgentConfigSchema.parse(settings);
    const base = AiAgentConfigSchema.parse({ generation: { text: textSelection({ model: options.model }) } });
    const configured = aiAgentConfigOverriddenBy(base, given);
    this.configured = configured;
    const approvals = resolveApprovalSettings(configured.approvals);
    const routing = resolveRoutingSettings(configured.routing);
    this.agentDefaults = AiAgentDefaultsSchema.parse({
      model: configured.generation?.text?.model ?? options.model,
      instructions: options.instructions ?? null,
      note: options.note ?? null,
      enabled: configured.tools?.enabled ?? null,
      toolAccess: configured.tools?.access ?? null,
      skills: [...(options.skills ?? [])],
      budget: resolveLoopBudget(configured.budget),
      settings: aiAgentConfigKnobs(configured),
      routing: routing.mode,
      routingModel: routing.model,
      autoApprove: approvals.autoApprove,
      permissions: configured.permissions ?? AiPermissionSettingsSchema.parse({}),
      onDeny: approvals.onDeny,
      operations: configured.operations ?? OperationsSettingsSchema.parse({}),
      wait: configured.wait ?? {},
    });
    this.clock = options.clock ?? systemClock;
    this.ids = options.ids ?? newId;
    const skills = options.skills ?? [];
    this.tools = runtimeOf(options.tools);
    const loadedLater = onDemand(skills);
    if (loadedLater.length > 0) {
      this.tools = withOwnTools(this.tools, skillsRuntime(loadedLater, this.skillsTaken));
    }
    this.progressive = options.progressive === true;
    const source = options.catalog ?? (this.progressive ? { servers: () => [] } : null);
    this.catalog = source === null ? null : new AiCatalog(source, this.progressive);
    if (this.catalog !== null) {
      this.tools = withOwnTools(this.tools, this.catalog.runtime());
    }
    this.jobHost = options.jobs ?? null;
    this.ownJobHost = options.jobs === undefined;
    const assignments = options.assignments ?? options.delegates ?? [];
    checkAssignments(this.agentIdentity.id, assignments);
    this.assignmentList = assignments;
    if (assignments.length > 0) {
      this.tools = withOwnTools(this.tools, new AgentAssignmentRuntime({ approver: () => this.person }, assignments));
    }
    this.person = options.approver ?? null;
    this.redact = options.redact ?? null;
    this.prompts = options.prompts ?? null;
    this.pricer = options.pricer ?? null;
    this.memory = options.memory ?? null;
    const harness = options.harness ?? null;
    const graph = options.graph ?? null;
    if (harness !== null && !harness.capabilities.graph) {
      if (graph !== null) {
        throw new Error(`harness_has_no_graph: ${harness.name} runs its own loop, so \`graph\` has no meaning`);
      }
      if (routing.mode !== AiGraphRouting.Rules) {
        throw new Error(`harness_has_no_graph: ${harness.name} has no graph to route, so routing stays \`rules\``);
      }
    }
    if (harness !== null && configured.wait?.suspend === true && !harness.capabilities.suspend) {
      throw new Error(`harness_cannot_suspend: ${harness.name} cannot stop a turn for a person and take it up again`);
    }
    this.ownGraph = graph;
    this.ownHarness = harness;
    this.commit = options.commit ?? null;
    this.operations = new ByHandOperations({
      agentId: this.agentIdentity.id,
      defaults: this.agentDefaults,
      prompts: this.prompts,
      redact: this.redact,
      ids: this.ids,
      clock: this.clock,
      subscribers: this.subscribers,
      client: () => this.defaultClient(),
    });
  }

  get identity(): AiAgentIdentity {
    return this.agentIdentity;
  }

  get settings(): AiAgentConfig {
    return this.configured;
  }

  get defaults(): AiAgentDefaults {
    return this.agentDefaults;
  }

  private closer(): AiNode {
    return this.ownGraph !== null ? this.ownGraph.closer : CLOSE;
  }

  async contextFrom(
    messages: readonly AiMessage[],
    options: { model?: string | null; conversationId?: string | null; title?: string | null } = {},
  ): Promise<AiAgentContext | AiCallError> {
    const model = options.model ?? this.agentDefaults.model;
    const values = { ...this.agentDefaults.settings };
    const settings = await this.harness.textSettings?.(model, values) ?? await this.defaultClient().textSettings(model, values);
    if (isAiCallError(settings)) {
      return settings;
    }
    let sent = named(messages, this.ids);
    let users = userIndexes(sent);
    if (users.length === 0) {
      return aiCallError({
        kind: AiCallErrorKind.Request,
        code: AiErrorCode.InvalidContext,
        message: "a history has a user message",
        retryable: false,
      });
    }
    if (options.title) {
      const record = AiTitledExtension.schema.parse({
        node: "given",
        text: options.title,
        address: "given",
        usage: AiUsageSchema.parse({ inputTokens: 0, outputTokens: 0 }),
      });
      const at = users[users.length - 1] as number;
      sent = [...sent.slice(0, at), stepMessage([record], { id: this.ids() }), ...sent.slice(at)];
      users = userIndexes(sent);
    }
    try {
      const lifted = aiContextSettingsLifted(settings, this.agentDefaults.operations);
      const turn = AiTurnContextSchema.parse({
        turnId: this.ids(),
        messages: sent.slice(users[users.length - 1] as number),
        settings: lifted,
        startedAt: this.clock.now(),
      });
      return AiAgentContextSchema.parse({
        messages: sent,
        settings: lifted,
        conversationId: options.conversationId ?? null,
        skills: this.agentDefaults.skills,
        turn,
        budget: this.agentDefaults.budget,
      });
    } catch (error) {
      return aiCallError({
        kind: AiCallErrorKind.Request,
        code: AiErrorCode.InvalidContext,
        message: describe(error),
        retryable: false,
      });
    }
  }


  async title(input: AiAgentContext | AiOperationInput, given: Record<string, unknown> = {}): Promise<AiTitle | AiCallError> {
    return this.operations.title(input, given);
  }

  async summarize(input: AiAgentContext | AiOperationInput, given: Record<string, unknown> = {}): Promise<AiSummary | AiCallError> {
    return this.operations.summarize(input, given);
  }

  async compact(
    context: AiAgentContext,
    options: { readonly instructions?: string | null; readonly stop?: Promise<string>; readonly host?: IAiCompactionHost | null } = {},
  ): Promise<CompactionOutcome> {
    return this.operations.compact(context, options);
  }

  async factExtraction(
    input: AiAgentContext | AiOperationInput,
    given: Record<string, unknown> = {},
  ): Promise<AiFacts | AiCallError> {
    return this.operations.factExtraction(input, given);
  }

  async commitSummary(diff: string, given: Record<string, unknown> = {}): Promise<AiCommitSummary | AiCallError> {
    return this.operations.commitSummary(diff, given);
  }

  async turnSummary(input: AiAgentContext | AiOperationInput, given: Record<string, unknown> = {}): Promise<AiTurnSummary | AiCallError> {
    return this.operations.turnSummary(input, given);
  }

  async classify(
    input: AiAgentContext | AiOperationInput,
    options: { labels: readonly string[] } & Record<string, unknown>,
  ): Promise<AiClassification | AiCallError> {
    return this.operations.classify(input, options);
  }

  async decide(
    question: string,
    options: { context?: AiAgentContext | AiOperationInput | null } & Record<string, unknown> = {},
  ): Promise<AiDecision | AiCallError> {
    return this.operations.decide(question, options);
  }

  get generator(): IAiGenerator {
    return this.defaultClient();
  }

  private defaultClient(): IAiGenerator {
    if (this.client === null) {
      this.client = defaultClient();
    }
    return this.client;
  }

  resolveFilesWith(resolver: IAiFileResolver | null): void {
    this.files = resolver;
  }

  get harness(): IAiHarness {
    if (this.ownHarness === null) {
      this.ownHarness = new InternalHarness(this.graph);
    }
    return this.ownHarness;
  }

  get graph(): AiGraph {
    const graph: AiGraph = this.ownGraph ?? DEFAULT_GRAPH;
    this.ownGraph = graph;
    return graph;
  }

  get approver(): AiApprover | null {
    return this.person;
  }

  get jobs(): IAiJobHost {
    if (this.jobHost === null) {
      this.jobHost = new AiJobs();
    }
    return this.jobHost;
  }

  deliverJob(job: AiJobRecord, previous?: AiAgentResponse): AiAgentRun {
    return this.request(jobResultText(job), { previous: previous ?? null });
  }

  get configuredAssignments(): readonly AgentAssignment[] {
    return Object.freeze(this.assignmentList.map(assignment => Object.freeze({ ...assignment })));
  }
  /** @deprecated Use configuredAssignments. */
  get configuredDelegates(): readonly AgentAssignment[] { return this.configuredAssignments; }
  get subagentDepth(): number { return subagentDepthOf(this.assignmentList); }
  /** @deprecated Use subagentDepth. */
  get delegationDepth(): number { return this.subagentDepth; }

  approveWith(approver: AiApprover | null): void {
    this.person = approver;
  }

  withCommit(commit: AiEventSink | null): AiAgent {
    const copy = Object.create(this) as AiAgent;
    Object.defineProperty(copy, "commit", { value: commit, writable: false, enumerable: true });
    return copy;
  }

  withPermissions(permissions: AiPermissionSettings): AiAgent {
    const copy = Object.create(this) as AiAgent;
    Object.defineProperty(copy, "configured", { value: AiAgentConfigSchema.parse({ ...this.configured, permissions }) });
    Object.defineProperty(copy, "agentDefaults", { value: AiAgentDefaultsSchema.parse({ ...this.agentDefaults, permissions }) });
    return copy;
  }

  withToolRuntime(runtime: IAiToolRuntime, { skills = false, clientQuestions = this.clientQuestions }: {
    readonly skills?: boolean;
    readonly clientQuestions?: boolean;
  } = {}): AiAgent {
    const copy = Object.create(this) as AiAgent;
    const loadedLater = skills ? onDemand(this.agentDefaults.skills) : [];
    Object.defineProperty(copy, "tools", { value: loadedLater.length === 0 ? runtime : withOwnTools(runtime, skillsRuntime(loadedLater, this.skillsTaken)) });
    Object.defineProperty(copy, "catalog", { value: null });
    Object.defineProperty(copy, "progressive", { value: false });
    Object.defineProperty(copy, "clientQuestions", { value: clientQuestions });
    return copy;
  }

  withHarness(harness: IAiHarness): AiAgent {
    const copy = Object.create(this) as AiAgent;
    Object.defineProperty(copy, "ownHarness", { value: harness, writable: true });
    return copy;
  }

  priceWith(pricer: IAiPricer | null): void {
    this.pricer = pricer;
  }

  protected add(handler: AiEventSink, sink: AiEventSink): AiEventSink {
    this.subscribers.push(sink);
    this.registered.push([handler, sink]);
    return handler;
  }

  onHook(event: HookEventName | string, handler: HookHandler, options: HookOptions = {}): string {
    return this.hookDispatcher.register(hookInputOf(HookKind.Observe, event, handler, options)).id;
  }

  gate(event: HookEventName | string, handler: HookHandler, options: HookOptions = {}): string {
    return this.hookDispatcher.register(hookInputOf(HookKind.Gate, event, handler, options)).id;
  }

  offHook(id: string): boolean {
    return this.hookDispatcher.unregister(id);
  }

  useHooks(dispatcher: HookDispatcher | null): void {
    this.hookDispatcher.inherit(dispatcher);
  }

  offEvent(handler: AiEventSink): boolean {
    const mine = this.registered.filter(([given]) => given === handler).map(([, sink]) => sink);
    this.registered = this.registered.filter(([given]) => given !== handler);
    for (const sink of mine) {
      const at = this.subscribers.indexOf(sink);
      if (at >= 0) {
        this.subscribers.splice(at, 1);
      }
    }
    return mine.length > 0;
  }

  request(input: string | AiMessage, options: AiRequestOptions = {}): AiAgentRun {
    let previous = options.previous ?? null;
    let context: ModelInput | null = null;
    const given = options.context ?? null;
    if (given !== null && isResponse(given)) {
      if (previous === null) {
        previous = given;
      } else {
        context = given.context;
      }
    } else {
      context = given;
    }
    const turnId = options.turnId || this.ids();
    const createdAt = this.clock.now();
    let caller = options.caller ?? null;
    if (caller === null && typeof input !== "string") {
      caller = input.caller;
    }
    const [request, configured] = this.asked({
      turnId,
      input,
      previous,
      context,
      instructions: options.instructions ?? null,
      model: options.model ?? null,
      tools: options.tools ?? null,
      caller,
      conversationId: options.conversationId ?? null,
      stream: options.stream ?? true,
      metadata: options.metadata ?? null,
      settings: options.settings ?? null,
      knobs: options.knobs ?? {},
      recall: options.recall ?? null,
    });
    return this.runTurn(request, {
      turnId,
      createdAt,
      configured,
      model: options.model ?? null,
      stream: options.stream ?? true,
      seq: options.seq ?? 0,
      traceparent: options.traceparent ?? null,
      approver: options.approver ?? null,
      jobs: options.jobs,
      assignmentRunner: options.assignmentRunner ?? null,
      delegateRunner: options.assignmentRunner ? null : options.delegateRunner ?? null,
      hooks: options.hooks ?? null,
      steerDelivery: options.steerDelivery ?? null,
      compaction: options.compaction ?? null,
    });
  }

  resume(
    messages: readonly AiMessage[],
    suspension: AiSuspension,
    resolutions: readonly AiResolution[] = [],
    options: AiResumeOptions = {},
  ): AiAgentRun {
    const sent = [...messages];
    const startAt = suspension.turnStart;
    const user = startAt >= 0 && startAt < sent.length ? (sent[startAt] as AiMessage) : null;
    const [request, configured] = this.asked({
      turnId: suspension.turnId,
      input: user !== null ? user : "",
      previous: null,
      context: null,
      instructions: options.instructions ?? null,
      model: options.model ?? null,
      tools: options.tools ?? null,
      caller: options.caller ?? suspension.caller,
      conversationId: suspension.conversationId,
      stream: options.stream ?? true,
      metadata: options.metadata ?? null,
      settings: options.settings ?? null,
      knobs: options.knobs ?? {},
      recall: null,
    });
    const resumed: AiResumption = { suspension, messages: sent, resolutions: [...resolutions] };
    const cancellation = new AiCancellation();
    if (abandons(resumed)) {
      const giveUp = resumed.resolutions.find((r) => aiResolutionKind(r) === "cancel") as AiCancelResume;
      cancellation.cancel(giveUp.reason);
    }
    return this.runTurn(request, {
      turnId: suspension.turnId,
      createdAt: suspension.startedAt,
      configured,
      model: options.model ?? null,
      stream: options.stream ?? true,
      resumed,
      cancellation,
      seq: suspension.seq,
      traceparent: options.traceparent ?? null,
      hooks: options.hooks ?? null,
      steerDelivery: options.steerDelivery ?? null,
      compaction: options.compaction ?? null,
    });
  }

  private asked(args: {
    turnId: string;
    input: string | AiMessage;
    previous: AiAgentResponse | null;
    context: ModelInput | null;
    instructions: string | null;
    model: string | null;
    tools: readonly string[] | null;
    caller: AiCaller | null;
    conversationId: string | null;
    stream: boolean;
    metadata: Readonly<Record<string, string>> | null;
    settings: AiAgentConfigInput | null;
    knobs: Readonly<Record<string, unknown>>;
    recall: AiRecall | null;
  }): [AiAgentRequest | AiCallError, AiAgentConfig] {
    let over: AiAgentConfig | null = null;
    let unusable: unknown = null;
    try {
      over = args.settings !== null ? AiAgentConfigSchema.parse(args.settings) : null;
    } catch (error) {
      unusable = error;
    }
    const configured = aiAgentConfigNarrowedBy(this.configured, over);
    let request: AiAgentRequest | AiCallError;
    try {
      if (unusable !== null) {
        throw unusable;
      }
      request = AiAgentRequestSchema.parse({
        turnId: args.turnId,
        input: args.input,
        previous: args.previous,
        context: args.context,
        instructions: args.instructions,
        model: args.model !== null ? args.model : (over?.generation?.text?.model ?? null),
        tools: args.tools !== null ? [...args.tools] : (over?.tools?.enabled ?? null),
        toolAccess: over?.tools?.access ?? null,
        budget: over?.budget !== undefined ? resolveLoopBudget(configured.budget) : null,
        routing: over?.routing?.mode ?? null,
        routingModel: over?.routing?.model ?? null,
        operations: over?.operations !== undefined ? configured.operations : null,
        caller: args.caller,
        autoApprove: over?.approvals?.autoApprove ?? null,
        permissions: over?.permissions !== undefined && Object.keys(over.permissions).length > 0 ? over.permissions : null,
        suspend: over?.wait?.suspend ?? null,
        conversationId: args.conversationId,
        stream: args.stream,
        metadata: { ...args.metadata },
        settings: { ...(over !== null ? aiAgentConfigKnobs(over) : {}), ...args.knobs },
        recall: args.recall,
      });
    } catch (error) {
      request = aiCallError({
        kind: AiCallErrorKind.Request,
        code: AiErrorCode.InvalidRequest,
        message: describe(error),
        retryable: false,
      });
    }
    return [request, configured];
  }

  private runTurn(
    initial: AiAgentRequest | AiCallError,
    options: {
      turnId: string;
      createdAt: Date;
      configured: AiAgentConfig;
      model: string | null;
      stream: boolean;
      resumed?: AiResumption | null;
      cancellation?: AiCancellation | null;
      seq?: number;
      traceparent?: string | null;
      approver?: AiApprover | null;
      jobs?: IAiJobHost | null;
      assignmentRunner?: IAgentAssignmentRunner | null;
      delegateRunner?: LegacyAssignmentRunner | null;
      hooks?: HookRunScope | null;
      steerDelivery?: IAiSteerDelivery | null;
      compaction?: IAiCompactionHost | null;
    },
  ): AiAgentRun {
    const { turnId, createdAt, configured, stream } = options;
    const resumed = options.resumed ?? null;
    const cancellation = options.cancellation ?? new AiCancellation();
    const steering = new AiSteering();
    const later: Record<string, AiSettle> = {};
    let turnHooks: TurnHooks | null = null;
    let request = initial;
    let turnJobs: AiTurnJobs | null = null;

    const body = async (sinks: readonly AiEventSink[], runHooks: readonly HookInput[]): Promise<AiAgentResponse> => {
      const approvals = resolveApprovalSettings(configured.approvals);
      const tools = resolveToolSettings(configured.tools);
      const step = aiGraphStep({
        agent: this.agentIdentity,
        generator: this.defaultClient(),
        files: this.files,
        clock: this.clock,
        ids: this.ids,
        emit: new AiEmitter({
          agentId: this.agentIdentity.id,
          turnId,
          clock: this.clock,
          sinks: [...this.subscribers, ...sinks],
          commit: this.commit,
          seq: options.seq ?? 0,
        }),
        stream,
        cancellation,
        steering,
        steerDelivery: options.steerDelivery ?? null,
        compaction: options.compaction ?? null,
        serveTools: startServing,
        tools: this.tools,
        catalog: this.catalog,
        progressive: this.progressive,
        clientQuestions: this.clientQuestions,
        skillsTaken: this.skillsTaken,
        approver: options.approver ?? this.person,
        redact: this.redact,
        prompts: this.prompts,
        pricer: this.pricer,
        onDeny: approvals.onDeny ?? "end_turn",
        promptCaching: configured.generation?.promptCaching !== false,
        cachePrefixPoints: configured.generation?.cachePrefixPoints ?? null,
        cacheTtl: configured.generation?.cacheTtl ?? null,
        thinkingTags: configured.generation?.thinkingTags === true,
        recovery: resolveRecoverySettings(configured.generation?.recovery),
        approvalTimeout: approvals.approvalTimeout,
        unforcedModels: this.unforcedModels,
        askTimeout: approvals.askTimeout,
        maxConcurrentTools: tools.maxConcurrent,
        maxToolAttempts: tools.maxAttempts,
      });
      const asked = isCallError(request) ? null : request;
      const host = options.jobs === undefined ? this.jobs : options.jobs;
      if (host !== null) {
        turnJobs = new AiTurnJobs(host, step.emit, options.jobs === undefined && this.ownJobHost ? steering : null);
        step.jobs = turnJobs;
      }
      step.assignments = options.assignmentRunner ?? null;
      step.delegates = options.delegateRunner ?? null;
      let dispatcher = this.hookDispatcher;
      if (runHooks.length > 0) {
        dispatcher = new HookDispatcher({ parent: this.hookDispatcher });
        for (const hook of runHooks) {
          dispatcher.register(hook);
        }
      }
      const scope = options.hooks ?? null;
      const hooks = new TurnHooks({
        dispatcher,
        context: { sessionId: scope?.sessionId ?? null, tenant: scope?.tenant ?? HOOK_DEFAULT_TENANT, turnId },
        now: () => this.clock.now(),
        seq: () => step.emit.seq || null,
        record: hookRecorderFor(step.emit),
        subagent: scope?.subagent ?? scope?.delegate ?? null,
        deferTurnEndNotification: scope?.deferTurnEndNotification,
      });
      turnHooks = hooks;
      step.hooks = hooks;
      step.emit.addSink(new HookBridge(hooks).sink);
      for (const before of scope?.events ?? []) {
        hooks.emit(before.event, before.fields);
      }
      step.emit.bind(asked !== null ? conversationOf(asked, turnId) : turnId);
      step.emit.bindCaller(asked !== null ? asked.caller : null);
      let ranOn = (asked !== null ? asked.model : options.model) || this.agentDefaults.model;
      if (typeof ranOn !== "string") {
        ranOn = this.agentDefaults.model;
      }
      const model = ranOn;

      const ended = async (
        status: AiTurnOutcome,
        error: AiCallError | null,
        result: AiGraphResult | null = null,
        cause: AiTurnCause | null = null,
      ): Promise<AiAgentResponse> =>
        await end({
          agent: this.agentIdentity,
          turnId,
          model,
          status,
          createdAt,
          step,
          context: result !== null ? result.context : null,
          error,
          exhaustedBy: result !== null ? result.exhaustedBy : null,
          reason: result !== null ? result.reason : null,
          previousId: asked !== null && asked.previous !== null ? asked.previous.id : null,
          metadata: asked !== null ? asked.metadata : null,
          suspension: result !== null ? result.suspension : null,
          cause: cause ?? (result !== null ? result.cause : null),
        });

      const refused = async (error: AiCallError, stage: AiRefusalStage): Promise<AiAgentResponse> => {
        console.warn(`turn ${turnId}: request refused at ${stage} (${error.code}) on ${model}: ${error.message}`);
        await emitRefused(step, error, stage, model, asked);
        const cause = safeCause(() => causeOfError(error, { source: `request.${stage}` }), { where: "agent.refused" });
        return await ended(AiTurnOutcome.Failed, error, null, cause);
      };

      if (isCallError(request)) {
        return await refused(request, AiRefusalStage.Arguments);
      }
      const accepted: AiAgentRequest = request;
      let began = resumed !== null;
      let spend: AiTurnSpend = resumed !== null ? resumed.suspension.spend : AiTurnSpendSchema.parse({});

      const watched = (event: AiAgentEvent): void => {
        if (event.kind === AiAgentEventKind.TurnStarted || event.kind === AiAgentEventKind.TurnResumed) {
          began = true;
        } else if (event.kind === AiAgentEventKind.ModelRequested) {
          spend = aiTurnSpendWithStep(spend);
        } else if (event.kind === AiAgentEventKind.ModelGenerated) {
          spend = aiTurnSpendWithUsage(spend, event.generation.usage);
        } else if (event.kind === AiAgentEventKind.ToolStarted) {
          spend = aiTurnSpendWithToolCalls(spend, 1);
        }
      };
      step.emit.addSink(watched);
      let result: AiGraphResult;
      try {
        const runtime = this.tools;
        const opened = runtime !== null && typeof runtime.open === "function" ? runtime : null;
        if (opened !== null) {
          await opened.open?.();
        }
        try {
          const started = await start({ defaults: this.agentDefaults, request: accepted, at: this.clock.now(), step, resumed, textSettings: this.harness.textSettings?.bind(this.harness) });
          if (isAiRefused(started)) {
            return await refused(started.error, started.stage);
          }
          if (resumed === null) {
            result = await this.harness.run(started, step, { closer: this.closer() });
          } else if (!this.harness.capabilities.suspend) {
            const error = aiCallError({
              kind: AiCallErrorKind.Request,
              code: AiErrorCode.HarnessCannotSuspend,
              message: `${this.harness.name} cannot take up a suspended turn`,
              retryable: false,
            });
            return await refused(error, AiRefusalStage.Arguments);
          } else {
            result = await (this.harness as IAiSuspendingHarness).resume(started, step, {
              closer: this.closer(),
              start: resumed.suspension.node,
            });
          }
        } finally {
          if (opened !== null) {
            if (turnJobs !== null && turnJobs.hasDetached) {
              const closeRuntime = () => opened.aclose?.();
              void turnJobs.waitDone().then(closeRuntime, closeRuntime);
            } else {
              await opened.aclose?.();
            }
          }
        }
      } catch (error) {
        if (error instanceof AiToolsUnavailable) {
          const unavailable = aiCallError({
            kind: AiCallErrorKind.Transport,
            code: AiErrorCode.ToolsUnavailable,
            message: error.message,
            retryable: true,
          });
          return await refused(unavailable, AiRefusalStage.Tools);
        }
        if (began) {
          await announceAbort(step, spend, error);
        }
        step.cancellation.cancel("the run failed");
        await Promise.allSettled(step.deferred);
        throw error;
      }
      const response = await ended(result.status, result.error, result);
      if (step.deferred.length > 0) {
        later.settle = settler(step);
      }
      return response;
    };

    const run = async (sinks: readonly AiEventSink[], runHooks: readonly HookInput[]): Promise<AiAgentResponse> => {
      let query = "";
      if (this.memory !== null && resumed === null && !isCallError(request)) {
        query = textOf(request.input);
        request = { ...request, input: await recalled(this.memory, request.input) };
      }
      const attributes = { "agent_kit.agent.id": this.agentIdentity.id, "agent_kit.turn.id": turnId };
      const [response, traced] = await span(
        "agent.run",
        attributes,
        async (current): Promise<[AiAgentResponse, string | null]> => {
          let answered: AiAgentResponse;
          try {
            answered = await body(sinks, runHooks);
          } finally {
            turnJobs?.close();
            await (turnHooks as TurnHooks | null)?.settle();
          }
          current.set("agent_kit.turn.status", answered.status);
          if (answered.cause !== null) {
            current.set("agent_kit.turn.cause", answered.cause.code);
            current.set("agent_kit.turn.cause_category", answered.cause.category);
            current.set("agent_kit.turn.cause_source", answered.cause.source);
          }
          return [answered, traceId()];
        },
        options.traceparent ?? null,
      );
      if (this.memory !== null && query && response.status === AiTurnOutcome.Completed) {
        await remember(this.memory, query, aiAgentResponseOutputText(response));
      }
      return traced !== null ? { ...response, traceId: traced } : response;
    };

    return new AiAgentRun(turnId, run, cancellation, later, steering);
  }
}
