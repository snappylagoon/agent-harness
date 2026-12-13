import { describe, expect, test } from "bun:test";

import { HostDisposedError, hostAllows, hostStep } from "@agent-harness/host/HostPhase";
import type { HostDoor, HostEvent, HostPhase } from "@agent-harness/host/HostPhase";

// The host lifecycle: every phase x every event, and every phase x every door.

describe("hostStep: phase x event", () => {
  test.each([
    ["created", "start", "starting"],
    ["created", "started", "created"],
    ["created", "start_failed", "created"],
    ["created", "dispose", "disposing"],
    ["created", "drained", "created"],
    ["starting", "start", "starting"],
    ["starting", "started", "started"],
    ["starting", "start_failed", "created"],
    ["starting", "dispose", "disposing"],
    ["starting", "drained", "starting"],
    ["started", "start", "started"],
    ["started", "started", "started"],
    ["started", "start_failed", "started"],
    ["started", "dispose", "disposing"],
    ["started", "drained", "started"],
    ["disposing", "start", "disposing"],
    ["disposing", "started", "disposing"],
    ["disposing", "start_failed", "disposing"],
    ["disposing", "dispose", "disposing"],
    ["disposing", "drained", "disposed"],
    ["disposed", "start", "disposed"],
    ["disposed", "started", "disposed"],
    ["disposed", "start_failed", "disposed"],
    ["disposed", "dispose", "disposed"],
    ["disposed", "drained", "disposed"],
  ] as [HostPhase, HostEvent, HostPhase][])("%s + %s -> %s", (from, event, to) => {
    expect(hostStep(from, event)).toBe(to);
  });
});

describe("hostAllows: phase x door", () => {
  const open: HostDoor[] = ["start", "detach", "subscribe", "work"];
  test.each([
    ["created", open],
    ["starting", open],
    ["started", open],
    ["disposing", ["work"]],
    ["disposed", []],
  ] as [HostPhase, HostDoor[]][])("%s opens %p", (phase, doors) => {
    expect((["start", "detach", "subscribe", "work"] as HostDoor[]).filter((door) => hostAllows(phase, door))).toEqual(doors);
  });

  test("the refusal is coded host_disposed", () => {
    expect(new HostDisposedError("work")).toMatchObject({ code: "host_disposed" });
  });
});
