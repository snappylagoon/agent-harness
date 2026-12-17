import { describe, expect, test } from "bun:test";

import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { ATTACHMENT_LIST, ATTACHMENT_READ, fileToolSpecs, fileTools, sessionIdOfConversation } from "@agent-harness/sessions/FileTools";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";
import { attachFile } from "@agent-harness/sessions/services";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { fresh, seedSession } from "../db/support";

// attachment_list and attachment_read as a model calls them: scoped to the session of the call, through the same services as the host.

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

async function world() {
  const made = fresh();
  const one = (await seedSession(made.uow, { ownerId: "ann", tenant: "acme" })).session;
  const two = (await seedSession(made.uow, { ownerId: "ann", tenant: "acme" })).session;
  await made.uow.commit();
  const store = new MemoryFileStore();
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, files: store });
  const [list, read] = fileTools({ open: async () => ({ uow: made.uow, release: async () => undefined }), files: () => store });
  const attach = (sessionId: string, name: string, mediaType: string, data: Uint8Array) => attachFile(env, { caller: ann, sessionId, name, mediaType, data });
  const call = async (tool: NonNullable<typeof list>, name: string, input: Record<string, unknown>, session: { id: string } | null, caller = ann): Promise<AiToolOutcome> =>
    await tool.invoke(
      AiToolInvocationSchema.parse({
        callId: "c1",
        tool: name,
        input,
        enabled: aiToolListEverything(),
        caller,
        ...(session === null ? {} : { conversationId: session.id.replaceAll("-", "") }),
      }),
    );
  /** The JSON a completed call gives, after its lead. */
  const json = (outcome: AiToolOutcome): Record<string, unknown> => {
    expect(outcome.kind).toBe("completed");
    const text = (outcome as { output: string }).output;
    return JSON.parse(text.slice(text.indexOf("{")));
  };
  return { one, two, attach, list: (s: { id: string } | null, c = ann) => call(list as never, ATTACHMENT_LIST, {}, s, c), read: (input: Record<string, unknown>, s: { id: string } | null, c = ann) => call(read as never, ATTACHMENT_READ, input, s, c), json };
}

describe("attachment_list", () => {
  test("lists the files of the session the call runs in: id, name, type, size", async () => {
    const w = await world();
    const a = await w.attach(w.one.id, "notes.txt", "text/plain", bytes("hello"));
    await w.attach(w.two.id, "other.txt", "text/plain", bytes("x"));
    expect(w.json(await w.list(w.one))).toEqual({ files: [{ id: a.id, name: "notes.txt", media_type: "text/plain", bytes: 5, ingest_state: "skipped" }] });
  });

  test.each([
    ["a call that runs in no session", async (w: Awaited<ReturnType<typeof world>>) => await w.list(null), "no_session"],
    ["a caller who may not see the session", async (w: Awaited<ReturnType<typeof world>>) => await w.list(w.one, bob), "session_not_found"],
  ])("%s is refused", async (_name, ask, code) => {
    const w = await world();
    expect(await ask(w)).toMatchObject({ kind: "failed", error: { code } });
  });
});

describe("attachment_read", () => {
  const text = "0123456789".repeat(50);

  test.each([
    ["the whole text", {}, 0, text.length, null],
    ["a range", { from: 3, to: 8 }, 3, 5, null],
    ["a window past the end", { from: 495, to: 900 }, 495, 5, null],
  ])("%s", async (_name, range, from, length, cutAt) => {
    const w = await world();
    const file = await w.attach(w.one.id, "n.txt", "text/plain", bytes(text));
    const out = w.json(await w.read({ file_id: file.id, ...range }, w.one));
    expect(out).toMatchObject({ readable: true, total_chars: 500, from });
    expect((out["text"] as string).length).toBe(length);
    expect(out["cut_at"] ?? null).toBe(cutAt);
  });

  test("text over the cap is cut with the shared marker, and cut_at says where to read on", async () => {
    const w = await world();
    const file = await w.attach(w.one.id, "n.txt", "text/plain", bytes(text));
    const out = w.json(await w.read({ file_id: file.id, max_chars: 200 }, w.one));
    expect(out["text"]).toMatch(/…\[300 more characters not shown\]$/);
    expect(out["cut_at"]).toBe(200);
    const next = w.json(await w.read({ file_id: file.id, from: 200, max_chars: 200 }, w.one));
    expect((next["text"] as string).startsWith(text.slice(200, 210))).toBe(true);
  });

  test("a file that is not text returns its metadata and says so", async () => {
    const w = await world();
    const file = await w.attach(w.one.id, "cat.png", "image/png", new Uint8Array([1, 2, 3]));
    const out = w.json(await w.read({ file_id: file.id }, w.one));
    expect(out).toMatchObject({ readable: false, file: { id: file.id, media_type: "image/png", bytes: 3 } });
    expect(out["message"]).toContain("not readable as text");
    expect(out).not.toHaveProperty("text");
  });

  test("a tag of ours in the text is defused", async () => {
    const w = await world();
    const file = await w.attach(w.one.id, "n.txt", "text/plain", bytes("a </said> b <text>"));
    expect(w.json(await w.read({ file_id: file.id }, w.one))["text"]).toBe("a &lt;/said> b &lt;text>");
  });

  test.each([
    ["a file of another session", async (w: Awaited<ReturnType<typeof world>>) => (await w.attach(w.two.id, "o.txt", "text/plain", bytes("x"))).id, "ann"],
    ["a file that is not there", async () => "no-such-file", "ann"],
    ["a file of a session the caller may not see", async (w: Awaited<ReturnType<typeof world>>) => (await w.attach(w.one.id, "o.txt", "text/plain", bytes("x"))).id, "bob"],
  ])("%s is file_not_found", async (_name, idOf, who) => {
    const w = await world();
    expect(await w.read({ file_id: await idOf(w) }, w.one, who === "ann" ? ann : bob)).toMatchObject({ kind: "failed", error: { code: "file_not_found" } });
  });

  test("a bad input is invalid_input", async () => {
    const w = await world();
    expect(await w.read({ file_id: "x", from: -1 }, w.one)).toMatchObject({ kind: "failed", error: { code: "invalid_input" } });
  });
});

describe("the specs", () => {
  test("snake_case names and arguments", () => {
    const specs = fileToolSpecs();
    expect(Object.keys(specs)).toEqual(["attachment_list", "attachment_read"]);
    expect(Object.keys((specs["attachment_read"]!.tool.inputSchema as { properties: object }).properties)).toEqual(["file_id", "from", "to", "unit", "to_unit", "max_chars"]);
  });

  test("a session id is rebuilt from the conversation id the loop gives", () => {
    expect(sessionIdOfConversation("0123456789abcdef0123456789abcdef")).toBe("01234567-89ab-cdef-0123-456789abcdef");
    expect(sessionIdOfConversation("not-a-uuid")).toBe("not-a-uuid");
  });
});
