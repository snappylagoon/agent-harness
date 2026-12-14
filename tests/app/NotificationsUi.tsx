import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";
import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import type { DemoBackend } from "@agent-harness/app/demo/Backend";
import { markServerNotice, resetAskNotices } from "@agent-harness/app/features/notifications/AskNotices";
import { clientIdOfWindow } from "@agent-harness/app/features/notifications/Notifications";
import { native, setNative } from "@agent-harness/app/native/Native";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The inbox, the badge, the presence and the OS notice, over the demo's in-memory bus. A second window is played by calling the demo client directly.
// Registered by `Ui.test.tsx`, which owns the one DOM.

const body = () => within(document.body);
const badge = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-testid="inbox-badge"]');
const count = (demo: DemoBackend, method: string): number => demo.calls.filter((call) => call.method === method).length;

export function notificationsTests(): void {
  // the hooks below belong to this describe: at the top level they would stub the native opener for every test of Ui.test.tsx
  describe("notifications", () => {
    let demo: DemoBackend;
    let restore: (() => void) | null = null;
    const notices: string[] = [];
    const clicks: (() => void)[] = [];
    let windowFocus = true;

    const open = (hash = "#/models") => {
      const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
      window.location.hash = hash;
      return render(<App connection={connection} />);
    };

    beforeEach(() => {
      demo = createDemoBackend({ validate: true });
      notices.length = 0;
      clicks.length = 0;
      windowFocus = true;
      resetAskNotices();
      document.hasFocus = () => windowFocus;
      restore = setNative({ notify: async (title, _body, onClick) => void (notices.push(title), onClick !== undefined && clicks.push(onClick)), openExternal: async () => undefined, openPath: async () => false, pickFiles: async () => [] });
    });
    afterEach(() => {
      cleanup();
      restore?.();
    });

    describe("inbox and badge", () => {
      test.each(["#/models", "#/settings"])("at %s the badge shows the unseen count and clears on a notification.seen of another client", async (hash) => {
        open(hash);
        await body().findByRole("button", { name: "Notifications" });
        demo.notifications.raise("approval_needed", "s1");
        demo.notifications.raise("turn_failed", "s2");
        await waitFor(() => expect(badge()?.textContent).toBe("2"));
        await demo.client.notifications.markSeen({ all: true });
        await waitUntilGone(badge);
      });

      test("the list shows the fixed titles; opening one marks it seen once, dismiss calls the SDK once", async () => {
        open();
        // the app opens a session only once it resolves it: the notifications name sessions the demo really has
        const [s1, s2] = [(await demo.client.sessions.create({})).session.id, (await demo.client.sessions.create({})).session.id];
        demo.notifications.raise("approval_needed", s1);
        demo.notifications.raise("turn_failed", s2);
        fireEvent.click(await body().findByRole("button", { name: "Notifications, 2 unseen" }));
        const list = await body().findByRole("list", { name: "Notification list" });
        expect(within(list).getAllByRole("listitem").map((row) => row.textContent)).toEqual([expect.stringContaining("Turn failed"), expect.stringContaining("Approval needed")]);

        fireEvent.click(within(list).getByRole("button", { name: "Dismiss Turn failed" }));
        await waitFor(() => expect(within(list).queryAllByRole("listitem")).toHaveLength(1));
        expect(count(demo, "notifications.dismiss")).toBe(1);

        fireEvent.click(within(list).getByRole("button", { name: /^Approval needed/ }));
        await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${s1}`));
        expect(count(demo, "notifications.mark_seen")).toBe(1);
      });
    });

    describe("the self-edit approval card", () => {
      const request = { approval_id: "ap1", sha: "abcdef1234567", gates: [{ id: "G01", status: "PASS" }], cost_usd: 0.5, protected_touched: ["config/a.yaml"], diff_stat: { files: 2, insertions: 7, deletions: 1 }, reasons: ["protected files touched: config/a.yaml"] };

      test("shows the proof summary; Approve answers once and the card goes on the answered event", async () => {
        open();
        void demo.bus.publish({ type: EventType.SelfEditApprovalRequested, source: "host", subject: null, data: request });
        fireEvent.click(await body().findByRole("button", { name: /^Notifications/ }));
        const card = await body().findByTestId("self-edit-approval");
        expect(card.textContent).toContain("Candidate abcdef1234");
        expect(card.textContent).toContain("+7 -1");
        expect(card.textContent).toContain("protected files touched: config/a.yaml");
        fireEvent.click(within(card).getByRole("button", { name: "Approve" }));
        await waitUntilGone(() => document.querySelector('[data-testid="self-edit-approval"]'));
        expect(demo.calls.filter((call) => call.method === "notifications.answer_self_edit").map((call) => call.params)).toEqual([{ approval_id: "ap1", decision: "approve" }]);
      });
    });

    describe("the OS notice", () => {
      test.each([
        ["this window", () => clientIdOfWindow(), 1],
        ["another window", () => "win-other", 0],
        ["no client", () => null, 0],
      ])("os_client_id of %s: %p notices besides the sentinel", async (_name, target, shown) => {
        open();
        await waitFor(() => expect(count(demo, "presence.set")).toBeGreaterThan(0));
        // events are ordered: the sentinel naming this window is shown last, so what came before it has been handled by then
        await body().findByRole("button", { name: "Notifications" });
        await new Promise((resolve) => setTimeout(resolve, 20));
        demo.notifications.publish("notification.created", { notification_id: "n-x", kind: "turn_failed", session_id: null, os_client_id: target() });
        demo.notifications.publish("notification.created", { notification_id: "n-sentinel", kind: "turn_finished", session_id: null, os_client_id: clientIdOfWindow() });
        await waitFor(() => expect(notices.length).toBeGreaterThan(0));
        expect(notices).toHaveLength(1 + shown);
      });
    });

    describe("the notice of a new ask", () => {
      const ask = async (title: string): Promise<string> => {
        const { session } = await demo.client.sessions.create({ title });
        await demo.client.turns.start({ sessionId: session.id, message: "approve it" });
        return session.id;
      };
      const quiet = () => new Promise((resolve) => setTimeout(resolve, 2_000));
      // A hidden window is no OS target of the demo's own `notification.created`, so these tests see the ask notice alone (the server notice is the OS notice's tests above).
      const visibility = (state: string): void => void Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      beforeEach(() => visibility("hidden"));
      afterEach(() => visibility("visible"));
      const settled = async () => {
        open();
        await body().findByRole("button", { name: "Notifications" });
        await new Promise((resolve) => setTimeout(resolve, 50));
      };

      test("one notice for a new ask, and a click opens its session", async () => {
        await settled();
        const id = await ask("One");
        await waitFor(() => expect(notices).toEqual(["Allow write_note?"]), { timeout: 4_000 });
        clicks[0]!();
        await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${id}`)); // a workspace address is committed once its session resolved
      }, 10_000);

      test("two asks in a burst coalesce into one notice", async () => {
        await settled();
        await ask("One");
        await ask("Two");
        await waitFor(() => expect(notices).toEqual(["2 agents need you"]), { timeout: 4_000 });
      }, 10_000);

      test("the same ask never notices twice", async () => {
        await settled();
        await ask("One");
        await waitFor(() => expect(notices).toHaveLength(1), { timeout: 4_000 });
        await demo.client.approvals.waiting({});
        void demo.bus.publish({ type: EventType.ApprovalAsked, source: "host", subject: null, data: {} });
        await quiet();
        expect(notices).toHaveLength(1);
      }, 10_000);

      test("a focused window showing the asking session stays silent", async () => {
        await settled();
        const { session } = await demo.client.sessions.create({ title: "Here" });
        window.location.hash = `#/sessions/${session.id}`;
        await new Promise((resolve) => setTimeout(resolve, 50));
        await demo.client.turns.start({ sessionId: session.id, message: "approve it" });
        await quiet();
        expect(notices).toEqual([]);
      }, 10_000);

      test("a session whose server notice was just shown is skipped", async () => {
        await settled();
        const { session } = await demo.client.sessions.create({ title: "Dup" });
        markServerNotice(session.id);
        await demo.client.turns.start({ sessionId: session.id, message: "approve it" });
        await quiet();
        expect(notices).toEqual([]);
      }, 10_000);

      test("a denied permission resolves without throwing", async () => {
        const real = globalThis.Notification;
        const fake = Object.assign(function () {}, { permission: "denied", requestPermission: async () => "denied" });
        (globalThis as { Notification: unknown }).Notification = fake;
        try {
          restore?.();
          restore = null;
          await expect(native.notify("Hello", "", () => undefined)).resolves.toBeUndefined();
        } finally {
          (globalThis as { Notification: unknown }).Notification = real;
        }
      });
    });

    describe("presence", () => {
      test("the chat header shows who views and who is typing", async () => {
        const { session } = await demo.client.sessions.create({ title: "Shared" });
        open(`#/sessions/${session.id}`);
        await body().findByRole("button", { name: "Notifications" });
        expect(document.querySelector('[data-testid="presence-bar"]')).toBeNull();
        // another window of the same person looks at the chat: the header shows it
        await demo.client.presence.set({ clientId: "other-window", visible: true, focusedSessionId: session.id });
        await waitFor(() => expect(document.querySelector('[data-testid="presence-bar"]')).not.toBeNull());
        expect(document.querySelector('[data-testid="presence-typing"]')).toBeNull();
        await demo.client.presence.set({ clientId: "other-window", visible: true, focusedSessionId: session.id, typing: true });
        await waitFor(() => expect(document.querySelector('[data-testid="presence-typing"]')?.textContent).toBe("demo-user is typing"));
        await demo.client.presence.set({ clientId: "other-window", visible: true, focusedSessionId: null });
        await waitUntilGone(() => document.querySelector('[data-testid="presence-bar"]'));
      });

      test("the composer reports typing, never the text", async () => {
        const { session } = await demo.client.sessions.create({ title: "Typing" });
        open(`#/sessions/${session.id}`);
        const box = await body().findByRole("textbox", { name: "Message" });
        fireEvent.change(box, { target: { value: "a secret draft" } });
        await waitFor(() => expect(demo.calls.filter((call) => call.method === "presence.set").some((call) => (call.params as { typing?: boolean }).typing === true)).toBe(true));
        expect(JSON.stringify(demo.calls.filter((call) => call.method === "presence.set"))).not.toContain("secret");
      });

      test("is sent on a visibility change", async () => {
        open();
        await waitFor(() => expect(count(demo, "presence.set")).toBeGreaterThan(0));
        const before = count(demo, "presence.set");
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        try {
          document.dispatchEvent(new Event("visibilitychange"));
          await waitFor(() => expect(count(demo, "presence.set")).toBe(before + 1));
          const last = demo.calls.filter((call) => call.method === "presence.set").at(-1)!;
          expect(last.params).toMatchObject({ client_id: clientIdOfWindow(), visible: false });
        } finally {
          Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
        }
      });
    });
  });
}
