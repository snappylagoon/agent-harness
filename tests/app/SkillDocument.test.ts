import { describe, expect, test } from "bun:test";

import { checkSkillDocument, parseSkillDocument, skillDocumentName, updateSkillDocument } from "@agent-harness/app/features/skills/SkillDocument";

const SOURCE = "---\nname: old-skill\ndescription: Old description\nallowed-tools: [write_note]\nwhen_to_use: |\n  When the request needs it.\n---\n\nOld body.\n";

describe("a skill's form and SKILL.md are the same document", () => {
  test("the form reads the name, description and body and leaves other front matter alone", () => {
    expect(parseSkillDocument(SOURCE)).toEqual({ form: { name: "old-skill", description: "Old description", body: "Old body.\n" }, errors: [] });
  });

  test("Windows line ends read the same", () => {
    expect(parseSkillDocument("---\r\nname: a\r\ndescription: d\r\n---\r\nBody.\r\n").form).toEqual({ name: "a", description: "d", body: "Body.\r\n" });
  });

  test("the name in the form is written into the front matter and the other fields and body stay as written", () => {
    expect(updateSkillDocument(SOURCE, { name: "new-skill" })).toBe(SOURCE.replace("name: old-skill", "name: new-skill"));
  });

  test("a description with a colon is quoted and reads back as typed", () => {
    const next = updateSkillDocument(SOURCE, { description: 'Use it: "when" needed' });
    expect(parseSkillDocument(next).form?.description).toBe('Use it: "when" needed');
    expect(next).toContain("allowed-tools: [write_note]");
    expect(next).toContain("when_to_use: |\n  When the request needs it.");
    expect(next.endsWith("\nOld body.\n")).toBe(true);
  });

  test("the body is written under the front matter and leaves the front matter around it", () => {
    const next = updateSkillDocument(SOURCE, { body: "New body.\n\n- one" });
    expect(parseSkillDocument(next).form).toEqual({ name: "old-skill", description: "Old description", body: "New body.\n\n- one" });
    expect(next).toContain("allowed-tools: [write_note]");
  });

  test("typing the body keeps trailing spaces, newlines and indentation as typed", () => {
    let draft = SOURCE;
    for (const body of ["First line", "First line  ", "First line  \n", "First line  \n\n", "First line  \n\n  indented", "  leading space", "First line\t\n\n  - item "]) {
      draft = updateSkillDocument(draft, { body });
      expect(parseSkillDocument(draft).form?.body).toBe(body);
    }
  });

  test("a raw edit of the front matter name is the name the draft saves under", () => {
    const raw = SOURCE.replace("name: old-skill", "name: renamed-skill");
    expect(skillDocumentName(raw)).toBe("renamed-skill");
    expect(parseSkillDocument(raw).form?.name).toBe("renamed-skill");
    expect(updateSkillDocument(raw, { description: "New" })).toContain("name: renamed-skill\ndescription: New");
  });

  test.each([
    ["no front matter", "Just text", "Give the skill a name."],
    ["front matter that is not YAML", "---\nname: a\n  b: c\n---\nx", "The front matter is not valid YAML"],
    ["a name that is not text", "---\nname: 7\ndescription: d\n---\nx", "name is a string."],
    ["a description that is not text", "---\nname: a\ndescription: [x]\n---\nx", "description is a string."],
  ])("%s is refused", (_what, text, message) => {
    expect(checkSkillDocument(text).join("\n")).toContain(message);
  });

  test.each([
    ["a good skill", SOURCE, []],
    ["no name", SOURCE.replace("name: old-skill", 'name: ""'), ["Give the skill a name."]],
    ["a name with capitals", SOURCE.replace("name: old-skill", "name: Old"), ["is not a skill name"]],
    ["a name with an underscore", SOURCE.replace("name: old-skill", "name: old_skill"), ["is not a skill name"]],
    ["an empty description", SOURCE.replace("description: Old description", 'description: ""'), ["Give the skill a one-line description."]],
    ["an empty body", "---\nname: old-skill\ndescription: Old description\n---\n  \n", ["The instructions of the skill are empty."]],
  ])("the live check: %s", (_what, text, messages) => {
    const errors = checkSkillDocument(text);
    if (messages.length === 0) {
      expect(errors).toEqual([]);
    } else {
      expect(errors[0] ?? "").toContain(messages[0] ?? "");
    }
  });

  test("a name another skill has is taken, while the skill's own name is not", () => {
    expect(checkSkillDocument(SOURCE, ["old-skill", "other"], "old-skill")).toEqual([]);
    expect(checkSkillDocument(SOURCE.replace("name: old-skill", "name: other"), ["old-skill", "other"], "old-skill")).toEqual(["A skill named $other already exists."]);
  });
});
