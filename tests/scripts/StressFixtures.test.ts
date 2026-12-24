import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openStorage } from "@agent-harness/storage/Storage";

import { REPO_SIZE_LARGE, REPO_SIZE_SMALL, makeRepoFixture, repoFixtureSizes } from "../../scripts/stress/Fixtures";
import { SEED_MESSAGES_PER_TURN, hostDbUrl, seedTranscriptSessions } from "../../scripts/stress/Seed";
import { startStressHost } from "../../scripts/stress/Spawn";

async function gitOut(cwd: string, ...args: string[]): Promise<string> {
  const child = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const out = await new Response(child.stdout).text();
  await child.exited;
  return out.trim();
}

test.each([
  ["small", REPO_SIZE_SMALL, 1000],
  ["large", REPO_SIZE_LARGE, 20000],
])("the %s repo size is %d files", (_name, size, expected) => {
  expect(size).toBe(expected);
  expect(repoFixtureSizes()).toContain(size);
});

test("a repo fixture has the asked files, one commit, and dispose removes it", async () => {
  const fixture = await makeRepoFixture({ files: 50 });
  try {
    expect(fixture.files).toBe(50);
    expect((await gitOut(fixture.path, "ls-files")).split("\n")).toHaveLength(50);
    expect(await gitOut(fixture.path, "rev-list", "--count", "HEAD")).toBe("1");
    expect(await gitOut(fixture.path, "status", "--porcelain")).toBe("");
  } finally {
    await fixture.dispose();
  }
  expect(existsSync(fixture.path)).toBe(false);
});

test("the seeder writes the asked sessions and messages into the host DB file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "stress-seed-test-"));
  try {
    const result = await seedTranscriptSessions({ dataDir: dir, sessions: 2, messages: 8 });
    expect(result.sessionIds).toHaveLength(2);
    expect(result.messages).toBe(8);
    const storage = await openStorage(hostDbUrl(dir), { poolSize: 2 });
    try {
      const uow = await storage.unitOfWork();
      let total = 0;
      for (const turnId of result.turnIds) total += await uow.messages.count(turnId);
      expect(result.turnIds).toHaveLength(2 * (8 / SEED_MESSAGES_PER_TURN));
      expect(total).toBe(2 * 8);
      await uow.rollback();
    } finally {
      await storage.close();
      Bun.gc(true);
    }
  } finally {
    // libsql keeps the file handle until the process ends on Windows: the cleanup is best effort.
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
    }
  }
});

test("the prepare hook gets the three folders and its failure stops the start", async () => {
  let seen: { root: string; data: string; projects: string } | undefined;
  const attempt = startStressHost({
    id: "prepare-test",
    prepare: async (dirs) => {
      seen = dirs;
      throw new Error("prepare failed");
    },
  });
  await expect(attempt).rejects.toThrow("prepare failed");
  expect(seen).toBeDefined();
  expect(seen?.data).toBe(join(seen?.root ?? "", "data"));
  expect(seen?.projects).toBe(join(seen?.root ?? "", "projects"));
  expect(existsSync(seen?.root ?? "")).toBe(false);
});
