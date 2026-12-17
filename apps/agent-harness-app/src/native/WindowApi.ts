/** The part of the Tauri window the custom frame uses. The real one loads the Tauri API on first use, so the browser build never imports it. */
export type WindowApi = {
  isDecorated(): Promise<boolean>;
  isMaximized(): Promise<boolean>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  /** Call `listener` after each resize (a maximize, a restore and a snap resize the window too). Gives the function that stops it. */
  onResized(listener: () => void): Promise<() => void>;
  /** Ask the app to quit: the same event the tray's Quit item sends (`quit-requested`), so the managed quit path runs. */
  quit(): Promise<void>;
};

const QUIT_EVENT = "quit-requested";

/** Whether the Tauri runtime is present (the browser, the demo and the tests have none). */
export const hasTauriWindow = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The window of this webview, or null where there is no Tauri runtime. */
export function tauriWindowApi(): WindowApi | null {
  if (!hasTauriWindow()) return null;
  const current = async () => (await import("@tauri-apps/api/window")).getCurrentWindow();
  return {
    isDecorated: async () => (await current()).isDecorated(),
    isMaximized: async () => (await current()).isMaximized(),
    minimize: async () => (await current()).minimize(),
    toggleMaximize: async () => (await current()).toggleMaximize(),
    close: async () => (await current()).close(),
    onResized: async (listener) => (await current()).onResized(() => listener()),
    quit: async () => (await import("@tauri-apps/api/event")).emit(QUIT_EVENT),
  };
}
