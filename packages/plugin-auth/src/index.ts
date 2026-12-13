/**
 * `plugin-auth`: the `auth` seam (docs/AUTH.md). The token format and its keyed hash, the pepper, the database, static and launch
 * authenticators, the chain with its failure counting, and the audit events. The plugin a plugins file names is `./Auth`.
 */
export { default as authSeam, AuthOptionsSchema, AuthService, liveAuth } from "./Auth";
export type { AuthFacts, AuthInjected, AuthOptions, AuthPluginOptions, AuthRuntime, IssueApiTokenInput } from "./Auth";
export { AuthAuditKind } from "./Audit";
export type { AuthAuditEvent, AuthAuditSink } from "./Audit";
export { Auth } from "./Chain";
export type { AuthInit } from "./Chain";
export { DatabaseAuthenticator, TOUCH_EVERY_SECONDS } from "./Database";
export type { DatabaseAuthenticatorInit, WithUnit } from "./Database";
export { LAUNCH_CALLER_ID, LaunchAuthenticator } from "./Launch";
export type { LaunchOptions } from "./Launch";
export { DEFAULT_LOCKOUT, FailureCounter } from "./Lockout";
export type { LockoutLimit } from "./Lockout";
export { DEFAULT_PEPPER_REF, pepperSourceOf, requirePeppers } from "./Pepper";
export type { IPepper, PepperRefs, PepperSource, PepperSourceInit } from "./Pepper";
export { AuthError, refusal } from "./Refusal";
export { StaticAuthenticator, StaticRowSchema } from "./Static";
export type { StaticAuthenticatorInit, StaticRow, StaticRowInput } from "./Static";
export {
  LAUNCH_TOKEN_ID,
  STATIC_HASH_PREFIX,
  TOKEN_PREFIX,
  constantTimeEqual,
  hashStaticToken,
  hashTokenSecret,
  newApiToken,
  parseApiToken,
  verifyTokenSecret,
} from "./Token";
export type { ParsedApiToken } from "./Token";
