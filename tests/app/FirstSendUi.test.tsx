import { afterEach, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { resetPending } from "@agent-harness/app/features/chat/PendingSession";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { counting } from "./CountingClient";
import { cleanup, fireEvent, releaseDom, render, setOnScreen, waitFor } from "./Dom";

// The optimistic first message in the DOM, on the demo world: the person's message and the chat's address are there while the host has not answered
// `sessions.create`; the sidebar and the settings are not read per row; a failure offers Retry, which resumes on the same session id.

releaseDom();
afterEach(() => {
  cleanup();
  resetPending();
  resetSessionFeeds();
  setOnScreen(() => true);
});

const MESSAGE = "Hello optimistic world";
const pendingText = (): string => document.querySelector("section[aria-label=Chat][data-state]")?.textContent ?? "";
const storedText = (): string => document.querySelector("article[data-turn]")?.textContent ?? "";

async function landing(options: { readonly hold?: Promise<void>; readonly failCreate?: boolean; readonly oldSessions?: number } = {}) {
  const demo = createDemoBackend({ validate: false });
  for (let index = 0; index < (options.oldSessions ?? 0); index += 1) await demo.client.sessions.create({ title: `Old ${index}` });
  const counts = new Map<string, number>();
  const settingsReads = new Map<string, number>();
  const original = demo.client.sessions.settings.get.bind(demo.client.sessions.settings);
  (demo.client.sessions.settings as { get: unknown }).get = (params: { sessionId: string }, call: unknown) => { settingsReads.set(params.sessionId, (settingsReads.get(params.sessionId) ?? 0) + 1); return (original as (a: unknown, b: unknown) => unknown)(params, call); };
  const created: unknown[] = [];
  const inner = counting(demo.client, counts);
  let failures = options.failCreate === true ? 1 : 0;
  const client = new Proxy(inner as object, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (key !== "sessions") return value;
      return new Proxy(value as object, {
        get(sessions, name, inside) {
          const method = Reflect.get(sessions, name, inside);
          if (name !== "create") return method;
          return async (params: unknown, call: unknown) => {
            created.push(params);
            if (options.hold !== undefined) await options.hold;
            if (failures > 0) { failures -= 1; throw new Error("create refused"); }
            return await (method as (a: unknown, b: unknown) => Promise<unknown>)(params, call);
          };
        },
      });
    },
  });
  window.location.hash = "#/sessions";
  const view = render(<App connection={{ mode: "demo", client, label: "test", dispose: () => demo.client.close() } as unknown as Connection} />);
  const box = (await waitFor(() => view.getByRole("textbox", { name: "Message" }), { timeout: 20000 })) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: MESSAGE } });
  return { demo, counts, created, view, box, settingsReads };
}

test("the message and the chat address are there before the host answers sessions.create", async () => {
  let release: () => void = () => undefined;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const { box, view, created, demo } = await landing({ hold });
  fireEvent.keyDown(box, { key: "Enter", code: "Enter" });
  await waitFor(() => expect(window.location.hash).toMatch(/^#\/.*sessions\/[A-Za-z0-9_-]{8,}/), { timeout: 8000 });
  await waitFor(() => expect(pendingText()).toContain(MESSAGE));
  const id = /sessions\/([A-Za-z0-9_-]+)/.exec(window.location.hash)![1]!;
  expect(created).toHaveLength(1);
  expect((created[0] as { sessionId?: string }).sessionId).toBe(id);
  release();
  // reconciled: the stored chat shows the same message on the same address, the session exists under the client's id
  await waitFor(async () => expect((await demo.client.sessions.get({ sessionId: id })).session.id).toBe(id), { timeout: 8000 });
  await waitFor(() => expect(storedText()).toContain(MESSAGE), { timeout: 8000 });
  expect(window.location.hash).toContain(id);
}, 60000);

test("a send reads the settings of a sidebar row once, not again for each event", async () => {
  const { box, view, settingsReads } = await landing({ oldSessions: 8 });
  await new Promise((done) => setTimeout(done, 400));
  fireEvent.keyDown(box, { key: "Enter", code: "Enter" });
  await waitFor(() => expect(pendingText() + storedText()).toContain(MESSAGE), { timeout: 8000 });
  await new Promise((done) => setTimeout(done, 2500));
  // the bus fires several session events during a first message: an old row is still read once, whatever the events
  const oldRows = [...settingsReads].filter(([id]) => id.startsWith("session-"));
  expect(oldRows.length).toBeGreaterThan(0);
  expect(oldRows.every(([, reads]) => reads === 1)).toBe(true);
}, 60000);

test("a failed create shows Retry, and the retry makes the session on the same id", async () => {
  const { box, view, created, demo } = await landing({ failCreate: true });
  fireEvent.keyDown(box, { key: "Enter", code: "Enter" });
  const retry = await waitFor(() => view.getByRole("button", { name: "Retry" }), { timeout: 8000 });
  expect(pendingText()).toContain(MESSAGE);
  fireEvent.click(retry);
  await waitFor(() => expect(created).toHaveLength(2), { timeout: 8000 });
  expect((created[1] as { sessionId?: string }).sessionId).toBe((created[0] as { sessionId?: string }).sessionId);
  await waitFor(async () => expect((await demo.client.sessions.list({})).items.length).toBe(1), { timeout: 8000 });
}, 60000);
