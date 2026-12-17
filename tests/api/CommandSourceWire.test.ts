import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { launchApi, sendAndRead, stopApi } from "./SourceWireSupport";
import type { Part } from "./SourceWireSupport";

// A prompt command through the real API program, over HTTP, read back with the real client: the user message holds two text parts (the typed line,
// `command_line`; the expansion, `command`), `sessions.transcript` and `turns.get` keep both `source` tags, and the context the model is measured on
// counts the expansion only.

afterEach(stopApi, 30_000);

const launch = () =>
  launchApi((dir, slash) => {
    mkdirSync(join(dir, "commands"), { recursive: true });
    writeFileSync(join(dir, "commands", "review.md"), "---\ndescription: Review it\narguments:\n  - name: focus\n    description: where\n---\nReview the changes. $focus");
    return `  - { id: commands-directory, module: "@agent-harness/plugin-commands/Directory", options: { directory: "${slash}/commands" } }
`;
  });

const LINE = "/review src/a.ts";
const EXPANSION = "Review the changes. src/a.ts";
const stored: Part[] = [
  { kind: "text", text: LINE, source: { kind: "command_line", name: "review" } },
  { kind: "text", text: EXPANSION, source: { kind: "command", name: "review" } },
];

/** The notes the host puts in front of a user message are not part of the test. */
const withoutNotes = (parts: Part[]): Part[] => parts.filter((part) => !part.text?.startsWith("<note "));

describe("a prompt command, read back over HTTP", () => {
  test.each<[name: string, message: string, expandCommands: boolean, expected: Part[]]>([
    ["a command with arguments", LINE, true, stored],
    ["off by default: a slash is text", LINE, false, [{ kind: "text", text: LINE }]],
    ["a name no command has is the message as typed", "/nothing here", true, [{ kind: "text", text: "/nothing here" }]],
  ])("%s", async (_name, message, expandCommands, expected) => {
    const { parts } = await sendAndRead(await launch(), message, { expandCommands });
    for (const one of parts) {
      expect(withoutNotes(one)).toEqual(expected);
    }
  }, 60_000);

  test("the model is measured on the expansion only: the same context size as the expansion typed as plain text", async () => {
    const client = await launch();
    const command = await sendAndRead(client, LINE, { expandCommands: true });
    const plain = await sendAndRead(client, EXPANSION, { expandCommands: false });
    // the fake model reports its own token counts, so the rough estimate of the user messages is what is compared
    const user = async (sessionId: string): Promise<number> => (await client.sessions.context.measure({ sessionId })).components.find((one) => one.kind === "user")!.estimatedTokens;
    const tokens = await user(command.sessionId);
    expect(tokens).toBeGreaterThan(0);
    expect(tokens).toBe(await user(plain.sessionId));
  }, 60_000);
});
