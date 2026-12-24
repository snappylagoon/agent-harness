import { describe, expect, test } from "bun:test";

import { createScanCache } from "@agent-harness/host/ProjectContext";
import type { ProjectContextScan, ScanInput } from "@agent-harness/host/ProjectContext";

type Call = { readonly roots: ScanInput["roots"]; readonly at: number };

/** One batch of reads at the given times; returns how many real scans ran. */
function scansFor(ttlMs: number, reads: readonly { readonly at: number; readonly roots: ScanInput["roots"] }[]): number {
  let clock = 0;
  const calls: Call[] = [];
  const scan = (input: ScanInput): ProjectContextScan => {
    calls.push({ roots: input.roots, at: clock });
    return { roots: [], contextFiles: [], skills: [] };
  };
  const cached = createScanCache({ ttlMs, now: () => clock, scan });
  for (const read of reads) {
    clock = read.at;
    cached({ roots: read.roots });
  }
  return calls.length;
}

const A = [{ label: null, path: "/repo/a" }];
const B = [{ label: null, path: "/repo/b" }];
const A_LABELLED = [{ label: "a", path: "/repo/a" }];

describe("the scan cache of the agent build", () => {
  const cases: readonly { readonly name: string; readonly reads: readonly { readonly at: number; readonly roots: ScanInput["roots"] }[]; readonly scans: number }[] = [
    { name: "five children of one batch scan once", reads: [0, 1, 2, 3, 4].map((at) => ({ at, roots: A })), scans: 1 },
    { name: "other roots scan again", reads: [{ at: 0, roots: A }, { at: 1, roots: B }], scans: 2 },
    { name: "the same path with another label scans again", reads: [{ at: 0, roots: A }, { at: 1, roots: A_LABELLED }], scans: 2 },
    { name: "a read just inside the TTL reuses the scan", reads: [{ at: 0, roots: A }, { at: 99, roots: A }], scans: 1 },
    { name: "a read at the TTL scans again", reads: [{ at: 0, roots: A }, { at: 100, roots: A }], scans: 2 },
  ];
  test.each(cases)("$name", ({ reads, scans }) => {
    expect(scansFor(100, reads)).toBe(scans);
  });
});
