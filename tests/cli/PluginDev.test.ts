import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cli } from "./Support";

type DevEvent = {
  readonly time: string;
  readonly kind: string;
  readonly id?: string;
  readonly status?: string;
  readonly error?: string;
  readonly grants?: string[];
  readonly diagnostics?: { readonly rule: string }[];
};

let work = "";

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agha-cli-plugin-dev-"));
});

afterEach(() => {
  try {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
  }
});

async function until(check: () => boolean, what: string, ms = 15_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (check()) {
      return;
    }
    await new Promise((done) => setTimeout(done, 40));
  }
  throw new Error(`STALE: ${what}`);
}

function pluginSource(id: string, version: string, versionFile: string, cleanupFile: string): string {
  return [
    'import { appendFileSync, writeFileSync } from "node:fs";',
    `const versionFile = ${JSON.stringify(versionFile)};`,
    `const cleanupFile = ${JSON.stringify(cleanupFile)};`,
    "export default {",
    `  name: ${JSON.stringify(id)},`,
    "  capabilities: [],",
    "  apply(ctx) {",
    `    writeFileSync(versionFile, ${JSON.stringify(version)});`,
    '    ctx.effect(() => () => appendFileSync(cleanupFile, "cleaned\\n"));',
    "  },",
    "};",
    "",
  ].join("\n");
}

describe("plugin dev", () => {
  test("reloads a change, reports a failed reload and refuses invalid code, then cleans up on abort", async () => {
    const target = join(work, "hello");
    expect((await cli(["plugin", "create", target])).code).toBe(0);
    const versionFile = join(work, "version.txt");
    const cleanupFile = join(work, "cleanup.txt");
    const source = join(target, "src", "index.ts");
    writeFileSync(source, pluginSource("hello", "v1", versionFile, cleanupFile));

    const controller = new AbortController();
    let output = "";
    const watching = cli(["plugin", "dev", target, "--json"], {
      signal: controller.signal,
      onStdout: (text) => {
        output += text;
      },
    });
    const events = (): DevEvent[] =>
      output
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => JSON.parse(line) as DevEvent);
    try {
      await until(() => events().some((event) => event.kind === "started"), "initial plugin dev start");
      expect(events()[0]).toMatchObject({ kind: "started", id: "hello", status: "active", grants: [] });
      expect(readFileSync(versionFile, "utf8")).toBe("v1");

      writeFileSync(source, pluginSource("hello", "v2", versionFile, cleanupFile));
      await until(() => events().some((event) => event.kind === "reloaded" && event.status === "applied"), "applied reload");
      expect(readFileSync(versionFile, "utf8")).toBe("v2");
      expect(readFileSync(cleanupFile, "utf8")).toBe("cleaned\n");

      writeFileSync(source, 'export default { name: "hello", apply() { syntax error here } };\n');
      await until(() => events().some((event) => event.kind === "rolled-back"), "rolled-back reload");
      const rolledBack = events().find((event) => event.kind === "rolled-back");
      expect(rolledBack?.error?.length).toBeGreaterThan(0);
      expect(readFileSync(versionFile, "utf8")).toBe("v2");
      expect(readFileSync(cleanupFile, "utf8")).toBe("cleaned\n");

      writeFileSync(source, 'import { missing } from "./missing";\nexport default { name: "hello", apply() { void missing; } };\n');
      await until(() => events().some((event) => event.kind === "refused"), "validation refusal");
      const refused = events().find((event) => event.kind === "refused");
      expect(refused?.diagnostics?.map((diagnostic) => diagnostic.rule)).toContain("plugin-import-unresolved");
      expect(readFileSync(versionFile, "utf8")).toBe("v2");
      expect(readFileSync(cleanupFile, "utf8")).toBe("cleaned\n");

      writeFileSync(source, pluginSource("hello", "v3", versionFile, cleanupFile));
      await until(() => events().filter((event) => event.kind === "reloaded" && event.status === "applied").length >= 2, "recovery reload after failure");
      expect(readFileSync(versionFile, "utf8")).toBe("v3");
      expect(readFileSync(cleanupFile, "utf8")).toBe("cleaned\ncleaned\n");

      const countBeforeAbort = events().length;
      controller.abort();
      const done = await watching;
      expect(done.code).toBe(130);
      expect(readFileSync(cleanupFile, "utf8")).toBe("cleaned\ncleaned\ncleaned\n");
      writeFileSync(source, pluginSource("hello", "v4", versionFile, cleanupFile));
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(events().length).toBe(countBeforeAbort);
      expect(readFileSync(versionFile, "utf8")).toBe("v3");
    } finally {
      if (!controller.signal.aborted) {
        controller.abort();
      }
      await watching.catch(() => undefined);
    }
  }, 30_000);

  test("initial validation refuses before booting or watching", async () => {
    const target = join(work, "broken");
    expect((await cli(["plugin", "create", target])).code).toBe(0);
    const marker = join(work, "broken-marker.txt");
    writeFileSync(
      join(target, "src", "index.ts"),
      `import { writeFileSync } from "node:fs";\nexport default { name: "broken", apply() { writeFileSync(${JSON.stringify(marker)}, "ran"); } };\n`,
    );
    const manifestPath = join(target, "plugin.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    manifest["id"] = "other";
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    const run = await cli(["plugin", "dev", target, "--json"]);
    expect(run.code).toBe(1);
    expect((run.json() as { diagnostics: { rule: string }[] }).diagnostics.map((diagnostic) => diagnostic.rule)).toContain("identity-id");
    expect(existsSync(marker)).toBe(false);
  });

  test("undeclared grants are refused before booting", async () => {
    const target = join(work, "hello");
    expect((await cli(["plugin", "create", target])).code).toBe(0);
    const run = await cli(["plugin", "dev", target, "--grant", "contribute_tools"]);
    expect(run.code).toBe(2);
    expect(run.err).toContain("not declared by plugin");
  });
});
