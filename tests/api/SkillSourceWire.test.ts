import { afterEach, describe, expect, test } from "bun:test";

import { TextSourceKind } from "@agent-harness/protocol/TextSourceKind";
import { ContextReferenceKind } from "@agent-harness/core/ContextReferenceKind";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { launchApi, sendAndRead, stopApi } from "./SourceWireSupport";

// The skill part of a user message through the real API program, over HTTP, read back with the real client: `sessions.transcript` and
// `turns.get` keep the `source` of the appended text part (it was dropped by the wire schema, so the app showed the skill body as typed).

afterEach(stopApi, 30_000);

const launch = () =>
  launchApi((dir, slash) => {
    for (const name of ["alpha", "beta"]) {
      mkdirSync(join(dir, "skills", name), { recursive: true });
      writeFileSync(join(dir, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: The ${name} skill\n---\nDo ${name} first.`);
    }
    return `  - { id: skills, module: "@agent-harness/plugin-skills/Directory", options: { directory: "${slash}/skills" } }
  - { id: commands-turns, module: "@agent-harness/plugin-commands/Turns" }
`;
  });

const skillPart = (name: string) => ({ kind: "text", text: `\n\n[Skill: ${name}]\nDo ${name} first.\n[/Skill]`, source: { kind: TextSourceKind.Skill, name } });

describe("a message with a skill, read back over HTTP", () => {
  test.each<[name: string, message: string, options: { expandCommands: boolean; references?: { kind: ContextReferenceKind; id: string }[] }, skills: string[]]>([
    ["a $mention", "go with $alpha", { expandCommands: true }, ["alpha"]],
    ["two $mentions", "go with $beta and $alpha", { expandCommands: true }, ["beta", "alpha"]],
    ["a reference pill and no mention", "go please", { expandCommands: false, references: [{ kind: ContextReferenceKind.Skill, id: "alpha" }] }, ["alpha"]],
    ["no skill", "go please", { expandCommands: true }, []],
  ])("%s keeps the source", async (_name, message, options, skills) => {
    const { parts: [byTranscript, byGet] } = await sendAndRead(await launch(), message, options);
    for (const parts of [byTranscript, byGet]) {
      expect(parts.filter((part) => part.source !== undefined)).toEqual(skills.map(skillPart));
      expect(parts.filter((part) => part.source === undefined && !part.text?.startsWith("<note ")).map((part) => part.text)).toEqual([message]);
    }
  }, 60_000);
});
