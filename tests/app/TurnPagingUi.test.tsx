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
  client.turns.messages.list = (params) => { asked.push(params.beforeSequence); if (asked.length > 20) process.exit(3); return list(params); };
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
    expect(asked).toHaveLength(1);
  } finally {
    ui.unmount();
  }
}, 30000);
