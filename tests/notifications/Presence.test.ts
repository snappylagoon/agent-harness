import { describe, expect, test } from "bun:test";
import { chooseOsClient, Presence, type PresenceClient } from "@agent-harness/notifications";

const client = (clientId: string, at: number, visible: boolean, focusedSessionId: string | null = null): PresenceClient => ({ clientId, at, visible, focusedSessionId });

describe("chooseOsClient", () => {
  const cases: [string, PresenceClient[], string | null][] = [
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

describe("Presence", () => {
  test("a client is gone after 45 s without a heartbeat, a heartbeat keeps it, remove drops it", () => {
    let now = 0;
    const presence = new Presence(() => now);
    presence.set({ clientId: "a", visible: true, focusedSessionId: "s1" });
    presence.set({ clientId: "b", visible: false, focusedSessionId: null });
    now = 44_000;
    expect(presence.focusedOn("s1")).toBe(true);
    presence.set({ clientId: "b", visible: false, focusedSessionId: null });
    now = 45_000;
    expect(presence.clients().map((c) => c.clientId)).toEqual(["b"]);
    expect(presence.focusedOn("s1")).toBe(false);
    presence.remove("b");
    expect(presence.osClientFor("s1")).toBeNull();
  });
});
