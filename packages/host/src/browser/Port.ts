import type { AiCaller, BrowserProfileRestriction } from "@agent-harness/core";
import { withTimeout } from "@agent-harness/core";
import { EventType, type Bus } from "@agent-harness/event-bus";
import { Service } from "@agent-harness/kernel";
import type { Context, IBrowserAutomationPort, IBrowserGeneration, IBrowserActionView, IBrowserCaptureView } from "@agent-harness/kernel";
import type { Session, TurnServices, BrowserActionRecord } from "@agent-harness/sessions";
import { prepareBrowserAction, cancelBrowserAction, reconcileBrowserActions, getBrowserRecord, getBrowserCapture, defaultContentHash } from "@agent-harness/sessions/services";
import type { BrowserAction } from "@agent-harness/protocol/BrowserAutomation";
import type { HostBrowserAutomationRelay } from "./Relay";
import type { SecretPlaceholders } from "./Secrets";

/**
 * The host side of `ctx.browserAutomation` (docs/PLUGIN_CAPABILITIES.md, the browser capability): the narrow port a browser-tools plugin reads.
 * It wraps the pieces `browserTools` (Tools.ts) uses: the relay authority, the sessions unit of the active turn, the bus wait and the secret
 * placeholders. A plugin never gets `env`, the relay, the bus, the controller identity or a repository.
 *
 * Generation states: active (controller captured at `begin`) -> stale (the controller or tenant changed: `check` throws) -> done (`cancelAll`).
 * The restriction (a database read, 5 s) is read once at the first `prepare` or `restriction()`, never in `begin` (the factory limit is 2 s).
 */

/** The turn a browser generation may start for: the session and the services of its active turn. */
export interface BrowserTurn { readonly session: Session; readonly services: TurnServices }

const activeTurns = new Map<string, BrowserTurn>();
/** The agent source notes the services of the turn it builds (the latest one per session wins; a closed turn's services refuse every callback). */
export function noteBrowserTurn(session: Session, services: TurnServices): void { activeTurns.set(session.id, { session, services }); }

/** The journal operations the port calls; the defaults are the sessions services. A test gives fakes. */
export interface BrowserPortOps {
  readonly prepare: typeof prepareBrowserAction;
  readonly cancel: typeof cancelBrowserAction;
  readonly reconcile: typeof reconcileBrowserActions;
  readonly record: typeof getBrowserRecord;
  readonly capture: typeof getBrowserCapture;
}
const DEFAULT_OPS: BrowserPortOps = { prepare: prepareBrowserAction, cancel: cancelBrowserAction, reconcile: reconcileBrowserActions, record: getBrowserRecord, capture: getBrowserCapture };

export interface BrowserPortDeps {
  readonly relay: Pick<HostBrowserAutomationRelay, "authority">;
  readonly bus: () => Promise<Bus>;
  /** Read at each use (the store may be absent). */
  readonly secrets?: () => SecretPlaceholders | undefined;
  /** The session and active turn services, or undefined when none is active. */
  readonly turn?: (sessionId: string) => BrowserTurn | undefined;
  /** The session's access profiles (a database read through the turn services). */
  readonly restriction: (turn: BrowserTurn, signal: AbortSignal) => Promise<BrowserProfileRestriction | undefined>;
  readonly ops?: Partial<BrowserPortOps>;
}

export function createBrowserAutomationPort(deps: BrowserPortDeps): IBrowserAutomationPort {
  const ops: BrowserPortOps = { ...DEFAULT_OPS, ...deps.ops };
  const lookup = deps.turn ?? ((sessionId: string) => activeTurns.get(sessionId));
  return {
    begin(sessionId, turnId) {
      if (turnId === undefined) return { unavailable: true };
      const turn = lookup(sessionId);
      if (turn === undefined || turn.services.sessionId !== turn.session.id || turn.session.id !== sessionId || turn.services.turnId !== turnId) return { unavailable: true };
      const controller = deps.relay.authority().controller;
      if (controller === null) return { unavailable: true };
      return generation(deps, ops, turn, controller);
    },
    checkSecrets(text) { deps.secrets?.()?.resolve(text); },
    redact(text) { return deps.secrets?.()?.redact(text) ?? text; },
  };
}

type Controller = NonNullable<ReturnType<HostBrowserAutomationRelay["authority"]>["controller"]>;

function generation(deps: BrowserPortDeps, ops: BrowserPortOps, turn: BrowserTurn, controller: Controller): IBrowserGeneration {
  const { session, services } = turn;
  const active = new Map<string, AiCaller>();
  const scope = (signal: AbortSignal) => ({ sessionId: services.sessionId, turnId: services.turnId, signal });
  const check = () => {
    const current = deps.relay.authority();
    if (current.tenant !== session.tenant || current.controller?.controllerInstanceId !== controller.controllerInstanceId || current.controller.controllerEpoch !== controller.controllerEpoch) throw new Error("browser generation controller unavailable");
  };
  let restriction: Promise<BrowserProfileRestriction | undefined> | undefined;
  const readRestriction = () => restriction ??= deps.restriction(turn, AbortSignal.timeout(5000));
  const read = (actionId: string, caller: AiCaller, signal: AbortSignal) => services.run(scope(signal), async env => {
    check(); await ops.reconcile(env, session.id, deps.relay.authority());
    const record = await ops.record(env, { caller, id: actionId }, deps.relay.authority());
    if (record.kind !== "action" || record.sessionId !== session.id) throw new Error("browser action unavailable");
    return record as BrowserActionRecord;
  });
  const cancel = async (actionId: string, caller: AiCaller) => {
    await withTimeout(5, signal => services.run(scope(signal), env => ops.cancel(env, { caller, actionId }, deps.relay.authority())));
    active.delete(actionId);
  };
  return {
    check,
    restriction: readRestriction,
    async prepare(call) {
      check();
      const restricted = await readRestriction();
      const record = await services.run(scope(AbortSignal.any([call.signal ?? new AbortController().signal, AbortSignal.timeout(5000)])), env => { check(); return ops.prepare(env, { caller: call.caller, sessionId: session.id, requestId: defaultContentHash({ turnId: services.turnId, callId: call.callId }), implicitConsent: true, ...(restricted === undefined ? {} : { restriction: restricted }), ...(call.pageId === undefined ? {} : { pageId: call.pageId }), action: call.action as unknown as BrowserAction }, deps.relay.authority()); });
      active.set(record.id, call.caller);
      return record.id;
    },
    async await(actionId, signal) {
      const caller = active.get(actionId);
      if (caller === undefined) throw new Error("browser action unavailable");
      const bus = await deps.bus();
      const after = await bus.head(); // before the first read: an event after it is seen, one before it is in the read
      let current = await read(actionId, caller, signal);
      if (current.state.phase !== "terminal") {
        await withTimeout(32, async timeout => {
          const both = AbortSignal.any([signal, timeout]);
          for await (const event of bus.subscribe([EventType.BrowserActionChanged, EventType.BrowserGrantChanged], { after, signal: both })) {
            if (!("kind" in event) && event.data["session_id"] !== session.id) continue;
            current = await read(actionId, caller, both);
            if (current.state.phase === "terminal") break;
          }
          both.throwIfAborted();
        });
      }
      if (current.state.phase !== "terminal") throw new Error("browser action observation unavailable");
      active.delete(actionId);
      return actionView(current);
    },
    async capture(captureId, caller) {
      check();
      const found = await services.run(scope(AbortSignal.timeout(5000)), env => { check(); return ops.capture(env, { caller, captureId }, deps.relay.authority()); });
      if (found.sessionId !== session.id) throw new Error("browser capture unavailable");
      return { id: found.id, sha256: found.candidate.sha256, bytes: found.candidate.bytes, width: found.candidate.width, height: found.candidate.height, mediaType: found.candidate.mediaType } satisfies IBrowserCaptureView;
    },
    async cancelAll() {
      try { for (const [actionId, caller] of [...active]) await cancel(actionId, caller); }
      finally { active.clear(); }
    },
  };
}

/** Ids and state only: no tenant, caller, request id or controller evidence. */
function actionView(record: BrowserActionRecord): IBrowserActionView {
  return { id: record.id, ...(record.pageId === undefined ? {} : { pageId: record.pageId }), state: record.state as unknown as IBrowserActionView["state"] };
}

/** `ctx.browserAutomation`: the port as a kernel service, so the guarded plugin context can hand out a checked view of it. */
export class BrowserAutomationService extends Service implements IBrowserAutomationPort {
  private readonly port: IBrowserAutomationPort;
  constructor(ctx: Context, deps: BrowserPortDeps) {
    super(ctx, "browserAutomation");
    this.port = createBrowserAutomationPort(deps);
  }
  begin(sessionId: string, turnId?: string) { return this.port.begin(sessionId, turnId); }
  checkSecrets(text: string) { this.port.checkSecrets(text); }
  redact(text: string) { return this.port.redact(text); }
}
