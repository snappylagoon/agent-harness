import type { AiCaller } from "@agent-harness/core";
import { deferred, newId } from "@agent-harness/core";
import { answerResult } from "@agent-harness/agent";
import { AiAnswerSchema, checkAnswer, type AiQuestionAsk } from "@agent-harness/core/ask/index";
import type { PluginCollection, PluginScope } from "@agent-harness/plugin-data";
import { z } from "zod";

import { builtInPreset, COUNCIL_CONTEXT_LIMIT, DEFAULT_WRAP_UP_SECONDS, COUNCIL_QUESTION_LIMIT, COUNCIL_ROSTER_ID, COUNCIL_SESSION_TYPE, DEFAULT_PRESET, MemberKind, memberIsolation, memberReadOnly, sessionRosterSchema, usesNativeHarness } from "./Config";
import type { CouncilReference, CouncilSessionRoster, Member } from "./Config";
import type { CouncilBrief, CouncilPort } from "./Port";
import { CouncilQuestionStatus, MemberStatus, RunEventKind, RunPhase, stepRun } from "./Run";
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
  readonly turnId: string;
  readonly focus: string;
  readonly context?: string;
  readonly skillInstructions?: string;
  readonly requestId?: string;
  readonly roster: CouncilSessionRoster;
  readonly references?: readonly CouncilReference[];
};
type ChairTurn = (reports: string, instructions: string, signal: AbortSignal) => Promise<Reply>;

const sessionScope = (id: string): PluginScope => ({ kind: "session", id });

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

  async runTurn(port: CouncilPort, input: Omit<StartInput, "roster" | "requestId">, signal: AbortSignal, chair: { readonly roster: CouncilSessionRoster; readonly execute: ChairTurn }) {
    signal.throwIfAborted();
    const { roster } = chair;
    const ending = deferred<RunState>();
    const id = await this.startRun(port, { ...input, roster }, ending.resolve, chair.execute);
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

  private async startRun(port: CouncilPort, input: StartInput, settled: (state: RunState) => void, chairTurn: ChairTurn): Promise<string> {
    const focus = input.focus.trim();
    const context = input.context?.trim() ?? "";
    if (focus === "") throw new Error("Enter a Council question.");
    if (focus.length > COUNCIL_QUESTION_LIMIT) throw new Error(`Council questions can be up to ${COUNCIL_QUESTION_LIMIT} characters.`);
    if (context.length > COUNCIL_CONTEXT_LIMIT) throw new Error(`Council context can be up to ${COUNCIL_CONTEXT_LIMIT} characters.`);
    const requestId = input.requestId === undefined ? undefined : z.uuid().parse(input.requestId);
    const release = this.retain();
    try {
      const prepared = await port.prepare({ sessionId: input.sessionId, caller: input.caller, context, focus, turnId: input.turnId, ...(input.references === undefined ? {} : { references: input.references }) });
      const brief = { ...prepared, skillInstructions: [prepared.skillInstructions, input.skillInstructions].filter(Boolean).join("\n\n") };
      if (brief.sessionType !== COUNCIL_SESSION_TYPE) throw new Error("Send a message in a Council session to run its roster.");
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
      const { roster } = input;
      const base = builtInPreset(DEFAULT_PRESET, brief.model ?? "")!;
      const snapshot = (member: Member) => port.snapshotMember?.(memberWithModel(member, brief.model), input.caller.id) ?? Promise.resolve(memberWithModel(member, brief.model));
      const members = await Promise.all(roster.members.map(snapshot));
      const count = members.length;
      if (count < 1) throw new Error("Choose at least one member.");
      const run: StoredRun = {
        id: requestId ?? newId(),
        preset: {
          ...base, count, members, readOnly: roster.readOnly, isolation: roster.isolation,
          instructions: roster.synthesisInstructions ?? base.instructions,
          sharedInstructions: roster.sharedInstructions ?? base.sharedInstructions,
          minimumReplies: Math.min(count, roster.minimumReplies ?? base.minimumReplies),
          wrapUpSeconds: roster.wrapUpSeconds ?? base.wrapUpSeconds ?? DEFAULT_WRAP_UP_SECONDS,
        },
        chair: await snapshot(roster.chair),
        brief,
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
      this.launch(port, active, release, () => this.deliberate(port, active, chairTurn), settled);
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

  private launch(port: CouncilPort, active: ActiveRun, release: () => void, work: () => Promise<void>, done?: (state: RunState) => void): void {
    this.active.set(active.run.id, active);
    setImmediate(() => {
      void work().catch(async (error: unknown) => {
        console.warn(`Council run ${active.run.id} failed`, error);
        await this.transition(active, { kind: RunEventKind.WorkerLost });
      }).catch(() => undefined).then(() => port.release?.({ runId: active.run.id })).catch(() => undefined).finally(() => {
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

  private async deliberate(port: CouncilPort, active: ActiveRun, chairTurn: ChairTurn): Promise<void> {
    await this.members(port, active);
    await this.synthesize(active, chairTurn);
  }

  private async members(port: CouncilPort, active: ActiveRun): Promise<void> {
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
          readOnly: memberReadOnly(member, preset.readOnly), isolation: memberIsolation(member, preset.isolation),
          ...(preset.wrapUpSeconds === undefined ? {} : { wrapUpSeconds: preset.wrapUpSeconds }),
          callId: `${run.id}:member:${index}`,
          onSession: (childSessionId) => {
            void this.update(active, (current) => current.state.phase === RunPhase.Deliberating
              ? { memberSessions: { ...current.memberSessions, [index]: childSessionId } } : null).catch(() => undefined);
          },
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
  reconcileMember(input: { readonly sessionId: string; readonly runId: string; readonly index: number; readonly outcome: MemberOutcome }): Promise<void> {
    const next = (this.reconciling.get(input.runId) ?? Promise.resolve()).catch(() => undefined).then(() => this.reconcileNow(input));
    this.reconciling.set(input.runId, next);
    return next.finally(() => { if (this.reconciling.get(input.runId) === next) this.reconciling.delete(input.runId); });
  }

  private async reconcileNow(input: { readonly sessionId: string; readonly runId: string; readonly index: number; readonly outcome: MemberOutcome }): Promise<void> {
    // Only a run that is live in this runner follows its members: a stored run that is not live has its turn over and is left alone.
    const active = this.active.get(input.runId);
    if (active === undefined || active.scope.id !== input.sessionId) return;
    await this.transition(active, { kind: RunEventKind.MemberReopened, index: input.index });
    if (input.outcome.kind === "settled") {
      await this.transition(active, { kind: RunEventKind.MemberSettled, index: input.index, result: input.outcome.result });
    }
  }

  private chairBrief(run: StoredRun, members: Extract<RunState, { phase: typeof RunPhase.Synthesizing }>["members"]): string {
    const { context } = run.brief;
    const reports = members.map((result, index) => ({
      member: run.preset.members[index]?.role ?? `Member ${index + 1}`,
      status: result.status,
      ...(result.status === MemberStatus.Completed ? {
        reply: result.reply.text,
        ...(result.reply.changedFiles?.length ? { changed_files: result.reply.changedFiles } : {}),
        ...(result.reply.warning === undefined ? {} : { warning: result.reply.warning }),
      } : {}),
    }));
    return JSON.stringify({ question: run.focus, ...(context === "" ? {} : { context }), reports });
  }

  private async synthesize(active: ActiveRun, chairTurn: ChairTurn): Promise<void> {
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
    await this.finishChair(active, attempt, answer);
  }

  private async finishChair(active: ActiveRun, attempt: number, answer: Reply | null): Promise<void> {
    if (answer === null) {
      await this.transition(active, { kind: RunEventKind.ChairFailed, attempt });
      return;
    }
    await this.transition(active, { kind: RunEventKind.ChairCompleted, attempt, answer });
  }
}
