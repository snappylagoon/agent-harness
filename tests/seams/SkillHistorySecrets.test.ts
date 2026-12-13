import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";

// A skill that holds a secret value keeps no secret in its history: the default scrub redacts it (the SKILL.md and an attached file), and a redacted version is not restorable.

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
const md = (body: string): string => `---\nname: notes\ndescription: d\n---\n${body}\n`;

describe("a skill with a secret in its text", () => {
  test.each([
    ["the SKILL.md", (key: string) => ({ skillMd: md(`Use the key ${key}.`), files: {} as Record<string, string> })],
    ["an attached file", (key: string) => ({ skillMd: md("clean"), files: { "refs/env.txt": `KEY=${key}` } })],
  ])("a key in %s is redacted in the history and cannot be restored", async (_what, make) => {
    const dir = mkdtempSync(join(tmpdir(), "skill-secret-"));
    dirs.push(dir);
    const host = await createHost({
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
        { id: "mine", module: "@agent-harness/plugin-skills/Authored", options: { directory: join(dir, "skills") } },
      ] as never,
      embedding: "none",
      loops: { embedding: false, files: false, recovery: false, turns: false } as never,
    });
    hosts.push(host);
    const key = randomKey();
    await host.putSkill({ name: "notes", ...make(key) });
    const got = await host.getVersion({ kind: "skill", key: "notes", version: "latest" });
    expect(JSON.stringify(got.content)).not.toContain(key);
    expect(got.redacted).toBe(true);
    await host.putSkill({ name: "notes", skillMd: md("clean again"), files: {} });
    await expect(host.restoreVersion({ kind: "skill", key: "notes", version: "1" })).rejects.toMatchObject({ code: "version_kind_unsupported" });
    const raw = await Bun.file(join(dir, "host.db")).arrayBuffer();
    expect(Buffer.from(raw).includes(key)).toBe(false);
  });
});
