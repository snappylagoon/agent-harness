/**
 * The approval policy of a self-edit promotion (docs/specs/SELF_EDIT_CORE_PLAN.md, S3.4): `config/self-edit.policy.yaml`, a typed
 * loader with a validator, and the pure `evaluate(policy, proof)`. YAML keys are snake_case, the TypeScript fields camelCase.
 * Protected paths touched, a cost over the cap or a proof that is not ok always mean `needs_user`; the file can never weaken that.
 */
import { readFileSync } from "node:fs";
import { compareUsd, isDecimalUsd } from "@agent-harness/core";

import { PROTECTED_PATHS } from "@agent-harness/host/BuiltinHooks";

import { proofOk } from "./Proof";
import type { ProofBundle } from "./Proof";
import { POLICY_FILE, protectedTouched } from "./Protected";

export const PolicyDecision = { AutoApprove: "auto_approve", NeedsUser: "needs_user" } as const;
export type PolicyDecisionKind = (typeof PolicyDecision)[keyof typeof PolicyDecision];

export type AutoApproveRules = { enabled: boolean; maxFiles: number; maxInsertions: number; allowedPaths: string[] };
export type SelfEditPolicy = {
  /** Extra protected entries, merged with the hook list (never weaker). */
  protectedPaths: string[];
  maxUsd: number;
  autoApprove: AutoApproveRules;
};
export type PolicyResult = { decision: PolicyDecisionKind; reasons: string[] };

/** Reads a file as text; injectable so a test needs no disk. */
export type PolicyReader = (path: string) => string;

const TOP_KEYS = ["protected_paths", "max_usd", "auto_approve"];
const AUTO_KEYS = ["enabled", "max_files", "max_insertions", "allowed_paths"];

export class PolicyError extends Error {
  constructor(message: string) {
    super(`${POLICY_FILE}: ${message}`);
    this.name = "PolicyError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function unknownKeys(record: Record<string, unknown>, known: string[], where: string): void {
  const extra = Object.keys(record).filter((key) => !known.includes(key));
  if (extra.length > 0) throw new PolicyError(`unknown key ${extra.map((key) => `"${key}"`).join(", ")} in ${where}`);
}

function cap(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new PolicyError(`${name} must be a number`);
  if (value < 0) throw new PolicyError(`${name} must not be negative`);
  return value;
}

function entries(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.some((one) => typeof one !== "string" || one.trim() === "")) throw new PolicyError(`${name} must be a list of non-empty strings`);
  return (value as string[]).map((one) => one.replaceAll("\\", "/").toLowerCase());
}

/** Validates a parsed document into the typed policy. Every key is required except `protected_paths`. */
export function validatePolicy(raw: unknown): SelfEditPolicy {
  if (!isRecord(raw)) throw new PolicyError("the document must be a mapping");
  unknownKeys(raw, TOP_KEYS, "the top level");
  const auto = raw.auto_approve;
  if (!isRecord(auto)) throw new PolicyError("auto_approve must be a mapping");
  unknownKeys(auto, AUTO_KEYS, "auto_approve");
  if (typeof auto.enabled !== "boolean") throw new PolicyError("auto_approve.enabled must be true or false");
  return {
    protectedPaths: raw.protected_paths === undefined ? [] : entries(raw.protected_paths, "protected_paths"),
    maxUsd: cap(raw.max_usd, "max_usd"),
    autoApprove: {
      enabled: auto.enabled,
      maxFiles: cap(auto.max_files, "auto_approve.max_files"),
      maxInsertions: cap(auto.max_insertions, "auto_approve.max_insertions"),
      allowedPaths: entries(auto.allowed_paths, "auto_approve.allowed_paths"),
    },
  };
}

export function parsePolicy(text: string): SelfEditPolicy {
  let raw: unknown;
  try {
    raw = Bun.YAML.parse(text);
  } catch (error) {
    throw new PolicyError(`not valid YAML (${error instanceof Error ? error.message : String(error)})`);
  }
  return validatePolicy(raw);
}

export function loadPolicy(path: string = POLICY_FILE, read: PolicyReader = (one) => readFileSync(one, "utf8")): SelfEditPolicy {
  return parsePolicy(read(path));
}

/** The hook list plus the extra entries of the policy: never weaker than the hook list. */
export function effectiveProtected(policy: SelfEditPolicy): string[] {
  return [...new Set([...PROTECTED_PATHS, ...policy.protectedPaths])];
}

const normal = (path: string): string => path.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();

/** Whether a path falls on an entry: a folder entry ends with `/`, another entry is a file. */
function onEntry(path: string, list: readonly string[]): boolean {
  const one = normal(path);
  return list.some((entry) => (entry.endsWith("/") ? one.startsWith(entry) : one === entry));
}

/** The decision for a proof bundle. Pure: `auto_approve` only when every rule holds, else `needs_user` with each reason. */
export function evaluate(policy: SelfEditPolicy, proof: ProofBundle): PolicyResult {
  const reasons: string[] = [];
  const paths = proof.diffStat.paths;
  const touched = [...new Set([...proof.protectedTouched, ...protectedTouched(paths), ...paths.filter((path) => onEntry(path, policy.protectedPaths))])];
  if (touched.length > 0) reasons.push(`protected files touched: ${touched.join(", ")}`);
  if (!proofOk(proof)) reasons.push("the proof is not ok");
  // Existing numeric policy/golden inputs use their authored round-trip decimal; the
  // production ledger value stays a string throughout approval and exact comparison.
  const decimal = (value: string | number): string | undefined => {
    if (typeof value === "number" && (!Number.isFinite(value) || value < 0)) return undefined;
    const text = typeof value === "string" ? value : value.toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 21 });
    return isDecimalUsd(text) ? text : undefined;
  };
  const cost = decimal(proof.costUsd), limit = decimal(policy.maxUsd);
  if (cost === undefined || limit === undefined) reasons.push("cost or cap is unavailable");
  else if (compareUsd(cost, limit) > 0) reasons.push(`cost ${cost} USD is over the cap of ${limit} USD`);
  const rules = policy.autoApprove;
  if (!rules.enabled) reasons.push("auto approval is disabled");
  if (proof.diffStat.files > rules.maxFiles) reasons.push(`${proof.diffStat.files} files changed, the limit is ${rules.maxFiles}`);
  if (proof.diffStat.insertions > rules.maxInsertions) reasons.push(`${proof.diffStat.insertions} insertions, the limit is ${rules.maxInsertions}`);
  const outside = paths.filter((path) => !rules.allowedPaths.some((entry) => normal(path).startsWith(entry)));
  if (outside.length > 0) reasons.push(`paths outside the allowed folders: ${outside.join(", ")}`);
  return reasons.length === 0 ? { decision: PolicyDecision.AutoApprove, reasons: ["every rule of the policy holds"] } : { decision: PolicyDecision.NeedsUser, reasons };
}
