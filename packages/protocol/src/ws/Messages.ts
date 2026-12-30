import { z } from "zod";

import { ErrorBody } from "../wire/Envelope";
import { OpenMap } from "../wire/Primitives";
import { Caller, Features } from "../wire/Views";
import { FeedLine } from "./Feed";


export const RequestId = z.union([z.string(), z.number().int()]);

const nonNegative = z.number().int().min(0);


export const WsRequest = z.strictObject({ id: RequestId, method: z.string().min(1), params: OpenMap });
export type WsRequest = z.infer<typeof WsRequest>;

export const WsResult = z.strictObject({ id: RequestId, result: z.unknown() });
export const WsError = z.strictObject({ id: RequestId, error: ErrorBody });
export const WsResponse = z.union([WsResult, WsError]);

export const SubscriptionResult = z.object({
  sub: z.string().min(1),
  cursor: z.string(),
  replayed: z.boolean().optional().meta({ description: "Whether the subscription replayed history first (the watch subscriptions)" }),
});

export const WsNotification = z.strictObject({ sub: z.string().min(1), cursor: z.string(), event: z.unknown() });

export const FeedNotification = z.strictObject({ sub: z.string().min(1), cursor: z.string(), event: FeedLine });


export const ClientInfo = z.object({ name: z.string(), version: z.string() });
export const VersionRange = z.object({ min: nonNegative, max: nonNegative });

export const AuthHello = z.strictObject({
  ctl: z.literal("auth.hello"),
  token: z.string().min(1),
  protocol: VersionRange,
  client: ClientInfo.optional(),
});

export const Limits = z.object({
  max_frame_bytes: nonNegative,
  max_subscriptions: nonNegative,
  heartbeat_seconds: nonNegative,
});

export const AuthOk = z.strictObject({
  ctl: z.literal("auth.ok"),
  protocol: nonNegative,
  caller: Caller,
  tenant: z.string(),
  features: Features,
  limits: Limits,
});

export const AuthError = z.strictObject({ ctl: z.literal("auth.error"), error: ErrorBody });

export const Ping = z.strictObject({ ctl: z.literal("ping"), t: z.number().int() });
export const Pong = z.strictObject({ ctl: z.literal("pong"), t: z.number().int() });
/** Abort an in-flight request (including subscription setup) by request ID. */
export const Cancel = z.strictObject({ ctl: z.literal("cancel"), id: RequestId });
export const Unsubscribe = z.strictObject({ ctl: z.literal("unsubscribe"), sub: z.string().min(1) });
export const Unsubscribed = z.strictObject({ ctl: z.literal("unsubscribed"), sub: z.string().min(1) });

export const ClosedReasonCode = { Ended: "ended", Lagged: "lagged", AccessLost: "access_lost", Error: "error" } as const;
export type ClosedReasonCode = (typeof ClosedReasonCode)[keyof typeof ClosedReasonCode];
export const CLOSED_REASONS = [ClosedReasonCode.Ended, ClosedReasonCode.Lagged, ClosedReasonCode.AccessLost, ClosedReasonCode.Error] as const;
export const ClosedReason = z.enum(CLOSED_REASONS);

export const Closed = z.strictObject({
  ctl: z.literal("closed"),
  sub: z.string().min(1),
  reason: ClosedReason,
  cursor: z.string().optional(),
  error: ErrorBody.optional(),
});

export const GoodbyeReason = { ShuttingDown: "shutting_down" } as const;
export type GoodbyeReason = (typeof GoodbyeReason)[keyof typeof GoodbyeReason];

export const Goodbye = z.strictObject({ ctl: z.literal("goodbye"), reason: z.enum([GoodbyeReason.ShuttingDown]) });

export const ClientControl = z.discriminatedUnion("ctl", [AuthHello, Ping, Pong, Unsubscribe, Cancel]);

export const ServerControl = z.discriminatedUnion("ctl", [AuthOk, AuthError, Ping, Pong, Unsubscribed, Closed, Goodbye]);

export const Control = z.discriminatedUnion("ctl", [AuthHello, AuthOk, AuthError, Ping, Pong, Unsubscribe, Cancel, Unsubscribed, Closed, Goodbye]);


export const ClientFrame = z.union([WsRequest, ClientControl]);

export const ServerFrame = z.union([WsResponse, WsNotification, ServerControl]);

export const WsFrame = z.union([WsRequest, WsResponse, WsNotification, Control]);

export type WsFrameKind = "request" | "response" | "notification" | "control";

export function frameKind(frame: unknown): WsFrameKind | null {
  if (typeof frame !== "object" || frame === null || Array.isArray(frame)) {
    return null;
  }
  if ("ctl" in frame) {
    return "control";
  }
  if ("method" in frame && "id" in frame) {
    return "request";
  }
  if ("id" in frame && ("result" in frame || "error" in frame)) {
    return "response";
  }
  if ("sub" in frame && "event" in frame) {
    return "notification";
  }
  return null;
}
