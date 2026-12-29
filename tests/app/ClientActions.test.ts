import { describe, expect, test } from "bun:test";

import { ClientAction } from "@agent-harness/plugin-commands";

import { ClientActionId, HANDLERS, MANIFEST_ACTIONS, performClientAction, registerSubagentsMenu } from "@agent-harness/app/features/chat/ClientActions";
import type { ActionEnv, ClientActionId as AppId } from "@agent-harness/app/features/chat/ClientActions";


describe("the app's client actions", () => {
  test.each(Object.values(ClientAction))("the engine's %s has a handler", (id) => {
    expect(Object.values(ClientActionId)).toContain(id);
    expect(typeof HANDLERS[id as AppId]).toBe("function");
  });

  test("every app action has exactly one handler, including compatibility actions", () => {
    expect(Object.keys(HANDLERS).sort()).toEqual(Object.values(ClientActionId).sort());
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

test.each([ClientActionId.OpenSubagents, ClientActionId.OpenDelegates])("%s opens the current subagent menu", async id => {
  let opened = 0;
  const release = registerSubagentsMenu(() => { opened++; });
  try {
    await performClientAction(id, {}, { sessionId: "s1" } as ActionEnv);
    expect(opened).toBe(1);
  } finally {
    release();
  }
});

test("releasing an old menu registration keeps its replacement", async () => {
  let opened = 0;
  const releaseOld = registerSubagentsMenu(() => { throw new Error("stale registration"); });
  const releaseCurrent = registerSubagentsMenu(() => { opened++; });
  try {
    releaseOld();
    await performClientAction(ClientActionId.OpenSubagents, {}, { sessionId: "s1" } as ActionEnv);
    expect(opened).toBe(1);
  } finally {
    releaseCurrent();
  }
});
