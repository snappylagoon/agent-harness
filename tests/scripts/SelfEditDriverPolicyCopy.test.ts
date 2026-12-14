import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { copyDriverPolicy } from "../../scripts/selfedit/DriverPolicyCopy";
import { sourceWorkerEnvelopeSchema } from "../../scripts/selfedit/SourceWorker";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "policy-copy-")); roots.push(root);
  const jobRoot = join(root, "jobs", "job"); mkdirSync(jobRoot, { recursive: true });
  const bytes = JSON.stringify({ protected_paths: [], max_usd: 0 }), path = join(root, "policy.json"); writeFileSync(path, bytes, { mode: 0o600 });
  return { root, jobRoot, registered: { path, digest: createHash("sha256").update(bytes).digest("hex") }, bytes };
}

test("same-digest policy is copied exclusively below the job root and the registered reference is unchanged", () => {
  const { jobRoot, registered, bytes } = fixture(), before = structuredClone(registered);
  const copy = copyDriverPolicy({ registered, jobRoot });
  expect(copy.digest).toBe(registered.digest); expect(copy.path.startsWith(jobRoot)).toBe(true); expect(readFileSync(copy.path, "utf8")).toBe(bytes);
  expect(registered).toEqual(before); expect(readdirSync(jobRoot)).toEqual(["policy.json"]);
});

test.each(["digest_mismatch", "existing_destination", "outside_job_root", "symlink_destination", "missing_source"])("policy copy refuses %s", fault => {
  const { root, jobRoot, registered } = fixture(); let name = "policy.json"; const input = { registered: { ...registered }, jobRoot };
  if (fault === "digest_mismatch") input.registered.digest = "b".repeat(64);
  if (fault === "existing_destination") writeFileSync(join(jobRoot, name), "other");
  if (fault === "outside_job_root") name = "../escape.json";
  if (fault === "symlink_destination") { writeFileSync(join(root, "target.json"), "x"); try { symlinkSync(join(root, "target.json"), join(jobRoot, name)); } catch { return; } }
  if (fault === "missing_source") input.registered.path = join(root, "absent.json");
  expect(() => copyDriverPolicy({ ...input, name })).toThrow("driver_policy_copy_refused");
  expect(existsSync(join(root, "escape.json"))).toBe(false);
});

test("Source envelope requires the per-job policy reference", () => {
  const shape = sourceWorkerEnvelopeSchema.shape;
  expect(Object.keys(shape)).toContain("policy");
  expect(shape.policy.safeParse(undefined).success).toBe(false);
  expect(shape.policy.safeParse({ path: "C:/p/policy.json", digest: "a".repeat(64) }).success).toBe(true);
});
