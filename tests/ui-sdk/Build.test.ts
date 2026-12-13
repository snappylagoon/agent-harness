import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";

import { buildUiModule } from "@agent-harness/ui-sdk/Build";

const FIXTURES = join(import.meta.dir, "fixtures");
const out = mkdtempSync(join(tmpdir(), "uisdk-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("buildUiModule", () => {
  test("the bundle reads React and the SDK from the host global and holds no copy of React", async () => {
    const built = await buildUiModule({ entry: join(FIXTURES, "Hello.tsx"), outDir: join(out, "hello") });
    if (!built.ok) throw new Error(built.problems.join("\n"));
    const text = readFileSync(built.jsPath, "utf8");
    expect(text).toContain("__AGENT_HARNESS_UI__");
    expect(text).toContain("export {");
    expect(text).not.toContain("Invalid hook call");
    expect(text).not.toContain("ReactCurrentDispatcher");
    expect(built.bytes).toBeLessThan(20_000);
    expect(built.hash).toMatch(/^[0-9a-f]{16}$/);
  });

  test("the built file loads against the host's React: rendering its default export (with a hook) calls the host's Button, so there is one React", async () => {
    const built = await buildUiModule({ entry: join(FIXTURES, "Hello.tsx"), outDir: join(out, "load") });
    if (!built.ok) throw new Error(built.problems.join("\n"));
    let rendered = 0;
    const Button = () => { rendered += 1; return null; };
    (globalThis as Record<string, unknown>).__AGENT_HARNESS_UI__ = { contract: 5, react: React, jsxRuntime, ui: { Button } };
    try {
      const module = (await import(pathToFileURL(built.jsPath).href)) as { default: (api: unknown) => React.ReactElement };
      const api = { contract: 5, client: {}, navigate() {}, toast() {}, theme: { mode: "light" }, store: { get: () => null, set() {}, remove() {} } };
      // the factory calls useState: render it as a component so the hook runs in the host's React
      const { renderToString } = await import("react-dom/server");
      const Root = () => module.default(api);
      renderToString(React.createElement(Root));
      expect(rendered).toBe(1);
    } finally {
      delete (globalThis as Record<string, unknown>).__AGENT_HARNESS_UI__;
    }
  });

  test("an import of a host-only API fails with the teaching message", async () => {
    const built = await buildUiModule({ entry: join(FIXTURES, "Tauri.tsx"), outDir: join(out, "tauri") });
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.problems.join("\n")).toContain("is not available in a UI module: use the api object the host gives your factory");
  });
});
