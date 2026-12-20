export type WindowApi = {
  isDecorated(): Promise<boolean>;
  isMaximized(): Promise<boolean>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  onResized(listener: () => void): Promise<() => void>;
  quit(): Promise<void>;
};

const QUIT_EVENT = "quit-requested";

export const hasTauriWindow = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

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
