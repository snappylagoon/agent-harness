export const PROTOCOL_VERSION = 1;
export const PROTOCOL_MIN_VERSION = 1;
export const PROTOCOL_MAX_VERSION = 1;

export const protocolRange = { min: PROTOCOL_MIN_VERSION, max: PROTOCOL_MAX_VERSION } as const;

export function versionsMeet(client: { readonly min: number; readonly max: number }, server = protocolRange): boolean {
  return client.min <= server.max && client.max >= server.min;
}

export function negotiate(client: { readonly min: number; readonly max: number }, server = protocolRange): number | null {
  return versionsMeet(client, server) ? Math.min(client.max, server.max) : null;
}

export const WS_SUBPROTOCOL = "agent-harness.v1";
export const HEADER_PROTOCOL_VERSION = "Protocol-Version";
export const HEADER_IDEMPOTENCY_KEY = "Idempotency-Key";
export const HEADER_REQUEST_ID = "X-Request-Id";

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
