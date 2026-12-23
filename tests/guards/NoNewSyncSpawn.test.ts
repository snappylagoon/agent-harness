import { expect, test } from "bun:test";

import { ratchetProblems } from "./Ratchet";
import { matchesOutside, sourceFiles } from "./SourceScan";


/**
 * A synchronous child process (`spawnSync`, `Bun.spawnSync`, `execSync`, `execFileSync`) stops the whole event loop
 * until the child exits: the host froze for up to 123 s on one `git` call. Run a child with `Bun.spawn` (git:
 * `runGitAsync`). The few sync calls that exist are listed per file in `ratchet-exceptions.json` under `syncSpawn`;
 * the list may only shrink. A sync call that must stay is wrapped in `syncCall("label", ...)` and has a `timeout`.
 */
const SYNC_SPAWN = /\b(?:spawnSync|execSync|execFileSync)\s*\(/g;

test("no new synchronous child process in the sources", () => {
  expect(ratchetProblems("syncSpawn", matchesOutside(SYNC_SPAWN, []))).toEqual([]);
});

/** The text of the call that starts at the `(` at `open`, up to its matching `)`. */
function callText(code: string, open: number): string {
  let depth = 0;
  for (let at = open; at < code.length; at++) {
    if (code[at] === "(") depth++;
    else if (code[at] === ")" && --depth === 0) return code.slice(open, at + 1);
  }
  return code.slice(open);
}

test("every synchronous child process names a timeout", () => {
  const without: string[] = [];
  for (const file of sourceFiles()) {
    for (const match of file.code.matchAll(SYNC_SPAWN)) {
      if (!/\btimeout\b/.test(callText(file.code, match.index + match[0].length - 1))) without.push(file.path);
    }
  }
  expect(without).toEqual([]);
});
