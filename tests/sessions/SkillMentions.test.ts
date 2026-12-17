import { describe, expect, test } from "bun:test";

import { SKILL_MENTION_LIMITS, skillMentions } from "@agent-harness/core";
import { SkillExpansionKind, expandSkillMentions } from "@agent-harness/sessions";
import type { SkillExpansion } from "@agent-harness/sessions";

// `$skill` mentions in a message (docs/COMMANDS.md, "Skill mentions"): which tokens are mentions, and what the appended blocks come to.

const BODIES: Readonly<Record<string, string>> = { alpha: "Do alpha.", beta: "Do beta.", gamma: "Do gamma.", delta: "Do delta.", eps: "Do eps.", zeta: "Do zeta.", big: "x".repeat(30_000), huge: "y".repeat(30_000) };
const bodyOf = (name: string): string | null => BODIES[name] ?? null;
const block = (name: string): string => `\n\n[Skill: ${name}]\n${BODIES[name]}\n[/Skill]`;

describe("which tokens are mentions", () => {
  test.each<[text: string, names: string[]]>([
    ["$alpha", ["alpha"]],
    ["use $alpha now", ["alpha"]],
    ["line one\n$alpha and\t$beta", ["alpha", "beta"]],
    ["$alpha, then $beta.", ["alpha", "beta"]],
    ["$alpha and $alpha again", ["alpha"]],
    ["$release-notes please", ["release-notes"]],
    ["costs $5 or $5.99", []],
    ["a$alpha", []],
    ["$$alpha", []],
    ["price$", []],
    ["", []],
  ])("%j mentions %j", (text, names) => {
    expect(skillMentions(text)).toEqual(names);
  });
});

describe("what the appended blocks come to", () => {
  type Expected = { kind: SkillExpansion["kind"]; appendix?: string; names?: string[]; omitted?: string[]; cut?: string[] };

  test.each<[name: string, text: string, expected: Expected]>([
    ["no mention", "hello", { kind: SkillExpansionKind.Unchanged }],
    ["a mention of no skill stays literal", "use $nope", { kind: SkillExpansionKind.Unchanged }],
    ["an escaped, a number and a word's end are not mentions", "$$alpha $5 a$alpha", { kind: SkillExpansionKind.Unchanged }],
    ["one skill", "use $alpha", { kind: SkillExpansionKind.Expanded, appendix: block("alpha"), names: ["alpha"] }],
    ["a duplicate mention is appended once", "$alpha and $alpha", { kind: SkillExpansionKind.Expanded, appendix: block("alpha"), names: ["alpha"] }],
    ["two skills, in the order mentioned", "$beta then $alpha", { kind: SkillExpansionKind.Expanded, appendix: block("beta") + block("alpha"), names: ["beta", "alpha"] }],
    ["an unknown name between two skills is skipped", "$alpha $nope $beta", { kind: SkillExpansionKind.Expanded, appendix: block("alpha") + block("beta"), names: ["alpha", "beta"] }],
  ])("%s", (_name, text, expected) => {
    const out = expandSkillMentions(text, bodyOf);
    expect(out.kind).toBe(expected.kind);
    if (out.kind === SkillExpansionKind.Unchanged) {
      return;
    }
    expect(out.appendix).toBe(expected.appendix ?? "");
    expect(out.blocks.map((one) => one.text).join("")).toBe(out.appendix);
    expect(out.blocks.map((one) => one.name)).toEqual(expected.names ?? []);
    expect(out.skills.map((skill) => skill.name)).toEqual(expected.names ?? []);
    expect(out.skills.map((skill) => skill.size)).toEqual((expected.names ?? []).map((name) => block(name).length));
  });

  test(`more than ${SKILL_MENTION_LIMITS.skills} skills: the first ${SKILL_MENTION_LIMITS.skills} are appended and the rest are named as left out`, () => {
    const out = expandSkillMentions("$alpha $beta $gamma $delta $eps $zeta", bodyOf);
    expect(out).toMatchObject({ kind: SkillExpansionKind.Truncated, omitted: ["zeta"], cut: [] });
    if (out.kind !== SkillExpansionKind.Truncated) {
      throw new Error("expected a truncation");
    }
    expect(out.skills.map((skill) => skill.name)).toEqual(["alpha", "beta", "gamma", "delta", "eps"]);
    expect(out.appendix).toContain("[Skill mentions were limited (left out: zeta)]");
  });

  test.each<[name: string, text: string, typed: string[], names: string[], unresolved: string[]]>([
    ["typed skills come first, a mention of one is not repeated", "$beta $alpha", ["alpha"], ["alpha", "beta"], []],
    ["an unknown typed skill is unresolved, an unknown mention is not", "$ghost", ["nope"], [], ["nope"]],
    ["the limit holds for the merged list", "$zeta", ["alpha", "beta", "gamma", "delta", "eps"], ["alpha", "beta", "gamma", "delta", "eps"], []],
  ])("typed names: %s", (_name, text, typed, names, unresolved) => {
    const out = expandSkillMentions(text, bodyOf, typed);
    expect(out.unresolved).toEqual(unresolved);
    expect(out.kind === SkillExpansionKind.Unchanged ? [] : out.skills.map((skill) => skill.name)).toEqual(names);
  });

  test("a body that does not fit the room is cut and marked; one that finds no room is left out; the total stays within the limit", () => {
    const out = expandSkillMentions("$alpha $big $huge", bodyOf);
    if (out.kind !== SkillExpansionKind.Truncated) {
      throw new Error("expected a truncation");
    }
    expect(out.cut).toEqual(["big"]);
    expect(out.omitted).toEqual(["huge"]);
    expect(out.appendix).toContain("cut: the skill is longer than the room left");
    expect(out.appendix).toContain("[Skill mentions were limited (left out: huge; cut: big)]");
    expect(out.skills.reduce((sum, skill) => sum + skill.size, 0)).toBeLessThanOrEqual(SKILL_MENTION_LIMITS.chars);
    expect(out.appendix).not.toContain("[Skill: huge]");
  });
});
