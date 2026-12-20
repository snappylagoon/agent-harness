import { z } from "zod";

export const BrowserHandoffReason = { LoginWall: "login_wall" } as const;
export interface BrowserHandoffEvent { readonly sessionId: string; readonly pageId: string; readonly origin: string; readonly epoch: number }
export const BrowserHandoffEventWireSchema = z.strictObject({ session_id: z.string().min(1).max(256), page_id: z.string().min(1).max(256), origin: z.string().min(1).max(2048), epoch: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
export function browserHandoffEventData(event: BrowserHandoffEvent): z.infer<typeof BrowserHandoffEventWireSchema> {
  return BrowserHandoffEventWireSchema.parse({ session_id: event.sessionId, page_id: event.pageId, origin: event.origin, epoch: event.epoch });
}
