import { describe, expect, test } from "bun:test";

import { LanguageId as L, ViewerKind, resolveViewer } from "@agent-harness/app/features/viewer/Registry";

describe("the viewer registry", () => {
  test.each<[string, string, string]>([
    ["a.js", ViewerKind.Text, L.Javascript],
    ["a.mjs", ViewerKind.Text, L.Javascript],
    ["a.cjs", ViewerKind.Text, L.Javascript],
    ["a.ts", ViewerKind.Text, L.Typescript],
    ["a.mts", ViewerKind.Text, L.Typescript],
    ["a.cts", ViewerKind.Text, L.Typescript],
    ["a.jsx", ViewerKind.Text, L.Jsx],
    ["a.tsx", ViewerKind.Text, L.Tsx],
    ["a.json", ViewerKind.Text, L.Json],
    ["a.jsonc", ViewerKind.Text, L.Json],
    ["a.css", ViewerKind.Text, L.Css],
    ["a.html", ViewerKind.Text, L.Html],
    ["a.htm", ViewerKind.Text, L.Html],
    ["a.md", ViewerKind.Text, L.Markdown],
    ["a.markdown", ViewerKind.Text, L.Markdown],
    ["a.py", ViewerKind.Text, L.Python],
    ["a.rs", ViewerKind.Text, L.Rust],
    ["a.yml", ViewerKind.Text, L.Yaml],
    ["a.yaml", ViewerKind.Text, L.Yaml],
    ["README.MD", ViewerKind.Text, L.Markdown],
    ["/a/b/c/index.tsx", ViewerKind.Text, L.Tsx],
    ["C:\\proj\\src\\main.rs", ViewerKind.Text, L.Rust],
    ["a.test.ts", ViewerKind.Text, L.Typescript],
    ["Dockerfile", ViewerKind.Text, L.Plain],
    ["/x/Makefile", ViewerKind.Text, L.Plain],
    [".gitignore", ViewerKind.Text, L.Plain],
    [".env", ViewerKind.Text, L.Plain],
    [".env.local", ViewerKind.Text, L.Plain],
    ["LICENSE", ViewerKind.Text, L.Plain],
    [".mystery", ViewerKind.Text, L.Plain],
    ["a.unknownext", ViewerKind.Text, L.Plain],
    [".json", ViewerKind.Text, L.Plain],
  ])("%s resolves to %s / %s", (path, kind, language) => {
    expect(resolveViewer(path)).toEqual({ kind, language });
  });
});
