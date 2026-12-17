import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostLogKind, HostLogLevel, configureHostLog, flushHostLog, hostLog, hostLogSpan, resetHostLogForTests } from "@agent-harness/core/HostLog";

const dirs: string[] = [];
const fresh = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "hostlog-"));
  dirs.push(dir);
  return dir;
};
const lines = (path: string): Record<string, unknown>[] =>
  readFileSync(path, "utf8").trim().split("\n").map((text) => JSON.parse(text) as Record<string, unknown>);

afterEach(() => {
  resetHostLogForTests();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("HostLog", () => {
  test("writes one JSON line with time, level, kind and fields", () => {
    const dir = fresh();
    configureHostLog({ dir });
    hostLog(HostLogLevel.Warn, HostLogKind.LoopLag, { ms: 350 });
    flushHostLog();
    expect(lines(join(dir, "host.log"))[0]).toMatchObject({ level: "warn", kind: "loop_lag", ms: 350 });
  });

  test("keeps lines logged before configure", () => {
    const dir = fresh();
    hostLog(HostLogLevel.Error, HostLogKind.Crash, { why: "early" });
    configureHostLog({ dir });
    flushHostLog();
    expect(lines(join(dir, "host.log"))[0]).toMatchObject({ kind: "crash", why: "early" });
  });

  test("drops lines below the minimum level", () => {
    const dir = fresh();
    configureHostLog({ dir, minLevel: HostLogLevel.Warn });
    hostLog(HostLogLevel.Info, HostLogKind.Memory, {});
    flushHostLog();
    expect(existsSync(join(dir, "host.log"))).toBe(false);
  });

  test("rotates by size and keeps at most maxFiles", () => {
    const dir = fresh();
    configureHostLog({ dir, maxBytes: 300, maxFiles: 3 });
    for (let index = 0; index < 40; index += 1) {
      hostLog(HostLogLevel.Info, HostLogKind.Memory, { index });
      flushHostLog();
    }
    expect(existsSync(join(dir, "host.log.1"))).toBe(true);
    expect(existsSync(join(dir, "host.log.2"))).toBe(true);
    expect(existsSync(join(dir, "host.log.3"))).toBe(false);
  });

  test("a span logs only at or above its threshold", () => {
    const dir = fresh();
    configureHostLog({ dir });
    hostLogSpan(HostLogKind.SlowRequest, { op: "fast" }, 10_000)();
    hostLogSpan(HostLogKind.SlowRequest, { op: "always" }, 0)();
    flushHostLog();
    const written = lines(join(dir, "host.log"));
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ op: "always" });
  });
});
