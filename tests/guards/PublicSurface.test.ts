import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { ratchetProblems } from "./Ratchet";
import { appNames, isHistorical, isPublic, packageFolders, readPackageJson, publicEntries, scanTracked } from "./Imports";
import { ROOT } from "./SourceScan";
import { rewrite } from "../../scripts/PublicImports";

const packages = packageFolders();

/** A test that starts a fresh `bun` (a consumer outside the repository) is slow on a cold disk or under a full run: 5 s is too tight. */
const SPAWN_TIMEOUT_MS = 60_000;
/** The scan tests read every tracked source file: on a cold disk (first run in a fresh checkout) that takes 15 s, warm it takes under 1 s. */
const SCAN_TIMEOUT_MS = 60_000;
const scoped = (rest: string): string => `@${HARNESS_NAME}/${rest}`;

// The public surface (docs/PUBLIC_API.md): a package exposes its entry modules and nothing else. A consumer, an example and the
// docs import only those. The packages import each other's internals through the `repo` condition, which is allowed but counted:
// the count per pair of packages is recorded in `ratchet-exceptions.json` and may only shrink.

describe("public entries", () => {
  test("examples, docs, README and the plugins files import public entries only", () => {
    const offenders = scanTracked(["examples", "docs", "README.md", "config"])
      .filter((ref) => !isHistorical(ref.file) && !isPublic(ref.target))
      .map((ref) => `${ref.file}: ${ref.specifier}`);
    expect(offenders).toEqual([]);
  }, SCAN_TIMEOUT_MS);

  test("deep imports between library packages only shrink, per pair of packages", () => {
    const found: Record<string, number> = {};
    for (const ref of scanTracked(["packages"])) {
      const from = /^packages\/([^/]+)\//.exec(ref.file)?.[1];
      if (from !== undefined && from !== ref.target.pkg && !isPublic(ref.target)) {
        const pair = `${from}->${ref.target.pkg}`;
        found[pair] = (found[pair] ?? 0) + 1;
      }
    }
    expect(ratchetProblems("deepImport", found)).toEqual([]);
  }, SCAN_TIMEOUT_MS);

  test("apps import public entries only, from day one: there is no ratchet", () => {
    const offenders = scanTracked(["apps"]).filter((ref) => !isPublic(ref.target)).map((ref) => `${ref.file}: ${ref.specifier}`);
    expect(offenders).toEqual([]);
  }, SCAN_TIMEOUT_MS);

  test("a package never imports an app", () => {
    const names = appNames();
    const offenders = scanTracked(["packages"]).filter((ref) => names.includes(ref.specifier.split("/").slice(0, 2).join("/"))).map((ref) => `${ref.file}: ${ref.specifier}`);
    expect(offenders).toEqual([]);
  }, SCAN_TIMEOUT_MS);
});

describe("the codemod", () => {
  const cases: readonly (readonly [label: string, before: string, after: string])[] = [
    ["a public name moves to the entry", 'import { newId } from "@agent-harness/core/Ids";', 'import { newId } from "@agent-harness/core";'],
    ["a type-only import stays type-only", 'import type { IClock } from "@agent-harness/core/Clock";', 'import type { IClock } from "@agent-harness/core";'],
    ["a name the entry lacks stays on its path", 'import { newId, countingIds } from "@agent-harness/core/Ids";', 'import { newId } from "@agent-harness/core";\nimport { countingIds } from "@agent-harness/core/Ids";'],
    ["two imports of one entry become one", 'import { newId } from "@agent-harness/core/Ids";\nimport { SystemClock } from "@agent-harness/core/Clock";', 'import { newId, SystemClock } from "@agent-harness/core";'],
  ];
  test.each(cases)("%s", (_label, before, after) => {
    expect(rewrite("examples/Sample.ts", `${before}\n`).text).toBe(`${after}\n`);
  });
});

describe("the exports maps", () => {
  test.each(packages)("%s: a pattern is given to the repo condition only, and every entry is a file", (pkg) => {
    const exportsMap = readPackageJson(pkg).exports ?? {};
    const unrestricted = Object.entries(exportsMap)
      .filter(([key, target]) => key.includes("*") && !(typeof target === "object" && target !== null && Object.keys(target).join() === "repo"))
      .map(([key]) => key);
    expect(unrestricted).toEqual([]);
    expect(exportsMap["."]).toBeDefined();
    const missing = [...publicEntries(pkg)].filter((entry) => !existsSync(join(ROOT, "packages", pkg, exportsTarget(exportsMap, entry))));
    expect(missing).toEqual([]);
  });

  // the desktop app's build scripts (icons, target triple) are tested from tests/app through this one extra alias
  const APP_SCRIPTS_ALIAS = "@agent-harness/app-scripts/*";
  // the app's own `@/` alias, so tests/app (which compile the host and the API through the live test) resolve the app source and every package from this one table
  const APP_SRC_ALIAS = "@/*";
  test("tsconfig.base.json maps every package and app for the repo (Bun resolves the deep imports of the library through it)", () => {
    const base = JSON.parse(readFileSync(join(ROOT, "tsconfig.base.json"), "utf8")).compilerOptions;
    expect(base.customConditions).toContain("repo");
    const mapped = Object.keys(base.paths ?? {}).sort();
    expect(mapped).toEqual([...packages.map((pkg) => `${readPackageJson(pkg).name}/*`), ...appNames().map((name) => `${name}/*`), APP_SCRIPTS_ALIAS, APP_SRC_ALIAS].sort());
  });
});

describe("a consumer outside the repository (no repo condition)", () => {
  // A temp project whose node_modules links the workspace packages, as `consumer-init` lays it out: what it imports resolves
  // through the packages' `exports` maps alone.
  const project = mkdtempSync(join(tmpdir(), "consumer-resolution-"));
    for (const pkg of packages) {
    const name = readPackageJson(pkg).name;
    mkdirSync(dirname(join(project, "node_modules", name)), { recursive: true });
    symlinkSync(join(ROOT, "packages", pkg), join(project, "node_modules", name), "junction");
  }
  afterAll(() => rmSync(project, { recursive: true, force: true }));

  const run = (specifier: string, flags: readonly string[] = []) => {
    writeFileSync(join(project, "probe.ts"), `import * as entry from "${specifier}"; console.log(Object.keys(entry).length);\n`);
    return Bun.spawnSync([process.execPath, ...flags, "probe.ts"], { cwd: project, stdout: "pipe", stderr: "pipe" });
  };

  test.each(["core", "core/ModelSelection", "agent", "sessions/services", "plugin-clock/System"].map(scoped))(
    "imports the public entry %s",
    (specifier) => {
      const done = run(specifier);
      expect(done.stderr.toString()).toBe("");
      expect(Number(done.stdout.toString())).toBeGreaterThan(0);
    },
    SPAWN_TIMEOUT_MS,
  );

  test("the model-selection public entry bundles for browsers through only its pure dependency closure", async () => {
    const probe = join(project, "model-selection.ts");
    writeFileSync(probe, `import * as selection from "${scoped("core/ModelSelection")}"; console.log(selection);\n`);
    const inputs = new Set<string>();
    const bundle = await Bun.build({
      entrypoints: [probe], target: "browser",
      plugins: [{ name: "model-selection-boundary", setup(build) {
        build.onLoad({ filter: /./ }, (args) => { inputs.add(args.path); return undefined; });
      } }],
    });
    expect(bundle.success).toBe(true);
    expect([...inputs].filter((path) => path !== probe).map((path) => relative(ROOT, path).replaceAll("\\", "/")).sort()).toEqual([
      "packages/core/src/ModelSelection.ts", "packages/core/src/models/ProviderDisplay.ts",
      "packages/core/src/reasoning/Choices.ts", "packages/core/src/reasoning/Effort.ts",
    ]);
  }, SPAWN_TIMEOUT_MS);

  test.each(["core/Ids", "agent/tools/Contract", "plugin-tools/Local2"].map(scoped))("cannot import the internal path %s", (specifier) => {
    const done = run(specifier);
    expect(done.exitCode).not.toBe(0);
    expect(done.stderr.toString()).toContain("Cannot find module");
  }, SPAWN_TIMEOUT_MS);

  test("boots the kernel on plugin rows of public paths; the bundles load through the reloader", () => {
    const rows = ["plugin-clock/System", "plugin-providers/Fake", "plugin-tools/Builtin", "plugin-harnesses/Router"].map((path, index) => `{ id: "row${index}", module: "${scoped(path)}" }`);
    writeFileSync(
      join(project, "boot.ts"),
      `import { bootHarness } from "${scoped("kernel")}";
const kernel = await bootHarness({ plugins: [${rows.join(", ")}] });
console.log(kernel.snapshot().plugins.map((plugin) => plugin.status + ":" + plugin.via).join());
await kernel.dispose();
`,
    );
    const done = Bun.spawnSync([process.execPath, "boot.ts"], { cwd: project, stdout: "pipe", stderr: "pipe" });
    expect(done.stdout.toString().trim()).toBe("active:reloader,active:reloader,active:reloader,active:reloader");
  }, SPAWN_TIMEOUT_MS);

  test("an internal path resolves with the repo condition, which is how a consumer's type check reads the library", () => {
    expect(run(scoped("core/Ids"), ["--conditions", "repo"]).exitCode).toBe(0);
  }, SPAWN_TIMEOUT_MS);
});

/** The file an entry of the exports map names. */
function exportsTarget(exportsMap: Readonly<Record<string, unknown>>, entry: string): string {
  return String(exportsMap[entry === "" ? "." : `./${entry}`]);
}
