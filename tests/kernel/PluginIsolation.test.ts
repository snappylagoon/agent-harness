import { describe, expect, test } from "bun:test";

import { parsePluginsConfig } from "@agent-harness/kernel";

const row = (extra: Record<string, unknown>) => ({ plugins: [{ id: "p", module: "./p.ts", ...extra }] });

describe("plugins file: isolation", () => {
  test.each<[string, Record<string, unknown>]>([
    ["absent", {}],
    ["process", { isolation: "process" }],
  ])("%s is accepted", (_name, extra) => {
    const parsed = parsePluginsConfig(row(extra));
    expect(parsed.plugins[0]?.isolation).toBe(extra.isolation as "process" | undefined);
  });

  test("a row without the field parses unchanged", () => {
    expect(parsePluginsConfig(row({})).plugins[0]).toEqual({ id: "p", module: "./p.ts", options: {}, enabled: true });
  });

  test("worker is rejected until built, naming the path", () => {
    expect(() => parsePluginsConfig(row({ isolation: "worker" }))).toThrow(/plugins\.0\.isolation: isolation: worker is not built/);
  });

  test("an unknown value is rejected", () => {
    expect(() => parsePluginsConfig(row({ isolation: "vm" }))).toThrow(/plugins\.0\.isolation/);
  });
});
