import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hashBytes, hashFile, parseArgs, releaseAssets, releaseLayout, runRelease } from "../../scripts/PluginRelease";

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) {
    rmSync(dir, { recursive: true, force: true });
  }
});

type Shape = { readonly manifest: boolean; readonly styles: "none" | "root" | "src" };

/** A temp plugin folder: package.json, src/index.ts and the optional files. */
function makeFolder(shape: Shape): string {
  const dir = mkdtempSync(join(tmpdir(), "plugin-release-"));
  temps.push(dir);
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "@agent-harness/plugin-demo", version: "1.2.3", description: "Demo plugin", exports: { ".": "./src/index.ts" } }));
  writeFileSync(join(dir, "src", "index.ts"), 'export default { name: "demo" };\n');
  if (shape.manifest) {
    writeFileSync(join(dir, "plugin.json"), JSON.stringify({ id: "demo", title: "Demo", description: "Own manifest", version: "1.2.3" }));
  }
  if (shape.styles === "root") {
    writeFileSync(join(dir, "styles.css"), "a{}\n");
  } else if (shape.styles === "src") {
    writeFileSync(join(dir, "src", "styles.css"), "b{}\n");
  }
  return dir;
}

describe("release layout", () => {
  it.each([
    [{ manifest: false, styles: "none" }, ["plugin.json", "index.js"]],
    [{ manifest: true, styles: "none" }, ["plugin.json", "index.js"]],
    [{ manifest: false, styles: "root" }, ["plugin.json", "index.js", "styles.css"]],
    [{ manifest: true, styles: "src" }, ["plugin.json", "index.js", "styles.css"]],
  ] as [Shape, string[]][])("%j gives %j", (shape, expected) => {
    expect(releaseAssets(makeFolder(shape))).toEqual(expected);
  });

  it("derives the manifest from package.json when plugin.json is missing", () => {
    const plan = releaseLayout(makeFolder({ manifest: false, styles: "none" }));
    expect(plan.id).toBe("demo");
    expect(plan.manifest.description).toBe("Demo plugin");
    expect(plan.manifest.entry).toBe("index.js");
    expect(plan.entrySource).toBe("./src/index.ts");
    expect(plan.assets[0]!.source).toBeUndefined();
  });

  it("uses the own plugin.json as the manifest source", () => {
    const plan = releaseLayout(makeFolder({ manifest: true, styles: "none" }));
    expect(plan.manifest.description).toBe("Own manifest");
    expect(plan.assets[0]!.source).toBeDefined();
  });
});

describe("arguments", () => {
  it.each([
    [["pkg"], { folder: "pkg", out: "dist/plugins", dryRun: false, timeoutSeconds: 120 }],
    [["pkg", "--dry-run", "--out", "o", "--timeout", "5"], { folder: "pkg", out: "o", dryRun: true, timeoutSeconds: 5 }],
  ])("%j", (argv, expected) => {
    expect(parseArgs(argv)).toEqual(expected);
  });

  it.each([[[]], [["a", "b"]], [["a", "--nope"]], [["a", "--timeout", "0"]], [["a", "--out"]]])("%j is refused", (argv) => {
    expect(() => parseArgs(argv)).toThrow();
  });
});

describe("running", () => {
  it("--dry-run writes nothing and prints source hashes", async () => {
    const dir = makeFolder({ manifest: true, styles: "root" });
    const out = join(dir, "out");
    const lines: string[] = [];
    await runRelease({ folder: dir, out, dryRun: true, timeoutSeconds: 10 }, (line) => lines.push(line));
    expect(existsSync(out)).toBe(false);
    expect(lines).toContain(`${hashFile(join(dir, "src", "index.ts"))}  index.js`);
    expect(lines.some((line) => /^\[\d+\.\ds\] /.test(line))).toBe(true);
  });

  it("builds the release folder with the layout files and their hashes", async () => {
    const dir = makeFolder({ manifest: false, styles: "root" });
    const out = join(dir, "out");
    const lines: string[] = [];
    await runRelease({ folder: dir, out, dryRun: false, timeoutSeconds: 30 }, (line) => lines.push(line));
    const release = join(out, "demo");
    expect(readdirSync(release).sort()).toEqual(["index.js", "plugin.json", "styles.css"]);
    expect(JSON.parse(readFileSync(join(release, "plugin.json"), "utf8")).entry).toBe("index.js");
    expect(lines).toContain(`${hashBytes(readFileSync(join(release, "styles.css")))}  styles.css`);
  });
});
