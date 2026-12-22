import type { AiCaller } from "@agent-harness/core";
import { deferred, newId } from "@agent-harness/core";
import { answerResult } from "@agent-harness/agent";
import { AiAnswerSchema, checkAnswer, type AiQuestionAsk } from "@agent-harness/core/ask/index";
import type { PluginCollection, PluginScope } from "@agent-harness/plugin-data";
import { z } from "zod";

import { builtInPreset, COUNCIL_CONTEXT_LIMIT, DEFAULT_WRAP_UP_SECONDS, COUNCIL_QUESTION_LIMIT, COUNCIL_ROSTER_ID, COUNCIL_SESSION_TYPE, DEFAULT_PRESET, MemberKind, memberReadOnly, presetSchema, sessionRosterSchema, usesNativeHarness } from "./Config";
import type { CouncilReference, CouncilRoster, CouncilSessionRoster, Member } from "./Config";
import type { CouncilBrief, CouncilOrigin, CouncilPort } from "./Port";
import { CouncilQuestionStatus, CouncilRunMode, DeliveryState, MemberStatus, RunEventKind, RunPhase, stepRun } from "./Run";
import type { CouncilQuestion, CouncilRun, MemberOutcome, Reply, RunEvent, RunState } from "./Run";

interface StoredRun extends CouncilRun {
  readonly brief: CouncilBrief;
}

interface ActiveRun {
  run: StoredRun;
  version: number;
  readonly scope: PluginScope;
  readonly controller: AbortController;
  transitions: Promise<unknown>;
  readonly changed: Set<() => void>;
}

type StartInput = {
  readonly sessionId: string;
  readonly caller: AiCaller;
  readonly presetId?: string;
  readonly count?: number;
  readonly focus: string;
  readonly context?: string;
  readonly skillInstructions?: string;
  readonly requestId?: string;
  readonly roster?: CouncilRoster;
  readonly references?: readonly CouncilReference[];
};
type ChairTurn = (reports: string, instructions: string, signal: AbortSignal) => Promise<Reply>;
type RunMode =
  | { readonly kind: typeof CouncilRunMode.Background }
  | { readonly kind: typeof CouncilRunMode.Conversation; readonly turnId: string; readonly settled: (state: RunState) => void; readonly chairTurn: ChairTurn };

const sessionScope = (id: string): PluginScope => ({ kind: "session", id });
const userScope = (id: string): PluginScope => ({ kind: "user", id });

function limited(value: string, length: number): string {
  return value.length > length ? `${value.slice(0, length)}…` : value;
}

function memberWithModel(member: Member, model: string | null): Member {
  if (member.model !== "" || usesNativeHarness(member)) return member;
  if (member.kind === MemberKind.Agent) return member;
  if (model === null) throw new Error("Choose a model on the Council card or in the chat composer.");
  return { ...member, model };
}

function withAbort<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) { abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    void Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export class CouncilRunner {
  private readonly active = new Map<string, ActiveRun>();
  private readonly replies = new Map<string, (answer: string) => void>();

  constructor(
    private readonly presets: PluginCollection,
    private readonly runs: PluginCollection,
    private readonly retain: () => () => void,
    private readonly rosters?: PluginCollection,
  ) {}

  async configure(port: CouncilPort, input: { sessionId: string; caller: AiCaller; roster: CouncilSessionRoster }): Promise<void> {
    const brief = await port.prepare(input);
    if (brief.sessionType !== COUNCIL_SESSION_TYPE || this.rosters === undefined) throw new Error("Open a Council session to configure its roster.");
    const scope = sessionScope(input.sessionId);
    const row = await this.rosters.get(COUNCIL_ROSTER_ID, [scope]);
    if (row === null) await this.rosters.create(input.roster, { scope, id: COUNCIL_ROSTER_ID });
    else await this.rosters.update(row.id, input.roster, { scope, expectedVersion: row.version });
  }

  async roster(sessionId: string): Promise<CouncilSessionRoster | null> {
    const saved = await this.rosters?.get(COUNCIL_ROSTER_ID, [sessionScope(sessionId)]);
    return saved == null ? null : sessionRosterSchema.parse(saved.data);
  }

  async runTurn(port: CouncilPort, input: Pick<StartInput, "sessionId" | "caller" | "focus" | "context" | "references" | "skillInstructions"> & { readonly turnId: string }, signal: AbortSignal, chair: { readonly roster: CouncilSessionRoster; readonly execute: ChairTurn }) {
    signal.throwIfAborted();
    const { roster } = chair;
    const ending = deferred<RunState>();
    const id = await this.startRun(port, { ...input, roster }, { kind: CouncilRunMode.Conversation, turnId: input.turnId, settled: ending.resolve, chairTurn: chair.execute });
    const stop = () => { void this.cancel(input.sessionId, id).catch(() => undefined); };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      const state = await ending.promise;
      signal.throwIfAborted();
      if (state.phase === RunPhase.Canceled) return null;
      if (state.phase !== RunPhase.Completed) throw new Error("Council could not complete this turn. Open the run to inspect member replies.");
      return { id, answer: state.answer.text };
    } finally { signal.removeEventListener("abort", stop); }
  }

  start(port: CouncilPort, input: StartInput): Promise<string> {
    return this.startRun(port, input, { kind: CouncilRunMode.Background });
  }

  private async startRun(port: CouncilPort, input: StartInput, mode: RunMode): Promise<string> {
    const focus = input.focus.trim();
    const context = input.context?.trim() ?? "";
    if (focus === "") throw new Error("Enter a Council question.");
    if (focus.length > COUNCIL_QUESTION_LIMIT) throw new Error(`Council questions can be up to ${COUNCIL_QUESTION_LIMIT} characters.`);
    if (context.length > COUNCIL_CONTEXT_LIMIT) throw new Error(`Council context can be up to ${COUNCIL_CONTEXT_LIMIT} characters.`);
    const requestId = input.requestId === undefined ? undefined : z.uuid().parse(input.requestId);
    const release = this.retain();
    try {
      const conversation = mode.kind === CouncilRunMode.Conversation;
      const prepared = await port.prepare({ sessionId: input.sessionId, caller: input.caller, context, focus, ...(conversation ? { turnId: mode.turnId } : {}), ...(input.references === undefined ? {} : { references: input.references }) });
      const brief = { ...prepared, skillInstructions: [prepared.skillInstructions, input.skillInstructions].filter(Boolean).join("\n\n") };
      if ((brief.sessionType === COUNCIL_SESSION_TYPE) !== conversation) throw new Error("Send a message in a Council session to run its roster.");
      const scope = sessionScope(input.sessionId);
      const existing = async (): Promise<boolean> => {
        if (requestId === undefined) return false;
        const row = await this.runs.get(requestId, [scope]);
        if (row === null) return false;
        const run = row.data as unknown as StoredRun;
        if (run.brief.origin.caller.id !== input.caller.id) throw new Error("This Council request ID is already in use.");
        return true;
      };
      if (requestId !== undefined && await existing()) {
        release();
        return requestId;
      }
      const presetId = input.presetId ?? DEFAULT_PRESET;
      const saved = conversation ? null : await this.presets.get(presetId, [userScope(input.caller.id)]);
      if (input.roster === undefined && saved === null && brief.model === null) throw new Error("Choose a chat model or save a Council preset first.");
      const preset = saved === null ? builtInPreset(presetId, brief.model ?? "") : presetSchema.parse(saved.data);
      if (preset === undefined) throw new Error(`Unknown Council preset: ${presetId}`);
      const snapshot = (member: Member) => port.snapshotMember?.(memberWithModel(member, brief.model), input.caller.id) ?? Promise.resolve(memberWithModel(member, brief.model));
      const members = await Promise.all((input.roster?.members ?? preset.members).map((member, index) => snapshot(
        input.roster === undefined && presetId === DEFAULT_PRESET && member.personality === undefined && index < 3
          ? { ...member, personality: ["analyst", "skeptic", "pragmatist"][index] } : member,
      )));
      const count = input.roster?.members.length ?? input.count ?? preset.count;
      if (!Number.isInteger(count) || count < 1 || count > members.length) {
        throw new Error(`Choose between 1 and ${members.length} members.`);
      }
      const run: StoredRun = {
        id: requestId ?? newId(),
        preset: {
          ...preset, count, members: members.slice(0, count),
          instructions: input.roster?.synthesisInstructions ?? preset.instructions,
          sharedInstructions: input.roster?.sharedInstructions ?? preset.sharedInstructions,
          minimumReplies: Math.min(count, input.roster?.minimumReplies ?? preset.minimumReplies),
          wrapUpSeconds: input.roster?.wrapUpSeconds ?? preset.wrapUpSeconds ?? DEFAULT_WRAP_UP_SECONDS,
        },
        chair: await snapshot(input.roster?.chair ?? {
          kind: MemberKind.Model, model: preset.chair, reasoning: preset.chairReasoning,
          skills: preset.chairSkills, systemPrompt: preset.chairSystemPrompt,
          personality: preset.chairPersonality === undefined && presetId === DEFAULT_PRESET ? "chair" : preset.chairPersonality,
        }),
        brief,
        mode: mode.kind,
        focus,
        contextSource: "explicit",
        startedAt: Date.now(),
        state: { phase: RunPhase.Queued },
      };
      const row = await this.runs.create({ ...run }, { scope, id: run.id }).catch(async (error: unknown) => {
        if (await existing()) return null;
        throw error;
      });
      if (row === null) {
        release();
        return run.id;
      }
      const active: ActiveRun = { run, version: row.version, scope, controller: new AbortController(), transitions: Promise.resolve(), changed: new Set() };
      this.launch(active, release, () => this.deliberate(port, active, mode.kind === CouncilRunMode.Conversation ? mode.chairTurn : undefined), conversation ? mode.settled : undefined);
      return run.id;
    } catch (error) {
      release();
      throw error;
    }
  }

  async cancel(sessionId: string, id: string): Promise<boolean> {
    const active = this.active.get(id);
    if (active === undefined) {
      const scope = sessionScope(sessionId);
      const stored = await this.runs.get(id, [scope]);
      if (stored === null) return false;
      const run = stored.data as unknown as StoredRun;
      const state = stepRun(run.state, { kind: RunEventKind.Canceled }, run.preset.minimumReplies);
      if (state === run.state) return false;
      await this.runs.update(id, { state }, { scope, expectedVersion: stored.version, merge: true });
      return true;
    }
    if (active.scope.id !== sessionId) return false;
    const state = await this.transition(active, { kind: RunEventKind.Canceled });
    if (state.phase !== RunPhase.Canceled) return false;
    active.controller.abort();
    return true;
  }

  async retry(port: CouncilPort, input: { readonly sessionId: string; readonly caller: AiCaller; readonly id: string }): Promise<boolean> {
    await port.prepare(input);
    if (this.active.has(input.id)) return false;
    const scope = sessionScope(input.sessionId);
    const stored = await this.runs.get(input.id, [scope]);
    if (stored === null || this.active.has(input.id)) return false;
    const run = stored.data as unknown as StoredRun;
    if (run.mode === CouncilRunMode.Conversation) return false;
    const active: ActiveRun = {
      run: { ...run, brief: { ...run.brief, origin: { ...run.brief.origin, caller: input.caller } } },
      version: stored.version, scope, controller: new AbortController(), transitions: Promise.resolve(), changed: new Set(),
    };
    if (run.state.phase === RunPhase.Completed && run.state.delivery !== DeliveryState.Delivered) {
      const state = run.state;
      this.launch(active, this.retain(), () => this.deliver(port, active, state));
      return true;
    }
    if (run.contextSource !== "explicit" || run.state.phase !== RunPhase.Failed || run.state.failure.kind !== "chair") return false;
    this.launch(active, this.retain(), async () => {
      await this.transition(active, { kind: RunEventKind.ChairRetried });
      const state = active.run.state;
      if (state.phase !== RunPhase.Synthesizing) return;
      const answer = await this.coordinate(port, active, async () => this.chairBrief(active.run, state.members));
      await this.finishChair(port, active, state.attempt, answer);
    });
    return true;
  }

  private launch(active: ActiveRun, release: () => void, work: () => Promise<void>, done?: (state: RunState) => void): void {
    this.active.set(active.run.id, active);
    setImmediate(() => {
      void work().catch(async (error: unknown) => {
        console.warn(`Council run ${active.run.id} failed`, error);
        await this.transition(active, { kind: RunEventKind.WorkerLost });
      }).catch(() => undefined).finally(() => {
        this.active.delete(active.run.id);
        release();
        done?.(active.run.state);
      });
    });
  }

  private transition(active: ActiveRun, event: RunEvent): Promise<RunState> {
    return this.update(active, (run) => {
      const state = stepRun(run.state, event, run.preset.minimumReplies);
      if (state === run.state) return null;
      return state.phase === RunPhase.Synthesizing && run.state.phase !== RunPhase.Synthesizing
        ? { state, synthesisStartedAt: Date.now() }
        : { state };
    }).then((run) => run.state);
  }

  private update(active: ActiveRun, change: (run: StoredRun) => Partial<Pick<StoredRun, "state" | "questions" | "memberSessions" | "synthesisStartedAt">> | null): Promise<StoredRun> {
    const next = active.transitions.then(async () => {
      const patch = change(active.run);
      if (patch !== null) {
        const row = await this.runs.update(active.run.id, patch, { scope: active.scope, expectedVersion: active.version, merge: true });
        active.run = { ...active.run, ...patch };
        active.version = row.version;
      }
      for (const wake of [...active.changed]) wake();
      return active.run;
    });
    active.transitions = next.catch(() => undefined);
    return next;
  }

  async answer(sessionId: string, runId: string, questionId: string, text: string, replies?: unknown): Promise<boolean> {
    const active = this.active.get(runId);
    const reply = text.trim();
    if (active?.scope.id !== sessionId || !this.replies.has(questionId) || reply.length > COUNCIL_CONTEXT_LIMIT) return false;
    let result: string | null = null;
    await this.update(active, (run) => {
      if (run.state.phase !== RunPhase.Deliberating) return null;
      const questions = run.questions ?? [];
      const question = questions.find((one) => one.id === questionId && one.status === CouncilQuestionStatus.Pending);
      if (!this.replies.has(questionId) || question === undefined) return null;
      let history = reply;
      if (question.form === undefined) {
        if (!reply) return null;
        result = reply;
      } else {
        const answer = checkAnswer(question.form, AiAnswerSchema.parse({ askId: question.form.id, at: new Date(), replies }));
        result = answerResult(question.form, answer);
        history = answer.replies.map((item) => {
          const field = question.form?.questions.find(({ id }) => id === item.questionId);
          const selections = item.chosen.map((id) => field?.options.find((option) => option.id === id)?.title ?? id);
          return [...selections, item.custom].filter(Boolean).join(", ");
        }).join("\n") || "No answer provided.";
      }
      return { questions: questions.map((one) => one.id === questionId ? { ...one, status: CouncilQuestionStatus.Answered, reply: history } : one) };
    });
    if (result === null) return false;
    this.replies.get(questionId)?.(result);
    return true;
  }

  private async ask(active: ActiveRun, memberIndex: number, form: AiQuestionAsk, model: string | null, afterTurnId: string | null, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const text = [form.title, form.description, ...form.questions.flatMap((field) => [field.title, field.description])].filter(Boolean).join("\n\n");
    const question: CouncilQuestion = { id: newId(), memberIndex, text, form, model, afterTurnId, askedAt: Date.now(), status: CouncilQuestionStatus.Pending };
    const waiting = deferred<string>();
    this.replies.set(question.id, waiting.resolve);
    try {
      const saved = await this.update(active, (run) => {
        signal.throwIfAborted();
        const questions = run.questions ?? [];
        if (run.state.phase !== RunPhase.Deliberating || questions.some((one) => one.memberIndex === memberIndex && one.status === CouncilQuestionStatus.Pending)) return null;
        return { questions: [...questions, question] };
      });
      if (!saved.questions?.some((one) => one.id === question.id)) throw new Error("This member cannot ask another question yet.");
      return await withAbort(signal, () => waiting.promise);
    } finally {
      this.replies.delete(question.id);
      await this.update(active, (run) => run.questions?.some((one) => one.id === question.id && one.status === CouncilQuestionStatus.Pending)
        ? { questions: run.questions.map((one) => one.id === question.id ? { ...one, status: CouncilQuestionStatus.Closed } : one) }
        : null);
    }
  }

  private async deliberate(port: CouncilPort, active: ActiveRun, chairTurn?: ChairTurn): Promise<void> {
    if (chairTurn === undefined) {
      const answer = await this.coordinate(port, active, async (parent) => {
        await this.members(port, active, parent);
        if (active.run.state.phase !== RunPhase.Synthesizing) throw new Error("Council quorum was not reached.");
        return this.chairBrief(active.run, active.run.state.members);
      });
      await this.finishChair(port, active, 1, answer);
      if (answer === null && (active.run.state.phase === RunPhase.Queued || active.run.state.phase === RunPhase.Deliberating)) {
        await this.transition(active, { kind: RunEventKind.WorkerLost });
      }
      return;
    }
    await this.members(port, active);
    await this.synthesize(port, active, chairTurn);
  }

  private async coordinate(port: CouncilPort, active: ActiveRun, prepare: (parent: CouncilOrigin) => Promise<string>): Promise<Reply | null> {
    const { run, controller } = active;
    const signal = controller.signal;
    try {
      return await withAbort(signal, () => port.coordinate({
        runId: run.id, origin: run.brief.origin, member: run.chair ?? {
          kind: MemberKind.Model, model: run.preset.chair, reasoning: run.preset.chairReasoning,
          skills: run.preset.chairSkills, systemPrompt: run.preset.chairSystemPrompt,
        },
        instructions: [run.preset.sharedInstructions, run.preset.instructions, run.brief.skillInstructions].filter(Boolean).join("\n\n"), prompt: run.focus, signal, mode: CouncilRunMode.Background,
      }, async (parent) => {
        const reports = await prepare(parent);
        signal.throwIfAborted();
        return reports;
      }));
    } catch {
      return null;
    }
  }

  private async members(port: CouncilPort, active: ActiveRun, parent?: CouncilOrigin): Promise<void> {
    const { run, controller } = active;
    const { preset, brief, focus } = run;
    const started = await this.transition(active, { kind: RunEventKind.Started, count: preset.members.length });
    if (started.phase !== RunPhase.Deliberating) return;
    const signal = controller.signal;
    const prompt = JSON.stringify({ question: focus, ...(brief.context === "" ? {} : { context: brief.context }) });
    await Promise.all(preset.members.map(async (member, index) => {
      let result: Extract<RunEvent, { kind: typeof RunEventKind.MemberSettled }>["result"];
      try {
        const reply = await withAbort(signal, () => port.invoke({
          runId: run.id, origin: brief.origin, member, signal, prompt,
          readOnly: memberReadOnly(member, preset.readOnly),
          ...(preset.wrapUpSeconds === undefined ? {} : { wrapUpSeconds: preset.wrapUpSeconds }),
          ...(parent === undefined ? {} : { parent }),
          callId: `${run.id}:member:${index}`,
          onSession: (childSessionId) => {
            void this.update(active, (current) => current.state.phase === RunPhase.Deliberating
              ? { memberSessions: { ...current.memberSessions, [index]: childSessionId } } : null).catch(() => undefined);
          },
          ...(run.mode === undefined ? {} : { mode: run.mode }),
          ask: (form, model, afterTurnId, toolSignal) => this.ask(active, index, form, model, afterTurnId, AbortSignal.any([signal, toolSignal])),
          instructions: [preset.sharedInstructions, brief.skillInstructions].filter(Boolean).join("\n\n"),
        }));
        result = { status: MemberStatus.Completed, reply: { ...reply, text: limited(reply.text, 5000) } };
      } catch {
        result = signal.aborted ? { status: MemberStatus.Canceled } : { status: MemberStatus.Failed, reason: "The member could not reply." };
      }
      await this.transition(active, { kind: RunEventKind.MemberSettled, index, result });
    }));
    await this.untilSettled(active);
  }

  /** A member that failed can run again in its own session: the run keeps waiting while any member is working. */
  private async untilSettled(active: ActiveRun): Promise<void> {
    const working = (): boolean => active.run.state.phase === RunPhase.Deliberating && active.run.state.members.some((member) => member.status === MemberStatus.Pending);
    while (working() && !active.controller.signal.aborted) {
      await new Promise<void>((resolve) => {
        const wake = (): void => { active.changed.delete(wake); active.controller.signal.removeEventListener("abort", wake); resolve(); };
        active.changed.add(wake);
        active.controller.signal.addEventListener("abort", wake, { once: true });
      });
    }
  }

  private readonly reconciling = new Map<string, Promise<unknown>>();

  /** Follow a member's own session: a failed member whose session runs again is working again, and settles when that turn ends. */
  reconcileMember(port: CouncilPort, input: { readonly sessionId: string; readonly runId: string; readonly index: number; readonly outcome: MemberOutcome }): Promise<void> {
    const next = (this.reconciling.get(input.runId) ?? Promise.resolve()).catch(() => undefined).then(() => this.reconcileNow(port, input));
    this.reconciling.set(input.runId, next);
    return next.finally(() => { if (this.reconciling.get(input.runId) === next) this.reconciling.delete(input.runId); });
  }

  private async reconcileNow(port: CouncilPort, input: { readonly sessionId: string; readonly runId: string; readonly index: number; readonly outcome: MemberOutcome }): Promise<void> {
    const live = this.active.get(input.runId);
    if (live !== undefined && live.scope.id !== input.sessionId) return;
    let active = live;
    if (active === undefined) {
      const scope = sessionScope(input.sessionId);
      const stored = await this.runs.get(input.runId, [scope]);
      if (stored === null) return;
      const run = stored.data as unknown as StoredRun;
      if (run.mode === CouncilRunMode.Conversation) return;
      active = { run, version: stored.version, scope, controller: new AbortController(), transitions: Promise.resolve(), changed: new Set() };
    }
    const before = active.run.state.phase;
    await this.transition(active, { kind: RunEventKind.MemberReopened, index: input.index });
    if (input.outcome.kind === "settled") {
      await this.transition(active, { kind: RunEventKind.MemberSettled, index: input.index, result: input.outcome.result });
    }
    const state = active.run.state;
    if (live === undefined && state.phase === RunPhase.Synthesizing && before !== RunPhase.Synthesizing) {
      const settled = active;
      this.launch(settled, this.retain(), async () => {
        const answer = await this.coordinate(port, settled, async () => this.chairBrief(settled.run, state.members));
        await this.finishChair(port, settled, state.attempt, answer);
      });
    }
  }

  private chairBrief(run: StoredRun, members: Extract<RunState, { phase: typeof RunPhase.Synthesizing }>["members"]): string {
    const { context } = run.brief;
    const reports = members.map((result, index) => ({
      member: run.preset.members[index]?.role ?? `Member ${index + 1}`,
      status: result.status,
      ...(result.status === MemberStatus.Completed ? { reply: result.reply.text } : {}),
    }));
    return JSON.stringify({ question: run.focus, ...(context === "" ? {} : { context }), reports });
  }

  private async synthesize(port: CouncilPort, active: ActiveRun, chairTurn: ChairTurn): Promise<void> {
    const { run, controller } = active;
    if (run.state.phase !== RunPhase.Synthesizing) return;
    const { attempt, members } = run.state;
    const signal = controller.signal;
    const prompt = this.chairBrief(run, members);
    let answer;
    try {
      answer = await withAbort(signal, () => chairTurn(prompt, [run.chair?.personalitySnapshot?.text, run.chair?.systemPrompt, run.preset.sharedInstructions, run.preset.instructions, run.brief.skillInstructions].filter(Boolean).join("\n\n"), signal));
    } catch {
      answer = null;
    }
    await this.finishChair(port, active, attempt, answer);
  }

  private async finishChair(port: CouncilPort, active: ActiveRun, attempt: number, answer: Reply | null): Promise<void> {
    if (answer === null) {
      await this.transition(active, { kind: RunEventKind.ChairFailed, attempt });
      return;
    }
    const { run } = active;
    const state = await this.transition(active, { kind: RunEventKind.ChairCompleted, attempt, answer, ...(run.mode === undefined ? {} : { mode: run.mode }) });
    if (state.phase === RunPhase.Completed && state.delivery === DeliveryState.Pending) {
      await this.deliver(port, active, state);
    }
  }

  private async deliver(port: CouncilPort, active: ActiveRun, state: Extract<RunState, { phase: typeof RunPhase.Completed }>): Promise<void> {
    const { run } = active;
    let delivery: typeof DeliveryState.Delivered | typeof DeliveryState.Failed = DeliveryState.Delivered;
    try {
      await port.deliver({ runId: run.id, origin: run.brief.origin, topic: run.focus || run.preset.name, answer: state.answer.text });
    } catch (error) {
      console.warn(`Council answer ${run.id} could not be delivered`, error);
      delivery = DeliveryState.Failed;
    }
    await this.transition(active, { kind: RunEventKind.DeliveryFinished, delivery });
  }
}
