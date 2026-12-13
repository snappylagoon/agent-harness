import { z } from "zod";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { AUTOMATION_SOURCE_MAX_BYTES } from "../Automation";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page, limitParam, cursorParam } from "../wire/Pagination";

const id = z.string().min(1);
const revision = z.number().int().min(1);
const name = z.string().min(1).max(200);
// UTF-8 bytes are checked by the service too, including direct host calls.
const source = z.string().max(AUTOMATION_SOURCE_MAX_BYTES);
const manifest = z.strictObject({ api_version: z.literal(1), language: z.enum(["javascript", "typescript"]) });
const summary = z.object({ id, session_id: id, name, revision, source_sha256: z.string().regex(/^[a-f0-9]{64}$/), manifest, created_at: z.iso.datetime(), updated_at: z.iso.datetime() });
const document = summary.extend({ source });
const root = `${HARNESS_PREFIX}/automation/scripts`;
const common = { transport: "rest", host: "NEW", hostStatus: "NEW" } as const;

export const automation = methodsOf([
  defineMethod({ ...common, method: "automation.scripts.create", rest: { verb: "POST", route: root, status: 201 }, summary: "Save an immutable session-owned automation source revision; saving never executes", params: z.strictObject({ session_id: id, name, source, manifest }), result: document, errors: ["session_not_found", "session_forbidden", "invalid_input"], scope: Scope.AutomationWrite, idempotent: false }),
  defineMethod({ ...common, method: "automation.scripts.update", rest: { verb: "PUT", route: `${root}/{script_id}`, status: 200 }, summary: "Append a revision if the current revision matches", params: z.strictObject({ script_id: id, expected_revision: revision, name, source, manifest }), result: document, errors: ["automation_script_not_found", "session_forbidden", "version_conflict", "invalid_input"], scope: Scope.AutomationWrite, idempotent: false }),
  defineMethod({ ...common, method: "automation.scripts.list", rest: { verb: "GET", route: root, status: 200 }, summary: "List a session's active scripts without source", params: z.strictObject({ session_id: id, cursor: cursorParam, limit: limitParam(1, 200) }), result: page(summary), errors: ["session_not_found"], scope: Scope.AutomationRead, idempotent: true }),
  defineMethod({ ...common, method: "automation.scripts.get", rest: { verb: "GET", route: `${root}/{script_id}`, status: 200 }, summary: "Read the current or a historical immutable source revision", params: z.strictObject({ script_id: id, revision: z.coerce.number().int().min(1).optional() }), result: document, errors: ["automation_script_not_found"], scope: Scope.AutomationRead, idempotent: true }),
  defineMethod({ ...common, method: "automation.scripts.delete", rest: { verb: "DELETE", route: `${root}/{script_id}`, status: 200 }, summary: "Tombstone a script if its current revision matches; history remains stored", params: z.strictObject({ script_id: id, expected_revision: revision }), result: z.object({ deleted: z.boolean() }), errors: ["automation_script_not_found", "session_forbidden", "version_conflict"], scope: Scope.AutomationWrite, idempotent: true }),
]);
