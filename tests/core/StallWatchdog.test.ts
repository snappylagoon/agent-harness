import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "stall-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function runChild(busyMs: number): Promise<Record<string, unknown>[]> {
  const dir = mkdtempSync(join(root, "c-"));
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "fixtures/StallWatchdogChild.ts"), dir, String(busyMs)], { stdout: "pipe", stderr: "pipe" });
  const killer = setTimeout(() => child.kill(), 30_000);
  try {
    await child.exited;
  } finally {
    clearTimeout(killer);
    child.kill();
  }
  const file = join(dir, "host.log");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l) as Record<string, unknown>).filter((row) => row["kind"] === "loop_stall");
}

describe("stall watchdog", () => {
  test("a blocked loop writes loop_stall lines that name the sync call", async () => {
    const rows = await runChild(1_500);
    const recovered = rows.find((row) => row["recovered"] === true);
    expect(rows.some((row) => row["recovered"] === false && (row["lateMs"] as number) >= 300)).toBe(true);
    expect(recovered).toBeDefined();
    expect(recovered!["lateMs"] as number).toBeGreaterThanOrEqual(300);
    expect((recovered!["syncRunning"] as { label: string }).label).toBe("test.busy");
  }, 40_000);

  test("a loop that is not blocked writes no loop_stall line", async () => {
    expect(await runChild(0)).toEqual([]);
  }, 40_000);
});
