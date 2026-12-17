import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import { parsePluginCollection } from "@agent-harness/core";
import { dataOf } from "@agent-harness/plugin-data";
import { NOTES_COLLECTION, NOTES_PLUGIN, notesManifest } from "@agent-harness/plugin-notes-data";
import type { Context } from "@agent-harness/kernel";

// The example plugin `notes-data`: it declares its collection, and a note round-trips in scope user.

const dir = mkdtempSync(join(tmpdir(), "notes-data-"));
let disposeHost: (() => Promise<void>) | undefined;
afterAll(async () => {
  await disposeHost?.();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

test("the manifest parses; a note is created, read back and listed", async () => {
  expect(parsePluginCollection(notesManifest(), NOTES_PLUGIN).ok).toBe(true);

  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/n.db` } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
      { id: "notes-data", module: "@agent-harness/plugin-notes-data/Notes", options: {} },
    ] as never,
    loops: { recovery: false },
  } as never);
  disposeHost = () => host.dispose();

  const notes = await dataOf(host.kernel.root as unknown as Context).collection(NOTES_PLUGIN, notesManifest());
  const scope = { kind: "user", id: "u1" };
  const made = await notes.create({ title: "first" }, { scope, id: "n1" });
  expect((await notes.get("n1", [scope]))?.data).toEqual({ title: "first" });
  expect((await notes.list({ scopes: [scope] })).rows.map((r) => r.id)).toEqual([made.id]);
  expect(NOTES_COLLECTION).toBe("notes");
});
