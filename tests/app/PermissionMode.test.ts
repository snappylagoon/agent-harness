import { describe, expect, test } from "bun:test";

import { PERMISSION_MODES, PERMISSION_ORDER, PermissionChoice, choiceOfConfig, configOf, folderAccessFor, permissionsOf } from "@agent-harness/app/features/chat/PermissionMode";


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
    ["manual with a rule for one edit tool only", { agent: { permissions: { mode: "manual", allow: ["file_write"] } } }, PermissionChoice.Ask],
    ["a session saved under the retired Accept edits (edit tools allowed)", { agent: { permissions: { mode: "manual", allow: ["file_write", "move_file", "bash:inside_folder"] } } }, PermissionChoice.Ask],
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
      ["full_access", "Full access", "Tools run without routine approval. Credential and plugin safeguards can still ask"],
    ]);
    expect(PERMISSION_ORDER).toEqual(PERMISSION_MODES.map((mode) => mode.id));
    expect(PERMISSION_ORDER.map(folderAccessFor)).toEqual(["ask", "ask", "full"]);
  });
});
