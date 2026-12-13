import { describe, expect, test } from "bun:test";
import { z } from "zod";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import {
  AiBytesSchema,
  AiContentSchema,
  AiEmbeddingSchema,
  AiFileSchema,
  AiMessageSchema,
  AiReasoningSchema,
  AiRole,
  AiUriSchema,
  MAX_INLINE_FILE_BYTES,
  aiBytesSize,
  aiFileFormat,
  aiFileFromDataUri,
  aiFileFromUri,
  aiFileMedium,
  aiMessageExtensions,
  aiMessageFromText,
  aiMessageText,
  aiMessageToolUses,
  aiMessageWithCaller,
  aiMessageWithId,
  defineExtension,
} from "@agent-harness/core/Messages";
import { AiFileMedium, documentNameFrom, mediaTypeFor, mediaTypeForPath } from "@agent-harness/core/Media";
import { refusal } from "./support";

const text = { kind: "text", text: "hi" };
const toolUse = (id: string): object => ({ kind: "tool_use", toolUseId: id, name: "t", input: {} });
const toolResult = (id: string): object => ({ kind: "tool_result", toolUseId: id, output: "ok" });
const message = (role: AiRole, content: object[]): unknown => ({ role, content });

describe("AiMessage", () => {
  test("accepts a user text message and defaults id and caller to null", () => {
    const parsed = AiMessageSchema.parse(message(AiRole.USER, [text]));
    expect(parsed.id).toBeNull();
    expect(parsed.caller).toBeNull();
    expect(aiMessageText(parsed)).toBe("hi");
  });

  test("is frozen", () => {
    const parsed = AiMessageSchema.parse(message(AiRole.USER, [text]));
    expect(Object.isFrozen(parsed)).toBe(true);
  });

  test("refuses an empty id", () => {
    expect(AiMessageSchema.safeParse({ id: "", role: AiRole.USER, content: [text] }).success).toBe(false);
  });

  test("refuses empty content", () => {
    expect(AiMessageSchema.safeParse(message(AiRole.USER, [])).success).toBe(false);
  });

  test("refuses an unknown field", () => {
    expect(AiMessageSchema.safeParse({ role: AiRole.USER, content: [text], vendor: 1 }).success).toBe(false);
  });

  test("refuses a (role, kind) pair outside the table", () => {
    expect(refusal(AiMessageSchema, message(AiRole.USER, [toolUse("a")]))).toBe(
      "'tool_use' content may not appear on a 'user' message",
    );
    expect(refusal(AiMessageSchema, message(AiRole.USER, [toolResult("a")]))).toContain("may not appear");
    expect(refusal(AiMessageSchema, message(AiRole.SYSTEM, [{ kind: "file", mediaType: "image/png", source: { kind: "uri", uri: "s3://b/k.png" } }]))).toContain("may not appear");
    expect(refusal(AiMessageSchema, message(AiRole.USER, [{ kind: "reasoning", text: "x" }]))).toContain("may not appear");
    expect(refusal(AiMessageSchema, message(AiRole.USER, [{ kind: "embedding", vector: [1] }]))).toContain("may not appear");
    expect(refusal(AiMessageSchema, message(AiRole.SYSTEM, [{ kind: "cache_point" }]))).toContain("may not appear");
  });

  test("lets the assistant carry reasoning, tool calls, files, embeddings and cache points", () => {
    const parsed = AiMessageSchema.parse(
      message(AiRole.ASSISTANT, [
        { kind: "reasoning", text: "think" },
        text,
        toolUse("a"),
        { kind: "embedding", vector: [0.1] },
        { kind: "cache_point" },
        { kind: "file", mediaType: "image/png", source: { kind: "uri", uri: "s3://b/k.png" } },
      ]),
    );
    expect(parsed.content).toHaveLength(6);
  });

  test("refuses a tool message with no tool_result", () => {
    expect(refusal(AiMessageSchema, message(AiRole.TOOL, [text]))).toBe(
      "a tool message carries at least one tool_result",
    );
  });

  test("refuses a repeated tool_use_id", () => {
    expect(refusal(AiMessageSchema, message(AiRole.ASSISTANT, [toolUse("a"), toolUse("a")]))).toBe(
      "tool_use_id must be unique within a message",
    );
    expect(aiMessageToolUses(AiMessageSchema.parse(message(AiRole.ASSISTANT, [toolUse("a"), toolUse("b")])))).toHaveLength(2);
  });

  test("an unsent role carries text only, and an extension rides no sent role", () => {
    const step = AiRole.register("step");
    const Note = defineExtension("note-test", { body: z.string() });
    expect(step.sent).toBe(false);
    expect(AiMessageSchema.safeParse(message(step, [text])).success).toBe(true);
    expect(refusal(AiMessageSchema, message(step, [toolUse("a")]))).toContain("may not appear");
    expect(refusal(AiMessageSchema, message(AiRole.USER, [{ kind: "extension", type: "note-test", body: "x" }]))).toBe(
      "'extension' content may not appear on a 'user' message",
    );
    const parsed = AiMessageSchema.parse(message(step, [{ kind: "extension", type: "note-test", body: "x" }]));
    expect(aiMessageExtensions(parsed, Note)).toEqual([{ kind: "extension", type: "note-test", body: "x" }]);
  });

  test("refuses an unregistered extension type", () => {
    expect(refusal(AiContentSchema, { kind: "extension", type: "nope" })).toContain("no extension type 'nope'");
  });

  test("refuses an unknown content kind", () => {
    expect(refusal(AiContentSchema, { kind: "video" })).toBe("unknown content kind 'video'");
  });

  test("with_id and with_caller rebuild and validate", () => {
    const base = aiMessageFromText(AiRole.USER, "hi");
    const named = aiMessageWithId(base, "m-1");
    expect(named.id).toBe("m-1");
    expect(() => aiMessageWithId(base, "")).toThrow();
    const caller = AiCallerSchema.parse({ id: "ana@example.com" });
    expect(aiMessageWithCaller(named, caller).caller?.kind).toBe("user");
  });
});

describe("AiRole", () => {
  test("is one instance per value", () => {
    expect(AiRole.of("user")).toBe(AiRole.USER);
    const first = AiRole.register("probe-role".replace("-", "_"));
    expect(AiRole.register("probe_role")).toBe(first);
    expect([...AiRole]).toContain(first);
  });

  test("refuses to register a core role and an unknown lookup", () => {
    expect(() => AiRole.register("user")).toThrow("core role");
    expect(() => AiRole.of("nobody")).toThrow("no role 'nobody'");
    expect(() => AiRole.register("Bad Role")).toThrow("one lowercase word");
  });

  test("parses from a name", () => {
    expect(AiMessageSchema.parse({ role: "assistant", content: [text] }).role).toBe(AiRole.ASSISTANT);
    expect(AiMessageSchema.safeParse({ role: "ghost", content: [text] }).success).toBe(false);
  });
});

describe("AiReasoning", () => {
  test("refuses a block with neither text nor redacted data nor signature", () => {
    expect(refusal(AiReasoningSchema, {})).toBe(
      "a reasoning block carries text, a signature or redacted data; this one carries none",
    );
  });

  test("accepts a signature alone or redacted data alone, replayed verbatim", () => {
    expect(AiReasoningSchema.parse({ signature: "sig" }).signature).toBe("sig");
    expect(AiReasoningSchema.parse({ redactedData: "xx" }).redactedData).toBe("xx");
  });
});

describe("AiEmbedding", () => {
  test("refuses an empty vector", () => {
    expect(AiEmbeddingSchema.safeParse({ vector: [] }).success).toBe(false);
    expect(AiEmbeddingSchema.safeParse({ vector: [0.5] }).success).toBe(true);
  });
});

describe("AiUri and AiBytes", () => {
  test("refuses a URI without a scheme", () => {
    expect(refusal(AiUriSchema, { uri: "just/a/path.png" })).toBe(
      "file uri 'just/a/path.png' needs a scheme, such as https:// or s3://",
    );
    expect(AiUriSchema.safeParse({ uri: "s3://bucket/key.pdf" }).success).toBe(true);
  });

  test("refuses empty bytes and bytes over the ceiling", () => {
    expect(AiBytesSchema.safeParse({ data: new Uint8Array(0) }).success).toBe(false);
    expect(refusal(AiBytesSchema, { data: new Uint8Array(MAX_INLINE_FILE_BYTES + 1) })).toContain("the ceiling is");
    expect(AiBytesSchema.safeParse({ data: new Uint8Array(MAX_INLINE_FILE_BYTES) }).success).toBe(true);
  });

  test("refuses a string that is not valid base64", () => {
    expect(refusal(AiBytesSchema, { data: "not base64!" })).toBe("inline file data is not valid base64");
    expect(refusal(AiBytesSchema, { data: "abc" })).toBe("inline file data is not valid base64");
  });

  test("decodes base64 text to bytes, so a record round-trips", () => {
    const parsed = AiBytesSchema.parse({ data: "aGVsbG8=" });
    expect(new TextDecoder().decode(parsed.data)).toBe("hello");
    expect(aiBytesSize(parsed)).toBe(5);
  });
});

describe("AiFile", () => {
  const source = { kind: "uri", uri: "https://example.com/a.pdf" };

  test("normalises the media type and derives medium and format", () => {
    const file = AiFileSchema.parse({ mediaType: "Image/JPG; q=1", source: { kind: "uri", uri: "s3://b/k" } });
    expect(file.mediaType).toBe("image/jpeg");
    expect(aiFileMedium(file)).toBe(AiFileMedium.Image);
    expect(aiFileFormat(file)).toBe("jpeg");
  });

  test("refuses a media type outside the table", () => {
    expect(refusal(AiFileSchema, { mediaType: "application/x-nope", source })).toContain("is not one a provider we bind can take");
  });

  test("refuses a document or text file with no name", () => {
    expect(refusal(AiFileSchema, { mediaType: "application/pdf", source })).toContain("document file needs a name");
    expect(refusal(AiFileSchema, { mediaType: "text/plain", source })).toContain("text file needs a name");
  });

  test("refuses a name outside Converse's allowed set", () => {
    for (const name of ["a.b", "a  b", " a", "a_b", ""]) {
      expect(refusal(AiFileSchema, { mediaType: "application/pdf", source, name })).toContain("may use letters");
    }
    expect(AiFileSchema.safeParse({ mediaType: "application/pdf", source, name: "Q3 report (final)" }).success).toBe(true);
  });

  test("an image needs no name", () => {
    expect(AiFileSchema.safeParse({ mediaType: "image/png", source }).success).toBe(true);
  });

  test("from_uri reads the media type from the extension and names a document", () => {
    const file = aiFileFromUri("s3://bucket/q3.final.pdf");
    expect(file.mediaType).toBe("application/pdf");
    expect(file.name).toBe("q3 final");
    expect(aiFileFromUri("https://x/y.png?sig=1").name).toBeNull();
  });

  test("from_data_uri decodes inline bytes and refuses bad base64", () => {
    const file = aiFileFromDataUri("data:image/png;base64,aGk=");
    expect(file.source.kind).toBe("bytes");
    expect(() => aiFileFromDataUri("data:image/png;base64,@@@")).toThrow("not valid base64");
    expect(() => aiFileFromDataUri("nope")).toThrow("expected a data URI");
  });
});

describe("media table", () => {
  test("resolves aliases and extensions", () => {
    expect(mediaTypeFor("audio/x-wav").mediaType).toBe("audio/wav");
    expect(mediaTypeForPath("clip.MP4").medium).toBe(AiFileMedium.Video);
    expect(() => mediaTypeForPath("noextension")).toThrow("extension 'none'");
  });

  test("document names", () => {
    expect(documentNameFrom("report.final.pdf")).toBe("report final");
    expect(documentNameFrom("....pdf")).toBe("document");
  });
});
