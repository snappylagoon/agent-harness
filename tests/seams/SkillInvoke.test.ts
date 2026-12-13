import { describe, expect, test } from "bun:test";

import { AiPromptError } from "@agent-harness/core/Prompt";
import { aiSkillInvoke, skillArgumentWords } from "@agent-harness/agent/skills/Invoke";
import { AiSkillSchema } from "@agent-harness/agent/skills/Skill";

const literal = (body: string) => AiSkillSchema.parse({ name: "s", template: body.replaceAll("$", "$$$$"), directory: "/skills/s" });

describe("aiSkillInvoke", () => {
  test.each<[what: string, body: string, args: string, expected: string]>([
    ["$ARGUMENTS is the text as typed", "Do: $ARGUMENTS", "fix  the bug", "Do: fix  the bug"],
    ["$N and $ARGUMENTS[N] count from 0", "$0 then $ARGUMENTS[1], not $2", "a b", "a then b, not "],
    ["a quoted word keeps its spaces", "[$0] [$1]", `"two words" last`, "[two words] [last]"],
    ["the skill's folder", "run ${CLAUDE_SKILL_DIR}/go.sh", "", "run /skills/s/go.sh"],
    ["a value is never expanded again", "Do: $ARGUMENTS", "$0 ${CLAUDE_SKILL_DIR}", "Do: $0 ${CLAUDE_SKILL_DIR}"],
    ["a variable the caller has no value for stays as written", "id ${CLAUDE_SESSION_ID}", "", "id ${CLAUDE_SESSION_ID}"],
  ])("%s", (_what, body, args, expected) => {
    expect(aiSkillInvoke(literal(body), { arguments: args })).toBe(expected);
  });

  test("the session id", () => {
    expect(aiSkillInvoke(literal("id ${CLAUDE_SESSION_ID}"), { sessionId: "ses_1" })).toBe("id ses_1");
  });

  test.each<[what: string, args: string, appendArguments: boolean, expected: string]>([
    ["arguments no placeholder took are appended when asked", "now", true, "Plain.\n\nARGUMENTS: now"],
    ["and left out when not asked", "now", false, "Plain."],
    ["and nothing is appended without arguments", "", true, "Plain."],
  ])("%s", (_what, args, appendArguments, expected) => {
    expect(aiSkillInvoke(literal("Plain."), { arguments: args, appendArguments })).toBe(expected);
  });

  test("a template skill gets the words in the order of its parameters", () => {
    const skill = AiSkillSchema.parse({ name: "t", template: "Hi $who from $where.", directory: "/s/t", parameters: [{ name: "who" }, { name: "where", required: false }] });
    expect(aiSkillInvoke(skill, { arguments: "Ada Paris" })).toBe("Hi Ada from Paris.");
    expect(aiSkillInvoke(skill, { arguments: "Ada" })).toBe("Hi Ada from .");
    expect(() => aiSkillInvoke(skill, {})).toThrow(AiPromptError);
  });

  test.each<[what: string, extra: Record<string, unknown>, who: string]>([
    ["a forked skill is a task for the delegate tool", { forked: true }, "the sub-agent that fits it best"],
    ["and names the sub-agent when it asks for one", { forked: true, agent: "reviewer" }, 'the sub-agent "reviewer"'],
  ])("%s", (_what, extra, who) => {
    const skill = AiSkillSchema.parse({ name: "f", template: "Check $$ARGUMENTS", directory: "/s/f", ...extra });
    expect(aiSkillInvoke(skill, { arguments: "the diff" })).toBe(`Delegate the following task to ${who} (use its delegate tool), then report what it found.\n\nTask (the skill f):\nCheck the diff`);
  });

  test("skillArgumentWords splits on spaces and honours quotes", () => {
    expect(skillArgumentWords(`a "b c" 'd e' f`)).toEqual(["a", "b c", "d e", "f"]);
  });
});
