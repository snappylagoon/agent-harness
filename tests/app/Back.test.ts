import { describe, expect, test } from "bun:test";

import { BackKind, backTarget, isBackKey } from "@agent-harness/app/features/sessions/Back";

describe("the Back button of an agent's session", () => {
  test.each([
    ["a root chat has none", { parentId: null, parentFound: false, workspaceId: null }, null],
    ["a parent that is gone hides it", { parentId: "p", parentFound: false, workspaceId: null }, null],
    ["alone on the screen it navigates to the parent", { parentId: "p", parentFound: true, workspaceId: null }, { kind: BackKind.Route, parentId: "p" }],
    ["a tab of the parent's workspace shows its Chat tab", { parentId: "p", parentFound: true, workspaceId: "p" }, { kind: BackKind.Tab, parentId: "p" }],
    ["a tab of another workspace (a grandchild) navigates to its own parent", { parentId: "c", parentFound: true, workspaceId: "p" }, { kind: BackKind.Route, parentId: "c" }],
  ])("%s", (_name, input, expected) => {
    expect(backTarget(input)).toEqual(expected);
  });

  test.each([
    ["Alt+Left", { key: "ArrowLeft", altKey: true, target: { tagName: "DIV" } }, true],
    ["Left alone", { key: "ArrowLeft", altKey: false, target: { tagName: "DIV" } }, false],
    ["Alt+Left in a text field", { key: "ArrowLeft", altKey: true, target: { tagName: "TEXTAREA" } }, false],
    ["Alt+Shift+Left", { key: "ArrowLeft", altKey: true, shiftKey: true, target: { tagName: "DIV" } }, false],
  ])("the key: %s", (_name, event, expected) => {
    expect(isBackKey({ ctrlKey: false, metaKey: false, shiftKey: false, ...event })).toBe(expected);
  });
});
