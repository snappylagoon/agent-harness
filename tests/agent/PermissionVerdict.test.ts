import { describe, expect, test } from "bun:test";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiToolAccess, AiToolSpecSchema } from "@agent-harness/agent/tools/Contract";
import {
  AiPermissionMode,
  AiPermissionSettingsSchema,
  aiPermissionSettingsEffectiveMode,
  aiPermissionSettingsNarrowed,
  aiPermissionSettingsInherited,
  highRiskReason,
  verdictFor,
} from "@agent-harness/agent/tools/Permissions";

const spec = (access: AiToolAccess, name = "note") =>
  AiToolSpecSchema.parse({ tool: { name, description: "d", inputSchema: { type: "object" } }, access });
const person = AiCallerSchema.parse({ id: "ann" });

test.each(["CommandLine", "commandLine", "command_line", "COMMAND"])("vendor command field %s keeps destructive commands high risk", field => {
  expect(highRiskReason(spec(AiToolAccess.Write, "execute"), { [field]: "git reset --hard" })).toContain("git reset");
  expect(highRiskReason(spec(AiToolAccess.Write, "execute"), { [field]: "git status --short" })).toBeNull();
});

test.each(["Path", "TargetFile", "DirectoryPath", "file_path"])("vendor path field %s flags writes outside the working folder", field => {
  expect(highRiskReason(spec(AiToolAccess.Write, "edit"), { [field]: "/etc/hosts" })).toContain("writes outside the working folder");
  expect(highRiskReason(spec(AiToolAccess.Write, "edit"), { [field]: "relative/file.ts" })).toBeNull();
});

describe("a child's effective permission grant", () => {
  test.each([
    [{ mode: "bypass_permissions" }, {}, "bypass_permissions"],
    [{ mode: "bypass_permissions" }, { mode: "manual" }, "manual"],
    [{ mode: "manual" }, { mode: "bypass_permissions" }, "manual"],
    [{ mode: "auto" }, { autonomous: true }, "auto"],
    [{ autonomous: true }, { mode: "manual" }, "manual"],
  ] as const)("parent %j and child %j resolve to %s", (parent, child, mode) => {
    expect(aiPermissionSettingsInherited(AiPermissionSettingsSchema.parse(parent), AiPermissionSettingsSchema.parse(child)).mode).toBe(mode);
  });

  test("a child cannot add an allow rule or drop parent restrictions", () => {
    const parent = AiPermissionSettingsSchema.parse({ mode: "manual", allow: ["file_write"], ask: ["bash"], deny: ["move_file"], denyCommands: ["git push*"], shellProfile: "read_only" });
    const child = AiPermissionSettingsSchema.parse({ mode: "bypass_permissions", allow: ["file_write", "file_read"], ask: [], deny: [], denyCommands: [], shellProfile: "default" });
    expect(aiPermissionSettingsInherited(parent, child)).toEqual(parent);
  });
});

// The one place that decides what a call may do before anyone is asked: pinned as a table over the settings that matter.
describe("verdictFor: mode x rule x access x autoApprove", () => {
  const table: readonly {
    name: string;
    settings: object;
    access: AiToolAccess;
    autoApprove?: AiToolAccess | null;
    verdict: string;
    by: string;
  }[] = [
    { name: "manual asks for a write", settings: {}, access: AiToolAccess.Write, verdict: "ask", by: "mode:manual" },
    { name: "a read needs nobody", settings: {}, access: AiToolAccess.Read, verdict: "allow", by: "access:read" },
    { name: "auto leaves it to the check", settings: { mode: "auto" }, access: AiToolAccess.Write, verdict: "check", by: "mode:auto" },
    { name: "bypass runs it", settings: { mode: "bypass_permissions" }, access: AiToolAccess.Write, verdict: "allow", by: "mode:bypass_permissions" },
    { name: "a deny rule beats every mode", settings: { mode: "bypass_permissions", deny: ["note"] }, access: AiToolAccess.Write, verdict: "deny", by: "rule:note" },
    { name: "bypass still honours an ask rule", settings: { mode: "bypass_permissions", ask: ["note"] }, access: AiToolAccess.Write, verdict: "ask", by: "rule:note" },
    { name: "an allow rule runs it", settings: { allow: ["note"] }, access: AiToolAccess.Write, verdict: "allow", by: "rule:note" },
    { name: "autonomous never asks", settings: { autonomous: true }, access: AiToolAccess.Write, verdict: "allow", by: "mode:autonomous" },
    { name: "autonomous ignores an ask rule", settings: { autonomous: true, ask: ["note"] }, access: AiToolAccess.Write, verdict: "allow", by: "mode:autonomous" },
    { name: "autonomous is still denied by a deny rule", settings: { autonomous: true, deny: ["note"] }, access: AiToolAccess.Write, verdict: "deny", by: "rule:note" },
    { name: "auto-approve up to write covers a write", settings: {}, access: AiToolAccess.Write, autoApprove: AiToolAccess.Write, verdict: "allow", by: "policy:auto_approve" },
    { name: "the mode `autonomous` is the same as the flag", settings: { mode: "autonomous" }, access: AiToolAccess.Write, verdict: "allow", by: "mode:autonomous" },
  ];
  for (const { name, settings, access, autoApprove, verdict, by } of table) {
    test(name, () => {
      const got = verdictFor(spec(access), AiPermissionSettingsSchema.parse(settings), { autoApprove: autoApprove ?? null, caller: person });
      expect([got.verdict, got.by]).toEqual([verdict, by]);
    });
  }
});

describe("the autonomous flag and the mode say the same thing", () => {
  test("the effective mode of the flag is autonomous, whatever mode is also given", () => {
    expect(aiPermissionSettingsEffectiveMode(AiPermissionSettingsSchema.parse({ autonomous: true }))).toBe(AiPermissionMode.Autonomous);
    expect(aiPermissionSettingsEffectiveMode(AiPermissionSettingsSchema.parse({ autonomous: true, mode: "manual" }))).toBe(AiPermissionMode.Autonomous);
    expect(aiPermissionSettingsEffectiveMode(AiPermissionSettingsSchema.parse({ mode: "autonomous" }))).toBe(AiPermissionMode.Autonomous);
    expect(aiPermissionSettingsEffectiveMode(AiPermissionSettingsSchema.parse({}))).toBe(AiPermissionMode.Manual);
  });

  test("a request may not widen to autonomous, by flag or by mode", () => {
    const base = AiPermissionSettingsSchema.parse({});
    expect(aiPermissionSettingsNarrowed(base, AiPermissionSettingsSchema.parse({ autonomous: true }))).toBe("a request may not make a run autonomous");
    expect(aiPermissionSettingsNarrowed(base, AiPermissionSettingsSchema.parse({ mode: "autonomous" }))).toBe("a request may not make a run autonomous");
  });

  test("an autonomous agent stays autonomous under a request", () => {
    const autonomous = AiPermissionSettingsSchema.parse({ autonomous: true });
    const narrowed = aiPermissionSettingsNarrowed(autonomous, AiPermissionSettingsSchema.parse({ deny: ["x"] }));
    expect(typeof narrowed).toBe("object");
    expect(aiPermissionSettingsEffectiveMode(narrowed as never)).toBe(AiPermissionMode.Autonomous);
  });
});
