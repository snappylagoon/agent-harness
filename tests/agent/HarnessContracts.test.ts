import { describe, expect, test } from "bun:test";

import { CliImageInput, announceAttachments } from "@agent-harness/agent/Authoring";
import { olderThanMinimum } from "@agent-harness/agent/harness/cli/Harness";
import { AiFileSchema, AiMessageSchema } from "@agent-harness/core";
import { ClaudeCodeBinding, CodexBinding, PiBinding } from "@agent-harness/harnesses";

describe("every CLI harness has a version floor, never a list", () => {
  test.each([
    { version: "codex-cli 0.180.0", minimum: "0.177.4", old: false },
    { version: "3.0.0 (Claude Code)", minimum: "2.1.0", old: false },
    { version: "codex-cli 0.177.3", minimum: "0.177.4", old: true },
    { version: "nightly", minimum: "0.177.4", old: true },
    { version: "nightly", minimum: null, old: false },
  ])("$version against $minimum", ({ version, minimum, old }) => {
    expect(olderThanMinimum("cli", version, minimum) !== null).toBe(old);
  });
});

describe("attachments are delivered or announced, never dropped", () => {
  const file = (mediaType: string, name: string | null, text: string) => AiFileSchema.parse({ mediaType, name, source: { kind: "bytes", data: new TextEncoder().encode(text) } });
  const message = AiMessageSchema.parse({ id: "m", role: "user", content: [file("image/png", null, "png"), file("application/pdf", "report", "%PDF"), file("text/plain", "notes", "remember this")] });
  const context = { messages: [message], turn: { messages: [message] } } as never;
  const parts = (images: boolean) => announceAttachments(context, images).turn.messages[0]!.content.map((part) => (part.kind === "text" ? part.text : part.kind));

  test("a harness that takes images keeps the image and says the rest", () => {
    expect(parts(true)).toEqual(["file", expect.stringContaining('"report" (application/pdf) was not delivered'), '[attachment "notes"]\nremember this']);
  });

  test("a harness that takes none says the image too", () => {
    expect(parts(false)[0]).toContain("image/png) was not delivered");
  });

  test.each([new ClaudeCodeBinding(), new CodexBinding(), new PiBinding()])("$name declares how it takes images", (binding) => {
    expect(Object.values(CliImageInput)).toContain(binding.imageInput);
  });
});
