import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ManagedPreparationCache } from "@agent-harness/app-scripts/ManagedPreparationCache";

let root: string | undefined;
afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const workspace = root = mkdtempSync(join(tmpdir(), "managed-prep-cache-"));
  const source = join(workspace, "input");
  const cached = join(workspace, "cache");
  const output = join(workspace, "output");
  const cache = new ManagedPreparationCache(workspace, cached);
  mkdirSync(output);
  writeFileSync(source, "original");
  const stage = (key = "toolchain") => cache.stage("engine", key, output, async files => {
    writeFileSync(join(files, "engine.js"), readFileSync(source));
    return [source];
  });
  return { cached, output, source, stage };
}

test("a stage hits only while its tracked inputs and key match", async () => {
  const { output, source, stage } = fixture();
  expect(await stage()).toBe("built");
  expect(await stage()).toBe("hit");
  writeFileSync(source, "edited");
  expect(await stage()).toBe("built");
  expect(readFileSync(join(output, "engine.js"), "utf8")).toBe("edited");
  expect(await stage("updated toolchain")).toBe("built");
});

test("a damaged entry is rebuilt and can be reused again", async () => {
  const { cached, output, stage } = fixture();
  expect(await stage()).toBe("built");
  const slot = join(cached, "engine");
  const [entry] = readdirSync(slot);
  writeFileSync(join(slot, entry!, "files", "engine.js"), "damaged");
  expect(await stage()).toBe("built");
  expect(readFileSync(join(output, "engine.js"), "utf8")).toBe("original");
  expect(await stage()).toBe("hit");
});
