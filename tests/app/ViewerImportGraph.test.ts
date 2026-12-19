import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

const SRC = join(import.meta.dir, "..", "..", "apps", `${HARNESS_NAME}-app`, "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

const files = sources(SRC).map((path) => ({ name: relative(SRC, path).split(sep).join("/"), text: readFileSync(path, "utf8") }));
const holders = (pattern: RegExp) => files.filter((file) => pattern.test(file.text)).map((file) => file.name);

// A static import statement (not `import type`, not a dynamic `import(`).
const STATIC_CODEMIRROR = /^import\s+(?!type\b)[^;]*?from\s+"@(codemirror|lezer)\//m;
const STATIC_VIEWER_CODEMIRROR = /^import\s+(?!type\b)[^;]*?from\s+"[^"]*ViewerCodeMirror"/m;
const STATIC_CODE_VIEWER = /^import\s+(?!type\b)[^;]*?from\s+"[^"]*\/CodeViewer"/m;
const DYNAMIC_CODE_VIEWER = /import\(\s*"[^"]*\/CodeViewer"\s*\)/;

// The viewer's editor module, and the editor core with the modules that build its extensions (features/editor), which only the composer's lazy chunk loads.
test("only lazy viewer, diff and editor implementation modules statically import CodeMirror", () => {
  expect(holders(STATIC_CODEMIRROR)).toEqual(["features/changes/CodeMirrorDiff.tsx", "features/editor/EditorCore.tsx", "features/editor/EditorTheme.ts", "features/editor/Extensions.ts", "features/editor/Pills.ts", "features/editor/Profiles.ts", "features/markdown/CodeLanguages.ts", "features/markdown/MarkdownCodeMirror.tsx", "features/viewer/ViewerCodeMirror.ts"]);
});

// The composer loads it lazily; the new-session warm-up (screens/sessions/Warmup.ts) preloads the same chunk by dynamic import.
test("the composer reaches the editor core only through the dynamic import of its CodeMirror box", () => {
  expect(holders(/^import\s+(?!type\b)[^;]*?from\s+"[^"]*\/ComposerCodeMirror"/m)).toEqual([]);
  expect(holders(/import\(\s*"[^"]*\/ComposerCodeMirror"\s*\)/)).toEqual(["features/chat/Composer.tsx", "screens/sessions/Warmup.ts"]);
});

test("only CodeViewer imports the editor module", () => {
  expect(holders(STATIC_VIEWER_CODEMIRROR)).toEqual(["features/viewer/CodeViewer.tsx"]);
});

test("CodeViewer is reached only by the lazy wrapper's dynamic import", () => {
  expect(holders(STATIC_CODE_VIEWER)).toEqual([]);
  expect(holders(DYNAMIC_CODE_VIEWER)).toEqual(["features/viewer/LazyCodeViewer.tsx"]);
});

test("the diff editor is reached only through its lazy wrapper", () => {
  expect(holders(/^import\s+(?!type\b)[^;]*?from\s+"[^"]*\/CodeMirrorDiff"/m)).toEqual([]);
  expect(holders(/import\(\s*"[^"]*\/CodeMirrorDiff"\s*\)/)).toEqual(["features/changes/DiffView.tsx"]);
});

test("the Markdown editor is reached only through its lazy loader", () => {
  expect(holders(/^import\s+(?!type\b)[^;]*?from\s+"[^"]*\/MarkdownCodeMirror"/m)).toEqual([]);
  expect(holders(/import\(\s*"[^"]*\/MarkdownCodeMirror"\s*\)/)).toEqual(["features/markdown/CodeFence.tsx"]);
});
