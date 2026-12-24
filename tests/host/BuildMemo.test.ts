import { describe, expect, test } from "bun:test";

import { createTtlValue, memoByScan } from "@agent-harness/host/ProjectContext";
import type { ProjectContextScan } from "@agent-harness/host/ProjectContext";

const scanOf = (): ProjectContextScan => ({ roots: [], contextFiles: [], skills: [] });

describe("the per-scan memo of the agent build", () => {
  const cases: readonly { readonly name: string; readonly reads: number; readonly scans: number; readonly computed: number }[] = [
    { name: "five children of one scan compute once", reads: 5, scans: 1, computed: 1 },
    { name: "two scans compute twice", reads: 4, scans: 2, computed: 2 },
  ];
  test.each(cases)("$name", ({ reads, scans, computed }) => {
    let count = 0;
    const memo = memoByScan(() => { count += 1; return count; });
    const list = Array.from({ length: scans }, scanOf);
    for (let i = 0; i < reads; i += 1) memo(list[i % scans] as ProjectContextScan);
    expect(count).toBe(computed);
  });
});

describe("the TTL value of the agent build", () => {
  const cases: readonly { readonly name: string; readonly at: readonly number[]; readonly reads: number }[] = [
    { name: "five children of one batch read once", at: [0, 1, 2, 3, 4], reads: 1 },
    { name: "a read just inside the TTL reuses the value", at: [0, 99], reads: 1 },
    { name: "a read at the TTL reads again", at: [0, 100], reads: 2 },
  ];
  test.each(cases)("$name", ({ at, reads }) => {
    let clock = 0;
    let count = 0;
    const value = createTtlValue(() => { count += 1; return count; }, { ttlMs: 100, now: () => clock });
    for (const time of at) { clock = time; value(); }
    expect(count).toBe(reads);
  });
});
