import { expect, test } from "bun:test";
import { AiCallerKind, ComputerActionKind, ComputerGrantMode, ComputerRefusalCode, COMPUTER_CONTROLLER_LIMITS, type AiCaller, type ComputerAction, type ComputerActionReceipt, type ComputerWindowIdentity } from "@agent-harness/core";
import type { ComputerAutomationRecord, IComputerAutomationRepository } from "@agent-harness/sessions";
import { acceptComputerReceipt, authorizeComputer, claimComputerAction, prepareComputerAction, revokeComputerGrant, type ComputerServiceAuthority } from "@agent-harness/sessions/services";
import { OWNER_ONLY } from "@agent-harness/sessions/Access";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";

const TENANT = "t";
let now = 1_000_000;
const controller = { controllerInstanceId: "c1", controllerEpoch: 1 };
const scope: ComputerServiceAuthority = { tenant: TENANT, controller };
const person: AiCaller = { id: "ann", name: null, kind: AiCallerKind.User };
const agent: AiCaller = { id: "ann", name: null, kind: AiCallerKind.Service };
const win = (id: string): ComputerWindowIdentity => ({ windowId: id, processId: 7, processCreationTime: 100 });
const attach = (id: string, mode: typeof ComputerGrantMode[keyof typeof ComputerGrantMode] = ComputerGrantMode.Drive): ComputerAction => ({ kind: ComputerActionKind.Attach, windowId: id, mode });

/** A small in-memory repository with the unique request identity and the revision race of the real one. */
function fakeRepository(): IComputerAutomationRepository {
  const rows = new Map<string, ComputerAutomationRecord>();
  const of = <K extends ComputerAutomationRecord["kind"]>(kind: K) => [...rows.values()].filter((row): row is Extract<ComputerAutomationRecord, { kind: K }> => row.kind === kind);
  const byRequest = async (kind: string, tenant: string, sessionId: string, callerId: string, requestId: string) => [...rows.values()].find(row => row.kind === kind && row.tenant === tenant && row.sessionId === sessionId && row.callerId === callerId && row.requestId === requestId) ?? null;
  return {
    get: async id => rows.get(id) ?? null,
    byRequest,
    list: async (kind, sessionId, limit) => [...rows.values()].filter(row => row.kind === kind && row.sessionId === sessionId).slice(0, limit),
    approvedGrants: async (tenant, limit) => of("grant").filter(row => row.tenant === tenant && row.state.phase === "approved").slice(0, limit),
    pendingCaptures: async () => [],
    pendingActions: async tenant => of("action").filter(row => row.tenant === tenant && row.state.phase !== "terminal"),
    add: async record => (await byRequest(record.kind, record.tenant, record.sessionId, record.callerId, record.requestId)) ?? (rows.set(record.id, record), record),
    replace: async (record, expected) => { if (rows.get(record.id)?.revision !== expected) return false; rows.set(record.id, record); return true; },
    deleteForSession: async sessionId => { for (const [id, row] of rows) if (row.sessionId === sessionId) rows.delete(id); },
  };
}
function world() {
  const repository = fakeRepository();
  const sessions = new Map(["s1", "s2"].map(id => [id, { id, tenant: TENANT, ownerId: "ann" }]));
  const env = { uow: { computerAutomation: repository, sessions: { get: async (id: string) => sessions.get(id) ?? null }, sessionProjects: { get: async () => null } }, clock: { now: () => new Date(now) }, access: OWNER_ONLY } as unknown as SessionEnv;
  return { env, repository };
}
const prepare = (env: SessionEnv, extra: Record<string, unknown>) => prepareComputerAction(env, { caller: agent, sessionId: "s1", requestId: "r1", action: attach("w1"), ...extra } as never, scope);
const identityOf = (action: Awaited<ReturnType<typeof prepare>>) => action.request.identity;
const attached = (action: Awaited<ReturnType<typeof prepare>>, window = win("w1")): ComputerActionReceipt => ({ kind: "attached", identity: identityOf(action), actionId: action.id, targetEpoch: 1, window, title: "Notepad" });
/** Attach a window by implicit consent and settle the attach so the target is ready at epoch 1. */
async function attachReady(w: ReturnType<typeof world>, sessionId = "s1", windowId = "w1", requestId = "r1") {
  const action = await prepareComputerAction(w.env, { caller: agent, sessionId, requestId, action: attach(windowId), implicitConsent: true, window: win(windowId) }, scope);
  await claimComputerAction(w.env, action.id, controller, scope);
  await acceptComputerReceipt(w.env, attached(action, win(windowId)), scope);
  return action;
}

test("implicit consent mints a grant only when implicitConsent is exactly true", async () => {
  const refused = [{}, { implicitConsent: false }, { implicitConsent: "true" }, { implicitConsent: 1 }];
  for (const extra of refused) {
    const w = world();
    await expect(prepare(w.env, { ...extra, window: win("w1") })).rejects.toThrow(/no consent grant/);
    expect(await w.repository.approvedGrants(TENANT, 10)).toHaveLength(0);
  }
  const w = world();
  const action = await prepare(w.env, { implicitConsent: true, window: win("w1") });
  const grants = await w.repository.approvedGrants(TENANT, 10);
  expect(grants).toHaveLength(1);
  expect(grants[0]).toMatchObject({ mode: ComputerGrantMode.Drive, screenshots: false, window: win("w1") });
  expect(action.state.phase).toBe("queued");
});

test("one grant per desktop: a second attach is busy until the first is revoked or expires", async () => {
  const w = world();
  await attachReady(w);
  await expect(prepareComputerAction(w.env, { caller: agent, sessionId: "s2", requestId: "r2", action: attach("w2"), implicitConsent: true, window: win("w2") }, scope)).rejects.toThrow(ComputerRefusalCode.Busy);
  const grant = (await w.repository.approvedGrants(TENANT, 10))[0]!;
  await revokeComputerGrant(w.env, { caller: person, grantId: grant.id, expectedRevision: grant.revision }, scope);
  const second = await prepareComputerAction(w.env, { caller: agent, sessionId: "s2", requestId: "r2", action: attach("w2"), implicitConsent: true, window: win("w2") }, scope);
  expect(second.state.phase).toBe("queued");
  now += COMPUTER_CONTROLLER_LIMITS.leaseDurationMs + 1;
  const third = await prepareComputerAction(w.env, { caller: agent, sessionId: "s1", requestId: "r3", action: attach("w3"), implicitConsent: true, window: win("w3") }, scope);
  expect(third.state.phase).toBe("queued");
});

test("an explicit grant also refuses while the desktop is busy", async () => {
  const w = world();
  await attachReady(w);
  await expect(authorizeComputer(w.env, { caller: person, sessionId: "s2", requestId: "g1", window: win("w2"), mode: ComputerGrantMode.Observe }, scope)).rejects.toThrow(ComputerRefusalCode.Busy);
});

test("an observe grant refuses click, type and key, and a drive attach", async () => {
  const w = world();
  const grant = await authorizeComputer(w.env, { caller: person, sessionId: "s1", requestId: "g1", window: win("w1"), mode: ComputerGrantMode.Observe }, scope);
  expect(grant.screenshots).toBe(false);
  await expect(prepare(w.env, { requestId: "a0", action: attach("w1", ComputerGrantMode.Drive) })).rejects.toThrow(ComputerRefusalCode.ModeObserveOnly);
  const action = await prepare(w.env, { requestId: "a1", action: attach("w1", ComputerGrantMode.Observe) });
  await claimComputerAction(w.env, action.id, controller, scope);
  await acceptComputerReceipt(w.env, attached(action), scope);
  const targetId = identityOf(action).targetId;
  const drives: ComputerAction[] = [
    { kind: ComputerActionKind.Click, expectedTargetEpoch: 1, snapshotId: "s", elementRef: "e" },
    { kind: ComputerActionKind.Type, expectedTargetEpoch: 1, snapshotId: "s", elementRef: "e", text: "x" },
    { kind: ComputerActionKind.Key, expectedTargetEpoch: 1, key: "Enter" },
  ];
  for (const drive of drives) await expect(prepare(w.env, { requestId: `d_${drive.kind}`, targetId, action: drive })).rejects.toThrow(ComputerRefusalCode.ModeObserveOnly);
});

test("only a person revokes; an agent caller is refused and the grant stays approved", async () => {
  const w = world();
  await attachReady(w);
  const grant = (await w.repository.approvedGrants(TENANT, 10))[0]!;
  await expect(revokeComputerGrant(w.env, { caller: agent, grantId: grant.id, expectedRevision: grant.revision }, scope)).rejects.toThrow(/a person must revoke/);
  expect((await w.repository.get(grant.id))?.kind === "grant" && (await w.repository.get(grant.id) as { state: { phase: string } }).state.phase).toBe("approved");
});

test("revoke stops queued actions and closes the target", async () => {
  const w = world();
  const first = await attachReady(w);
  const targetId = identityOf(first).targetId;
  const queued = await prepare(w.env, { requestId: "r2", targetId, action: { kind: ComputerActionKind.Snapshot, expectedTargetEpoch: 1, maxNodes: 10, maxTextChars: 100 } });
  const grant = (await w.repository.approvedGrants(TENANT, 10))[0]!;
  await revokeComputerGrant(w.env, { caller: person, grantId: grant.id, expectedRevision: grant.revision }, scope);
  expect((await w.repository.get(queued.id) as { state: { phase: string; receipt?: { code: string } } }).state).toMatchObject({ phase: "terminal", receipt: { code: ComputerRefusalCode.LeaseRevoked } });
  expect((await w.repository.get(targetId) as { state: { phase: string } }).state.phase).toBe("closed");
});

test("prepare is idempotent by request id; the same id with another action conflicts", async () => {
  const w = world();
  const input = { implicitConsent: true, window: win("w1") };
  const one = await prepare(w.env, input), two = await prepare(w.env, input);
  expect(two.id).toBe(one.id);
  expect(await w.repository.list("action", "s1", 10)).toHaveLength(1);
  await expect(prepare(w.env, { ...input, action: attach("w1", ComputerGrantMode.Observe) })).rejects.toThrow(/changed/);
});

test("a duplicate, stale or foreign receipt is inert", async () => {
  const w = world();
  const action = await prepare(w.env, { implicitConsent: true, window: win("w1") });
  expect(await acceptComputerReceipt(w.env, attached(action), scope)).toBeNull();
  await claimComputerAction(w.env, action.id, controller, scope);
  expect(await acceptComputerReceipt(w.env, attached(action, win("other")), scope)).toBeNull();
  expect(await acceptComputerReceipt(w.env, attached(action), { tenant: TENANT, controller: { controllerInstanceId: "c2", controllerEpoch: 1 } })).toBeNull();
  expect(await acceptComputerReceipt(w.env, { kind: "closed", identity: identityOf(action), actionId: action.id }, scope)).toBeNull();
  expect((await acceptComputerReceipt(w.env, attached(action), scope))?.state.phase).toBe("terminal");
  const revision = (await w.repository.get(action.id))!.revision;
  expect(await acceptComputerReceipt(w.env, attached(action), scope)).toBeNull();
  expect((await w.repository.get(action.id))!.revision).toBe(revision);
});

test("receipts move the target machine: attached readies it, snapshot keeps refs, acted drops them", async () => {
  const w = world();
  const first = await attachReady(w);
  const targetId = identityOf(first).targetId;
  const phase = async () => ((await w.repository.get(targetId)) as { state: { phase: string; observation?: { snapshot: unknown; target: { targetEpoch: number } } } }).state;
  expect(await phase()).toMatchObject({ phase: "ready", observation: { snapshot: null, target: { targetEpoch: 1 } } });
  const snap = await prepare(w.env, { requestId: "r2", targetId, action: { kind: ComputerActionKind.Snapshot, expectedTargetEpoch: 1, maxNodes: 10, maxTextChars: 100 } });
  expect((await phase()).phase).toBe("busy");
  await claimComputerAction(w.env, snap.id, controller, scope);
  await acceptComputerReceipt(w.env, { kind: "snapshot", identity: identityOf(snap), actionId: snap.id, targetEpoch: 2, snapshotId: "sn", nodes: [{ elementRef: "e1", role: "button", name: "OK" }], truncated: false }, scope);
  expect(await phase()).toMatchObject({ phase: "ready", observation: { target: { targetEpoch: 2 }, snapshot: { snapshotId: "sn" } } });
  const click = await prepare(w.env, { requestId: "r3", targetId, action: { kind: ComputerActionKind.Click, expectedTargetEpoch: 2, snapshotId: "sn", elementRef: "e1" } });
  await claimComputerAction(w.env, click.id, controller, scope);
  await acceptComputerReceipt(w.env, { kind: "acted", identity: identityOf(click), actionId: click.id, targetEpoch: 3 }, scope);
  expect(await phase()).toMatchObject({ phase: "ready", observation: { target: { targetEpoch: 3 }, snapshot: null } });
  await expect(prepare(w.env, { requestId: "r4", targetId, action: { kind: ComputerActionKind.Click, expectedTargetEpoch: 3, snapshotId: "sn", elementRef: "e1" } })).rejects.toThrow(/changed/);
});

test.each([
  ["consent on", true, true],
  ["consent off", false, false],
  ["a non boolean", "yes", false],
  ["absent", undefined, false],
])("the implicit grant takes its pixel flag from the host input: %s", async (_name, screenshots, expected) => {
  const w = world();
  await prepare(w.env, { implicitConsent: true, window: win("w1"), ...(screenshots === undefined ? {} : { screenshots }) });
  expect((await w.repository.approvedGrants(TENANT, 10))[0]!.screenshots).toBe(expected);
});

test("a screenshot is admitted on a grant without the pixel flag: the flag gates only the model", async () => {
  const w = world();
  const attachedAction = await attachReady(w);
  const shot = await prepareComputerAction(w.env, { caller: agent, sessionId: "s1", requestId: "r_shot", targetId: identityOf(attachedAction).targetId, action: { kind: ComputerActionKind.Screenshot, expectedTargetEpoch: 1 } }, scope);
  expect(shot.state.phase).toBe("queued");
  expect(shot.request.authority.screenshots).toBe(false);
});

const appsAction: ComputerAction = { kind: ComputerActionKind.Apps };
const appsReceipt = (action: Awaited<ReturnType<typeof prepare>>): ComputerActionReceipt => ({ kind: "apps", identity: identityOf(action), actionId: action.id, apps: [] });

test("apps needs no grant and no target: it is queued bound to the controller", async () => {
  const w = world();
  const action = await prepare(w.env, { action: appsAction, implicitConsent: true });
  expect(action.state.phase).toBe("queued");
  expect(action.targetId).toBeNull();
  expect(action.request.identity.controllerInstanceId).toBe(controller.controllerInstanceId);
  expect(await w.repository.approvedGrants(TENANT, 10)).toHaveLength(0);
  expect(await w.repository.list("target", "s1", 10)).toHaveLength(0);
});

test("the same request id returns the same apps record", async () => {
  const w = world();
  const first = await prepare(w.env, { action: appsAction });
  expect((await prepare(w.env, { action: appsAction })).id).toBe(first.id);
});

test("apps without a bound controller is refused", async () => {
  const w = world();
  await expect(prepareComputerAction(w.env, { caller: agent, sessionId: "s1", requestId: "r1", action: appsAction } as never, { tenant: TENANT, controller: null })).rejects.toThrow(/native computer controller/);
});

test("the controller claims apps and its receipt settles the action", async () => {
  const w = world();
  const action = await prepare(w.env, { action: appsAction });
  expect(await claimComputerAction(w.env, action.id, controller, scope)).not.toBeNull();
  const settled = await acceptComputerReceipt(w.env, appsReceipt(action), scope);
  expect(settled?.state.phase).toBe("terminal");
});
