import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ERROR_TABLE } from "@agent-harness/protocol";

import { ROOT } from "../guards/SourceScan";

// Every code the services and the host refuse with is in the protocol's error table (with a status), so a client never meets a code
// the table does not know. The scan reads `new SessionNotFound("code", ...)` and the other three classes, and the host's own mapping.

const FOLDERS = ["packages/sessions/src", "packages/host/src", "packages/core/src/models"];
/** The refusals of a model tool (`attachment_list`, `attachment_read`, `issue_*`) are read by a model, never answered to a request. */
const TOOLS = new Set(["FileTools.ts", "IssueTools.ts"]);
const THROWN = /\bnew\s+(?:Session(?:NotFound|Forbidden|Conflict|Refused)|AiError)\(\s*"([a-z][a-z_]+)"/g;

test("every code a service or the host throws is in the error table", () => {
  const found = new Map<string, string>();
  for (const folder of FOLDERS) {
    for (const file of new Bun.Glob("**/*.ts").scanSync({ cwd: join(ROOT, folder) })) {
      if (TOOLS.has(file)) {
        continue;
      }
      for (const match of readFileSync(join(ROOT, folder, file), "utf8").matchAll(THROWN)) {
        found.set(match[1]!, `${folder}/${file}`);
      }
    }
  }
  expect(found.size).toBeGreaterThan(80);
  expect([...found].filter(([code]) => ERROR_TABLE[code] === undefined)).toEqual([]);
}, 60_000);

test("a code that answers a request has an HTTP status", () => {
  const without = ["not_implemented", "idempotency_key_taken", "type_settings_forbidden", "forbidden_scope", "auth_invalid", "token_expired", "token_revoked", "auth_required", "token_admin_required", "token_not_found", "range_not_satisfiable", "unknown_setting", "unresolvable_settings", "malformed_address", "unknown_lab_model", "unknown_provider", "unknown_model", "provider_disabled", "model_disabled"].filter((code) => ERROR_TABLE[code]?.status === null || ERROR_TABLE[code]?.status === undefined);
  expect(without).toEqual([]);
});
