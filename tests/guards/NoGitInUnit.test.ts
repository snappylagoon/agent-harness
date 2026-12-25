import { describe, expect, test } from "bun:test";

import { ratchetProblems } from "./Ratchet";
import { sourceFiles } from "./SourceScan";


/**
 * A unit holds the one database connection. A git command can take seconds, so a function that opens a unit and runs
 * git in the same body starves every other caller (`LeaseHeldAcrossExternalError` in strict mode). Git runs in a
 * function of its own, or inside `leaseSafe(...)` / `outside(...)`, which release the lease first.
 */
const OPENS_UNIT = /\b(?:unitOfWork|inUnit)\(/;
const GIT_CALL = /\brunGit(?:Async)?\(/;
const LEASE_FREE = /\b(?:leaseSafe|outside)\(/;
const FUNCTION_START = /(?:\bfunction\b[^{(]*\([^)]*\)[^{]*\{|(?:async\s+)?\b\w+\s*\([^)]*\)\s*(?::[^{=]+)?\{)/g;

/** The text of the call that starts at the `(` at `open`, up to its matching `)`. */
function callText(code: string, open: number): string {
  let depth = 0;
  for (let at = open; at < code.length; at++) {
    if (code[at] === "(") {
      depth++;
    } else if (code[at] === ")" && --depth === 0) {
      return code.slice(open, at + 1);
    }
  }
  return code.slice(open);
}

/** The text of the `{ ... }` block that starts at the `{` at `open`. */
function blockText(code: string, open: number): string {
  let depth = 0;
  for (let at = open; at < code.length; at++) {
    if (code[at] === "{") {
      depth++;
    } else if (code[at] === "}" && --depth === 0) {
      return code.slice(open, at + 1);
    }
  }
  return code.slice(open);
}

/** Cuts every `leaseSafe(...)` and `outside(...)` call out of `body`: their content runs with the lease free. */
function withoutLeaseFree(body: string): string {
  let text = body;
  for (let match = LEASE_FREE.exec(text); match; match = LEASE_FREE.exec(text)) {
    const open = match.index + match[0].length - 1;
    text = text.slice(0, match.index) + text.slice(open + callText(text, open).length);
  }
  return text;
}

/** The functions in `code` whose own body opens a unit and also runs git outside a lease-free wrapper. */
export function gitInUnit(code: string): number {
  if (!OPENS_UNIT.test(code) || !GIT_CALL.test(code)) {
    return 0;
  }
  let found = 0;
  const seen = new Set<number>();
  for (const match of code.matchAll(FUNCTION_START)) {
    if (/^(?:if|for|while|switch|catch|return)\b/.test(match[0].trim())) {
      continue;
    }
    const open = match.index + match[0].length - 1;
    const body = blockText(code, open);
    const text = withoutLeaseFree(body);
    if (OPENS_UNIT.test(text) && GIT_CALL.test(text) && !seen.has(open)) {
      seen.add(open);
      found++;
    }
  }
  return found;
}

describe("gitInUnit", () => {
  test.each([
    ["a plain read", "async function a() { return await inUnit((e) => e.read()); }", 0],
    ["a unit and git in one body", "async function a() { const u = await service.unitOfWork('x'); await runGitAsync(['status']); }", 1],
    ["git in a different function", "async function a() { await service.unitOfWork('x'); } async function b() { await runGit(['log']); }", 0],
    ["git wrapped in leaseSafe", "async function a() { await service.unitOfWork('x'); await leaseSafe(() => runGitAsync(['log'])); }", 0],
    ["git wrapped in outside", "async function a() { await inUnit((e) => e.outside(() => runGit(['log']))); }", 0],
  ] as const)("%s", (_label, code, expected) => {
    expect(gitInUnit(code)).toBe(expected);
  });
});

test("no function opens a unit and runs git in the same body: the exceptions only shrink", () => {
  const found: Record<string, number> = {};
  for (const file of sourceFiles()) {
    const count = gitInUnit(file.code);
    if (count > 0) {
      found[file.path] = count;
    }
  }
  expect(ratchetProblems("gitInUnit", found)).toEqual([]);
});
