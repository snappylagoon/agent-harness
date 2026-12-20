import type { AiCaller, ComputerAction, ComputerWindowIdentity } from "@agent-harness/core";
import { ComputerActionKind, withTimeout, AiErrorCode, ComputerStatusReason, ComputerRefusalCode, ComputerRestrictionRule, computerRestrictionVerdict } from "@agent-harness/core";
import type { ComputerProfileRestriction } from "@agent-harness/core";
import { EventType, type Bus } from "@agent-harness/event-bus";
import { ComputerUnavailableReason, Service, type ComputerUnavailableReasonName } from "@agent-harness/kernel";
import type { Context, IComputerAutomationPort, IComputerGeneration, IComputerActionView, IComputerCaptureView } from "@agent-harness/kernel";
import type { Session, TurnServices, ComputerActionRecord } from "@agent-harness/sessions";
import { SessionRefused, prepareComputerAction, cancelComputerAction, reconcileComputerActions, getComputerRecord, readComputerCapture, defaultContentHash } from "@agent-harness/sessions/services";
import { COMPUTER_BIND_WAIT_MS, type HostComputerAutomationRelay } from "./Relay";
import type { SecretPlaceholders } from "../browser/Secrets";
import { assessAction, gateErrorVerdict, type GateInput, type GateVerdict } from "./Gate";
import { deciderAsk, type DeciderVerdict } from "./Decider";


export function computerHostUnavailable(os: boolean, elevated: boolean): typeof ComputerUnavailableReason.Os | typeof ComputerUnavailableReason.ElevatedHost | undefined {
  if (!os) return ComputerUnavailableReason.Os;
  return elevated ? ComputerUnavailableReason.ElevatedHost : undefined;
}
export function computerStatusReason(facts: { os: boolean; elevated: boolean; controller: boolean }): typeof ComputerStatusReason[keyof typeof ComputerStatusReason] | undefined {
  const host = computerHostUnavailable(facts.os, facts.elevated);
  if (host === ComputerUnavailableReason.Os) return ComputerStatusReason.Os;
  if (host === ComputerUnavailableReason.ElevatedHost) return ComputerStatusReason.ElevatedHost;
  return facts.controller ? undefined : ComputerStatusReason.NoController;
}

export function computerProfileRefusal(restriction: ComputerProfileRestriction | undefined, window: { readonly title: string; readonly processName: string } | undefined): string | undefined {
  if (restriction === undefined) return undefined;
  if (window === undefined) return `rule: ${ComputerRefusalCode.ProfileRefused}: the application of this target is not known, and a profile restricts what can be attached`;
  const verdict = computerRestrictionVerdict(restriction, window);
  if (verdict.allowed) return undefined;
  return `rule: ${ComputerRefusalCode.ProfileRefused}: ${window.processName === "" ? window.title : window.processName} ${verdict.rule === ComputerRestrictionRule.Deny ? "is in the deny list of" : "is not in the allow list of"} profile ${verdict.profileName}`;
}

export interface ComputerTurn { readonly session: Session; readonly services: TurnServices }

const activeTurns = new Map<string, ComputerTurn>();
export function noteComputerTurn(session: Session, services: TurnServices): void { activeTurns.set(session.id, { session, services }); }

export interface ComputerPortOps {
  readonly prepare: typeof prepareComputerAction;
  readonly cancel: typeof cancelComputerAction;
  readonly reconcile: typeof reconcileComputerActions;
  readonly record: typeof getComputerRecord;
  readonly readCapture: typeof readComputerCapture;
}
const DEFAULT_OPS: ComputerPortOps = { prepare: prepareComputerAction, cancel: cancelComputerAction, reconcile: reconcileComputerActions, record: getComputerRecord, readCapture: readComputerCapture };

type Restriction = Awaited<ReturnType<IComputerGeneration["restriction"]>>;

export interface ComputerWindowDirectory {
  readonly elevated?: () => boolean;
  readonly describeWindow?: (windowId: string) => { readonly title: string; readonly processName: string } | undefined;
  readonly resolveWindow?: (windowId: string) => ComputerWindowIdentity | undefined;
}

export interface ComputerPortDeps {
  readonly relay: Pick<HostComputerAutomationRelay, "authority"> & Partial<Pick<HostComputerAutomationRelay, "waitForController">>;
  readonly bindWaitMs?: number;
  readonly log?: (line: string) => void;
  readonly bus: () => Promise<Bus>;
  readonly secrets?: () => SecretPlaceholders | undefined;
  readonly turn?: (sessionId: string) => ComputerTurn | undefined;
  readonly restriction: (turn: ComputerTurn, signal: AbortSignal) => Promise<Restriction>;
  readonly os?: () => boolean;
  readonly elevated?: () => boolean;
  readonly describeWindow?: (windowId: string) => { readonly title: string; readonly processName: string } | undefined;
  readonly resolveWindow?: (windowId: string) => ComputerWindowIdentity | undefined;
  readonly screenshots?: () => boolean;
  readonly ops?: Partial<ComputerPortOps>;
  readonly decider?: (input: GateInput, signal: AbortSignal) => Promise<DeciderVerdict>;
}

export function createComputerAutomationPort(deps: ComputerPortDeps): IComputerAutomationPort {
  const ops: ComputerPortOps = { ...DEFAULT_OPS, ...deps.ops };
  const lookup = deps.turn ?? ((sessionId: string) => activeTurns.get(sessionId));
  const supported = deps.os ?? (() => process.platform === "win32");
  const refuse = (sessionId: string, reason: ComputerUnavailableReasonName) => { deps.log?.(`computer begin refused: reason=${reason} session=${sessionId}`); return { unavailable: true, reason } as const; };
  const begin = (sessionId: string, turnId: string | undefined, quiet = false): ReturnType<IComputerAutomationPort["begin"]> => {
    const no = (reason: ComputerUnavailableReasonName) => quiet ? { unavailable: true, reason } as const : refuse(sessionId, reason);
    const host = computerHostUnavailable(supported(), deps.elevated?.() === true);
    if (host !== undefined) return no(host);
    if (turnId === undefined) return no(ComputerUnavailableReason.NoTurn);
    const turn = lookup(sessionId);
    if (turn === undefined || turn.services.sessionId !== turn.session.id || turn.session.id !== sessionId || turn.services.turnId !== turnId) return no(ComputerUnavailableReason.NoTurn);
    const controller = deps.relay.authority().controller;
    if (controller === null) return no(ComputerUnavailableReason.NoController);
    return generation(deps, ops, turn, controller);
  };
  return {
    begin: (sessionId, turnId) => begin(sessionId, turnId),
    async beginWhenBound(sessionId, turnId, signal) {
      const first = begin(sessionId, turnId, true);
      if (!("unavailable" in first) || first.reason !== ComputerUnavailableReason.NoController || deps.relay.waitForController === undefined) return "unavailable" in first ? refuse(sessionId, first.reason) : first;
      await deps.relay.waitForController(deps.bindWaitMs ?? COMPUTER_BIND_WAIT_MS, signal);
      const second = begin(sessionId, turnId, true);
      return "unavailable" in second ? refuse(sessionId, second.reason) : second;
    },
    checkSecrets(text) { deps.secrets?.()?.resolve(text); },
    redact(text) { return deps.secrets?.()?.redact(text) ?? text; },
  };
}

type Controller = NonNullable<ReturnType<HostComputerAutomationRelay["authority"]>["controller"]>;
const WRITE_ACTIONS: readonly string[] = [ComputerActionKind.Click, ComputerActionKind.Type, ComputerActionKind.Key];

function generation(deps: ComputerPortDeps, ops: ComputerPortOps, turn: ComputerTurn, controller: Controller): IComputerGeneration {
  const { session, services } = turn;
  const active = new Map<string, AiCaller>();
  const scope = (signal: AbortSignal) => ({ sessionId: services.sessionId, turnId: services.turnId, signal });
  const check = () => {
    const current = deps.relay.authority();
    if (current.tenant !== session.tenant || current.controller?.controllerInstanceId !== controller.controllerInstanceId || current.controller.controllerEpoch !== controller.controllerEpoch) throw new Error("computer generation controller unavailable");
  };
  let restriction: Promise<Restriction> | undefined;
  const readRestriction = () => restriction ??= deps.restriction(turn, AbortSignal.timeout(5000));
  const read = (actionId: string, caller: AiCaller, signal: AbortSignal) => services.run(scope(signal), async env => {
    check(); await ops.reconcile(env, session.id, deps.relay.authority());
    const record = await ops.record(env, { caller, id: actionId }, deps.relay.authority());
    if (record.kind !== "action" || record.sessionId !== session.id) throw new Error("computer action unavailable");
    return record as ComputerActionRecord;
  });
  const cancel = async (actionId: string, caller: AiCaller) => {
    await withTimeout(5, signal => services.run(scope(signal), env => ops.cancel(env, { caller, actionId }, deps.relay.authority())));
    active.delete(actionId);
  };
  const gateInput = async (call: Parameters<IComputerGeneration["prepare"]>[0], signal: AbortSignal): Promise<GateInput> => {
    const action = call.action as { kind: string; text?: string; key?: string; elementRef?: string };
    const input: { kind: string; text?: string; key?: string; window?: GateInput["window"]; element?: GateInput["element"] } = { kind: action.kind };
    if (action.text !== undefined) input.text = action.text;
    if (action.key !== undefined) input.key = action.key;
    if (call.targetId === undefined) return input;
    const found = await services.run(scope(signal), async env => { check(); try { return await ops.record(env, { caller: call.caller, id: call.targetId! }, deps.relay.authority()); } catch { return null; } });
    if (found?.kind !== "target" || found.sessionId !== session.id) return input;
    const observed = found.state.phase === "ready" ? found.state.observation : found.state.phase === "busy" || found.state.phase === "awaiting_person" ? found.state.prior : null;
    const title = observed?.target.windowTitle;
    const node = observed?.snapshot?.nodes.find(candidate => candidate.elementRef === action.elementRef);
    return { ...input, ...(title === undefined ? {} : { window: { title } }), ...(node === undefined ? {} : { element: { role: node.role, name: node.name } }) };
  };
  return {
    check,
    restriction: readRestriction,
    async prepare(call) {
      check();
      const restricted = (await readRestriction()) as ComputerProfileRestriction | undefined;
      if (call.action.kind === ComputerActionKind.Attach && restricted !== undefined) {
        const refusal = computerProfileRefusal(restricted, deps.describeWindow?.(String(call.action["windowId"])));
        if (refusal !== undefined) throw new SessionRefused(AiErrorCode.InvalidInput, refusal);
      }
      const signal = AbortSignal.any([call.signal ?? new AbortController().signal, AbortSignal.timeout(5000)]);
      if (WRITE_ACTIONS.includes(call.action.kind)) {
        let verdict: GateVerdict | DeciderVerdict;
        try {
          const input = await gateInput(call, signal);
          verdict = assessAction(input);
          if (verdict.verdict === "allow" && deps.decider !== undefined) {
            try { verdict = await deps.decider(input, signal); } catch { verdict = deciderAsk("the decider failed"); }
          }
        } catch { verdict = gateErrorVerdict(); }
        if (verdict.verdict !== "allow") throw new SessionRefused(AiErrorCode.InvalidInput, `rule: gate_denied: ${verdict.text}`);
      }
      const window = call.action.kind === ComputerActionKind.Attach ? deps.resolveWindow?.(String(call.action["windowId"])) : undefined;
      const record = await services.run(scope(signal), env => { check(); return ops.prepare(env, { caller: call.caller, sessionId: session.id, requestId: defaultContentHash({ turnId: services.turnId, callId: call.callId }), implicitConsent: true, screenshots: deps.screenshots?.() === true, ...(call.targetId === undefined ? {} : { targetId: call.targetId }), ...(window === undefined ? {} : { window }), action: call.action as unknown as ComputerAction }, deps.relay.authority()); });
      active.set(record.id, call.caller);
      return record.id;
    },
    async await(actionId, signal) {
      const caller = active.get(actionId);
      if (caller === undefined) throw new Error("computer action unavailable");
      const bus = await deps.bus();
      const after = await bus.head();
      let current = await read(actionId, caller, signal);
      if (current.state.phase !== "terminal") {
        await withTimeout(32, async timeout => {
          const both = AbortSignal.any([signal, timeout]);
          for await (const event of bus.subscribe([EventType.ComputerActionChanged, EventType.ComputerGrantChanged], { after, signal: both })) {
            if (!("kind" in event) && event.data["session_id"] !== session.id) continue;
            current = await read(actionId, caller, both);
            if (current.state.phase === "terminal") break;
          }
          both.throwIfAborted();
        });
      }
      if (current.state.phase !== "terminal") throw new Error("computer action observation unavailable");
      active.delete(actionId);
      return actionView(current);
    },
    async capture(captureId, caller) {
      check();
      const found = await services.run(scope(AbortSignal.timeout(5000)), env => { check(); return ops.record(env, { caller, id: captureId }, deps.relay.authority()); });
      if (found.kind !== "capture" || found.sessionId !== session.id) throw new Error("computer capture unavailable");
      return { id: found.id, sha256: found.candidate.sha256, bytes: found.candidate.bytes, width: found.candidate.width, height: found.candidate.height, mediaType: found.candidate.mediaType } satisfies IComputerCaptureView;
    },
    async pixels(captureId, caller) {
      try {
        check();
        return await services.run(scope(AbortSignal.timeout(5000)), async env => {
          check();
          const found = await ops.record(env, { caller, id: captureId }, deps.relay.authority());
          if (found.kind !== "capture" || found.sessionId !== session.id || found.state.phase !== "ready") return null;
          const grant = await ops.record(env, { caller, id: found.identity.grantId }, deps.relay.authority());
          if (grant.kind !== "grant" || grant.sessionId !== session.id || grant.state.phase !== "approved" || grant.expiresAt <= Date.now() || !grant.screenshots) return null;
          const read = await ops.readCapture(env, { caller, captureId }, deps.relay.authority());
          return { mediaType: "image/png" as const, data: read.data };
        });
      } catch { return null; }
    },
    async cancelAll() {
      try { for (const [actionId, caller] of [...active]) await cancel(actionId, caller); }
      finally { active.clear(); }
    },
  };
}

function actionView(record: ComputerActionRecord): IComputerActionView {
  return { id: record.id, ...(record.targetId === null ? {} : { targetId: record.targetId }), state: record.state as unknown as IComputerActionView["state"] };
}

export class ComputerAutomationService extends Service implements IComputerAutomationPort {
  private readonly port: IComputerAutomationPort;
  constructor(ctx: Context, deps: ComputerPortDeps) {
    super(ctx, "computerAutomation");
    this.port = createComputerAutomationPort(deps);
  }
  begin(sessionId: string, turnId?: string) { return this.port.begin(sessionId, turnId); }
  beginWhenBound(sessionId: string, turnId: string | undefined, signal: AbortSignal) { return this.port.beginWhenBound!(sessionId, turnId, signal); }
  checkSecrets(text: string) { this.port.checkSecrets(text); }
  redact(text: string) { return this.port.redact(text); }
}
