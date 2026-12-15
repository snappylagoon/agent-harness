/**
 * The constants of the browser driver contract, with no dependency: the in-page driver script imports this file (and only this one) so its bundle does not
 * carry zod. `BrowserDriverScript.ts` re-exports everything here, so there is still one definition.
 */

export const BrowserDriverActionKind = { Click: "click", Hover: "hover", Type: "type", Fill: "fill", Select: "select", Check: "check", Press: "press", Scroll: "scroll", Drag: "drag", Upload: "upload", Focus: "focus", Wait: "wait" } as const;
export type BrowserDriverActionKind = typeof BrowserDriverActionKind[keyof typeof BrowserDriverActionKind];

export const BrowserDriverStatus = { Ok: "ok", Refused: "refused", Uncertain: "uncertain" } as const;
export type BrowserDriverStatus = typeof BrowserDriverStatus[keyof typeof BrowserDriverStatus];

/** Script-side failure codes; each maps to exactly one receipt code (`BROWSER_DRIVER_RESULT_CODE_MAP` in `BrowserDriverScript.ts`). */
export const BrowserDriverResultCode = { StaleElement: "stale_element", NotFound: "not_found", Detached: "detached", NotVisible: "not_visible", NotEnabled: "not_enabled", Occluded: "occluded", NotStable: "not_stable", UnsupportedKind: "unsupported_kind", InvalidRequest: "invalid_request", Timeout: "timeout", OutcomeUnknown: "outcome_unknown", Cancelled: "cancelled" } as const;
export type BrowserDriverResultCode = typeof BrowserDriverResultCode[keyof typeof BrowserDriverResultCode];

/** The status a failure code is reported with (the `kind` of its receipt code); a test keeps it equal to `BROWSER_DRIVER_RESULT_CODE_MAP`. */
export const BROWSER_DRIVER_CODE_STATUS: Readonly<Record<BrowserDriverResultCode, typeof BrowserDriverStatus.Refused | typeof BrowserDriverStatus.Uncertain>> = {
  [BrowserDriverResultCode.StaleElement]: BrowserDriverStatus.Refused,
  [BrowserDriverResultCode.NotFound]: BrowserDriverStatus.Refused,
  [BrowserDriverResultCode.Detached]: BrowserDriverStatus.Refused,
  [BrowserDriverResultCode.NotVisible]: BrowserDriverStatus.Refused,
  [BrowserDriverResultCode.NotEnabled]: BrowserDriverStatus.Refused,
  [BrowserDriverResultCode.Occluded]: BrowserDriverStatus.Refused,
  [BrowserDriverResultCode.NotStable]: BrowserDriverStatus.Refused,
  [BrowserDriverResultCode.UnsupportedKind]: BrowserDriverStatus.Refused,
  [BrowserDriverResultCode.InvalidRequest]: BrowserDriverStatus.Refused,
  [BrowserDriverResultCode.Timeout]: BrowserDriverStatus.Uncertain,
  [BrowserDriverResultCode.OutcomeUnknown]: BrowserDriverStatus.Uncertain,
  [BrowserDriverResultCode.Cancelled]: BrowserDriverStatus.Uncertain,
};

/** The longest text a type, fill, select or press request carries (equals `BROWSER_CONTROLLER_LIMITS.typeChars`; a test keeps them equal). */
export const BROWSER_DRIVER_TEXT_MAX_CHARS = 4096;

/** The kinds that carry `text` (typed text, option value or key name). */
export const BROWSER_DRIVER_TEXT_KINDS: readonly BrowserDriverActionKind[] = [BrowserDriverActionKind.Type, BrowserDriverActionKind.Fill, BrowserDriverActionKind.Select, BrowserDriverActionKind.Press];

/** Upper bounds the script re-checks on every request (equal to `BROWSER_CONTROLLER_LIMITS`; a test keeps them equal). */
export const BROWSER_DRIVER_LIMITS = { snapshotNodes: 500, snapshotTextChars: 20_000, actionDurationMs: 30_000 } as const;

/** The commands of the in-page bridge. `frame_hello` is sent by a child frame to its parent and carries no secret. */
export const BrowserDriverCommand = { Hello: "hello", Snapshot: "snapshot", Act: "act", Read: "read", Grep: "grep", Settle: "settle", FrameHello: "frame_hello" } as const;
export type BrowserDriverCommand = typeof BrowserDriverCommand[keyof typeof BrowserDriverCommand];

/** The bridge protocol version a `hello` answers with. */
export const BROWSER_DRIVER_BRIDGE_VERSION = 1;
/** `Symbol.for(...)` key of the object on `window` that exposes `handle(command)`. */
export const BROWSER_DRIVER_GLOBAL_KEY = "agent-harness.driver";
/** Name of the one-shot `window` property the host's init script sets to `{ nonce }`; the bridge deletes it after reading. */
export const BROWSER_DRIVER_INIT_GLOBAL = "__driverInit";
