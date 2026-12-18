import { expect, test } from "bun:test";

import { parsePluginCollection } from "@agent-harness/core";
import {
  BlockingReason, CODE_REVIEW_PLUGIN, CommitStatusState, DEFAULT_REVIEW_DEPTH, FindingVerdict, GateEvent, GateState, ReviewCollection, ReviewDepth,
  findingsManifest, itemsManifest, reviewsManifest,
} from "@agent-harness/plugin-code-review";
import { gatesManifest } from "../../packages/plugin-code-review/src/Manifest";

// The manifests of the four collections and the enums that name their values.

const MANIFESTS = [
  { name: "reviews", manifest: reviewsManifest(), version: 2 },
  { name: "items", manifest: itemsManifest(), version: 2 },
  { name: "findings", manifest: findingsManifest(), version: 2 },
  { name: "gates", manifest: gatesManifest(), version: 1 },
] as const;

test.each(MANIFESTS)("$name has schema_version $version", ({ manifest, version }) => {
  expect(manifest.schema_version).toBe(version);
});

test.each(MANIFESTS)("$name parses and is a table on both scopes", ({ manifest }) => {
  expect(parsePluginCollection(manifest, CODE_REVIEW_PLUGIN)).toMatchObject({ ok: true });
  expect(manifest.tier).toBe("table");
  expect([...manifest.scopes]).toEqual(["session", "project"]);
});

test.each(MANIFESTS)("$name declares no migration (new fields are add-only)", ({ manifest }) => {
  expect("migrations" in manifest).toBe(false);
});

const NEW_FIELDS: [string, Record<string, unknown>, string, string][] = [
  ["reviews", reviewsManifest().fields, "depth", "text"],
  ["findings", findingsManifest().fields, "pre_existing", "bool"],
  ["findings", findingsManifest().fields, "failure_scenario", "text"],
  ["findings", findingsManifest().fields, "verdict", "text"],
  ["findings", findingsManifest().fields, "blocking", "bool"],
  ["findings", findingsManifest().fields, "blocking_reason", "text"],
  ["findings", findingsManifest().fields, "revises", "text"],
];

test.each(NEW_FIELDS)("%s gains the field %s as %s", (collection, fields, field, type) => {
  expect((fields[field] as { type: string }).type).toBe(type);
  const manifest = collection === "reviews" ? reviewsManifest() : findingsManifest();
  expect(Object.keys(manifest.schema.properties)).toContain(field);
  expect(manifest.schema.required as readonly string[]).not.toContain(field);
});

test("the finding field revises is indexed", () => {
  expect(findingsManifest().fields.revises).toEqual({ type: "text", index: true });
});

const GATE_FIELDS: [string, string, boolean][] = [
  ["review_id", "text", true], ["head_sha", "text", true], ["state", "text", true], ["reason", "text", false], ["counts", "text", false],
  ["blocking_findings", "text", false], ["status_state", "text", false], ["status_description", "text", false], ["waived_by", "text", false],
  ["waived_reason", "text", false], ["waived_at", "int", false],
];

test.each(GATE_FIELDS)("gates field %s is %s (index %p)", (field, type, index) => {
  const declared = (gatesManifest().fields as Record<string, { type: string; index?: boolean }>)[field];
  if (declared === undefined) throw new Error(`the gates manifest lacks the field ${field}`);
  expect(declared.type).toBe(type);
  expect(declared.index === true).toBe(index);
  expect(Object.keys(gatesManifest().schema.properties)).toContain(field);
});

test("a gate requires review id, head sha and state", () => {
  expect([...gatesManifest().schema.required]).toEqual(["review_id", "head_sha", "state"]);
});

const ENUMS: [string, Record<string, string>, string[]][] = [
  ["ReviewDepth", ReviewDepth, ["quick", "standard", "deep"]],
  ["FindingVerdict", FindingVerdict, ["confirmed", "plausible", "refuted"]],
  ["GateState", GateState, ["pending", "evaluating", "passed", "blocked", "waived", "error"]],
  ["GateEvent", GateEvent, ["review_final_ok", "review_final_failed", "review_final_skipped", "rules_pass", "rules_block", "rules_error", "waive", "new_head", "rerun"]],
  ["BlockingReason", BlockingReason, ["finding", "ci_failed", "risky_path_unreviewed", "oversize_incomplete", "ledger_failed"]],
  ["CommitStatusState", CommitStatusState, ["success", "failure", "error", "pending"]],
  ["ReviewCollection", ReviewCollection, ["reviews", "items", "findings", "gates"]],
];

test.each(ENUMS)("%s has the exact wire strings", (_name, enumObject, values) => {
  expect(Object.values(enumObject)).toEqual(values);
});

test("the default depth is standard", () => {
  expect(DEFAULT_REVIEW_DEPTH).toBe("standard");
});
