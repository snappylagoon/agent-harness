/** Login handoff: a page that shows a login wall waits for the person; ids and small state only, never page text or credentials. */
import { z } from "zod";

/** Why a page is waiting for the person. One member today; a new reason is a new member, not a flag. */
export const BrowserHandoffReason = { LoginWall: "login_wall" } as const;
/** Payload of `browser.login_wall_detected` and `browser.person_resumed`. `epoch` is the page record revision: a subscriber drops an event whose epoch is not newer than the last it saw. */
export interface BrowserHandoffEvent { readonly sessionId: string; readonly pageId: string; readonly origin: string; readonly epoch: number }
export const BrowserHandoffEventWireSchema = z.strictObject({ session_id: z.string().min(1).max(256), page_id: z.string().min(1).max(256), origin: z.string().min(1).max(2048), epoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
export function browserHandoffEventData(event: BrowserHandoffEvent): z.infer<typeof BrowserHandoffEventWireSchema> {
  return BrowserHandoffEventWireSchema.parse({ session_id: event.sessionId, page_id: event.pageId, origin: event.origin, epoch: event.epoch });
}
