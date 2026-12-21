import { describe, expect, test } from "bun:test";

import { clientIdOfWindow, createdOf, focusedSessionOf, isOsClient } from "@agent-harness/app/features/notifications/Notifications";

const created = (osClientId: string | null) => createdOf({ type: "notification.created", data: { notification_id: "n1", kind: "turn_failed", session_id: "s1", os_client_id: osClientId } })!;

describe("the OS notice rule", () => {
  test.each([
    ["this window's id", clientIdOfWindow(), true],
    ["another window's id", "win-other", false],
    ["no client", null, false],
  ])("os_client_id %s: shown is %p", (_name, osClientId, shown) => {
    expect(isOsClient(created(osClientId), clientIdOfWindow())).toBe(shown);
  });

  test("another event type is not a notification.created", () => {
    expect(createdOf({ type: "notification.seen", data: { notification_id: "n1", kind: "x" } })).toBeNull();
  });
});

describe("the chat a window reports as focused", () => {
  test.each([
    ["/sessions/s1", "s1"],
    ["/sessions/s1?tab=x", "s1"],
    ["/chats/sessions/s1", "s1"],
    ["/projects/p1/sessions/s1", "s1"],
    ["/projects/p1/sessions/s1?pane=chat:s1", "s1"],
    ["/sessions/all", null],
    ["/models", null],
  ])("%s is %p", (path, expected) => {
    expect(focusedSessionOf(path)).toBe(expected);
  });
});
