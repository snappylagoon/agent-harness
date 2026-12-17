import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

// Section 5, item 8 of docs/specs/EVENT_BUS_PLAN.md: the event bus work adds no third-party dependency. `dependencies-recorded.json` is the list of
// third-party dependencies per package.json as of the commit before that work, plus `pg` in packages/storage-mikro-postgres (the dedicated LISTEN client of I3, the one driver the event wake-up needs outside the pool); a workspace link (`@agent-harness/*`, `workspace:`, `file:`) may be added freely.

const root = join(import.meta.dir, "..", "..");
const recorded: Record<string, Record<string, string>> = JSON.parse(readFileSync(join(import.meta.dir, "dependencies-recorded.json"), "utf8"));
const NEW_PACKAGES = ["packages/event-bus", "packages/notifications", "packages/webhooks"];
const known = new Set(Object.values(recorded).flatMap((deps) => Object.keys(deps)));

function packageDirs(): string[] {
  const dirs = ["."];
  for (const group of ["apps", "packages"]) {
    for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(root, group, entry.name, "package.json"))) dirs.push(`${group}/${entry.name}`);
    }
  }
  return dirs;
}

const isThirdParty = (name: string, range: string) => !name.startsWith("@agent-harness/") && !/^(workspace|file|link):/.test(range);

/** The `package: dependency` lines of every third-party dependency that the recorded list does not allow. */
function violations(): string[] {
  const found: string[] = [];
  for (const dir of packageDirs()) {
    const json = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const [name, range] of Object.entries<string>(json[field] ?? {})) {
        if (!isThirdParty(name, range)) continue;
        // a new package declares no runtime dependency; its tooling (types, compiler) must be one the repository already uses
        const allowed = NEW_PACKAGES.includes(dir) ? field === "devDependencies" && known.has(name) : recorded[dir]?.[name] !== undefined;
        if (!allowed) found.push(`${dir}: ${name}@${range} (${field})`);
      }
    }
  }
  return found;
}

describe("no new dependency", () => {
  test("every third-party dependency of every package.json is in the list recorded before the event bus work", () => {
    expect(violations()).toEqual([]);
  });

  test.each(NEW_PACKAGES)("%s has no runtime dependency outside the workspace", (dir) => {
    const json = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
    const runtime = Object.entries<string>(json.dependencies ?? {}).filter(([name, range]) => isThirdParty(name, range));
    expect(runtime.map(([name]) => `${dir}: ${name}`)).toEqual([]);
  });
});
