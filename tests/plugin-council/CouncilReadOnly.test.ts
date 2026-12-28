import "@agent-harness/host/PluginBindings";
import { describe, expect, test } from "bun:test";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { ISSUE_READ } from "@agent-harness/core/Issues";
import { DEFAULT_PROJECT_AGENT } from "@agent-harness/protocol/wire";
import { MemberKind, builtInPreset, councilMemberTools, memberReadOnly, presetSchema, readOnlyUnenforced, rosterSchema, sessionRosterSchema } from "../../plugins/council/src/Config";
import type { Member } from "../../plugins/council/src/Config";

const readTools: NonNullable<ReturnType<typeof councilMemberTools>> = [BuiltinTool.FileRead, BuiltinTool.Glob, BuiltinTool.Grep, "skills", ISSUE_READ];
const model = { kind: MemberKind.Model, model: "m" } as const;
const agent = { kind: MemberKind.Agent, agentId: DEFAULT_PROJECT_AGENT } as const;

describe("council readOnly", () => {
  type Case = {
    readonly name: string;
    readonly member: Member;
    readonly roster: boolean | undefined;
    readonly tools: ReturnType<typeof councilMemberTools>;
  };
  test.each<Case>([
    { name: "model, default", member: model, roster: undefined, tools: null },
    { name: "agent, default", member: agent, roster: undefined, tools: null },
    { name: "model, roster read only", member: model, roster: true, tools: readTools },
    { name: "agent, roster read only", member: agent, roster: true, tools: readTools },
    { name: "member overrides roster", member: { ...agent, readOnly: false }, roster: true, tools: null },
    { name: "member read only", member: { ...model, readOnly: true }, roster: false, tools: readTools },
  ])("$name", ({ member, roster, tools }) => {
    expect(councilMemberTools(memberReadOnly(member, roster))).toEqual(tools);
  });

  test("a native harness member cannot be restricted", () => {
    expect(readOnlyUnenforced({ ...agent, harness: "claude_code" })).toBe(true);
    expect(readOnlyUnenforced(agent)).toBe(false);
  });

  test("old roster, session roster and preset without readOnly stay writable", () => {
    const roster = rosterSchema.parse({ members: [model], chair: model });
    expect(roster.readOnly).toBeUndefined();
    expect(memberReadOnly(roster.members[0]!, roster.readOnly)).toBe(false);
    expect(sessionRosterSchema.parse({ members: [{ ...agent }], chair: { ...agent } }).readOnly).toBeUndefined();
    const stored = { name: "Old", members: [model], count: 1, chair: "m", instructions: "x", minimumReplies: 1 };
    expect(presetSchema.parse(stored).readOnly).toBeUndefined();
  });

  test.each(["code-plan", "code-review"])("built-in %s is read only", (id) => {
    expect(builtInPreset(id, "m")?.readOnly).toBe(true);
  });
});
