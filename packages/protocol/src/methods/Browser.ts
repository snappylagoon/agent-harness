import { z } from "zod";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { BrowserActionPhase } from "../BrowserAutomation";
import { BrowserCaptureWireSchema } from "../BrowserAutomation";
import { FileView } from "../wire/Views";
const id = z.string().min(1).max(256);
const capture = BrowserCaptureWireSchema.safeExtend({ id, session_id: id, page_id: id, action_id: id, created_at: z.number().int().min(0) });
const captureParams = z.strictObject({ capture_id: id });
const root = `${HARNESS_PREFIX}/browser/captures`;
const common = { transport: "rest", hostStatus: "EXISTS", errors: ["browser_resource_not_found", "session_not_found", "session_forbidden", "invalid_input", "files_not_configured"] } as const;
export const browser = methodsOf([
  defineMethod({ method: "browser.actions.pending", transport: "rest", rest: { verb: "GET", route: `${HARNESS_PREFIX}/browser/actions/pending`, status: 200 }, host: "pendingBrowserActions", hostStatus: "EXISTS", summary: "Reconcile bounded queued visible browser action IDs for this session; claims and authority remain private", params: z.strictObject({ session_id: z.string().min(1).max(256), limit: z.coerce.number().int().min(1).max(50).optional() }), result: z.object({ items: z.array(z.strictObject({ action_id: z.string().min(1).max(256), state: z.literal(BrowserActionPhase.Queued) })).max(50) }), errors: ["session_not_found", "browser_resource_not_found", "invalid_input"], scope: Scope.BrowserRead, idempotent: true }),
  defineMethod({ ...common, method: "browser.captures.get", rest: { verb: "GET", route: `${root}/{capture_id}`, status: 200 }, host: "getBrowserCapture", summary: "Read a session-visible PNG manifest without private blob or controller identity", params: captureParams, result: capture, scope: Scope.BrowserRead, idempotent: true }),
  defineMethod({ ...common, method: "browser.captures.list", rest: { verb: "GET", route: root, status: 200 }, host: "listBrowserCaptures", summary: "List bounded completed PNG manifests owned by one visible session", params: z.strictObject({ session_id: id }), result: z.object({ items: z.array(capture).max(32) }), scope: Scope.BrowserRead, idempotent: true }),
  defineMethod({ ...common, method: "browser.captures.read", rest: { verb: "GET", route: `${root}/{capture_id}/content`, status: 200, response: "binary" }, host: "readBrowserCapture", summary: "Download hash-verified PNG bytes as an inert attachment", params: captureParams, result: z.string().meta({ format: "binary" }), scope: Scope.BrowserRead, idempotent: true }),
  defineMethod({ ...common, method: "browser.captures.promote", rest: { verb: "POST", route: `${root}/{capture_id}/attachment`, status: 201 }, host: "promoteBrowserCapture", summary: "Explicitly attach a PNG under the current session attachment policy", params: captureParams, result: FileView, scope: Scope.FilesWrite, idempotent: false }),
]);
