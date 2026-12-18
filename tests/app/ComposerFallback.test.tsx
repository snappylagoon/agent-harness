import { afterEach, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { cleanup, releaseDom, render, setOnScreen, waitFor } from "./Dom";

// While the editor chunk (CodeMirror) loads, the composer shows a plain message box, never an empty one. This file loads no editor before the test.

releaseDom();
afterEach(() => { cleanup(); setOnScreen(() => true); });

test("the new-session composer has a plain message box before the editor chunk is loaded", async () => {
  const demo = createDemoBackend({ validate: false });
  window.location.hash = "#/chats/new";
  render(<App connection={{ mode: "demo", client: demo.client, label: "test", dispose: () => demo.client.close() } as unknown as Connection} />);
  const box = await waitFor(() => {
    const found = document.querySelector<HTMLTextAreaElement>('section[aria-label="New session"] textarea[aria-label="Message"]');
    if (found === null) throw new Error("no plain box yet");
    return found;
  }, { timeout: 20000, interval: 1 });
  expect(box.getAttribute("placeholder")).not.toBe("");
}, 40000);
