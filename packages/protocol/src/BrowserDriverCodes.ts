
export const BrowserDriverActionKind = { Click: "click", Hover: "hover", Type: "type", Fill: "fill", Select: "select", Check: "check", Press: "press", Scroll: "scroll", Drag: "drag", Upload: "upload", Focus: "focus", Wait: "wait" } as const;
export type BrowserDriverActionKind = typeof BrowserDriverActionKind[keyof typeof BrowserDriverActionKind];

export const BrowserDriverStatus = { Ok: "ok", Refused: "refused", Uncertain: "uncertain" } as const;
export type BrowserDriverStatus = typeof BrowserDriverStatus[keyof typeof BrowserDriverStatus];

export const BrowserDriverResultCode = { StaleElement: "stale_element", NotFound: "not_found", Detached: "detached", NotVisible: "not_visible", NotEnabled: "not_enabled", Occluded: "occluded", NotStable: "not_stable", UnsupportedKind: "unsupported_kind", InvalidRequest: "invalid_request", Timeout: "timeout", OutcomeUnknown: "outcome_unknown", Cancelled: "cancelled" } as const;
export type BrowserDriverResultCode = typeof BrowserDriverResultCode[keyof typeof BrowserDriverResultCode];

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

export const BROWSER_DRIVER_TEXT_MAX_CHARS = 4096;

export const BROWSER_DRIVER_TEXT_KINDS: readonly BrowserDriverActionKind[] = [BrowserDriverActionKind.Type, BrowserDriverActionKind.Fill, BrowserDriverActionKind.Select, BrowserDriverActionKind.Press];

export const BROWSER_DRIVER_LIMITS = { snapshotNodes: 500, snapshotTextChars: 20_000, actionDurationMs: 30_000 } as const;

export const BrowserDriverCommand = { Hello: "hello", Snapshot: "snapshot", Act: "act", Read: "read", Grep: "grep", Settle: "settle", FrameHello: "frame_hello" } as const;
export type BrowserDriverCommand = typeof BrowserDriverCommand[keyof typeof BrowserDriverCommand];

export const BROWSER_DRIVER_BRIDGE_VERSION = 1;
export const BROWSER_DRIVER_GLOBAL_KEY = "agent-harness.driver";
export const BROWSER_DRIVER_INIT_GLOBAL = "__driverInit";

export const EngineCapability = { TrustedInput: "trusted_input", AxTree: "ax_tree", CrossOriginFrames: "cross_origin_frames", NetworkObserve: "network_observe", Dialogs: "dialogs", Downloads: "downloads", FileUpload: "file_upload", Screenshot: "screenshot" } as const;
export type EngineCapability = typeof EngineCapability[keyof typeof EngineCapability];
export type EngineCapabilities = Readonly<Record<EngineCapability, boolean>>;

export const BrowserOwnerPlatform = { Windows: "windows", Macos: "macos", Linux: "linux" } as const;
export type BrowserOwnerPlatform = typeof BrowserOwnerPlatform[keyof typeof BrowserOwnerPlatform];

export function browserOwnerPlatform(nodePlatform: string): BrowserOwnerPlatform | null {
  if (nodePlatform === "win32") return BrowserOwnerPlatform.Windows;
  if (nodePlatform === "darwin") return BrowserOwnerPlatform.Macos;
  if (nodePlatform === "linux") return BrowserOwnerPlatform.Linux;
  return null;
}

export const BrowserOwnerTransport = { NamedPipe: "named_pipe", UnixSocket: "unix_socket" } as const;
export type BrowserOwnerTransport = typeof BrowserOwnerTransport[keyof typeof BrowserOwnerTransport];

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

export const ENGINE_CAPABILITIES_BY_PLATFORM: Readonly<Record<BrowserOwnerPlatform, EngineCapabilities>> = {
  [BrowserOwnerPlatform.Windows]: inPageCapabilities({ dialogs: true, downloads: true }),
  [BrowserOwnerPlatform.Macos]: inPageCapabilities({ dialogs: true, downloads: true }),
  [BrowserOwnerPlatform.Linux]: inPageCapabilities({ dialogs: true, downloads: true }),
};
