import type { AiCaller } from "@agent-harness/core";
import { newId } from "@agent-harness/core";
import type { PluginCollection, PluginScope } from "@agent-harness/plugin-data";

import { builtInPreset, DEFAULT_PRESET, MemberKind, presetSchema } from "./Config";
import type { CouncilBrief, CouncilPort } from "./Port";
import { DeliveryState, MemberStatus, RunEventKind, RunPhase, stepRun } from "./Run";
import type { CouncilRun, RunEvent, RunState } from "./Run";

interface StoredRun extends CouncilRun {
  readonly brief: CouncilBrief;
}

interface ActiveRun {
  run: StoredRun;
  version: number;
  readonly scope: PluginScope;
  readonly controller: AbortController;
  transitions: Promise<unknown>;
}

type StartInput = {
  readonly sessionId: string;
  readonly caller: AiCaller;
  readonly presetId?: string;
  readonly count?: number;
  readonly focus?: string;
};

const sessionScope = (id: string): PluginScope => ({ kind: "session", id });
const userScope = (id: string): PluginScope => ({ kind: "user", id });

function limited(value: string, length: number): string {
  return value.length > length ? `${value.slice(0, length)}…` : value;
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

  constructor(
    private readonly presets: PluginCollection,
    private readonly runs: PluginCollection,
    private readonly retain: () => () => void,
  ) {}

  async start(port: CouncilPort, input: StartInput): Promise<string> {
    const release = this.retain();
    try {
      const brief = await port.prepare(input);
      const presetId = input.presetId ?? DEFAULT_PRESET;
      const saved = await this.presets.get(presetId, [userScope(input.caller.id)]);
      if (saved === null && brief.model === null) throw new Error("Choose a chat model or save a Council preset first.");
      const preset = saved === null ? builtInPreset(presetId, brief.model ?? "") : presetSchema.parse(saved.data);
      if (preset === undefined) throw new Error(`Unknown Council preset: ${presetId}`);
      const count = input.count ?? preset.count;
      if (!Number.isInteger(count) || count < 1 || count > preset.members.length) {
        throw new Error(`Choose between 1 and ${preset.members.length} members.`);
      }
      const run: StoredRun = {
        id: newId(),
        preset: { ...preset, count, members: preset.members.slice(0, count), minimumReplies: Math.min(count, preset.minimumReplies) },
        brief,
        focus: limited(input.focus?.trim() ?? "", 4000),
        state: { phase: RunPhase.Queued },
      };
      const scope = sessionScope(input.sessionId);
      const row = await this.runs.create({ ...run }, { scope, id: run.id });
      const active: ActiveRun = { run, version: row.version, scope, controller: new AbortController(), transitions: Promise.resolve() };
      this.launch(active, release, () => this.deliberate(port, active));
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
    const active: ActiveRun = {
      run: { ...run, brief: { ...run.brief, origin: { ...run.brief.origin, caller: input.caller } } },
      version: stored.version, scope, controller: new AbortController(), transitions: Promise.resolve(),
    };
    if (run.state.phase === RunPhase.Completed && run.state.delivery !== DeliveryState.Delivered) {
      const state = run.state;
      this.launch(active, this.retain(), () => this.deliver(port, active, state));
      return true;
    }
    if (run.state.phase !== RunPhase.Failed || run.state.failure.kind !== "chair") return false;
    this.launch(active, this.retain(), async () => {
      await this.transition(active, { kind: RunEventKind.ChairRetried });
      await this.synthesize(port, active);
    });
    return true;
  }

  private launch(active: ActiveRun, release: () => void, work: () => Promise<void>): void {
    this.active.set(active.run.id, active);
    setImmediate(() => {
      void work().catch(async (error: unknown) => {
        console.warn(`Council run ${active.run.id} failed`, error);
        await this.transition(active, { kind: RunEventKind.WorkerLost });
      }).catch(() => undefined).finally(() => {
        this.active.delete(active.run.id);
        release();
      });
    });
  }

  private transition(active: ActiveRun, event: RunEvent): Promise<RunState> {
    const next = active.transitions.then(async () => {
      const state = stepRun(active.run.state, event, active.run.preset.minimumReplies);
      if (state !== active.run.state) {
        const row = await this.runs.update(active.run.id, { state }, { scope: active.scope, expectedVersion: active.version, merge: true });
        active.run = { ...active.run, state };
        active.version = row.version;
      }
      return state;
    });
    active.transitions = next.catch(() => undefined);
    return next;
  }

  private async deliberate(port: CouncilPort, active: ActiveRun): Promise<void> {
    const { run, controller } = active;
    const { preset, brief, focus } = run;
    const started = await this.transition(active, { kind: RunEventKind.Started, count: preset.members.length });
    if (started.phase !== RunPhase.Deliberating) return;
    const timeout = AbortSignal.timeout(preset.timeoutSeconds * 1000);
    const signal = AbortSignal.any([controller.signal, timeout]);
    const topic = focus || "Weigh in on the current discussion.";
    const prompt = `Conversation at launch:\n${brief.context}\n\nCouncil request:\n${topic}`;
    await Promise.all(preset.members.map(async (member, index) => {
      let result: Extract<RunEvent, { kind: typeof RunEventKind.MemberSettled }>["result"];
      try {
        const reply = await withAbort(signal, () => port.invoke({
          runId: run.id, origin: brief.origin, member, signal, prompt,
          instructions: member.role === undefined ? preset.instructions : `${member.role}. ${preset.instructions}`,
        }));
        result = { status: MemberStatus.Completed, reply: { ...reply, text: limited(reply.text, 5000) } };
      } catch {
        result = controller.signal.aborted ? { status: MemberStatus.Canceled }
          : timeout.aborted ? { status: MemberStatus.TimedOut }
          : { status: MemberStatus.Failed, reason: "The member could not reply." };
      }
      await this.transition(active, { kind: RunEventKind.MemberSettled, index, result });
    }));
    await this.synthesize(port, active);
  }

  private async synthesize(port: CouncilPort, active: ActiveRun): Promise<void> {
    const { run, controller } = active;
    if (run.state.phase !== RunPhase.Synthesizing) return;
    const { attempt, members } = run.state;
    const { origin, context } = run.brief;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(run.preset.timeoutSeconds * 1000)]);
    const reports = members.map((result, index) => ({
      member: run.preset.members[index]?.role ?? `Member ${index + 1}`,
      status: result.status,
      ...(result.status === MemberStatus.Completed ? { reply: result.reply.text } : {}),
    }));
    let answer;
    try {
      answer = await withAbort(signal, () => port.invoke({
        runId: run.id, origin, signal, member: { kind: MemberKind.Model, model: run.preset.chair },
        instructions: run.preset.instructions,
        prompt: JSON.stringify({ context, request: run.focus || "Weigh in on the current discussion.", reports }),
      }));
    } catch {
      await this.transition(active, { kind: RunEventKind.ChairFailed, attempt });
      return;
    }
    const state = await this.transition(active, { kind: RunEventKind.ChairCompleted, attempt, answer });
    if (state.phase === RunPhase.Completed) {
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
