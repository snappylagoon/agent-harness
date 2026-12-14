import { expect, test } from "bun:test";

import { createFakeLocal } from "@agent-harness/client-sdk/testing";

// The notification methods are in the typed surface with camelCase names, and the params and results cross as snake_case.

test("notifications.* and presence.set: camelCase in, snake_case on the wire", async () => {
  const { client, calls } = createFakeLocal({
    "notifications.list": { items: [{ id: "n1", kind: "turn_failed", title: "Turn failed", sessionId: "s1", createdAt: "2026-12-10T10:00:00.000Z", seenAt: null, dismissedAt: null }], unseenCount: 1 },
    "notifications.mark_seen": { marked: 1 },
    "notifications.dismiss": { dismissed: 1 },
    "notifications.settings.get": { preferences: { turn_failed: { os: true } } },
    "notifications.settings.set": { preferences: { turn_failed: { os: false } } },
    "presence.set": { ok: true },
  } as never);
  const inbox = await client.notifications.list({ includeSeen: true });
  expect(inbox.items[0]!.sessionId).toBe("s1");
  expect(inbox.unseenCount).toBe(1);
  expect(await client.notifications.markSeen({ ids: ["n1"] })).toEqual({ marked: 1 });
  expect(await client.notifications.dismiss({ ids: ["n1"] })).toEqual({ dismissed: 1 });
  expect((await client.notifications.settings.set({ preferences: { turn_failed: { os: false } } })).preferences["turn_failed"]).toEqual({ os: false });
  await client.presence.set({ clientId: "c1", visible: true, focusedSessionId: "s1", typing: true });
  const sent = calls.map((entry) => [entry.method, entry.params]);
  expect(sent).toContainEqual(["notifications.list", expect.objectContaining({ include_seen: true })]);
  expect(sent).toContainEqual(["presence.set", expect.objectContaining({ client_id: "c1", visible: true, focused_session_id: "s1", typing: true })]);
});
