import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { quietChat } from "./QuietChat";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { fileRefOf } from "@agent-harness/sessions/services";
import { MemoryFileStore } from "@agent-harness/sessions/FileStores";
import { seen } from "../support/RecordingProvider";

// An attachment end to end, through the host only: attach, send a message that holds the file, the model sees the bytes, and the
// model reads the file back with the tools.

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

test("attach, send the reference, the model sees the bytes, and reads the text back with attachment_list and attachment_read", async () => {
  seen.length = 0;
  const dir = mkdtempSync(join(tmpdir(), "host-file-messages-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "rec", module: join(import.meta.dir, "../support/RecordingProvider.ts") },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      { id: "file-tools", module: "@agent-harness/plugin-tools/Files" },
    ] as never,
    agent: { model: "rec:m" },
    tenant: "acme",
    polling: { heartbeatSeconds: 5 },
    files: new MemoryFileStore(),
    loops: { files: false, recovery: false },
  });
  hosts.push(host);
  await quietChat(host);
  const session = (await host.createSession({ caller: ann, tenant: "acme" })).session;
  const png = new Uint8Array([137, 80, 78, 71, 9, 9]);
  const image = await host.attach({ caller: ann, sessionId: session.id, name: "cat.png", mediaType: "image/png", data: png });
  const notes = await host.attach({ caller: ann, sessionId: session.id, name: "notes.txt", mediaType: "text/plain", data: new TextEncoder().encode("the plan is blue") });

  const out = await host.generate({
    caller: ann,
    sessionId: session.id,
    message: AiMessageSchema.parse({ role: AiRole.USER, content: [{ kind: "text", text: "what do you see?" }, fileRefOf(image), fileRefOf(notes)] }),
  });
  expect(out.turn.state).toBe("final_answer");

  // the model was sent the bytes of the image, and the text file under its name
  const content = (seen[0]!.messages.find((message) => message.role === "user") as { content: Record<string, unknown>[] }).content;
  // the parts after the environment note and the typed text
  const first = content.slice(content.findIndex((part) => part.text === "what do you see?"));
  expect(first[1]).toEqual({ type: "image_url", image_url: { url: `data:image/png;base64,${Buffer.from(png).toString("base64")}` } });
  expect(first[2]).toEqual({ type: "text", text: '<file name="notes.txt" media_type="text/plain">\nthe plan is blue\n</file>' });

  // and read the text back through the tools, in this session
  const results = seen.at(-1)!.messages.flatMap((message) => (message.role === "tool" ? [message as { content: string; is_error?: true }] : []));
  expect(results.map((result) => result.is_error ?? false)).toEqual([false, false]);
  expect(results[0]?.content).toContain(image.id);
  expect(results[1]?.content).toContain("the plan is blue");
});
