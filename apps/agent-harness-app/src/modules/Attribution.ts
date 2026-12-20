import { recordPluginCrash } from "../slots/Crashes";
import { UI_ORIGIN_OTHER, UI_ORIGIN_WINDOWS } from "./UiOrigin";


const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ADDRESS = new RegExp(`(?:${escape(UI_ORIGIN_WINDOWS)}|${escape(UI_ORIGIN_OTHER)})/([a-z0-9][a-z0-9_-]*)/[^\\s?#):]+`);

export function pluginOfScript(url: string | null | undefined): string | null {
  return url === undefined || url === null ? null : (ADDRESS.exec(url)?.[1] ?? null);
}

export const pluginOfStack = (stack: unknown): string | null => (typeof stack === "string" ? pluginOfScript(stack) : null);

let installed = false;

export function installAttribution(target: Window = window): () => void {
  if (installed) {
    return () => {};
  }
  installed = true;
  const onError = (event: ErrorEvent): void => {
    const plugin = pluginOfScript(event.filename) ?? pluginOfStack((event.error as { stack?: unknown } | null)?.stack);
    if (plugin !== null) {
      recordPluginCrash(plugin);
    }
  };
  const onRejection = (event: PromiseRejectionEvent): void => {
    const plugin = pluginOfStack((event.reason as { stack?: unknown } | null)?.stack);
    if (plugin !== null) {
      recordPluginCrash(plugin);
    }
  };
  target.addEventListener("error", onError);
  target.addEventListener("unhandledrejection", onRejection);
  return () => {
    target.removeEventListener("error", onError);
    target.removeEventListener("unhandledrejection", onRejection);
    installed = false;
  };
}
