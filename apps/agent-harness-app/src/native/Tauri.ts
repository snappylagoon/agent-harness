import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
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

const QUIT_EVENT = "quit-requested";
const QUIT_COMMAND = "quit";
const FRAME_HEADERS_COMMAND = "frame_headers";

/** Managed desktop has one external native owner; missing reviewed installation never adopts/spawns an unmanaged engine. */
export async function startSidecarConnection(progress: ConnectProgress): Promise<Connection> {
  const connection = await connectWithManagedQuit({
    connect: () => connectManagedDesktop(nativeManagedDesktop(), progress),
    listen: request => listen(QUIT_EVENT, () => { void request().catch(() => console.error("managed_desktop_quit_unconfirmed")); }),
    quit: () => invoke<void>(QUIT_COMMAND),
    beforeDispose: flushLayouts,
  });
  setNative({
    browser: nativeBrowser(),
    computer: nativeComputer(),
    async notify(title, body, onClick) {
      try {
        if (!(await isPermissionGranted()) && (await requestPermission()) !== "granted") {
          return;
        }
        sendNotification({ title, body, silent: true } as Parameters<typeof sendNotification>[0]);
        // Unverified (not run here): the desktop plugin has no click event, so the click is the window coming to the front after the notice.
        if (onClick !== undefined) {
          const once = (): void => {
            window.removeEventListener("focus", once);
            onClick();
          };
          window.addEventListener("focus", once);
          setTimeout(() => window.removeEventListener("focus", once), 30_000);
        }
      } catch {
        // permission denied or the system holds notices back: silent
      }
    },
    openExternal: (target) => openUrl(target),
    async openPath(path) {
      await openPath(path);
      return true;
    },
    // The dialog plugin returns paths, which the page cannot read without a file-system plugin; the webview's own file input gives File objects.
    pickFiles: pickFilesWithInput,
    // Unverified (not run here): the window's badge count, guarded because not every platform or version has it (the title carries the count anyway).
    async setBadge(count) {
      const shellWindow = getCurrentWindow() as unknown as { setBadgeCount?: (count?: number) => Promise<void> };
      await shellWindow.setBadgeCount?.(count > 0 ? count : undefined);
    },
    // the shell reads the response headers of a loopback page (std TCP, no new crate): the webview cannot, and a refused frame still fires `load`
    frameHeaders: (url) => invoke<[string, string][]>(FRAME_HEADERS_COMMAND, { url }),
    // the system folder dialog gives the path, which is all the engine (on this machine) needs
    async pickFolder() {
      const chosen = await open({ directory: true, multiple: false, title: "Choose a folder for the file tools" });
      return typeof chosen === "string" ? chosen : null;
    },
    // a question of the model asks for a folder or a file: the same system dialog, which gives the path (the plugin's `dialog:allow-open` permission covers both)
    async pickPath(options) {
      const chosen = await open({ directory: options.kind === "folder", multiple: false, ...(options.title === undefined ? {} : { title: options.title }), ...(options.defaultPath === undefined ? {} : { defaultPath: options.defaultPath }) });
      return typeof chosen === "string" ? chosen : null;
    },
  });
  // Closing the page/parent only detaches its SDK and private event channel. Explicit native shutdown owns process exit.
  window.addEventListener("pagehide", () => void connection.dispose());
  return connection;
}
