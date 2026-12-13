import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

// A prompt that holds a secret value keeps no secret in its history: the default scrub redacts it, and a redacted version is not restorable.

const TITLE = OPERATIONS["title.generate"].promptId;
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

const randomKey = (): string => `sk-${Array.from({ length: 30 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("")}`;

describe("a prompt with a secret in its text", () => {
  test.each([["an api key in the template", (key: string) => `---\ndescription: d\nplain: true\n---\nUse the key ${key} to title it.`]])("%s is redacted in the history and cannot be restored", async (_what, make) => {
    const dir = mkdtempSync(join(tmpdir(), "prompt-secret-"));
    dirs.push(dir);
    const host = await createHost({
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
        { id: "prompts", module: "@agent-harness/plugin-prompts/Directory" },
      ] as never,
      embedding: "none",
      loops: { embedding: false, files: false, recovery: false, turns: false } as never,
      promptsDir: join(dir, "prompts"),
    });
    hosts.push(host);
    const key = randomKey();
    await host.setPrompt({ id: TITLE, text: make(key) });
    const got = await host.getVersion({ kind: "prompt", key: TITLE, version: "latest" });
    expect(JSON.stringify(got.content)).not.toContain(key);
    expect(got.redacted).toBe(true);
    await host.setPrompt({ id: TITLE, text: "---\ndescription: d\nplain: true\n---\nclean" });
    await expect(host.restoreVersion({ kind: "prompt", key: TITLE, version: "1" })).rejects.toMatchObject({ code: "version_kind_unsupported" });
    const raw = await Bun.file(join(dir, "host.db")).arrayBuffer();
    expect(Buffer.from(raw).includes(key)).toBe(false);
  });
});
