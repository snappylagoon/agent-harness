import { beforeEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom (the window's localStorage); it must be evaluated first.
import "./Dom";

import { rememberLastChat, settleLastChat, startPath } from "@agent-harness/app/features/layout/LastPlace";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";

// The remembered chat is where a restart opens: it must be a chat that still has a pane. Closing a chat whose focus moves to a browser or terminal pane left the closed chat there,
// and the restart reopened it beside the saved panes (found by the Dock WebView2 spec, check "restarting the app on the same data").
describe("the chat the app was left on", () => {
  beforeEach(() => {
    resetPluginState();
  });

  test.each([
    { name: "the focused chat is remembered", saved: "a", focused: "b", open: ["a", "b"], expected: "/sessions/b" },
    { name: "the focus on a browser keeps a chat that is still open", saved: "b", focused: null, open: ["a", "b"], expected: "/sessions/b" },
    { name: "the focus on a browser replaces a closed chat with the first chat left", saved: "gone", focused: null, open: ["a", "b"], expected: "/sessions/a" },
    { name: "nothing remembered and the focus on a browser: the first chat", saved: null, focused: null, open: ["a"], expected: "/sessions/a" },
    { name: "no chat pane left changes nothing here", saved: "gone", focused: null, open: [], expected: "/sessions/gone" },
  ])("$name", ({ saved, focused, open, expected }) => {
    if (saved !== null) {
      rememberLastChat(`/sessions/${saved}`);
    }
    settleLastChat(focused, open);
    expect(startPath("/sessions", true)).toBe(expected);
  });
});
