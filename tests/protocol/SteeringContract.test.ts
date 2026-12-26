import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ERROR_TABLE, METHODS } from "@agent-harness/protocol";
import { ROOT } from "../guards/SourceScan";
import { CATALOGUE_PATH, contractRows } from "./Catalogue";

const STEERING_CONFLICTS = [
  "delivery_pending",
  "queue_locked",
  "queue_lease_lost",
  "queue_lease_expired",
  "request_not_queued",
  "request_not_a_steer",
  "invalid_request_attempt",
  "request_not_uncertain",
  "attempt_mismatch",
  "attempt_already_resolved",
  "replacement_missing",
] as const;

const DELIVERY_PENDING_METHODS = [
  "turns.queue.promote",
  "turns.queue.move",
  "turns.queue.edit.begin",
  "turns.queue.edit.commit",
] as const;

const RESOLVE_ERRORS = [
  "request_not_found",
  "request_not_a_steer",
  "invalid_request_attempt",
  "request_not_uncertain",
  "attempt_mismatch",
  "attempt_already_resolved",
  "replacement_missing",
  "request_not_queued",
  "duplicate_risk_unacknowledged",
  "invalid_input",
  "session_state",
] as const;

const contract = new Map(contractRows().map((row) => [row.method, row]));
const errorsOf = (method: string): string[] => (METHODS as unknown as Record<string, { errors: string[] }>)[method]!.errors;

describe("steering contract mappings", () => {
  test.each(STEERING_CONFLICTS)("%s is a 409 conflict", (code) => {
    expect(ERROR_TABLE[code]).toEqual({ code, status: 409, group: "conflict" });
  });

  test("duplicate_risk_unacknowledged is a 422 refusal", () => {
    expect(ERROR_TABLE["duplicate_risk_unacknowledged"]).toEqual({
      code: "duplicate_risk_unacknowledged",
      status: 422,
      group: "refused",
    });
  });

  test.each(DELIVERY_PENDING_METHODS)("%s declares delivery_pending in the registry and the catalogue", (method) => {
    expect(errorsOf(method)).toContain("delivery_pending");
    expect(contract.get(method)?.errors).toContain("delivery_pending");
  });

  test("turns.queue.resolve declares its resolution errors in the registry and the catalogue", () => {
    expect([...errorsOf("turns.queue.resolve")].sort()).toEqual([...RESOLVE_ERRORS].sort());
    expect([...(contract.get("turns.queue.resolve")?.errors ?? [])].sort()).toEqual([...RESOLVE_ERRORS].sort());
  });

  test("the documented status tables list the steering codes under their status", () => {
    const lines = readFileSync(join(ROOT, CATALOGUE_PATH), "utf8").replaceAll("\r\n", "\n").split("\n");
    const conflict = lines.find((line) => line.startsWith("| 409 | conflict |")) ?? "";
    const refused = lines.find((line) => line.startsWith("| 422 | refused |")) ?? "";
    for (const code of STEERING_CONFLICTS) {
      expect(conflict).toContain(`\`${code}\``);
    }
    expect(refused).toContain("`duplicate_risk_unacknowledged`");
  });

  test("every error declared by the steering queue methods has a status in the error table", () => {
    const methods = [
      "turns.queue.list",
      "turns.queue.withdraw",
      "turns.queue.promote",
      "turns.queue.move",
      "turns.queue.edit.begin",
      "turns.queue.edit.commit",
      "turns.queue.edit.cancel",
      "turns.queue.resolve",
    ];
    for (const method of methods) {
      for (const code of errorsOf(method)) {
        expect(ERROR_TABLE[code]).toBeDefined();
      }
    }
  });
});
