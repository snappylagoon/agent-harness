import { expect, test } from "bun:test";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { relative, resolve, sep } from "node:path";
import { externalSdkCommandIds, requireExternalSdkEvidence } from "../../scripts/ExternalSdkEvidence";
import type { ExternalSdkEvidence } from "../../scripts/ExternalSdkEvidence";

// Synthetic in-memory validator fixtures only. No receipts or acceptance files are written.
function fixture(): ExternalSdkEvidence {
  const base = resolve(import.meta.dir, "../../work/synthetic-sdk-evidence");
  const file = (path: string) => ({ path: resolve(base, path), sha256: "f".repeat(64), bytes: 12 });
  const consumers: ExternalSdkEvidence["consumers"] = {};
  const commands: ExternalSdkEvidence["commands"] = [];
  for (const kind of ["client-sdk", "plugin-sdk", "ui-sdk"] as const) {
    const sdk = resolve(base, kind, `node_modules/@${HARNESS_NAME}`, kind);
    const js = file(kind + `/node_modules/@${HARNESS_NAME}/` + kind + "/index.js");
    const types = file(kind + `/node_modules/@${HARNESS_NAME}/` + kind + "/index.d.ts");
    const fixture = resolve(base, kind), release = resolve(base, "release", kind);
    const processRows = externalSdkCommandIds[kind].map(id => ({ kind, id, inputs: [], exitCode: 0, timedOut: false, log: file(kind + "/" + id.replaceAll(":", "-") + ".json") }));
    commands.push(...processRows);
    const files = { "index.js": js, "index.d.ts": types, "package.json": file(kind + `/node_modules/@${HARNESS_NAME}/` + kind + "/package.json") };
    consumers[kind] = { fixture, sdk, release, blockedResolution: [], fallbackBarrier: file("fallback-inventory.json"),
      exports: { ".": { types: "./index.d.ts", default: "./index.js" } }, files,
      releaseFiles: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, { ...value, path: resolve(release, name) }])),
      manifestFiles: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, { sha256: value.sha256, size: value.bytes }])),
      publicResolutions: { [`@${HARNESS_NAME}/` + kind]: js },
      typecheckInputs: { [relative(fixture, types.path).split(sep).join("/")]: types },
      typechecks: processRows.filter(row => row.id.startsWith("types:") || row.id.endsWith(":types")).map(row => ({ id: row.id, command: row.log, files: { [types.path]: types } })),
      bundleInputs: kind === "plugin-sdk" ? {} : { [relative(fixture, js.path).split(sep).join("/")]: js },
      bundles: kind === "plugin-sdk" ? [] : [file(kind + "/out.js")],
      bundleRuns: kind === "plugin-sdk" ? [] : [{ command: processRows.find(row => row.id === "bundle")!.log, metadata: file(kind + "/inputs.json"), inputs: { [js.path]: js }, output: file(kind + "/out.js") }],
    };
  }
  return { schemaVersion: 1, producer: "external-sdks@1", status: "passed", bunVersion: "1.4.5",
    source: { before: "a".repeat(40), after: "a".repeat(40), cleanBefore: true, cleanAfter: true },
    compatibility: file("compatibility.json"), verificationReport: file("verification.json"), verifier: [file("verifier.ts")],
    consumers, commands, checksLog: file("checks.log"),
  };
}

test("synthetic complete contract binds all three consumer families", () => {
  expect(() => requireExternalSdkEvidence(fixture())).not.toThrow();
});

test.each([
  { name: "duplicate blocked inventory", change: (row: ExternalSdkEvidence) => { row.consumers["plugin-sdk"]!.blockedResolution = ["fs", "fs"]; } },
  { name: "unsorted blocked inventory", change: (row: ExternalSdkEvidence) => { row.consumers["plugin-sdk"]!.blockedResolution = ["z", "a"]; } },
  { name: "dirty before", change: (row: ExternalSdkEvidence) => { row.source.cleanBefore = false; } },
  { name: "dirty after", change: (row: ExternalSdkEvidence) => { row.source.cleanAfter = false; } },
  { name: "revision drift", change: (row: ExternalSdkEvidence) => { row.source.after = "b".repeat(40); } },
  { name: "missing UI consumer", change: (row: ExternalSdkEvidence) => { delete row.consumers["ui-sdk"]; } },
  { name: "missing compiler inputs", change: (row: ExternalSdkEvidence) => { row.consumers["plugin-sdk"]!.typecheckInputs = {}; } },
  { name: "missing browser inputs", change: (row: ExternalSdkEvidence) => { row.consumers["client-sdk"]!.bundleInputs = {}; } },
  { name: "unresolved export", change: (row: ExternalSdkEvidence) => { row.consumers["ui-sdk"]!.exports = { ".": {}, "./Missing": {} }; } },
  { name: "consumed bytes differ", change: (row: ExternalSdkEvidence) => {
    const consumer = row.consumers["client-sdk"]!;
    const key = Object.keys(consumer.typecheckInputs)[0]!;
    consumer.typecheckInputs[key] = { ...consumer.typecheckInputs[key]!, sha256: "b".repeat(64) };
  } },
  { name: "missing original command", change: (row: ExternalSdkEvidence) => { row.commands.pop(); } },
  { name: "duplicate command", change: (row: ExternalSdkEvidence) => { row.commands.push(row.commands[0]!); } },
  { name: "missing semantic run", change: (row: ExternalSdkEvidence) => { row.consumers["plugin-sdk"]!.typechecks.pop(); } },
  { name: "missing bundle metadata run", change: (row: ExternalSdkEvidence) => { row.consumers["client-sdk"]!.bundleRuns = []; } },
  { name: "manifest digest drift", change: (row: ExternalSdkEvidence) => { row.consumers["plugin-sdk"]!.manifestFiles["index.js"]!.sha256 = "c".repeat(64); } },
  { name: "original release size drift", change: (row: ExternalSdkEvidence) => { row.consumers["plugin-sdk"]!.releaseFiles["index.js"]!.bytes++; } },
  { name: "failed process", change: (row: ExternalSdkEvidence) => { row.commands[0]!.exitCode = 1; } },
  { name: "timed-out process", change: (row: ExternalSdkEvidence) => { row.commands[0]!.timedOut = true; } },
])("synthetic contract rejects $name", ({ change }) => {
  const row = fixture();
  change(row);
  expect(() => requireExternalSdkEvidence(row)).toThrow();
});
