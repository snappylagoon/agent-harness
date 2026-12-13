import { z } from "zod";

import { ErrorBody } from "../wire/Envelope";
import { OpenMap } from "../wire/Primitives";
import { Caller, Features } from "../wire/Views";
import { FeedLine } from "./Feed";

// The WebSocket messages (docs/specs/PROTOCOL_CATALOGUE.md, 2.2): JSON text frames, one object per frame, of four kinds told apart by
// their members (not by a tag): a request has `method`, a response has `id` and `result` or `error`, a notification has `sub`,
// `cursor` and `event`, a control message has `ctl`. The frames are therefore a union of strict objects with disjoint required
// members, and the control messages are a union discriminated on `ctl`.

/** A string or integer the client chooses, unique among its requests in flight. */
export const RequestId = z.union([z.string(), z.number().int()]);

const nonNegative = z.number().int().min(0);

// ── request, response, notification ─────────────────────────────────────────────

/** Call a method: any `ws` or `rest+ws` method, and every subscription. */
export const WsRequest = z.strictObject({ id: RequestId, method: z.string().min(1), params: OpenMap });
export type WsRequest = z.infer<typeof WsRequest>;

/** The answer to a request: `result` is the method's `data`. For a subscription it is `{ sub, cursor }`. */
export const WsResult = z.strictObject({ id: RequestId, result: z.unknown() });
export const WsError = z.strictObject({ id: RequestId, error: ErrorBody });
export const WsResponse = z.union([WsResult, WsError]);

/** What a subscribe request answers: the server's subscription id and the starting cursor. */
export const SubscriptionResult = z.object({
  sub: z.string().min(1),
  cursor: z.string(),
  replayed: z.boolean().optional().meta({ description: "Whether the subscription replayed history first (the watch subscriptions)" }),
});

/** Pushed for a subscription, in order. `cursor` is opaque (for a turn feed, the event's `seq` as a string). */
export const WsNotification = z.strictObject({ sub: z.string().min(1), cursor: z.string(), event: z.unknown() });

/** The notification of a turn feed: its `event` is a feed line. */
export const FeedNotification = z.strictObject({ sub: z.string().min(1), cursor: z.string(), event: FeedLine });

// ── control ─────────────────────────────────────────────────────────────────────

export const ClientInfo = z.object({ name: z.string(), version: z.string() });
export const VersionRange = z.object({ min: nonNegative, max: nonNegative });

/** The first message of a connection. */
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
export const Unsubscribe = z.strictObject({ ctl: z.literal("unsubscribe"), sub: z.string().min(1) });
export const Unsubscribed = z.strictObject({ ctl: z.literal("unsubscribed"), sub: z.string().min(1) });

/** Why the server ended a subscription. It never closes one silently. */
export const ClosedReasonCode = { Ended: "ended", Lagged: "lagged", AccessLost: "access_lost", Error: "error" } as const;
export type ClosedReasonCode = (typeof ClosedReasonCode)[keyof typeof ClosedReasonCode];
/** A subscription the client ends is answered with the `unsubscribed` control, never with a `closed`, so it has no reason here. */
export const CLOSED_REASONS = [ClosedReasonCode.Ended, ClosedReasonCode.Lagged, ClosedReasonCode.AccessLost, ClosedReasonCode.Error] as const;
export const ClosedReason = z.enum(CLOSED_REASONS);

export const Closed = z.strictObject({
  ctl: z.literal("closed"),
  sub: z.string().min(1),
  reason: ClosedReason,
  /** With `lagged`: subscribe again with `after` set to this cursor. */
  cursor: z.string().optional(),
  /** With `error`. */
  error: ErrorBody.optional(),
});

/** Why the server says goodbye to a socket. */
export const GoodbyeReason = { ShuttingDown: "shutting_down" } as const;
export type GoodbyeReason = (typeof GoodbyeReason)[keyof typeof GoodbyeReason];

export const Goodbye = z.strictObject({ ctl: z.literal("goodbye"), reason: z.enum([GoodbyeReason.ShuttingDown]) });

/** A control message sent by the client. */
export const ClientControl = z.discriminatedUnion("ctl", [AuthHello, Ping, Pong, Unsubscribe]);

/** A control message sent by the server. */
export const ServerControl = z.discriminatedUnion("ctl", [AuthOk, AuthError, Ping, Pong, Unsubscribed, Closed, Goodbye]);

/** Every control message, either direction. */
export const Control = z.discriminatedUnion("ctl", [AuthHello, AuthOk, AuthError, Ping, Pong, Unsubscribe, Unsubscribed, Closed, Goodbye]);

// ── frames ──────────────────────────────────────────────────────────────────────

/** A frame the client sends: a request or a control message. */
export const ClientFrame = z.union([WsRequest, ClientControl]);

/** A frame the server sends: a response, a notification or a control message. */
export const ServerFrame = z.union([WsResponse, WsNotification, ServerControl]);

/** Any frame, either direction. */
export const WsFrame = z.union([WsRequest, WsResponse, WsNotification, Control]);

export type WsFrameKind = "request" | "response" | "notification" | "control";

/** Which of the four kinds a parsed JSON value is, by its members; null when it is none (the server closes with 4400). */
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
