import type { BrowserAdapter } from "../features/browser/Contract";
import type { ComputerAdapter } from "../features/computer/Automation";
import type { NativeRebuild } from "../features/rebuild/Contract";
import type { HookSound, SessionHookNotice } from "@agent-harness/protocol/NotificationKinds";
import { NoticeResult, reportNotice } from "./NoticeResult";

export type PickPathOptions = { readonly kind: "folder" | "file"; readonly title?: string; readonly defaultPath?: string };

export type HookAudio = {
  file(kind: SessionHookNotice): Promise<string | null>;
  importFile(kind: SessionHookNotice): Promise<string | null>;
  play(kind: SessionHookNotice, sound: Exclude<HookSound, "off">, preview: boolean): Promise<void>;
};

export type Native = {
  browser?: BrowserAdapter;
  computer?: ComputerAdapter;
  hookAudio?: HookAudio;
  rebuild?: NativeRebuild;
  notify(title: string, body: string, onClick?: () => void): Promise<void>;
  openExternal(url: string): Promise<void>;
  openPath(path: string): Promise<boolean>;
  pickFiles(): Promise<readonly (File | string)[]>;
  pickFolder?(): Promise<string | null>;
  pickPath?(options: PickPathOptions): Promise<string | null>;
  setBadge?(count: number): Promise<void>;
  frameHeaders?(url: string): Promise<readonly (readonly [string, string])[]>;
};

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
        reportNotice(NoticeResult.Unsupported);
        return;
      }
      if (Notification.permission === "default") {
        await Notification.requestPermission();
      }
      if (Notification.permission !== "granted") {
        reportNotice(NoticeResult.PermissionDenied);
        return;
      }
      const notice = new Notification(title, { body, silent: true });
      if (onClick !== undefined) {
        notice.onclick = () => {
          window.focus();
          onClick();
        };
      }
      reportNotice(NoticeResult.Shown);
    } catch (error) {
      reportNotice(NoticeResult.Failed, error);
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
  hookAudio: (): HookAudio | undefined => current.hookAudio,
  rebuild: (): NativeRebuild | undefined => current.rebuild,
  notify: (title: string, body: string, onClick?: () => void): Promise<void> => current.notify(title, body, onClick),
  openExternal: (url: string): Promise<void> => current.openExternal(url),
  openPath: (path: string): Promise<boolean> => current.openPath(path),
  pickFiles: (): Promise<readonly (File | string)[]> => current.pickFiles(),
  setBadge: async (count: number): Promise<void> => current.setBadge?.(count),
  frameHeaders: async (url: string): Promise<readonly (readonly [string, string])[] | null> => {
    try {
      return (await current.frameHeaders?.(url)) ?? null;
    } catch {
      return null;
    }
  },
  canPickFolder: (): boolean => current.pickFolder !== undefined,
  canPickPath: (): boolean => current.pickPath !== undefined,
  pickPath: async (options: PickPathOptions): Promise<string | null> => (await current.pickPath?.(options)) ?? null,
  pickFolder: async (): Promise<string | null> => (await current.pickFolder?.()) ?? null,
};

export function setNative(next: Native): () => void {
  const previous = current;
  current = next;
  return () => {
    current = previous;
  };
}
