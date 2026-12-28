import { afterEach, expect, test } from "bun:test";
import { answerApproval } from "@agent-harness/app/features/approvals/Approvals";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { resetDrawers } from "@agent-harness/app/features/chat/WorkDrawerState";
import { cleanup, fireEvent, releaseDom, render, waitFor } from "./Dom";

releaseDom();
afterEach(() => {
  cleanup();
  resetSessionFeeds();
  resetDrawers();
});

test("opening a work drawer of a partly read turn reads the older steps and stays open", async () => {
  const { client } = createDemoBackend({ validate: true });
  const { session } = await client.sessions.create({ title: "Long turn" });
  const { turn } = await client.turns.start({ sessionId: session.id, message: "please approve this" });
  const state = async () => (await client.turns.get({ sessionId: session.id, turnId: turn!.id }));
  await waitFor(async () => expect((await state()).turn.state).toBe("awaiting_approval"), { timeout: 8000 });
  const [waiting] = (await client.approvals.waiting({})).items;
  await answerApproval(client, { sessionId: session.id, askId: waiting!.askId, approved: true, duration: "once" });
  await waitFor(async () => expect((await state()).turn.state).toBe("final_answer"), { timeout: 8000 });

  const list = client.turns.messages.list.bind(client.turns.messages);
  const asked: unknown[] = [];
  client.turns.messages.list = (params) => { asked.push(params.limit); if (asked.length > 20) process.exit(3); return list(params); };
  const transcript = client.sessions.transcript.bind(client.sessions);
  client.sessions.transcript = (params) => transcript({ ...params, tail: 1 });

  window.location.hash = `#/sessions/${session.id}`;
  const ui = render(<App connection={{ mode: "demo", client, label: "Demo", dispose: () => client.close() }} />);
  try {
    const trigger = await waitFor(() => {
      const found = ui.container.querySelector<HTMLElement>('[data-slot="work-drawer-trigger"]');
      expect(found).not.toBeNull();
      return found!;
    }, { timeout: 8000 });
    expect(ui.container.textContent).not.toContain("write_note");
    fireEvent.click(trigger);
    await waitFor(() => expect(ui.container.textContent).toContain("write_note"), { timeout: 8000 });
    expect(ui.container.querySelector('[data-slot="work-drawer"]')?.getAttribute("data-open")).toBe("true");
    expect(ui.container.querySelector('[data-slot="earlier-steps"]')).toBeNull();
    expect(asked).toEqual([10]);
  } finally {
    ui.unmount();
  }
}, 30000);

test("a followed reply stays visible while only the newest turn reconciles", async () => {
  const { client } = createDemoBackend({ validate: true });
  const { session } = await client.sessions.create({ title: "Reconcile a reply" });
  const sessionId = session.id;
  const { turn } = await client.turns.start({ sessionId, message: "please approve this" });
  const transcript = client.sessions.transcript.bind(client.sessions);
  const limits: (number | undefined)[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  client.sessions.transcript = async (params, options) => {
    const page = await transcript(params, options);
    if (params.sessionId === sessionId && page.items.at(-1)?.turn.state === "final_answer") {
      limits.push(params.limit);
      await gate;
    }
    return page;
  };
  window.location.hash = `#/sessions/${sessionId}`;
  const ui = render(<App connection={{ mode: "demo", client, label: "Demo", dispose: () => client.close() }} />);
  try {
    const article = () => ui.container.querySelector(`article[data-turn="${turn!.id}"]`);
    await waitFor(() => expect(article()?.textContent).toContain("Waiting for approval"), { timeout: 8000 });
    const [waiting] = (await client.approvals.waiting({})).items;
    await answerApproval(client, { sessionId, askId: waiting!.askId, approved: true, duration: "once" });
    await waitFor(() => expect(limits.length).toBeGreaterThan(0), { timeout: 8000 });
    await waitFor(() => expect(article()?.textContent).toContain("the note is saved"), { timeout: 8000 });
    expect(limits.every(limit => limit === 1)).toBe(true);
  } finally {
    release();
    ui.unmount();
  }
}, 30000);
