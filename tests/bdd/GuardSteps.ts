import { expect } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { openStorage } from "@agent-harness/storage/Storage";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { provision } from "./storage/postgres";
import { steps } from "./Steps";
import { World } from "./World";
import { WORK_PREFIX } from "./WorkDirs";
import { newBarrier, releaseWhenReady } from "../db/Barrier";

// Invariants of the project that were unit tests, kept as scenarios: the name is spelled in one place, and what two real
// processes do to one SQLite file (docs/SQLITE.md).

const ROOT = join(import.meta.dir, "..", "..");
// the library packages that were src/ (the kernel and the storage drivers name harness ids in comments and were never scanned)
const LIBRARY = ["core", "agent", "harnesses", "sessions", "storage"];

function files(dir: string): string[] {
  return readdirSync(dir)
    .filter((entry) => !entry.startsWith(WORK_PREFIX)) // scratch sandboxes of running or interrupted scenarios
    .flatMap((entry) => {
      const path = join(dir, entry);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
}

steps.step("the project's name is spelled in one place", () => {
  const offenders = [...LIBRARY.flatMap((name) => files(join(ROOT, "packages", name, "src"))), ...files(join(ROOT, "tests"))]
    .filter((path) => /\.(ts|feature)$/.test(path))
    .filter((path) => !path.endsWith(join("core", "src", "Identity.ts")))
    // the workspace package scope (`@agent-harness/kernel`) is package metadata, renamed with package.json
    .filter((path) => readFileSync(path, "utf8").replaceAll(`@${HARNESS_NAME}/`, "").includes(HARNESS_NAME))
    .map((path) => relative(ROOT, path));
  // renaming is one constant (packages/core/src/Identity.ts), plus package.json and the README
  expect(offenders).toEqual([]);
});

// The unit path (no kernel: a unit of work over a file or memory, a manual clock) builds its env with the factory; everything that boots
// a kernel asks the host (`packages/host`), whose env follows the registries and seams. The two-process live demos (LiveSession, LiveEscalation) open a store of their
// own with no kernel and are unit-path too.
const UNIT_PATH: readonly string[] = [
  "packages/sessions/src/",
  "tests/sessions/",
  "tests/secrets/Scrub.test.ts",
  "tests/bdd/LiveDecisionSteps.ts",
  "tests/bdd/LiveEscalationSteps.ts",
  "tests/bdd/SessionReadSteps.ts",
  "tests/bdd/SessionStore.ts",
  "tests/bdd/StorageSearchSteps.ts",
  "tests/bdd/GuardSteps.ts",
  "tests/bdd/plugins/SearchQuery/SearchQuerySteps.ts",
  "examples/LiveEscalation.ts",
  "examples/LiveSession.ts",
];

steps.step("the session environment is built by hand only in the unit-path files", () => {
  const roots = [...readdirSync(join(ROOT, "packages")).map((name) => join(ROOT, "packages", name, "src")), join(ROOT, "tests"), join(ROOT, "examples")];
  const offenders = roots
    .filter((dir) => statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true)
    .flatMap((dir) => files(dir))
    .filter((path) => path.endsWith(".ts") && readFileSync(path, "utf8").includes("createSessionEnv"))
    .map((path) => relative(ROOT, path).replaceAll("\\", "/"))
    .filter((path) => !UNIT_PATH.some((allowed) => path.startsWith(allowed)));
  expect(offenders).toEqual([]);
});

// ── two real OS processes on one SQLite-family file ────────────────────────────────────────────────────────────────────

type Report = { readonly who: string; readonly committed: readonly string[]; readonly errors: Readonly<Record<string, number>> };
type Race = { readonly reports: Report[]; readonly stored: number; readonly rounds: number };

const races = new WeakMap<World, Race>();
const WORKER = join(import.meta.dir, "..", "db", "MultiProcessWorker.ts");

steps.step(
  "two processes each make {int} read-wait-write transactions on one {string} store through the {string} ORM in {string} mode",
  async (world: World, rounds: number, database: string, orm: string, mode: string) => {
    expect(["deferred", "immediate", "default"]).toContain(mode);
    const dir = mkdtempSync(join(tmpdir(), "multi-"));
    world.cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
    expect(orm).toBe("mikro");
    // a server store is a schema of its own on a database of its own; a file store is a file
    const server = database === "postgres" ? await provision() : null;
    if (server !== null) {
      world.asyncCleanups.push(async () => await server.stop?.());
    }
    const schema = server === null ? "" : "shared";
    const url = server?.url ?? `${database === "libsql" ? "libsql" : "sqlite"}:${join(dir, "shared.db").replaceAll("\\", "/")}`;
    const scope = schema === "" ? {} : { schema };
    const setup = await openStorage(url, scope);
    await setup.createSchema();
    await setup.close();
    // both workers open the store first and start their rounds together (tests/db/Barrier.ts): the race must overlap
    const barrier = newBarrier(dir);
    const children = ["a", "b"].map((who) =>
      Bun.spawn(["bun", WORKER, url, mode, String(rounds), who, schema], { stdout: "pipe", stderr: "pipe", env: { ...process.env, BARRIER_DIR: barrier, ...(mode === "deferred" ? { BARRIER_ROUNDS: "2" } : {}) } }),
    );
    const finished = children.map(async (child): Promise<Report> => {
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect(code, err).toBe(0);
      return JSON.parse(out.trim().split("\n").at(-1)!) as Report;
    });
    await releaseWhenReady(barrier, 2, children);
    const reports = await Promise.all(finished);
    const check = await openStorage(url, scope);
    const uow = await check.unitOfWork();
    let stored = 0;
    for (const code of ["a", "b"].flatMap((who) => Array.from({ length: rounds }, (_, round) => `${who}-${round}`))) {
      stored += (await uow.sessionTypes.get(code)) === null ? 0 : 1;
    }
    await uow.commit();
    await check.close();
    races.set(world, { reports, stored, rounds });
  },
);

function raceOf(world: World): Race {
  const race = races.get(world);
  if (race === undefined) {
    throw new Error("no race ran: add 'When two processes each make ... transactions on one ... store ... in ... mode'");
  }
  return race;
}

steps.step("some transactions failed with a {string} error", (world: World, code: string) => {
  const race = raceOf(world);
  const failed = race.reports.reduce((sum, report) => sum + Object.values(report.errors).reduce((a, b) => a + b, 0), 0);
  expect(failed).toBeGreaterThan(0);
  expect(race.reports.flatMap((report) => Object.keys(report.errors)).some((key) => key.startsWith(code))).toBe(true);
});

steps.step("no transaction failed and none was lost", (world: World) => {
  const race = raceOf(world);
  expect(race.reports.map((report) => report.errors)).toEqual([{}, {}]);
  expect(race.reports.map((report) => report.committed.length)).toEqual([race.rounds, race.rounds]);
  expect(race.stored).toBe(2 * race.rounds);
});

// ── the schema's names: snake_case in the database, camelCase in code ────────────────────────────────────────────────────

// lower case words joined by single underscores: `session_turn_edges`, `turn_id`, `ix_session_memory_tombstones_boundary`
const SNAKE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

steps.step("every table, column and index of the schema is spelled in snake_case", async (world: World) => {
  const dir = mkdtempSync(join(tmpdir(), "names-"));
  world.cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const file = join(dir, "names.db");
  const setup = await openStorage(`sqlite:${file.replaceAll("\\", "/")}`);
  await setup.createSchema();
  await setup.close();
  const { Database } = await import("bun:sqlite");
  const database = new Database(file, { readonly: true });
  const offenders: string[] = [];
  try {
    const objects = database
      .query("SELECT type, name, tbl_name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
      .all() as { type: string; name: string; tbl_name: string }[];
    // a guard that saw no table guards nothing
    expect(objects.filter((object) => object.type === "table").length).toBeGreaterThan(20);
    for (const object of objects) {
      // an index the engine names itself for a constraint has no name of ours
      if (object.type === "index" && object.name.startsWith("sqlite_autoindex")) {
        continue;
      }
      if (!SNAKE.test(object.name)) {
        offenders.push(`${object.type} ${object.name}`);
      }
      if (object.type === "table") {
        const columns = database.query(`PRAGMA table_info("${object.name}")`).all() as { name: string }[];
        for (const column of columns) {
          if (!SNAKE.test(column.name)) {
            offenders.push(`column ${object.name}.${column.name}`);
          }
        }
      }
    }
  } finally {
    database.close();
  }
  // a name that is not snake_case is renamed in its entity (packages/storage/src/orm/mikro/Entities*.ts), never excused here
  expect(offenders).toEqual([]);
});

// ── bun test must only run our own tests ─────────────────────────────────────────────────────────────────────────────────

steps.step("bun test is scoped to our own tests folder", () => {
  // `bun test` finds *.test.ts anywhere under the working directory, including third-party clones in references/ and
  // experiments in spikes/, whose tests must never run here (a clone's test suite once ran by accident)
  const config = readFileSync(join(ROOT, "bunfig.toml"), "utf8");
  expect(config).toMatch(/^\[test\]\s*$/m);
  expect(config).toMatch(/^root\s*=\s*"tests"\s*$/m);
});

// ── a package never imports itself by name, except a plugin's helper ─────────────────────────────────────────────────────

// docs/PACKAGES.md, layer rule 1. A plugin entry is bundled privately by the reloader, so a class several entries share lives in a
// helper module that the entries import by their own package name (one external, shared instance: `instanceof` holds).
const PACKAGES = join(ROOT, "packages");

function packageNames(): { readonly dir: string; readonly name: string }[] {
  return readdirSync(PACKAGES)
    .filter((dir) => statSync(join(PACKAGES, dir)).isDirectory())
    .map((dir) => ({ dir, name: (JSON.parse(readFileSync(join(PACKAGES, dir, "package.json"), "utf8")) as { name: string }).name }));
}

/** The files that are entries: a row of the plugins file names them, or the kernel would take them as a plugin (`apply` or a default export). */
function isEntry(path: string, rows: ReadonlySet<string>): boolean {
  const source = readFileSync(path, "utf8");
  return (
    rows.has(path.replaceAll("\\", "/")) ||
    /^export\s+default\b/m.test(source) ||
    /^export\s+(async\s+)?(function|const)\s+apply\b/m.test(source) ||
    /\bas\s+default\b[^}]*\}\s*;?\s*$/m.test(source)
  );
}

steps.step("no package imports itself by its own name, but a plugin package may import its own helpers", () => {
  const rows = new Set(
    [...readFileSync(join(ROOT, "config", "plugins.yaml"), "utf8").matchAll(/^\s*(?:-\s*)?module:\s*(\S+)/gm)].map((match) => join(ROOT, match[1]!).replaceAll("\\", "/")),
  );
  const offenders: string[] = [];
  for (const { dir, name } of packageNames()) {
    const plugin = dir.startsWith("plugin-");
    const escaped = name.replace(/[.*+?^${}()|[\]\\/@-]/g, "\\$&");
    const pattern = new RegExp(`(?:from\\s+|import\\s+|import\\(\\s*)["']${escaped}(/[^"']*)?["']`, "g");
    for (const path of files(join(PACKAGES, dir, "src")).filter((file) => file.endsWith(".ts"))) {
      for (const match of readFileSync(path, "utf8").matchAll(pattern)) {
        const where = `${relative(ROOT, path)} -> ${name}${match[1] ?? ""}`;
        const target = match[1] === undefined ? undefined : join(PACKAGES, dir, "src", `${match[1].slice(1)}.ts`);
        if (!plugin) {
          offenders.push(`${where} (only a plugin package may import itself, and only a helper)`);
        } else if (target === undefined || match[1] === "/index") {
          offenders.push(`${where} (the package root is a barrel of entries)`);
        } else if (isEntry(target, rows)) {
          offenders.push(`${where} (an entry: a row of the plugins file or a plugin the kernel would mount)`);
        }
      }
    }
  }
  expect(offenders).toEqual([]);
});
