import { beforeEach, describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { BASH_INSIDE_FOLDER, PERMISSION_ORDER, PermissionChoice, choiceOfConfig, configOf, folderAccessFor, loadPermissionChoice, permissionsOf, savePermissionChoice } from "@agent-harness/app/features/chat/PermissionMode";

// The mapping between the composer's four choices and the engine's permission settings, and the choice the app remembers.

// the store is a plain in-memory one: this file needs no DOM, and touches no global
const store = new Map<string, string>();
const fake = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };

describe("permission choices", () => {
  test.each<[PermissionChoice, string, readonly string[]]>([
    [PermissionChoice.Ask, "manual", []],
    [PermissionChoice.AcceptEdits, "manual", ["write_file", "edit_file", "move_file", BASH_INSIDE_FOLDER]],
    [PermissionChoice.ApproveForMe, "auto", []],
    [PermissionChoice.FullAccess, "bypass_permissions", []],
  ])("%s is mode %s with allow %j, and reads back as itself", (choice, mode, allow) => {
    expect(JSON.stringify(permissionsOf(choice))).toBe(JSON.stringify({ mode, allow }));
    expect(choiceOfConfig(configOf(choice))).toBe(choice);
  });

  test.each([
    ["nothing set", undefined, PermissionChoice.Ask],
    ["no permissions", { agent: {} }, PermissionChoice.Ask],
    ["manual with a rule for one edit tool only", { agent: { permissions: { mode: "manual", allow: ["write_file"] } } }, PermissionChoice.Ask],
    ["manual with the edit tools and one more", { agent: { permissions: { allow: ["write_file", "edit_file", "move_file", "grep"] } } }, PermissionChoice.AcceptEdits],
    ["the edit tools alone (a session saved before the bash token)", { agent: { permissions: { mode: "manual", allow: ["write_file", "edit_file", "move_file"] } } }, PermissionChoice.AcceptEdits],
    ["the bash token without the edit tools", { agent: { permissions: { mode: "manual", allow: [BASH_INSIDE_FOLDER] } } }, PermissionChoice.Ask],
    ["autonomous", { agent: { permissions: { mode: "autonomous" } } }, PermissionChoice.FullAccess],
    ["the older autonomous flag", { agent: { permissions: { autonomous: true } } }, PermissionChoice.FullAccess],
    ["not an object", { agent: { permissions: "bypass_permissions" } }, PermissionChoice.Ask],
  ])("reads %s as %s", (_name, config, choice) => {
    expect(choiceOfConfig(config)).toBe(choice);
  });

  test("the four choices are in the order of the menu, and only full access offers a folder full access", () => {
    expect(PERMISSION_ORDER).toEqual(["ask", "accept_edits", "approve_for_me", "full_access"]);
    expect(PERMISSION_ORDER.map(folderAccessFor)).toEqual(["ask", "ask", "ask", "full"]);
  });

  describe("the remembered choice", () => {
    beforeEach(() => store.clear());

    test("is ask until one is made, then the last one", () => {
      expect(loadPermissionChoice(fake)).toBe(PermissionChoice.Ask);
      savePermissionChoice(PermissionChoice.AcceptEdits, fake);
      expect(loadPermissionChoice(fake)).toBe(PermissionChoice.AcceptEdits);
    });

    test("a store that is blocked (it throws when it is read or written) is ask, and nothing is raised", () => {
      const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
      expect(loadPermissionChoice(blocked)).toBe(PermissionChoice.Ask);
      expect(() => savePermissionChoice(PermissionChoice.FullAccess, blocked)).not.toThrow();
    });

    test("an unknown stored value is ask", () => {
      store.set(`${HARNESS_NAME}.permission-mode`, "everything");
      expect(loadPermissionChoice(fake)).toBe(PermissionChoice.Ask);
    });
  });
});
