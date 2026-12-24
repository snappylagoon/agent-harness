import { describe, expect, test } from "bun:test";

import { BootEventKind, BootPhase, RESTARTING_MESSAGE, bootStep, initialBoot } from "@agent-harness/app/BootState";
import type { BootEvent, BootState } from "@agent-harness/app/BootState";
import type { Connection } from "@agent-harness/app/connection/Connect";

const connection = {} as Connection;
const connecting: BootState = initialBoot();
const ready: BootState = { phase: BootPhase.Ready, connection };
const failed: BootState = { phase: BootPhase.Failed, message: "boom", log: ["x"] };
const restarting: BootState = { phase: BootPhase.Restarting, connection, message: RESTARTING_MESSAGE };
const crash: BootEvent = { kind: BootEventKind.Progress, status: { phase: "failed", reason: "exited (code 1)", log: ["out"] } };

describe("bootStep", () => {
  test.each<[string, BootState, BootEvent, BootState]>([
    ["connecting + starting step", connecting, { kind: BootEventKind.Progress, status: { phase: "starting", step: "health" } }, { phase: BootPhase.Connecting, step: "Checking that the engine answers" }],
    ["connecting + connected", connecting, { kind: BootEventKind.Connected, connection }, ready],
    ["connecting + connect failed", connecting, { kind: BootEventKind.ConnectFailed, message: "boom", log: ["x"] }, failed],
    ["ready + crash (finding 18)", ready, crash, { phase: BootPhase.Failed, message: "exited (code 1)", log: ["out"] }],
    ["ready + ready status", ready, { kind: BootEventKind.Progress, status: { phase: "ready", url: "http://127.0.0.1:1" } }, ready],
    ["failed + crash status keeps the first failure", failed, crash, failed],
    ["failed + late connected is ignored", failed, { kind: BootEventKind.Connected, connection }, failed],
    ["failed + retry", failed, { kind: BootEventKind.Retry }, connecting],
    ["ready + retry (a new plan)", ready, { kind: BootEventKind.Retry }, connecting],
    ["connecting + retry", connecting, { kind: BootEventKind.Retry }, connecting],
    ["ready + restarting", ready, { kind: BootEventKind.Restarting }, restarting],
    ["restarting + rebound", restarting, { kind: BootEventKind.Rebound }, ready],
    ["restarting + host could not restart shows the failure", restarting, crash, { phase: BootPhase.Failed, message: "exited (code 1)", log: ["out"] }],
    ["restarting + no endpoint in time", restarting, { kind: BootEventKind.ConnectFailed, message: "No endpoint", log: [] }, { phase: BootPhase.Failed, message: "No endpoint", log: [] }],
    ["restarting + retry", restarting, { kind: BootEventKind.Retry }, connecting],
    ["connecting + restarting is ignored", connecting, { kind: BootEventKind.Restarting }, connecting],
    ["ready + rebound is ignored", ready, { kind: BootEventKind.Rebound }, ready],
    ["failed + restarting is ignored", failed, { kind: BootEventKind.Restarting }, failed],
  ])("%s", (_name, state, event, expected) => {
    expect(bootStep(state, event)).toEqual(expected);
  });
});
