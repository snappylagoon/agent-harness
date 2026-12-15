import { beforeEach, describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { PERMISSION_MODES, PERMISSION_ORDER, PermissionChoice, choiceOfConfig, configOf, folderAccessFor, loadPermissionChoice, permissionsOf, savePermissionChoice } from "@agent-harness/app/features/chat/PermissionMode";

// The mapping between the composer's three choices and the engine's permission settings, and the choice the app remembers.

// the store is a plain in-memory one: this file needs no DOM, and touches no global
const store = new Map<string, string>();
const fake = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => void store.set(key, value) };

describe("permission choices", () => {
  test.each<[PermissionChoice, string, readonly string[]]>([
    [PermissionChoice.Ask, "manual", []],
    [PermissionChoice.AutoDecide, "auto", []],
    [PermissionChoice.FullAccess, "bypass_permissions", []],
  ])("%s is mode %s with allow %j, and reads back as itself", (choice, mode, allow) => {
    expect(JSON.stringify(permissionsOf(choice))).toBe(JSON.stringify({ mode, allow }));
    expect(choiceOfConfig(configOf(choice))).toBe(choice);
  });

  test.each([
    ["nothing set", undefined, PermissionChoice.Ask],
    ["no permissions", { agent: {} }, PermissionChoice.Ask],
    ["manual with a rule for one edit tool only", { agent: { permissions: { mode: "manual", allow: ["write_file"] } } }, PermissionChoice.Ask],
    ["a session saved under the retired Accept edits (edit tools allowed)", { agent: { permissions: { mode: "manual", allow: ["write_file", "edit_file", "move_file", "bash:inside_folder"] } } }, PermissionChoice.Ask],
    ["the model-assessed mode", { agent: { permissions: { mode: "auto" } } }, PermissionChoice.AutoDecide],
    ["autonomous", { agent: { permissions: { mode: "autonomous" } } }, PermissionChoice.FullAccess],
    ["the older autonomous flag", { agent: { permissions: { autonomous: true } } }, PermissionChoice.FullAccess],
    ["not an object", { agent: { permissions: "bypass_permissions" } }, PermissionChoice.Ask],
  ])("reads %s as %s", (_name, config, choice) => {
    expect(choiceOfConfig(config)).toBe(choice);
  });

  test("the table lists the three modes in menu order, with their names and tooltips, and only full access offers a folder full access", () => {
    expect(PERMISSION_MODES.map(({ id, label, tooltip }) => [id, label, tooltip])).toEqual([
      ["ask", "Always ask", "Actions that change something ask before running"],
      ["auto_decide", "Auto decide", "A model checks and assesses actions that change something. Safe ones run, the rest ask you"],
      ["full_access", "Full access", "All actions run without asking"],
    ]);
    expect(PERMISSION_ORDER).toEqual(PERMISSION_MODES.map((mode) => mode.id));
    expect(PERMISSION_ORDER.map(folderAccessFor)).toEqual(["ask", "ask", "full"]);
  });

  describe("the remembered choice", () => {
    beforeEach(() => store.clear());

    test("is ask until one is made, then the last one", () => {
      expect(loadPermissionChoice(fake)).toBe(PermissionChoice.Ask);
      savePermissionChoice(PermissionChoice.AutoDecide, fake);
      expect(loadPermissionChoice(fake)).toBe(PermissionChoice.AutoDecide);
    });

    test.each([
      ["ask", PermissionChoice.Ask],
      ["auto_decide", PermissionChoice.AutoDecide],
      ["full_access", PermissionChoice.FullAccess],
      ["accept_edits", PermissionChoice.Ask],
      ["approve_for_me", PermissionChoice.AutoDecide],
      ["everything", PermissionChoice.Ask],
      ["", PermissionChoice.Ask],
    ])("a stored %j is read as %s", (stored, choice) => {
      store.set(`${HARNESS_NAME}.permission-mode`, stored);
      expect(loadPermissionChoice(fake)).toBe(choice);
    });

    test("a store that is blocked (it throws when it is read or written) is ask, and nothing is raised", () => {
      const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
      expect(loadPermissionChoice(blocked)).toBe(PermissionChoice.Ask);
      expect(() => savePermissionChoice(PermissionChoice.FullAccess, blocked)).not.toThrow();
    });

  });
});
