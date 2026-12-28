import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EXPERIMENTAL_PLUGINS } from "@agent-harness/host/Doctor";
import { marketplaceRows } from "@agent-harness/host/methods/Community";
import { CommunityGate, CommunityGateStore } from "@agent-harness/host/methods/CommunityGate";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("experimental harness path checks", () => {
  test.each([
    ["Pi", "the pi CLI harness"],
    ["Codex", "the codex CLI harness (it runs through the model gateway, also experimental)"],
    ["Antigravity", "the antigravity ACP harness"],
    ["Grok", "the grok ACP harness"],
  ] as const)("%s matches package, legacy and relocated source paths only", (file, what) => {
    const { entry } = EXPERIMENTAL_PLUGINS.find((item) => item.what === what)!;
    for (const module of [
      `@agent-harness/plugin-harnesses/${file}`,
      `./packages/plugin-harnesses/src/${file}`,
      `./packages/plugin-harnesses/src/${file}.ts`,
      `./plugins/harnesses/src/${file}`,
      `./plugins/harnesses/src/${file}.ts`,
      `C:\\repo\\plugins\\harnesses\\src\\${file}.ts`,
    ]) {
      expect({ module, matched: entry.test(module) }).toEqual({ module, matched: true });
    }
    for (const module of [
      `@agent-harness/plugin-harnesses-extra/${file}`,
      `./plugins/other-harnesses/src/${file}.ts`,
      `./plugins/harnesses/src/${file}Extra.ts`,
      `./plugins/harnesses/src/Not${file}.ts`,
      `./packages/plugin-harnesses/src/${file}.tsx`,
    ]) {
      expect({ module, matched: entry.test(module) }).toEqual({ module, matched: false });
    }
  });
});

describe("marketplaceRows state directory selection", () => {
  const rowsFor = (module: string) => {
    const stateDir = mkdtempSync(join(tmpdir(), "host-marketplace-row-"));
    dirs.push(stateDir);
    const entry = join(stateDir, "cache", "engine", "clock", "index.js");
    mkdirSync(join(stateDir, "cache", "engine", "clock"), { recursive: true });
    writeFileSync(entry, "export default { name: \"clock\", apply() {} };\n");
    writeFileSync(
      join(stateDir, "installed.json"),
      JSON.stringify({
        version: 1,
        plugins: {
          "clock@community": {
            version: "1.0.0",
            key: "1.0.0",
            commit: null,
            enabled: true,
            source: "github:acme/clock",
            installedAt: "2026-01-01T00:00:00.000Z",
            type: "engine",
            entry,
            assetSha256: "abc",
            approvedCapabilities: [],
          },
        },
      }),
    );
    const gate = new CommunityGateStore(undefined);
    gate.set(CommunityGate.Allowed);
    return marketplaceRows([{ id: "marketplace", module, options: { stateDir } }], gate, false);
  };

  test.each([
    ["package specifier", "@agent-harness/plugin-marketplace/Marketplace"],
    ["legacy source path", "./packages/plugin-marketplace/src/Marketplace"],
    ["legacy TypeScript path", "./packages/plugin-marketplace/src/Marketplace.ts"],
    ["relocated source path", "./plugins/marketplace/src/Marketplace.ts"],
    ["relocated extensionless path", "./plugins/marketplace/src/Marketplace"],
    ["absolute relocated source path", "/repo/plugins/marketplace/src/Marketplace.ts"],
  ] as const)("reads stateDir from the %s", (_label, module) => {
    expect(rowsFor(module).map((row) => row.id)).toEqual(["clock"]);
  });

  test.each([
    ["a bundles row", "@agent-harness/plugin-marketplace/Bundles"],
    ["an unrelated marketplace folder", "./plugins/marketplace-extra/src/Marketplace.ts"],
    ["an unrelated plugin folder", "./plugins/marketplace/src/Other.ts"],
    ["another file with a similar prefix", "./plugins/marketplace/src/MarketplaceExtra.ts"],
  ] as const)("ignores %s", (_label, module) => {
    expect(rowsFor(module)).toEqual([]);
  });
});
