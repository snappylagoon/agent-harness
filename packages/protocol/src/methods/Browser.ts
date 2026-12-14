import { z } from "zod";
import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { BrowserActionPhase } from "../BrowserAutomation";
export const browser = methodsOf([
  defineMethod({ method: "browser.actions.pending", transport: "rest", rest: { verb: "GET", route: `${HARNESS_PREFIX}/browser/actions/pending`, status: 200 }, host: "pendingBrowserActions", hostStatus: "EXISTS", summary: "Reconcile bounded queued visible browser action IDs for this session; claims and authority remain private", params: z.strictObject({ session_id: z.string().min(1).max(256), limit: z.coerce.number().int().min(1).max(50).optional() }), result: z.object({ items: z.array(z.strictObject({ action_id: z.string().min(1).max(256), state: z.literal(BrowserActionPhase.Queued) })).max(50) }), errors: ["session_not_found", "browser_resource_not_found", "invalid_input"], scope: Scope.BrowserRead, idempotent: true }),
]);
