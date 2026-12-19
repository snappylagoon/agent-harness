/**
 * `AiAgent`: an identity and its defaults, and `request()`, which is to an agent what `AiClient.text()` is to a model.
 *
 *     const agent = new AiAgent("triage", { model: "ollama:qwen3.5:9b", tools: builtinTools(root) });   // the default client
 *     const own = new AiAgent("triage", { client, model: "ollama:qwen3.5:9b", tools: builtinTools(root) });
 *     const response = await agent.request("Why did checkout fail at 09:12?");
 *     const again = await agent.request("And before it?", { context: response.context });   // a context is the history
 *     new AiAgent("triage", { model, tools: [lookup, writeNote] });   // functions declared with tool(...)
 *     console.log(response.status, aiAgentResponseOutputText(response));
 *
 * `request()` sends nothing: it draws the turn's id, freezes its arguments into an `AiAgentRequest`, and returns the run. A
 * bad argument is refused when the run starts, as a `failed` response, never thrown. One agent serves any number of
 * requests at a time; each run has its own cancel, and they share only the defaults and the agent's subscribers.
 *
 * The identity is an id, its name defaulting to it, or an `AiAgentIdentity`. Tools: `tools` is the runtime they run in
 * (`builtinTools(root)`, any `IAiToolRuntime`); `settings.tools.enabled` narrows them to the names this agent may call, and
 * without one it may call every tool the runtime serves. `approver` is the person, for any ask: it says yes or no before each
 * write-capable call (a `boolean` is enough, by the caller), within `approvalTimeout` seconds (90; `null` waits as long as it
 * takes), and answers the model's `ask_user_question` questions (with an `AiAnswer`), which are offered only when there is
 * one. A decline ends the turn `canceled`; no answer in time, or an approver that throws, ends it `failed`. Without an
 * approver, the tools that need approval are not offered at all, unless `autoApprove` allows them for a user. Nobody
 * answering a question within `askTimeout` seconds (`null` waits as long as it takes) is told to the model, and the run goes
 * on.
 *
 * **A turn that waits for a person.** With `wait: { suspend: true }` (`settings`), a turn that needs an approval or an answer
 * nobody here can give in time *suspends*: the run returns a response with status `suspended` and a `suspension` (where it
 * stopped, what it waits on), its calls left open. `resume(messages, suspension, resolutions)` takes it up again, in any
 * process, from the transcript and the suspension alone: an `AiAnswer`, `AiExpired` or `AiCancelResume`. The time waited is
 * held, not spent.
 *
 * Three ways a request goes wrong, and each has one answer. A request that cannot start is a returned `failed` response and
 * one `request.refused` event. A model or tool that fails is a returned `failed` response, with `model.failed` or
 * `tool.result` and `turn.ended` carrying the error. A graph that breaks (`AiGraphError`) or a `commit` sink that refuses an
 * event (`AiCommitError`) is thrown out of the run: the turn is announced `turn.ended` `failed` first, as far as the
 * observers can still be told. `commit` is the one sink a commit event must reach before anything else sees it; see
 * `events/Emitter.ts`.
 *
 * Where Python took `**knobs` and `**given`, TS takes a `knobs` / `given` record in the options.
 */

import type { z } from "zod";

import { AiCallErrorKind } from "@agent-harness/core/Errors";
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
import { aiCallError, textSelection } from "@agent-harness/core/generation/index";
import type { ModelInput } from "./records/ModelInput";
import { span, traceId } from "@agent-harness/core/Tracing";
import type { AiClassification, AiDecision, AiFacts, AiSummary, AiTitle, AiTurnSummary } from "@agent-harness/core/operations/index";
import type { AiOperationInput } from "@agent-harness/core/operations/Inputs";
import type { AiSkill } from "./skills/Skill";
import type { AiApprover } from "./tools/Approval";
import { AiDelegateRuntime, checkDelegates, delegationDepthOf } from "./Delegates";
import type { IAiDelegateRunner } from "./Delegates";
import { AiTurnJobs } from "./Jobs";
import { AiJobs } from "./tools/JobsMemory";
import { jobResultText } from "./tools/Jobs";
import type { AiJobRecord, IAiJobHost } from "./tools/Jobs";
import type { AiDelegate } from "./Delegates";
import { runtimeOf } from "./tools/Compose";
import type { AiTools } from "./tools/Compose";
import { AiToolsUnavailable } from "./tools/Contract";
import type { IAiToolRuntime } from "./tools/Contract";
import { withOwnTools } from "./tools/Own";
import type { AiAgentIdentity } from "./AgentIdentity";
import { AiAgentIdentitySchema } from "./AgentIdentity";
import { ByHandOperations } from "./operations/ByHand";
import type { CompactionOutcome } from "./default/nodes/Summarize";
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

/** What a caller may give as settings: the config as it is written, before its defaults and groups are filled in. */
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

/** What `AiAgent` is built with: the Python constructor's keyword arguments. */
export type AiAgentOptions = {
  /** The agent's text model, a `<provider>:<model>` address: the base of `generation.text.model`. */
  readonly model: string;
  /** The client; none: the default client for the known providers, built on the first request. */
  readonly client?: IAiGenerator | null;
  readonly instructions?: string | null;
  /** A fact told in each turn's user message when it changed, never in the system text (`TurnNote.ts`). */
  readonly note?: AiTurnNotes | null;
  readonly tools?: AiTools | null;
  /** The MCP servers a session may load tools from on demand (`Catalog.ts`): the tools of an `on_demand` one wait for `load_tools`. */
  readonly catalog?: ICatalogSource | null;
  readonly approver?: AiApprover | null;
  readonly skills?: readonly AiSkill[];
  readonly settings?: AiAgentConfig | Readonly<Record<string, unknown>> | null;
  /** The operations' text goes through it first: the platform hands in its PII scrubber. */
  readonly redact?: ((text: string) => string) | null;
  /** Where an operation's prompt comes from when the settings carry none (precedence: settings, this, the built-in default). */
  readonly prompts?: IPromptSource | null;
  readonly clock?: Clock;
  readonly ids?: IdFactory;
  readonly graph?: AiGraph | null;
  readonly harness?: IAiHarness | null;
  readonly commit?: AiEventSink | null;
  readonly pricer?: IAiPricer | null;
  readonly memory?: AiAgentMemory | null;
  /**
   * Agents this one can call, each as a tool (`Delegates.ts`): the delegate gets the task and answers; its writes ask this
   * agent's person, it has a budget of its own, and the stack of agents is limited in depth.
   */
  readonly delegates?: readonly AiDelegate[];
  /**
   * Where background tools start their jobs (`tools/Jobs.ts`). Left out, the agent keeps an in-memory host, and the result of
   * a job that settles while its turn runs is said to the model. A host given here delivers on its own (a session's does).
   */
  readonly jobs?: IAiJobHost;
};

/** What `request()` takes beside the input: the Python keyword arguments (`**knobs` is `knobs`). */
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
  /** For a caller that keeps the turn's record itself (a session): the turn is its own. */
  readonly turnId?: string | null;
  /** The caller's events before the loop took `seq` 1 to `seq`, so the loop's first event is `seq + 1`. */
  readonly seq?: number;
  readonly traceparent?: string | null;
  /** Who answers this request's asks, instead of the agent's own approver: how a lead lends its person to a delegate. */
  readonly approver?: AiApprover | null;
  /** The job host for this request, instead of the agent's (it delivers on its own); `null`: background tools run inline. */
  readonly jobs?: IAiJobHost | null;
  /** What runs a delegate in a child session for this request (`Delegates.ts`); `null` or left out: in memory. */
  readonly delegateRunner?: IAiDelegateRunner | null;
  /** What the caller's store found for the turn: the candidates a `memory_recall` node chooses from. */
  readonly recall?: AiRecall | null;
  /** Whom the turn's hook payloads are about, and what happened before the loop began (a session). Left out: no session, the default tenant. */
  readonly hooks?: HookRunScope | null;
  /** Any text knob, as `text()` takes them. */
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
  /** As for `request`: whom the hook payloads are about. */
  readonly hooks?: HookRunScope | null;
};

function isIdentity(value: string | AiAgentIdentity): value is AiAgentIdentity {
  return typeof value !== "string";
}

export class AiAgent extends AiSubscriptions<AiEventSink> {
  private readonly agentIdentity: AiAgentIdentity;

  // none: the default client, built on the first request
  private client: IAiGenerator | null;
  private files: IAiFileResolver | null = null;

  private readonly configured: AiAgentConfig;

  private readonly agentDefaults: AiAgentDefaults;

  private readonly clock: Clock;

  private readonly ids: IdFactory;

  // functions, runtimes or named groups: the loop holds one runtime
  private tools: IAiToolRuntime | null;

  // the skills the model took, per conversation: bound from the transcript at each turn (`skills` op `list` reads it)
  private readonly skillsTaken = new SkillsTaken();

  // the lazy catalog of MCP tools, when the host gave the servers
  private readonly catalog: AiCatalog | null;

  // routing models that refused a forced tool call, across runs
  private readonly unforcedModels = new Set<string>();

  private person: AiApprover | null;

  // the operations' text goes through it first: the platform hands in its PII scrubber
  private readonly redact: ((text: string) => string) | null;
  private readonly prompts: IPromptSource | null;

  // what each model call cost: the budget's `maxCostUsd` counts it
  private pricer: IAiPricer | null;

  // recalled into each new turn's message, and what it found saved after (`Memory.ts`)
  private readonly memory: AiAgentMemory | null;

  private ownGraph: AiGraph | null;

  private ownHarness: IAiHarness | null;

  private readonly commit: AiEventSink | null;

  private readonly delegateList: readonly AiDelegate[];

  // the host the caller gave, else the in-memory one made on first use
  private jobHost: IAiJobHost | null;

  private readonly ownJobHost: boolean;

  private readonly subscribers: AiEventSink[] = [];

  // this agent's own hooks; a shared dispatcher (`useHooks`) is its parent
  private readonly hookDispatcher = new HookDispatcher();

  private registered: [AiEventSink, AiEventSink][] = [];

  // the operations called by hand
  private readonly operations: ByHandOperations;

  constructor(identity: string | AiAgentIdentity, options: AiAgentOptions) {
    super();
    this.agentIdentity = isIdentity(identity) ? identity : AiAgentIdentitySchema.parse({ id: identity, name: identity });
    this.client = options.client ?? null;
    const settings = options.settings ?? {};
    const given = AiAgentConfigSchema.parse(settings);
    // `model` is the agent's text model: the base of `generation.text.model`, which the settings given override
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
      // the `skills` tool is the agent's own: offered whatever the grant says
      this.tools = withOwnTools(this.tools, skillsRuntime(loadedLater, this.skillsTaken));
    }
    this.catalog = options.catalog === undefined || options.catalog === null ? null : new AiCatalog(options.catalog);
    if (this.catalog !== null) {
      // `load_tools` and `list_mcps` are the agent's own: offered whatever the grant says
      this.tools = withOwnTools(this.tools, this.catalog.runtime());
    }
    this.jobHost = options.jobs ?? null;
    this.ownJobHost = options.jobs === undefined;
    const delegates = options.delegates ?? [];
    checkDelegates(this.agentIdentity.id, delegates);
    this.delegateList = delegates;
    if (delegates.length > 0) {
      // the delegates are the agent's own tools: offered whatever the grant says, and they ask the person this agent asks
      this.tools = withOwnTools(this.tools, new AiDelegateRuntime({ approver: () => this.person }, delegates));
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

  /** Everything the agent is configured with that is data: what a request starts from. */
  get settings(): AiAgentConfig {
    return this.configured;
  }

  get defaults(): AiAgentDefaults {
    return this.agentDefaults;
  }

  /** What answers the calls a turn leaves open: its graph's closer, or the kit's when no graph runs it. */
  private closer(): AiNode {
    return this.ownGraph !== null ? this.ownGraph.closer : CLOSE;
  }

  /**
   * A conversation that happened elsewhere, as a context this agent can continue: `agent.request("...", { context: await
   * agent.contextFrom(stored) })`. Its settings, skills and allowance are this agent's (the model given, else its own), and
   * the turn is the last exchange: the messages from the last user message on. An unusable history (it has no user message,
   * a tool result with no call) is the `invalid_context` error, never thrown. `title` is the conversation's title if it
   * already has one: it goes on the record, so a graph does not name it again.
   */
  async contextFrom(
    messages: readonly AiMessage[],
    options: { model?: string | null; conversationId?: string | null; title?: string | null } = {},
  ): Promise<AiAgentContext | AiCallError> {
    const settings = await this.defaultClient().textSettings(options.model ?? this.agentDefaults.model, {
      ...this.agentDefaults.settings,
    });
    if (isAiCallError(settings)) {
      return settings;
    }
    // a message with no id is given one: every message of a history has one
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
      // one source of truth: the record, which `titled()` and `notTitled()` read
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

  // ── the operations, called by hand (`ByHandOperations`) ───────────────────────

  /**
   * A title for `input` (a context, messages or text), on the model, with the prompt and settings of this agent's `title`
   * operation (those the context carries, when it is one). What the `title` node does, with no graph: usable after any
   * harness's turn. `caller`, `stop` and the operation's own arguments (`targetTokens`, `language`) are passed on.
   */
  async title(input: AiAgentContext | AiOperationInput, given: Record<string, unknown> = {}): Promise<AiTitle | AiCallError> {
    return this.operations.title(input, given);
  }

  /** A summary of `input`, as the `summarize` operation: the text and the messages it covers. It changes nothing. */
  async summarize(input: AiAgentContext | AiOperationInput, given: Record<string, unknown> = {}): Promise<AiSummary | AiCallError> {
    return this.operations.summarize(input, given);
  }

  /** Summarise `context` now (`compactContext`): the outcome says what to store. It changes nothing. */
  async compact(
    context: AiAgentContext,
    options: { readonly instructions?: string | null; readonly stop?: Promise<string> } = {},
  ): Promise<CompactionOutcome> {
    return this.operations.compact(context, options);
  }

  /**
   * What is worth keeping from `input`. Given a context, what its record already holds is not repeated, and what its turn
   * was given from memory (recalled, searched: `givenStatements`) is known, not learned, as the graph's `FactExtraction` node
   * tells it (a harness with no graph has its facts made by hand, `sessions/Around.ts`).
   */
  async factExtraction(
    input: AiAgentContext | AiOperationInput,
    given: Record<string, unknown> = {},
  ): Promise<AiFacts | AiCallError> {
    return this.operations.factExtraction(input, given);
  }

  /**
   * A short summary of one turn, for search. Given a context, it reads the turn's own messages (what the `turn_summary` node
   * reads), not the whole conversation. A harness with no graph has it made by hand (`sessions/Around.ts`).
   */
  async turnSummary(input: AiAgentContext | AiOperationInput, given: Record<string, unknown> = {}): Promise<AiTurnSummary | AiCallError> {
    return this.operations.turnSummary(input, given);
  }

  /** The one of `labels` that fits `input`. */
  async classify(
    input: AiAgentContext | AiOperationInput,
    options: { labels: readonly string[] } & Record<string, unknown>,
  ): Promise<AiClassification | AiCallError> {
    return this.operations.classify(input, options);
  }

  /** Whether the answer to `question` is yes, given `context` if it is about something. */
  async decide(
    question: string,
    options: { context?: AiAgentContext | AiOperationInput | null } & Record<string, unknown> = {},
  ): Promise<AiDecision | AiCallError> {
    return this.operations.decide(question, options);
  }

  /** The model client this agent's own calls go through (the one given, else the default one): what a host runs the side calls it starts itself on (`sessions/services/SessionSideCalls.ts`). */
  get generator(): IAiGenerator {
    return this.defaultClient();
  }

  /**
   * The client given, else the one for the known providers (`defaultClient()`): built on the first request, so an agent made
   * without one touches neither the environment nor the network until it runs.
   */
  private defaultClient(): IAiGenerator {
    if (this.client === null) {
      this.client = defaultClient();
    }
    return this.client;
  }

  /** Who follows a `stored_file` reference when a call goes out, from the next run on: for a host that keeps files (a session). */
  resolveFilesWith(resolver: IAiFileResolver | null): void {
    this.files = resolver;
  }

  /** Who runs the loop of every turn: our own graph, unless another harness was given. */
  get harness(): IAiHarness {
    if (this.ownHarness === null) {
      this.ownHarness = new InternalHarness(this.graph);
    }
    return this.ownHarness;
  }

  /** The graph every run of this agent walks: the kit's own, unless it was given another. */
  get graph(): AiGraph {
    const graph: AiGraph = this.ownGraph ?? DEFAULT_GRAPH;
    this.ownGraph = graph;
    return graph;
  }

  get approver(): AiApprover | null {
    return this.person;
  }

  /** The agent's job host: the one it was given, else an in-memory one made on first use. */
  get jobs(): IAiJobHost {
    if (this.jobHost === null) {
      this.jobHost = new AiJobs();
    }
    return this.jobHost;
  }

  /**
   * Continue the conversation with a job's end: a new request whose message is the job's result, after `previous`. For an app
   * that heard of a job that settled after its turn ended (`jobs.onSettled`) and wants the model to answer it.
   */
  deliverJob(job: AiJobRecord, previous?: AiAgentResponse): AiAgentRun {
    return this.request(jobResultText(job), { previous: previous ?? null });
  }

  /** Existing configured delegates, with immutable descriptor copies and the original agent owners. */
  get configuredDelegates(): readonly AiDelegate[] {
    return Object.freeze(this.delegateList.map(delegate => Object.freeze({ ...delegate })));
  }
  /** How many agents are stacked below this one: `0` with no delegates, else `1 +` its deepest delegate's (`Delegates.ts`). */
  get delegationDepth(): number {
    return delegationDepthOf(this.delegateList);
  }

  /**
   * Who answers what this agent asks, from the next run on: for a host that answers for every agent it runs (a session,
   * through its store) whoever built the agent.
   */
  approveWith(approver: AiApprover | null): void {
    this.person = approver;
  }

  /**
   * An agent that is this one in everything but its commit sink: the same model, tools, graph and settings, committing
   * through `commit`. For a host that runs an agent someone else built under a journal of its own (a sub-agent's session).
   * The copy reads through to this agent for what it does not set itself, so `approveWith` and `priceWith` on the copy
   * change the copy only.
   */
  withCommit(commit: AiEventSink | null): AiAgent {
    const copy = Object.create(this) as AiAgent;
    Object.defineProperty(copy, "commit", { value: commit, writable: false, enumerable: true });
    return copy;
  }

  /** Bind an authorized permission grant to a copy, keeping the original agent reusable. */
  withPermissions(permissions: AiPermissionSettings): AiAgent {
    const copy = Object.create(this) as AiAgent;
    Object.defineProperty(copy, "configured", { value: AiAgentConfigSchema.parse({ ...this.configured, permissions }) });
    Object.defineProperty(copy, "agentDefaults", { value: AiAgentDefaultsSchema.parse({ ...this.agentDefaults, permissions }) });
    return copy;
  }

  /** A trusted session owner replaces the entire tool surface before a scoped child starts. */
  withToolRuntime(runtime: IAiToolRuntime): AiAgent {
    const copy = Object.create(this) as AiAgent;
    Object.defineProperty(copy, "tools", { value: runtime });
    Object.defineProperty(copy, "catalog", { value: null });
    return copy;
  }

  /** Keep this agent's configured owners while selecting the trusted turn harness. */
  withHarness(harness: IAiHarness): AiAgent {
    const copy = Object.create(this) as AiAgent;
    Object.defineProperty(copy, "ownHarness", { value: harness, writable: true });
    return copy;
  }

  /**
   * What prices this agent's model calls, from the next run on: for a host that prices every agent it runs (a session, with
   * its tenant's price list) whoever built the agent.
   */
  priceWith(pricer: IAiPricer | null): void {
    this.pricer = pricer;
  }

  /**
   * Every subscription here covers every run of this agent, from the next one on: a run takes the list as it is when it
   * starts, so a change reaches runs not yet begun, never one in flight.
   */
  protected add(handler: AiEventSink, sink: AiEventSink): AiEventSink {
    this.subscribers.push(sink);
    this.registered.push([handler, sink]);
    return handler;
  }

  /**
   * A hook that reacts to `event` in every run of this agent, from the next on (`docs/HOOKS.md`): it cannot change the
   * outcome, a slow or failing one never slows or fails a turn. Returns the hook's id, for `offHook`.
   */
  onHook(event: HookEventName | string, handler: HookHandler, options: HookOptions = {}): string {
    return this.hookDispatcher.register(hookInputOf(HookKind.Observe, event, handler, options)).id;
  }

  /**
   * A hook that decides at `event`: one of the guardrail events (`user_prompt_submit`, `pre_tool_use`, `permission_request`,
   * `post_tool_use`, `stop`, `subagent_stop`). Several run in the order registered, and the first `block` wins. Fails closed
   * unless `options.failure` says `open`. Returns the hook's id, for `offHook`.
   */
  gate(event: HookEventName | string, handler: HookHandler, options: HookOptions = {}): string {
    return this.hookDispatcher.register(hookInputOf(HookKind.Gate, event, handler, options)).id;
  }

  /** Stop a hook of this agent by the id `onHook` or `gate` returned; `false` when it has none. */
  offHook(id: string): boolean {
    return this.hookDispatcher.unregister(id);
  }

  /**
   * Run the hooks of `dispatcher` (shared: a host's, or one several agents use) before this agent's own, for the runs that
   * begin after this. `null` stops sharing.
   */
  useHooks(dispatcher: HookDispatcher | null): void {
    this.hookDispatcher.inherit(dispatcher);
  }

  /** Stop `handler`, however it was subscribed (`onEvent`, `on`, `onTurnEnd`, ...), for the runs that begin after this. `false` when it was not subscribed. */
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

  /**
   * `turnId` and `seq` are for a caller that keeps the turn's record itself (a session): the turn is its own, and the
   * caller's events before the loop took `seq` 1 to `seq`, so the loop's first event is `seq + 1`. Left out, the turn gets a
   * new id and its events are numbered from 1. `recall` is what the caller's store found for the turn: the candidates a
   * `memory_recall` node chooses from (`records/Recall.ts`).
   */
  request(input: string | AiMessage, options: AiRequestOptions = {}): AiAgentRun {
    let previous = options.previous ?? null;
    let context: ModelInput | null = null;
    const given = options.context ?? null;
    if (given !== null && isResponse(given)) {
      // a response is the history it ended with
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
      // a message that says whom it is from is the request's caller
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
      delegateRunner: options.delegateRunner ?? null,
      hooks: options.hooks ?? null,
    });
  }

  /**
   * Take up a turn that stopped to wait for a person (`response.suspension`), with what has arrived for it.
   *
   * `messages` is the transcript the turn stopped with, its open calls open: the history, this turn's user message at
   * `suspension.turnStart`, and what the turn did since. `resolutions` are the answers (`AiAnswer`, checked against the ask
   * they answer as a hold checks them), `AiExpired` for a deadline that passed, or one `AiCancelResume` to give the turn up
   * (it ends `canceled`, its calls answered). Whatever was asked of the turn (`instructions`, `model`, `tools`, `settings`)
   * is asked again here, as it was: a resume resolves them the same way a request does. What does not arrive stays waited
   * on: the turn suspends again on it. The turn keeps its id and its event numbers, and the time it waited is not spent.
   *
   * A request that cannot be resumed (a transcript that is not this turn's, an answer to nothing, an answer that does not
   * fit, an agent that cannot suspend) is a `failed` response and one `request.refused`, never thrown, as for `request()`.
   */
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
    });
  }

  /**
   * What a request or a resume asked, frozen: the arguments as an `AiAgentRequest` (or the `invalid_request` error a badly
   * typed one is), and the settings the turn runs with, the agent's with the request's on top.
   */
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
      // settings that are not settings: the run refuses them, as it refuses any badly typed argument
      unusable = error;
    }
    // what this turn runs with: the agent's, and the request's on top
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
        // the field-by-field merge, not the raw override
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
      // a badly typed argument: the run refuses it
      request = aiCallError({
        kind: AiCallErrorKind.Request,
        code: AiErrorCode.InvalidRequest,
        message: describe(error),
        retryable: false,
      });
    }
    return [request, configured];
  }

  /**
   * The run of a request, or of a suspended turn taken up again (`resumed`): its events numbered on from `seq`, its spans in
   * the caller's trace when it gives one (`traceparent`).
   */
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
      delegateRunner?: IAiDelegateRunner | null;
      hooks?: HookRunScope | null;
    },
  ): AiAgentRun {
    const { turnId, createdAt, configured, stream } = options;
    const resumed = options.resumed ?? null;
    const cancellation = options.cancellation ?? new AiCancellation();
    const steering = new AiSteering();
    const later: Record<string, AiSettle> = {};
    // the turn's hooks, settled when its run ends
    let turnHooks: TurnHooks | null = null;
    let request = initial;
    // the turn's view of the job host, closed when the turn's run ends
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
        tools: this.tools,
        catalog: this.catalog,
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
      // a request's own host delivers on its own; so does one the agent was given. Only the agent's own is steered into the turn
      const host = options.jobs === undefined ? this.jobs : options.jobs;
      if (host !== null) {
        turnJobs = new AiTurnJobs(host, step.emit, options.jobs === undefined && this.ownJobHost ? steering : null);
        step.jobs = turnJobs;
      }
      step.delegates = options.delegateRunner ?? null;
      let dispatcher = this.hookDispatcher;
      if (runHooks.length > 0) {
        // the run's own hooks stand after the agent's and the host's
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
        delegate: scope?.delegate ?? null,
      });
      turnHooks = hooks;
      step.hooks = hooks;
      // the loop's events that are hook events fire through the bridge; what happened before the loop is fired first
      step.emit.addSink(new HookBridge(hooks).sink);
      for (const before of scope?.events ?? []) {
        hooks.emit(before.event, before.fields);
      }
      step.emit.bind(asked !== null ? conversationOf(asked, turnId) : turnId);
      step.emit.bindCaller(asked !== null ? asked.caller : null);
      let ranOn = (asked !== null ? asked.model : options.model) || this.agentDefaults.model;
      if (typeof ranOn !== "string") {
        // a badly typed `model` the request itself refused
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
        // refused before a turn began: recorded like any other end, with its label (`request.<stage>`)
        const cause = safeCause(() => causeOfError(error, { source: `request.${stage}` }), { where: "agent.refused" });
        return await ended(AiTurnOutcome.Failed, error, null, cause);
      };

      if (isCallError(request)) {
        return await refused(request, AiRefusalStage.Arguments);
      }
      const accepted: AiAgentRequest = request;
      let began = resumed !== null;
      let spend: AiTurnSpend = resumed !== null ? resumed.suspension.spend : AiTurnSpendSchema.parse({});

      // what the observers saw, for an aborted turn's last word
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
        // a runtime that holds a session: open for the run
        const opened = runtime !== null && typeof runtime.open === "function" ? runtime : null;
        if (opened !== null) {
          await opened.open?.();
        }
        try {
          const started = await start({ defaults: this.agentDefaults, request: accepted, at: this.clock.now(), step, resumed, textSettings: this.harness.textSettings?.bind(this.harness) });
          if (isAiRefused(started)) {
            // no turn began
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
            await opened.aclose?.();
          }
        }
      } catch (error) {
        if (error instanceof AiToolsUnavailable) {
          // a tool server is down: the run is `failed`, with the server's own words
          const unavailable = aiCallError({
            kind: AiCallErrorKind.Transport,
            code: AiErrorCode.ToolsUnavailable,
            message: error.message,
            retryable: true,
          });
          return await refused(unavailable, AiRefusalStage.Tools);
        }
        // a graph error, a node's bug, a client that went away: all end what was started
        if (began) {
          // `turn.ended` closes a `turn.started`, and only that
          await announceAbort(step, spend, error);
        }
        // side calls left running must not outlive a turn that is throwing
        step.cancellation.cancel("the run failed");
        await Promise.allSettled(step.deferred);
        throw error;
      }
      const response = await ended(result.status, result.error, result);
      if (step.deferred.length > 0) {
        // side calls still running: `settled()` gathers what they find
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
            // the observe deliveries still queued get a moment, so their records are on the turn
            await (turnHooks as TurnHooks | null)?.settle();
          }
          current.set("agent_kit.turn.status", answered.status);
          if (answered.cause !== null) {
            // the trace says why, as the record does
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
