import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { WORK_PREFIX } from "../bdd/WorkDirs";

// The capability vocabulary is the model-card standard's. These are the identifiers it replaced; none may come back.
// Each pattern names a capability use precisely, so an unrelated `input.media` or `kinds` (a fact's kinds, an event's)
// is not caught.

const ROOT = join(import.meta.dir, "..", "..");
const SELF = join("tests", "core", "ModelVocabularyGuard.test.ts");

const FORBIDDEN: readonly (readonly [string, RegExp])[] = [
  ["AiOutputKind (now AiOutputModality)", /\bAiOutputKind(?:Schema)?\b/],
  ["AiFileMedium.Document (now AiFileMedium.File)", /\bAiFileMedium\.Document\b/],
  ["input.media (now input.modalities)", /\bcapabilities\??\.input\??\.media\b|\binput\??\.media\b(?!\s*:)/],
  ["output.kinds (now output.modalities)", /\bcapabilities\??\.output\??\.kinds\b|\boutput\??\.kinds\b/],
  ["maxBatch (now inputsPerCall)", /\bmaxBatch\b/],
  ["embedMaxBatch (now embedInputsPerCall)", /\bembedMaxBatch\b/],
  ["input.reasoningEfforts / reasoningBudget (now input.reasoning)", /\bcapabilities\??\.input\??\.(?:reasoningEfforts|reasoningBudget)\b/],
  ["input.sampling / input.tools (now input.parameters, supports())", /\bcapabilities\??\.input\??\.(?:sampling|tools)\b/],
  ["output.structured (now supportsStructuredOutput())", /\bcapabilities\??\.output\??\.structured\b/],
];

const SKIPPED = new Set(["node_modules", ".git", WORK_PREFIX]);

function sources(dir: string): string[] {
  return readdirSync(dir)
    .filter((entry) => !SKIPPED.has(entry) && !entry.startsWith(WORK_PREFIX))
    .flatMap((entry) => {
      const path = join(dir, entry);
      return statSync(path).isDirectory() ? sources(path) : [path];
    });
}

describe("the capability vocabulary", () => {
  test("no source file uses a name the standard's vocabulary replaced", () => {
    const roots = ["packages", "tests", "examples"].map((name) => join(ROOT, name));
    const offenders: string[] = [];
    for (const path of roots.flatMap((root) => sources(root))) {
      const name = relative(ROOT, path);
      if (!/\.(ts|feature)$/.test(path) || name === SELF) {
        continue;
      }
      const text = readFileSync(path, "utf8");
      for (const [label, pattern] of FORBIDDEN) {
        if (pattern.test(text)) {
          offenders.push(`${name}: ${label}`);
        }
      }
    }
    expect(offenders).toEqual([]);
    // the scan reads every source file of the repository: more than the default five seconds on a cold disk
  }, 60_000);
});
