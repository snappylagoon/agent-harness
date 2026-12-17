import { describe, expect, test } from "bun:test";
import { chooseOsClient, Presence, PresenceClientBound, type PresenceViewer } from "@agent-harness/notifications";

type OsRow = Parameters<typeof chooseOsClient>[0][number];
const client = (clientId: string, at: number, visible: boolean, focusedSessionId: string | null = null): OsRow => ({ clientId, at, visible, focusedSessionId });

describe("osClientFor a person", () => {
  test("only that person's clients count, for the choice and for the focus", () => {
    const presence = new Presence(() => 0);
    presence.set("alice", { clientId: "a", visible: true, focusedSessionId: "s1" });
    presence.set("bob", { clientId: "b", visible: true, focusedSessionId: null });
    expect(presence.osClientFor("s1", "bob")).toBe("b");
    expect(presence.osClientFor("s1", "alice")).toBeNull();
    expect(presence.osClientFor("s1", "carol")).toBeNull();
    expect(presence.focusedOn("s1", "bob")).toBe(false);
    expect(presence.focusedOn("s1", "alice")).toBe(true);
  });
});

describe("chooseOsClient", () => {
  const cases: [string, OsRow[], string | null][] = [
    ["no client", [], null],
    ["a client has the session focused", [client("a", 1, true, "s1"), client("b", 2, true)], null],
    ["the visible client with the latest activity", [client("a", 5, true), client("b", 3, true), client("c", 9, false)], "a"],
    ["a focus on another session does not block", [client("a", 1, true, "s2")], "a"],
    ["none visible: the latest that reported", [client("a", 1, false), client("b", 4, false)], "b"],
  ];
  test.each(cases)("%s", (_name, clients, expected) => {
    expect(chooseOsClient(clients, "s1")).toBe(expected);
  });
});

const viewer = (clientId: string, focused: boolean, typing: boolean, personId = "p1"): PresenceViewer => ({ personId, clientId, focused, typing });

function world() {
  const clock = { now: 0 };
  const presence = new Presence(() => clock.now);
  const deltas: PresenceViewer[][] = [];
  return { clock, presence, deltas, watch: (sessionId: string) => presence.subscribe(sessionId, (viewers) => deltas.push(viewers)) };
}

describe("Presence", () => {
  test("a client is gone after 45 s without a heartbeat, a heartbeat keeps it, remove drops it", () => {
    const { clock, presence } = world();
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1" });
    presence.set("p1", { clientId: "b", visible: false, focusedSessionId: null });
    clock.now = 44_000;
    expect(presence.focusedOn("s1")).toBe(true);
    presence.set("p1", { clientId: "b", visible: false, focusedSessionId: null });
    clock.now = 45_000;
    expect(presence.clients().map((c) => c.clientId)).toEqual(["b"]);
    expect(presence.focusedOn("s1")).toBe(false);
    presence.remove("b");
    expect(presence.osClientFor("s1")).toBeNull();
  });

  // The lifecycle table of Presence.ts: [state before, event, state after] read through the viewer of "s1".
  type Step = { event: "report" | "report_typing" | "report_not_typing" | "wait" | "close"; ms?: number };
  const table: [string, Step[], PresenceViewer[]][] = [
    ["Absent, report: Idle", [{ event: "report" }], [viewer("a", true, false)]],
    ["Idle, report: Idle", [{ event: "report" }, { event: "report" }], [viewer("a", true, false)]],
    ["Idle, typing report: Typing", [{ event: "report" }, { event: "report_typing" }], [viewer("a", true, true)]],
    ["Typing, typing report: Typing", [{ event: "report_typing" }, { event: "wait", ms: 4_000 }, { event: "report_typing" }, { event: "wait", ms: 4_000 }], [viewer("a", true, true)]],
    ["Typing, typing false: Idle", [{ event: "report_typing" }, { event: "report_not_typing" }], [viewer("a", true, false)]],
    ["Typing, 5 s without refresh: Idle", [{ event: "report_typing" }, { event: "wait", ms: 5_000 }], [viewer("a", true, false)]],
    ["Present, 45 s of silence: Absent", [{ event: "report" }, { event: "wait", ms: 45_000 }], []],
    ["Present, socket closed: Absent", [{ event: "report" }, { event: "close" }], []],
  ];
  test.each(table)("%s", (_name, steps, expected) => {
    const { clock, presence } = world();
    for (const step of steps) {
      if (step.event === "wait") clock.now += step.ms ?? 0;
      else if (step.event === "close") presence.remove("a");
      else presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1", typing: step.event === "report_typing" });
    }
    expect(presence.snapshot("s1")).toEqual(expected);
  });

  test("a client id bound to another person is refused", () => {
    const { presence } = world();
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1" });
    expect(() => presence.set("p2", { clientId: "a", visible: true, focusedSessionId: "s2" })).toThrow(PresenceClientBound);
    expect(presence.snapshot("s1")).toEqual([viewer("a", true, false)]);
    expect(presence.snapshot("s2")).toEqual([]);
  });

  test("typing expires after 5 s without a refresh", () => {
    const { clock, presence, deltas, watch } = world();
    watch("s1");
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1", typing: true });
    clock.now = 4_999;
    presence.sweep();
    expect(deltas).toEqual([[viewer("a", true, true)]]);
    clock.now = 5_000;
    presence.sweep();
    expect(deltas.at(-1)).toEqual([viewer("a", true, false)]);
  });
});

describe("Presence hub", () => {
  test("a snapshot lists the viewers of one session, ordered by client id", () => {
    const { presence } = world();
    presence.set("p2", { clientId: "b", visible: true, focusedSessionId: "s1", typing: true });
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1" });
    presence.set("p3", { clientId: "c", visible: true, focusedSessionId: "s2" });
    expect(presence.snapshot("s1")).toEqual([viewer("a", true, false), viewer("b", true, true, "p2")]);
  });

  test("deltas follow a report, a move to another session and a close, and a heartbeat that changes nothing sends none", () => {
    const { presence, deltas, watch } = world();
    watch("s1");
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1" });
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1" });
    expect(deltas).toEqual([[viewer("a", true, false)]]);
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s2" });
    expect(deltas.at(-1)).toEqual([]);
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1" });
    presence.remove("a");
    expect(deltas.at(-1)).toEqual([]);
    expect(deltas).toHaveLength(4);
  });

  test("a client that goes silent is dropped and the watcher is told; an unsubscribed watcher hears nothing", () => {
    const { clock, presence, deltas, watch } = world();
    const stop = watch("s1");
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1" });
    clock.now = 45_000;
    presence.sweep();
    expect(deltas.at(-1)).toEqual([]);
    stop();
    presence.set("p1", { clientId: "a", visible: true, focusedSessionId: "s1" });
    expect(deltas).toHaveLength(2);
  });
});
