import { describe, expect, test } from "bun:test";

import { ClientAction } from "@agent-harness/plugin-commands";

import { ClientActionId, HANDLERS, MANIFEST_ACTIONS } from "@agent-harness/app/features/chat/ClientActions";
import type { ActionEnv, ClientActionId as AppId } from "@agent-harness/app/features/chat/ClientActions";

// The parity of the engine's client actions and the app's: a new id in packages/plugin-commands/src/ClientActions.ts with no handler here fails.

describe("the app's client actions", () => {
  test.each(Object.values(ClientAction))("the engine's %s has a handler", (id) => {
    expect(Object.values(ClientActionId)).toContain(id);
    expect(typeof HANDLERS[id as AppId]).toBe("function");
  });

  test("the app has no id the engine lacks", () => {
    expect(Object.values(ClientActionId).sort()).toEqual(Object.values(ClientAction).sort());
  });
});

describe("the actions a manifest may name", () => {
  test.each(MANIFEST_ACTIONS)("%s is a client action with a handler", (id) => {
    expect(Object.values(ClientActionId)).toContain(id);
    expect(typeof HANDLERS[id]).toBe("function");
  });
});

test("test-chat-messages delegates to the current chat preview owner", async () => {
  let shown = 0;
  await HANDLERS[ClientActionId.TestChatMessages]({ testChatMessages: () => { shown++; } } as ActionEnv, {});
  expect(shown).toBe(1);
});
