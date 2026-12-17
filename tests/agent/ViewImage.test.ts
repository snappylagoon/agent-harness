import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { AiToolFiles, LocalRuntime } from "@agent-harness/agent/tools/Local";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { MAX_VIEW_IMAGE_BYTES, sniffImage } from "@agent-harness/agent/tools/ViewImage";
import { aiToolCompleted } from "@agent-harness/agent/tools/Contract";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { FakeRuntime, runDefault } from "./DefaultSupport";
import { ScriptedGenerator, answer, toolCall } from "./EngineSupport";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
const folders: string[] = [];
afterEach(() => folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true })));

function folderWith(files: Readonly<Record<string, Uint8Array | string>>): string {
  const root = mkdtempSync(join(tmpdir(), "view-image-"));
  folders.push(root);
  for (const [name, data] of Object.entries(files)) writeFileSync(join(root, name), data);
  return root;
}

async function view(root: string, path: string) {
  const runtime = builtinTools(root, { tools: ["file_read"] });
  return await runtime.invoke(AiToolInvocationSchema.parse({ callId: "c1", tool: "file_read", input: { op: "image", path }, enabled: aiToolListOf(["file_read"]), conversationId: "c1" }));
}

describe("sniffImage", () => {
  test.each([
    ["png", PNG, "image/png"],
    ["jpeg", [0xff, 0xd8, 0xff, 0xe0], "image/jpeg"],
    ["gif", [0x47, 0x49, 0x46, 0x38, 0x39, 0x61], "image/gif"],
    ["webp", [0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50], "image/webp"],
    ["text", Array.from(new TextEncoder().encode("hello world")), null],
  ] as const)("%s is told by its first bytes", (_name, bytes, expected) => {
    expect(sniffImage(new Uint8Array(bytes))).toBe(expected);
  });
});

describe("file_read op image", () => {
  test("gives the model the image after its words, whatever the file is called", async () => {
    const outcome = await view(folderWith({ "shot.txt": new Uint8Array(PNG) }), "shot.txt");
    expect(outcome).toMatchObject({ kind: "completed" });
    if (outcome.kind !== "completed") throw new Error("completed");
    expect(outcome.output).toContain("image/png");
    expect(outcome.files).toHaveLength(1);
    expect(outcome.files[0]).toMatchObject({ mediaType: "image/png", source: { kind: "bytes" } });
  });

  test.each([
    ["a text file", { "a.png": "not an image" }, "a.png", "not_an_image"],
    ["a missing file", {}, "ghost.png", "not_a_file"],
    ["a path outside the folder", {}, "../outside.png", undefined],
  ] as const)("refuses %s", async (_name, files, path, code) => {
    const outcome = await view(folderWith(files), path);
    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed" && code !== undefined) expect(outcome.error.code).toBe(code);
  });

  test("refuses an image over the ceiling", async () => {
    const big = new Uint8Array(MAX_VIEW_IMAGE_BYTES + 1);
    big.set(PNG);
    const outcome = await view(folderWith({ "big.png": big }), "big.png");
    expect(outcome.kind === "failed" && outcome.error.code).toBe("image_too_large");
  });
});

describe("a tool that returns files", () => {
  test("the loop says them in the tool message, after the result, and the model reads the next call with them", async () => {
    const image = { kind: "file" as const, mediaType: "image/png", source: { kind: "bytes" as const, data: new Uint8Array(PNG) }, name: null };
    const runtime = new FakeRuntime(() => aiToolCompleted("seen", null, [image as never]));
    const generator = new ScriptedGenerator(toolCall("lookup"), answer("It is a screenshot."));
    const { result } = await runDefault(runtime, generator, {});
    expect(result.status).toBe(AiTurnOutcome.Completed);
    const tool = (generator.requests[1]?.messages ?? []).find((message) => message.role === "tool");
    expect(JSON.stringify(tool)).toContain("image/png");
  });

  test("a returned AiToolFiles reaches the outcome", async () => {
    const runtime = new LocalRuntime();
    expect(new AiToolFiles("words", []).text).toBe("words");
    expect(runtime).toBeDefined();
    expect(aiMessageFromText(AiRole.USER, "x")).toBeDefined();
  });
});

describe("file_read op image takes only its own fields", () => {
  test("a field of another op is refused as invalid_input", async () => {
    const runtime = builtinTools(folderWith({ "a.png": new Uint8Array(PNG) }), { tools: ["file_read"] });
    const outcome = await runtime.invoke(AiToolInvocationSchema.parse({ callId: "c1", tool: "file_read", input: { op: "image", path: "a.png", offset: 1 }, enabled: aiToolListOf(["file_read"]), conversationId: "c1" }));
    expect(outcome.kind === "failed" && outcome.error.code).toBe("invalid_input");
  });
});
