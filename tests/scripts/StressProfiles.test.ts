import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { profileDefaultModel, profilePluginsSource } from "@agent-harness/app-scripts/ModelSource";
import { desktopRows } from "@agent-harness/api/DesktopProfile";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const ROOT = join(import.meta.dir, "..", "..");
const env = (profile: string): Record<string, string> => ({ AGENT_HARNESS_MODEL_PROFILE: profile });
type Row = { id: string; module: string; options: { limits?: { modelStreams: number; runningSubagents: number } } };
const rowsOf = (profile: string): Row[] => (Bun.YAML.parse(readFileSync(join(ROOT, "config", "profiles", profile, "plugins.yaml"), "utf8")) as { plugins: Row[] }).plugins;

const PROFILES = [
  ["stress-mock", undefined],
  ["stress-mock-wide", { modelStreams: 64, runningSubagents: 64 }],
] as const;

test.each(PROFILES)("%s: the default model is an offering", (profile) => {
  expect(profileDefaultModel(ROOT, env(profile))).toBe("stress:mock");
});

test.each(PROFILES)("%s: the plugins file is found", (profile) => {
  expect(profilePluginsSource(ROOT, env(profile))).toBe(join(ROOT, "config", "profiles", profile, "plugins.yaml"));
});

test.each(PROFILES)("%s: the rows are the stress provider and the door", (profile) => {
  expect(rowsOf(profile).map((row) => row.id)).toEqual(["stress", "stress-door"]);
});

test.each(PROFILES)("%s: the stream and subagent limits", (profile, limits) => {
  expect(rowsOf(profile)[0]?.options.limits).toEqual(limits);
});

test.each(PROFILES)("%s: the desktop accepts the rows after the shipped ones", (profile) => {
  const dir = mkdtempSync(join(tmpdir(), "stress-profile-"));
  try {
    writeFileSync(join(dir, "profile_plugins.yaml"), JSON.stringify({ plugins: rowsOf(profile) }));
    const rows = desktopRows(resolve(dir, "data"), dir);
    expect(rows.slice(-2).map((row) => row.id)).toEqual(["stress", "stress-door"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
