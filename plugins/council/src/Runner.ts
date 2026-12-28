import type { AiCaller } from "@agent-harness/plugin-sdk";
import { getCouncilBindings } from "./HostBindings";
import type { AiQuestionAsk } from "@agent-harness/plugin-sdk";
import type { Deferred } from "@agent-harness/plugin-sdk";
import type { PluginCollection, PluginScope } from "@agent-harness/plugin-sdk";

import { builtInPreset, COUNCIL_CONTEXT_LIMIT, DEFAULT_WRAP_UP_SECONDS, COUNCIL_QUESTION_LIMIT, COUNCIL_ROSTER_ID, COUNCIL_SESSION_TYPE, DEFAULT_PRESET, MemberKind, memberIsolation, memberReadOnly, sessionRosterSchema, usesNativeHarness } from "./Config";
import type { CouncilReference, CouncilSessionRoster, Member } from "./Config";
import type { CouncilBrief, CouncilPort } from "./Port";
import { CouncilQuestionStatus, DEFAULT_ISOLATION, MemberStatus, RunEventKind, RunPhase, readJoin, stepJoin } from "./Run";
import type { CouncilQuestion, CouncilRun, MemberOutcome, Reply, RunEvent, RunPhaseValue, Settled } from "./Run";

interface StoredRun extends CouncilRun {
  readonly brief: CouncilBrief;
}

interface ActiveRun {
  run: StoredRun;
  version: number;
  readonly scope: PluginScope;
  readonly controller: AbortController;
  transitions: Promise<unknown>;
  readonly ended: Deferred<StoredRun>;
  /** Settles when the whole turn, the chair included, is over: the port is released after it. */
  readonly turnDone: Deferred<void>;
  wrapUp: ReturnType<typeof setTimeout> | undefined;
}

type StartInput = {
  readonly sessionId: string;
  readonly caller: AiCaller;
  readonly turnId: string;
  readonly focus: string;
  readonly context?: string;
  readonly skillInstructions?: string;
  readonly references?: readonly CouncilReference[];
};
type ChairTurn = (reports: string, instructions: string, signal: AbortSignal) => Promise<Reply>;

const isLive = (phase: RunPhaseValue): boolean => phase === RunPhase.FanningOut || phase === RunPhase.Waiting;
const isEnded = (phase: RunPhaseValue): boolean => !isLive(phase);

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

  /** One council turn: fan out to the members, wait on their own sessions, and hand over to the chair (the lead agent) when the join is met. */
  async runTurn(port: CouncilPort, input: StartInput, signal: AbortSignal, chair: { readonly roster: CouncilSessionRoster; readonly execute: ChairTurn }) {
    signal.throwIfAborted();
    const active = await this.startJoin(port, { ...input, roster: chair.roster });
    const stop = () => { void this.cancel(input.sessionId, active.run.id).catch(() => undefined); };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      const join = await active.ended.promise;
      signal.throwIfAborted();
      if (join.phase === RunPhase.Canceled) return null;
      if (join.phase !== RunPhase.HandedOver) throw new Error("Council could not complete this turn. Open the run to inspect member replies.");
      const { run } = active;
      const reply = await withAbort(signal, () => chair.execute(this.chairBrief(run), [run.chair?.personalitySnapshot?.text, run.chair?.systemPrompt, run.preset.sharedInstructions, run.preset.instructions, run.brief.skillInstructions].filter(Boolean).join("\n\n"), signal));
      return { id: run.id, answer: reply.text };
    } finally {
      signal.removeEventListener("abort", stop);
      this.active.delete(active.run.id);
      active.turnDone.resolve();
    }
  }

  private async startJoin(port: CouncilPort, input: StartInput & { readonly roster: CouncilSessionRoster }): Promise<ActiveRun> {
    const focus = input.focus.trim();
    const context = input.context?.trim() ?? "";
    if (focus === "") throw new Error("Enter a Council question.");
    if (focus.length > COUNCIL_QUESTION_LIMIT) throw new Error(`Council questions can be up to ${COUNCIL_QUESTION_LIMIT} characters.`);
    if (context.length > COUNCIL_CONTEXT_LIMIT) throw new Error(`Council context can be up to ${COUNCIL_CONTEXT_LIMIT} characters.`);
    const release = this.retain();
    try {
      const prepared = await port.prepare({ sessionId: input.sessionId, caller: input.caller, context, focus, turnId: input.turnId, ...(input.references === undefined ? {} : { references: input.references }) });
      const brief = { ...prepared, skillInstructions: [prepared.skillInstructions, input.skillInstructions].filter(Boolean).join("\n\n") };
      if (brief.sessionType !== COUNCIL_SESSION_TYPE) throw new Error("Send a message in a Council session to run its roster.");
      const { roster } = input;
      const base = builtInPreset(DEFAULT_PRESET, brief.model ?? "")!;
      const snapshot = (member: Member) => port.snapshotMember?.(memberWithModel(member, brief.model), input.caller.id) ?? Promise.resolve(memberWithModel(member, brief.model));
      const members = await Promise.all(roster.members.map(snapshot));
      const count = members.length;
      if (count < 1) throw new Error("Choose at least one member.");
      const minimumReplies = Math.min(count, roster.minimumReplies ?? base.minimumReplies);
      const wrapUpSeconds = roster.wrapUpSeconds ?? base.wrapUpSeconds ?? DEFAULT_WRAP_UP_SECONDS;
      const readOnly = roster.readOnly ?? false;
      const run: StoredRun = {
        id: getCouncilBindings().newId(),
        turnId: input.turnId,
        phase: RunPhase.FanningOut,
        members: members.map((_, index) => ({ index, status: MemberStatus.Pending })),
        minimumReplies, wrapUpSeconds, readOnly, isolation: DEFAULT_ISOLATION,
        preset: {
          ...base, count, members, readOnly, isolation: roster.isolation,
          instructions: roster.synthesisInstructions ?? base.instructions,
          sharedInstructions: roster.sharedInstructions ?? base.sharedInstructions,
          minimumReplies, wrapUpSeconds,
        },
        chair: await snapshot(roster.chair),
        brief,
        focus,
        contextSource: "explicit",
        startedAt: Date.now(),
      };
      const scope = sessionScope(input.sessionId);
      const row = await this.runs.create({ ...run }, { scope, id: run.id });
      const active: ActiveRun = { run, version: row.version, scope, controller: new AbortController(), transitions: Promise.resolve(), ended: getCouncilBindings().deferred<StoredRun>(), turnDone: getCouncilBindings().deferred<void>(), wrapUp: undefined };
      this.launch(port, active, release, () => this.fanOut(port, active));
      return active;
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
      // An old stored run (a `state` record) is read only: it is never rewritten.
      if (stored === null || "state" in stored.data) return false;
      const run = readJoin(stored.data);
      const next = stepJoin(run, { kind: RunEventKind.TurnCanceled, turnId: run.turnId });
      if (next === run) return false;
      await this.runs.update(id, { phase: next.phase, members: next.members }, { scope, expectedVersion: stored.version, merge: true });
      return true;
    }
    if (active.scope.id !== sessionId) return false;
    const join = await this.transition(active, { kind: RunEventKind.TurnCanceled, turnId: active.run.turnId });
    if (join.phase !== RunPhase.Canceled) return false;
    active.controller.abort();
    return true;
  }

  private launch(port: CouncilPort, active: ActiveRun, release: () => void, work: () => Promise<void>): void {
    this.active.set(active.run.id, active);
    active.wrapUp = setTimeout(() => { void this.transition(active, { kind: RunEventKind.WrapUpDue, turnId: active.run.turnId }).catch(() => undefined); }, active.run.wrapUpSeconds * 1000);
    setImmediate(() => {
      void work().catch(async (error: unknown) => {
        console.warn(`Council join ${active.run.id} failed`, error);
        await this.transition(active, { kind: RunEventKind.TurnCanceled, turnId: active.run.turnId }).catch(() => undefined);
        active.controller.abort();
        active.ended.reject(error);
      });
    });
    void active.ended.promise.then(() => undefined, () => undefined).then(() => active.turnDone.promise).then(() => port.release?.({ runId: active.run.id })).catch(() => undefined).finally(() => {
      clearTimeout(active.wrapUp);
      release();
    });
  }

  private transition(active: ActiveRun, event: RunEvent): Promise<StoredRun> {
    return this.update(active, (run) => {
      const next = stepJoin(run, event);
      if (next === run) return null;
      return { phase: next.phase, members: next.members, ...(next.wrapUpDue === undefined ? {} : { wrapUpDue: next.wrapUpDue }) };
    }).then((run) => {
      if (isEnded(run.phase)) active.ended.resolve(run);
      return run;
    });
  }

  private update(active: ActiveRun, change: (run: StoredRun) => Partial<Pick<CouncilRun, "phase" | "members" | "wrapUpDue" | "questions">> | null): Promise<StoredRun> {
    const next = active.transitions.then(async () => {
      const patch = change(active.run);
      if (patch !== null) {
        const row = await this.runs.update(active.run.id, patch, { scope: active.scope, expectedVersion: active.version, merge: true });
        active.run = { ...active.run, ...patch };
        active.version = row.version;
      }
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
      if (!isLive(run.phase)) return null;
      const questions = run.questions ?? [];
      const question = questions.find((one) => one.id === questionId && one.status === CouncilQuestionStatus.Pending);
      if (!this.replies.has(questionId) || question === undefined) return null;
      let history = reply;
      if (question.form === undefined) {
        if (!reply) return null;
        result = reply;
      } else {
        const answer = getCouncilBindings().checkAnswer(question.form, getCouncilBindings().AiAnswerSchema.parse({ askId: question.form.id, at: new Date(), replies }));
        result = getCouncilBindings().answerResult(question.form, answer);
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
    const question: CouncilQuestion = { id: getCouncilBindings().newId(), memberIndex, text, form, model, afterTurnId, askedAt: Date.now(), status: CouncilQuestionStatus.Pending };
    const waiting = getCouncilBindings().deferred<string>();
    this.replies.set(question.id, waiting.resolve);
    try {
      const saved = await this.update(active, (run) => {
        signal.throwIfAborted();
        const questions = run.questions ?? [];
        if (!isLive(run.phase) || questions.some((one) => one.memberIndex === memberIndex && one.status === CouncilQuestionStatus.Pending)) return null;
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

  /** Start every member through the port; the join waits for their sessions to exist, then follows their own turn state. */
  private async fanOut(port: CouncilPort, active: ActiveRun): Promise<void> {
    const { run, controller } = active;
    const { preset, brief, focus, turnId } = run;
    const signal = controller.signal;
    const prompt = JSON.stringify({ question: focus, ...(brief.context === "" ? {} : { context: brief.context }) });
    const sessionIds: (string | undefined)[] = preset.members.map(() => undefined);
    const created = preset.members.map(() => getCouncilBindings().deferred<void>());
    const invoked = preset.members.map(async (member, index) => {
      let result: Settled;
      try {
        const reply = await withAbort(signal, () => port.invoke({
          runId: run.id, origin: brief.origin, member, signal, prompt,
          readOnly: memberReadOnly(member, preset.readOnly), isolation: memberIsolation(member, preset.isolation),
          wrapUpSeconds: run.wrapUpSeconds,
          callId: `${run.id}:member:${index}`,
          onSession: (childSessionId) => { sessionIds[index] = childSessionId; created[index]!.resolve(); },
          ask: (form, model, afterTurnId, toolSignal) => this.ask(active, index, form, model, afterTurnId, AbortSignal.any([signal, toolSignal])),
          instructions: [preset.sharedInstructions, brief.skillInstructions].filter(Boolean).join("\n\n"),
        }));
        result = { status: MemberStatus.Completed, reply: { ...reply, text: limited(reply.text, 5000) } };
      } catch {
        result = signal.aborted ? { status: MemberStatus.Canceled } : { status: MemberStatus.Failed, reason: "The member could not reply." };
      }
      created[index]!.resolve();
      await this.transition(active, { kind: RunEventKind.MemberObserved, turnId, index, outcome: { kind: "settled", result } });
    });
    await Promise.all(created.map((one) => one.promise));
    await this.transition(active, { kind: RunEventKind.MembersCreated, turnId, sessionIds });
    await Promise.all(invoked);
  }

  /** Follow a member's own session: its turn running again (regenerate, retry) makes it working again, and its turn ending settles it. */
  async reconcileMember(input: { readonly sessionId: string; readonly runId: string; readonly index: number; readonly outcome: MemberOutcome; readonly turnId?: string }): Promise<void> {
    // Only a join that is live in this runner follows its members: a stored join is over and is left alone.
    const active = this.active.get(input.runId);
    if (active === undefined || active.scope.id !== input.sessionId) return;
    await this.transition(active, { kind: RunEventKind.MemberObserved, turnId: input.turnId ?? active.run.turnId, index: input.index, outcome: input.outcome });
  }

  private chairBrief(run: StoredRun): string {
    const { context } = run.brief;
    const reports = run.members.map((member) => ({
      member: run.preset.members[member.index]?.role ?? `Member ${member.index + 1}`,
      status: member.status,
      ...(member.status === MemberStatus.Completed && member.reply !== undefined ? {
        reply: member.reply.text,
        ...(member.reply.changedFiles?.length ? { changed_files: member.reply.changedFiles } : {}),
        ...(member.reply.warning === undefined ? {} : { warning: member.reply.warning }),
      } : {}),
    }));
    return JSON.stringify({ question: run.focus, ...(context === "" ? {} : { context }), reports });
  }
}
