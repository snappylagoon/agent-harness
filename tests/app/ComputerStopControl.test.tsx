import { afterEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ComputerStopControl } from "@agent-harness/app/features/computer/ComputerStopControl";
import type { ComputerShellPort } from "@agent-harness/app/features/computer/Shell";
import { ComputerStopEventKind, ComputerStopPhase, IDLE_STOP_STATE, canResume, canStop, nextComputerStopState, stopVisible } from "@agent-harness/app/features/computer/StopState";
import type { ComputerStopEvent, ComputerStopState, StopStatus } from "@agent-harness/app/features/computer/StopState";

import { cleanup, fireEvent, render, waitFor } from "./Dom";

afterEach(cleanup);

const grant = { id: "g1", sessionId: "s", revision: 2, mode: "observe" as const };
const approved = { ...grant, state: "approved" };
const ready: StopStatus = { grant: approved, target: { id: "t1", phase: "ready" } };
const waiting: StopStatus = { grant: approved, target: { id: "t1", phase: "awaiting_person", reason: "user_takeover" } };
const revoked: StopStatus = { grant: { ...approved, state: "revoked" }, target: null };
const observed = (status: StopStatus | null): ComputerStopEvent => ({ kind: ComputerStopEventKind.Observed, status });
const active: ComputerStopState = { phase: ComputerStopPhase.Active, grant };
const awaiting: ComputerStopState = { phase: ComputerStopPhase.AwaitingPerson, grant, targetId: "t1", reason: "user_takeover" };
const revoking: ComputerStopState = { phase: ComputerStopPhase.Revoking, grant };
const failed: ComputerStopState = { phase: ComputerStopPhase.RevokeFailed, grant };

describe("the stop state", () => {
  test.each<[string, ComputerStopState, ComputerStopEvent, ComputerStopState]>([
    ["idle sees an approved grant", IDLE_STOP_STATE, observed(ready), active],
    ["idle sees a waiting target", IDLE_STOP_STATE, observed(waiting), awaiting],
    ["a revoked grant is idle", active, observed(revoked), IDLE_STOP_STATE],
    ["no status is idle", awaiting, observed(null), IDLE_STOP_STATE],
    ["a waiting target resumes to active", awaiting, observed(ready), active],
    ["stop from active revokes", active, { kind: ComputerStopEventKind.StopRequested }, revoking],
    ["stop while waiting revokes", awaiting, { kind: ComputerStopEventKind.StopRequested }, revoking],
    ["stop after a failure tries again", failed, { kind: ComputerStopEventKind.StopRequested }, revoking],
    ["stop in idle is stale", IDLE_STOP_STATE, { kind: ComputerStopEventKind.StopRequested }, IDLE_STOP_STATE],
    ["a second stop while revoking is stale", revoking, { kind: ComputerStopEventKind.StopRequested }, revoking],
    ["a status of the old grant does not leave revoking", revoking, observed(ready), revoking],
    ["revoked ends in idle", revoking, { kind: ComputerStopEventKind.Revoked }, IDLE_STOP_STATE],
    ["revoked in active is stale", active, { kind: ComputerStopEventKind.Revoked }, active],
    ["a failed revoke keeps the grant", revoking, { kind: ComputerStopEventKind.RevokeFailed }, failed],
    ["a failed revoke in active is stale", active, { kind: ComputerStopEventKind.RevokeFailed }, active],
  ])("%s", (_name, from, event, to) => expect(nextComputerStopState(from, event)).toEqual(to));

  test.each<[ComputerStopState, boolean, boolean, boolean]>([
    [IDLE_STOP_STATE, false, false, false],
    [active, true, true, false],
    [awaiting, true, true, true],
    [revoking, true, false, false],
    [failed, true, true, false],
  ])("flags of %o are derived: visible %p, stop %p, resume %p", (state, visible, stop, resume) => {
    expect([stopVisible(state), canStop(state), canResume(state)]).toEqual([visible, stop, resume]);
  });
});

function world(status: StopStatus | null) {
  const demo = createDemoBackend({ validate: true });
  const log = { revokes: [] as unknown[], resumes: [] as unknown[], released: 0, shellResumed: 0 };
  const client = { ...demo.client, computer: {
    status: async () => ({ available: true, grant: status?.grant ?? null, target: status?.target ?? null }),
    grants: { revoke: async (p: unknown) => { log.revokes.push(p); return {}; } },
    resume: async (p: unknown) => { log.resumes.push(p); return {}; },
  } } as unknown as typeof demo.client;
  const shell: ComputerShellPort = { onFact: () => () => undefined, releaseAll: async () => { log.released++; }, resume: async () => { log.shellResumed++; } };
  const view = render(
    <ClientProvider value={{ client, ai: {} as never, mode: "demo", label: "Fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <ComputerStopControl sessionIds={["s"]} shell={shell} />
      </QueryClientProvider>
    </ClientProvider>,
  );
  return { log, view };
}

describe("the stop control", () => {
  test("hidden while no grant is active", async () => {
    const w = world(null);
    await new Promise((r) => setTimeout(r, 30));
    expect(w.view.container.querySelector("[data-surface=computer-stop]")).toBeNull();
  });
  test("a click on Stop revokes the grant once and releases the input", async () => {
    const w = world(ready);
    const stop = await waitFor(() => w.view.getByRole("button", { name: "Stop" }));
    fireEvent.click(stop);
    await waitFor(() => expect(w.log.revokes).toEqual([{ grantId: "g1", expectedRevision: 2 }]));
    expect(w.log.released).toBe(1);
  });
  test("a waiting window shows the reason and Resume gives it back", async () => {
    const w = world(waiting);
    const resume = await waitFor(() => w.view.getByRole("button", { name: "Resume" }));
    expect(w.view.container.textContent).toContain("You took over the input");
    fireEvent.click(resume);
    await waitFor(() => expect(w.log.resumes).toEqual([{ targetId: "t1" }]));
    expect(w.log.shellResumed).toBe(1);
  });
});
