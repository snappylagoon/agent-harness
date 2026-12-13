import { describe, expect, test } from "bun:test";

import type { UiChatApi, UiComposerApi, UiPluginApi } from "@agent-harness/ui-sdk";

// The composer host API types (contract 6): a typed fixture proves the shape, a table of forbidden keys proves no member answers an approval.

const composer: NonNullable<UiPluginApi["composer"]> = {
  sessionId: "s1",
  projectId: null,
  send: async () => {},
  draft: "hi",
  setDraft: () => {},
  busy: false,
  stop: () => {},
  model: { id: "m", label: "M" },
  attachments: [{ name: "a.txt", size: 3 }],
  addAttachments: async () => {},
  removeAttachment: () => {},
};
const chat: NonNullable<UiPluginApi["chat"]> = { items: [{ kind: "user", id: "1", text: "x" }], openSession: () => {}, back: () => {} };

// Compile-time: no approval-like key exists on either type (the assignment fails to type-check if one is added).
type Forbidden = "approve" | "deny" | "answer" | "respond" | "answerApproval" | "answerQuestion";
const noForbiddenComposer: Extract<keyof UiComposerApi, Forbidden> extends never ? true : false = true;
const noForbiddenChat: Extract<keyof UiChatApi, Forbidden> extends never ? true : false = true;

describe("UiPluginApi composer and chat", () => {
  test("a module api without them is valid: both are optional", () => {
    const api: UiPluginApi = { contract: 5, client: {}, navigate: () => {}, toast: () => {}, theme: { mode: "light" }, store: { get: () => null, set: () => {}, remove: () => {} } };
    expect(api.composer).toBeUndefined();
    expect(api.chat).toBeUndefined();
  });

  test("a typed composer and chat object satisfy the api members", () => {
    expect(composer.draft).toBe("hi");
    expect(chat.items).toHaveLength(1);
    expect(noForbiddenComposer && noForbiddenChat).toBe(true);
  });

  test.each(["approve", "deny", "answer", "respond", "answerApproval", "answerQuestion"])("the composer fixture has no %s member", (key) => {
    expect(key in composer).toBe(false);
    expect(key in chat).toBe(false);
  });
});
