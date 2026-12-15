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

export const EngineCapability = { TrustedInput: "trusted_input", AxTree: "ax_tree", CrossOriginFrames: "cross_origin_frames", NetworkObserve: "network_observe", Dialogs: "dialogs", Downloads: "downloads", FileUpload: "file_upload", Screenshot: "screenshot" } as const;
export type EngineCapability = typeof EngineCapability[keyof typeof EngineCapability];
export type EngineCapabilities = Readonly<Record<EngineCapability, boolean>>;

/** The platform a native browser owner runs on (the Rust owner mirrors these strings). */
export const BrowserOwnerPlatform = { Windows: "windows", Macos: "macos", Linux: "linux" } as const;
export type BrowserOwnerPlatform = typeof BrowserOwnerPlatform[keyof typeof BrowserOwnerPlatform];

/** Maps a Node `process.platform` to the owner platform, or null when no owner exists for it. */
export function browserOwnerPlatform(nodePlatform: string): BrowserOwnerPlatform | null {
  if (nodePlatform === "win32") return BrowserOwnerPlatform.Windows;
  if (nodePlatform === "darwin") return BrowserOwnerPlatform.Macos;
  if (nodePlatform === "linux") return BrowserOwnerPlatform.Linux;
  return null;
}

/** How the host reaches the native owner: a Windows named pipe or a Unix domain socket. */
export const BrowserOwnerTransport = { NamedPipe: "named_pipe", UnixSocket: "unix_socket" } as const;
export type BrowserOwnerTransport = typeof BrowserOwnerTransport[keyof typeof BrowserOwnerTransport];

/** Events the native watchdog reports (the Rust watchdog reducer mirrors these strings exactly). */
export const BrowserWatchdogKind = { DialogOpened: "dialog_opened", DialogClosed: "dialog_closed", DownloadStarted: "download_started", DownloadCompleted: "download_completed", DownloadFailed: "download_failed", PopupBlocked: "popup_blocked", PopupHandled: "popup_handled", WatchdogFault: "watchdog_fault" } as const;
export type BrowserWatchdogKind = typeof BrowserWatchdogKind[keyof typeof BrowserWatchdogKind];

const inPageCapabilities = (hooks: { dialogs: boolean; downloads: boolean }): EngineCapabilities => ({
  [EngineCapability.TrustedInput]: false,
  [EngineCapability.AxTree]: false,
  [EngineCapability.CrossOriginFrames]: false,
  [EngineCapability.NetworkObserve]: false,
  [EngineCapability.Dialogs]: hooks.dialogs,
  [EngineCapability.Downloads]: hooks.downloads,
  [EngineCapability.FileUpload]: false,
  [EngineCapability.Screenshot]: true,
});

/**
 * Default capabilities of the in-page engine per platform (plan 4.5). Extension point: a native input backend for a platform flips `trusted_input`
 * to true in that platform's row; nothing else reads a platform name to decide it.
 */
export const ENGINE_CAPABILITIES_BY_PLATFORM: Readonly<Record<BrowserOwnerPlatform, EngineCapabilities>> = {
  [BrowserOwnerPlatform.Windows]: inPageCapabilities({ dialogs: true, downloads: true }),
  [BrowserOwnerPlatform.Macos]: inPageCapabilities({ dialogs: true, downloads: true }),
  [BrowserOwnerPlatform.Linux]: inPageCapabilities({ dialogs: true, downloads: true }),
};
