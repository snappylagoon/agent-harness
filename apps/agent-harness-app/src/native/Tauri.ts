import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { onAction, isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import type { Connection, ConnectProgress } from "../connection/Connect";
import { connectManagedDesktop } from "../connection/Managed";
import { flushLayouts } from "../features/layout/LayoutStore";
import { nativeManagedDesktop } from "./Managed";
import { nativeBrowser } from "./Browser";
import { nativeComputer } from "./Computer";
import { connectWithManagedQuit } from "./ManagedQuit";
import { pickFilesWithInput, setNative } from "./Native";
import { NoticeActions } from "./NoticeActions";
import { NoticeResult, reportNotice } from "./NoticeResult";

const QUIT_EVENT = "quit-requested";
const QUIT_COMMAND = "quit";
const FRAME_HEADERS_COMMAND = "frame_headers";

export async function startSidecarConnection(progress: ConnectProgress): Promise<Connection> {
  const connection = await connectWithManagedQuit({
    connect: () => connectManagedDesktop(nativeManagedDesktop(), progress),
    listen: request => listen(QUIT_EVENT, () => { void request().catch(() => console.error("managed_desktop_quit_unconfirmed")); }),
    quit: () => invoke<void>(QUIT_COMMAND),
    beforeDispose: flushLayouts,
  });
  const actions = new NoticeActions();
  const listener = onAction(actions.handle).catch((error: unknown) => {
    console.warn("Desktop notification clicks unavailable", error);
    return null;
  });
  setNative({
    browser: nativeBrowser(),
    computer: nativeComputer(),
    rebuild: {
      info: () => invoke("app_rebuild_info"),
      status: () => invoke("app_rebuild_status"),
      start: (profile) => invoke("app_rebuild_start", { profile }),
      swap: (force) => invoke("app_rebuild_swap", { force: force === true }),
      cancel: () => invoke("app_rebuild_cancel"),
      ack: () => invoke("app_rebuild_ack"),
    },
    hookAudio: {
      file: (kind) => invoke("hook_sound_file", { kind }),
      importFile: (kind) => invoke("import_hook_sound", { kind }),
      play: (kind, sound, preview) => invoke("play_hook_sound", { kind, sound, preview }),
    },
    async notify(title, body, onClick) {
      try {
        if (!(await isPermissionGranted()) && (await requestPermission()) !== "granted") {
          reportNotice(NoticeResult.PermissionDenied);
          return;
        }
        const id = onClick && await listener ? actions.register(onClick) : undefined;
        sendNotification({ title, body, silent: true, ...(id === undefined ? {} : { id }) });
        reportNotice(NoticeResult.Shown);
      } catch (error) {
        reportNotice(NoticeResult.Failed, error);
      }
    },
    openExternal: (target) => openUrl(target),
    async openPath(path) {
      await openPath(path);
      return true;
    },
    pickFiles: pickFilesWithInput,
    async setBadge(count) {
      const shellWindow = getCurrentWindow() as unknown as { setBadgeCount?: (count?: number) => Promise<void> };
      await shellWindow.setBadgeCount?.(count > 0 ? count : undefined);
    },
    frameHeaders: (url) => invoke<[string, string][]>(FRAME_HEADERS_COMMAND, { url }),
    async pickFolder() {
      const chosen = await open({ directory: true, multiple: false, title: "Choose a folder for the file tools" });
      return typeof chosen === "string" ? chosen : null;
    },
    async pickPath(options) {
      const chosen = await open({ directory: options.kind === "folder", multiple: false, ...(options.title === undefined ? {} : { title: options.title }), ...(options.defaultPath === undefined ? {} : { defaultPath: options.defaultPath }) });
      return typeof chosen === "string" ? chosen : null;
    },
  });
  const dispose = async (): Promise<void> => {
    window.removeEventListener("pagehide", dispose);
    await Promise.all([connection.dispose(), listener.then((handle) => handle?.unregister())]);
  };
  window.addEventListener("pagehide", dispose);
  return { ...connection, dispose };
}
