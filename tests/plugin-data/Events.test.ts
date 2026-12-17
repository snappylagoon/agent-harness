import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { PLUGIN_EVENT_REDACTED } from "@agent-harness/core";
import { dataOf } from "@agent-harness/plugin-data";
import type { Context } from "@agent-harness/kernel";

// The change events of a collection through its handle (docs/PLUGIN_DATA.md, "Change events"): the envelope of each op, and a secret field.

const dir = mkdtempSync(join(tmpdir(), "plugin-events-"));
let host: IHost | undefined;
afterAll(async () => {
  await host?.dispose();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

const manifest = {
  name: "note",
  scopes: ["user"],
  schema_version: 1,
  schema: { type: "object", required: ["title"], properties: { title: { type: "string" }, token: { type: "string" } } },
  fields: { title: { type: "text" }, token: { type: "text", secret: true } },
};
const scope = { kind: "user", id: "u1" };

test("each write is one event with the collection envelope; a secret field never leaves as a value", async () => {
  host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/e.db` } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
    ] as never,
    loops: { recovery: false },
  } as never);
  const notes = await dataOf(host.kernel.root as unknown as Context).collection("notes", manifest);

  await notes.create({ title: "one", token: "s3cret" }, { scope, id: "a" });
  await notes.update("a", { title: "two" }, { scope, merge: true });
  await notes.delete("a", { scope });

  const { events, head } = await notes.events({ afterSeq: 0 });
  expect(head).toBe(events[2]!.seq);
  expect(events.map((e) => [e.op, e.version, e.record_id])).toEqual([["create", 1, "a"], ["update", 2, "a"], ["delete", 3, "a"]]);
  for (const e of events) {
    expect(e).toMatchObject({ plugin: "notes", collection: "note", scope_kind: "user", scope_id: "u1", caused_by: { kind: "plugin", id: "notes" }, depth: 0, schema_version: 1 });
  }
  expect(events[0]!.after).toMatchObject({ title: "one", token: PLUGIN_EVENT_REDACTED });
  expect(JSON.stringify(events)).not.toContain("s3cret");

  expect((await notes.events({ afterSeq: events[1]!.seq })).events).toHaveLength(1);
  expect((await notes.events({ afterSeq: 0, scope: { kind: "user", id: "other" } })).events).toHaveLength(0);
});
