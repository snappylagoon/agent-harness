import { expect } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { openStorage } from "@agent-harness/storage/Storage";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { workspacePackages } from "../../scripts/EnsureWorkspace";
import { provision } from "./storage/postgres";
import { steps } from "./Steps";
import { World } from "./World";
import { WORK_PREFIX } from "./WorkDirs";
import { newBarrier, releaseWhenReady } from "../db/Barrier";


const ROOT = join(import.meta.dir, "..", "..");
const LIBRARY = ["core", "agent", "harnesses", "sessions", "storage"];

function files(dir: string): string[] {
  return readdirSync(dir)
    .filter((entry) => !entry.startsWith(WORK_PREFIX))
    .flatMap((entry) => {
      const path = join(dir, entry);
      return statSync(path).isDirectory() ? files(path) : [path];
    });
}

steps.step("the project's name is spelled in one place", () => {
  const offenders = [...LIBRARY.flatMap((name) => files(join(ROOT, "packages", name, "src"))), ...files(join(ROOT, "tests"))]
    .filter((path) => /\.(ts|feature)$/.test(path))
    .filter((path) => !path.endsWith(join("core", "src", "Identity.ts")))
    .filter((path) => readFileSync(path, "utf8").replaceAll(`@${HARNESS_NAME}/`, "").replaceAll(new RegExp(`${HARNESS_NAME}-(app|api)\\b`, "g"), "").includes(HARNESS_NAME))
    .map((path) => relative(ROOT, path));
  expect(offenders).toEqual([]);
});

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
    expect(objects.filter((object) => object.type === "table").length).toBeGreaterThan(20);
    for (const object of objects) {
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
  expect(offenders).toEqual([]);
});


steps.step("bun test is scoped to our own tests folder", () => {
  const config = readFileSync(join(ROOT, "bunfig.toml"), "utf8");
  expect(config).toMatch(/^\[test\]\s*$/m);
  expect(config).toMatch(/^root\s*=\s*"tests"\s*$/m);
});


const PACKAGE_SCOPE = `@${HARNESS_NAME}/`;

function packageNames(): { readonly dir: string; readonly name: string }[] {
  return workspacePackages(ROOT).map((one) => ({ dir: one.dir, name: one.name }));
}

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
    const logical = name.startsWith(PACKAGE_SCOPE) ? name.slice(PACKAGE_SCOPE.length) : name;
    const plugin = logical.startsWith("plugin-");
    const escaped = name.replace(/[.*+?^${}()|[\]\\/@-]/g, "\\$&");
    const pattern = new RegExp(`(?:from\\s+|import\\s+|import\\(\\s*)["']${escaped}(/[^"']*)?["']`, "g");
    const sourceDir = join(dir, "src");
    if (!statSync(sourceDir, { throwIfNoEntry: false })?.isDirectory()) {
      continue;
    }
    for (const path of files(sourceDir).filter((file) => file.endsWith(".ts"))) {
      for (const match of readFileSync(path, "utf8").matchAll(pattern)) {
        const where = `${relative(ROOT, path)} -> ${name}${match[1] ?? ""}`;
        const target = match[1] === undefined ? undefined : join(dir, "src", `${match[1].slice(1)}.ts`);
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
