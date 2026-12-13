import type { AuthRefusalCode } from "@agent-harness/sessions/auth/Authenticator";

/**
 * The audit events of the `auth` seam, on the host event stream (`host.onEvent`, kind `audit`). They never carry a token or a
 * secret: the id of a token is public, and the source is where the request came from.
 */
export const AuthAuditKind = {
  Succeeded: "auth.succeeded",
  Failed: "auth.failed",
  TokenCreated: "token.created",
  TokenRevoked: "token.revoked",
} as const;
export type AuthAuditKind = (typeof AuthAuditKind)[keyof typeof AuthAuditKind];

export type AuthAuditEvent =
  | {
      readonly kind: typeof AuthAuditKind.Succeeded;
      readonly at: string;
      readonly by: string;
      readonly tokenId: string | null;
      readonly callerId: string;
      readonly tenant: string;
      readonly source: string | null;
    }
  | {
      readonly kind: typeof AuthAuditKind.Failed;
      readonly at: string;
      readonly code: AuthRefusalCode;
      /** The token's id when its shape was right (null for a malformed one). */
      readonly tokenId: string | null;
      readonly source: string | null;
      /** True when the attempt was refused for the failures already counted, without checking the token. */
      readonly lockedOut: boolean;
    }
  | {
      readonly kind: typeof AuthAuditKind.TokenCreated;
      readonly at: string;
      readonly tokenId: string;
      readonly tenant: string;
      readonly callerId: string;
      readonly createdBy: string;
      readonly scopes: readonly string[];
    }
  | { readonly kind: typeof AuthAuditKind.TokenRevoked; readonly at: string; readonly tokenId: string; readonly tenant: string; readonly revokedBy: string };

export type AuthAuditSink = (event: AuthAuditEvent) => void;
