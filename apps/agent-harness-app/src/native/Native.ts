import type { BrowserAdapter } from "../features/browser/Contract";
import type { ComputerAdapter } from "../features/computer/Automation";
// What the UI asks of the operating system, behind one small interface. A plain page gets the browser's own behaviour; the Tauri
// connection (native/Tauri.ts) replaces it with notifications, the opener and file dialogs of the shell plugins. Screens import
// these functions and never a Tauri package, so they run and are tested in a browser and in demo mode.

/** What a path dialog is told: folder or file (the engine's `path` question kinds), the dialog's title and where it starts. */
export type PickPathOptions = { readonly kind: "folder" | "file"; readonly title?: string; readonly defaultPath?: string };

export type Native = {
  /** Bridge-free desktop content adapter, absent in a plain web build. */
  browser?: BrowserAdapter;
  /** The computer action shell (Windows read engine), absent in a plain web build. */
  computer?: ComputerAdapter;
  /** A system notification (the approval queue calls this when something new waits). */
  notify(title: string, body: string, onClick?: () => void): Promise<void>;
  /** Open a link outside the app, after the person confirmed it. */
  openExternal(url: string): Promise<void>;
  /** Show a folder or file in the system file manager. False when this build cannot (a plain page): the caller then shows the path. */
  openPath(path: string): Promise<boolean>;
  /** A file picker for attachments: the chosen files (the page uploads their bytes) or, from a dialog that gives only paths, the paths. */
  pickFiles(): Promise<readonly (File | string)[]>;
  /**
   * A folder picker: the chosen folder's absolute path, null when the person cancelled. Left out where the build has no such dialog (a plain page: the
   * caller asks for the path to be typed, and the path is the engine's machine's, not the page's).
   */
  pickFolder?(): Promise<string | null>;
  /**
   * A folder or file picker for a question of the model (`path`): the chosen absolute path, null when the person cancelled. Left out where the build has no such dialog
   * (a plain page): the person types the path.
   */
  pickPath?(options: PickPathOptions): Promise<string | null>;
  /** The count on the app icon (sessions that wait on a person). Left out where the build has none (a plain page): nothing happens. */
  setBadge?(count: number): Promise<void>;
  /**
   * The `x-frame-options` and `content-security-policy` response headers (name lowercase, value as sent) of a loopback http page, read by the shell: the webview
   * cannot read them across origins, and an iframe that refuses framing still fires `load`. Left out where the build cannot (a plain page): the pane then
   * has only its load timer.
   */
  frameHeaders?(url: string): Promise<readonly (readonly [string, string])[]>;
};

/** The browser file input: in a webview it gives `File` objects the page can read, which the SDK can upload; a dialog that returns paths cannot (no file-system plugin). */
export function pickFilesWithInput(): Promise<readonly File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.onchange = () => resolve(Array.from(input.files ?? []));
    input.oncancel = () => resolve([]);
    input.click();
  });
}

const browserNative: Native = {
  async notify(title, body, onClick) {
    try {
      if (typeof Notification === "undefined") {
        return;
      }
      if (Notification.permission === "default") {
        await Notification.requestPermission();
      }
      if (Notification.permission === "granted") {
        const notice = new Notification(title, { body, silent: true });
        if (onClick !== undefined) {
          notice.onclick = () => {
            window.focus();
            onClick();
          };
        }
      }
    } catch {
      // denied, or held back by the system (Focus Assist): the notice is lost, never an error
    }
  },
  async openExternal(url) {
    window.open(url, "_blank", "noopener,noreferrer");
  },
  async openPath() {
    return false;
  },
  pickFiles: pickFilesWithInput,
};

let current: Native = browserNative;

export const native = {
  browser: (): BrowserAdapter | undefined => current.browser,
  computer: (): ComputerAdapter | undefined => current.computer,
  notify: (title: string, body: string, onClick?: () => void): Promise<void> => current.notify(title, body, onClick),
  openExternal: (url: string): Promise<void> => current.openExternal(url),
  openPath: (path: string): Promise<boolean> => current.openPath(path),
  pickFiles: (): Promise<readonly (File | string)[]> => current.pickFiles(),
  /** The app icon's badge count; a no-op where the build has none. */
  setBadge: async (count: number): Promise<void> => current.setBadge?.(count),
  /** The framing headers of a loopback page; null where this build cannot read them or the read failed (the pane falls back to its timer). */
  frameHeaders: async (url: string): Promise<readonly (readonly [string, string])[] | null> => {
    try {
      return (await current.frameHeaders?.(url)) ?? null;
    } catch {
      return null;
    }
  },
  /** Whether this build has a folder dialog (a plain page has none: the path is typed). */
  canPickFolder: (): boolean => current.pickFolder !== undefined,
  /** Whether this build has a dialog that picks a folder or a file path (a plain page has none: the path is typed). */
  canPickPath: (): boolean => current.pickPath !== undefined,
  /** The chosen path, null when the person cancelled; null too where there is no dialog (see `canPickPath`). */
  pickPath: async (options: PickPathOptions): Promise<string | null> => (await current.pickPath?.(options)) ?? null,
  /** The chosen folder's path, null when the person cancelled; null too where there is no dialog (see `canPickFolder`). */
  pickFolder: async (): Promise<string | null> => (await current.pickFolder?.()) ?? null,
};

/** Replace the implementation (Tauri at start-up, a fake in a test). Returns a function that restores the previous one. */
export function setNative(next: Native): () => void {
  const previous = current;
  current = next;
  return () => {
    current = previous;
  };
}
