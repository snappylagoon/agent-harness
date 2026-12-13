/** The protocol version this package describes, and the range a server of this package accepts. */
export const PROTOCOL_VERSION = 1;
export const PROTOCOL_MIN_VERSION = 1;
export const PROTOCOL_MAX_VERSION = 1;

export const protocolRange = { min: PROTOCOL_MIN_VERSION, max: PROTOCOL_MAX_VERSION } as const;

/** Whether a client's range `{ min, max }` meets the server's. */
export function versionsMeet(client: { readonly min: number; readonly max: number }, server = protocolRange): boolean {
  return client.min <= server.max && client.max >= server.min;
}

/** The version the two ranges settle on (the highest in common), or null. */
export function negotiate(client: { readonly min: number; readonly max: number }, server = protocolRange): number | null {
  return versionsMeet(client, server) ? Math.min(client.max, server.max) : null;
}

export const WS_SUBPROTOCOL = "agent-harness.v1";
export const HEADER_PROTOCOL_VERSION = "Protocol-Version";
export const HEADER_IDEMPOTENCY_KEY = "Idempotency-Key";
export const HEADER_REQUEST_ID = "X-Request-Id";

/** WebSocket close codes (catalogue 2.2.4). */
export const WsCloseCode = {
  Normal: 1000,
  GoingAway: 1001,
  MalformedFrame: 4400,
  Unauthenticated: 4401,
  NoCommonVersion: 4406,
  HeartbeatTimeout: 4408,
  FrameTooLarge: 4413,
  ConnectionLimit: 4429,
  InternalError: 4500,
} as const;
