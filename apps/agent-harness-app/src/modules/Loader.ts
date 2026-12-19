import type { ModuleView } from "../slots/Narrow";
import { uiOriginFor } from "./UiOrigin";

// Loads a plugin's code module (docs/specs/UI_PLUGINS_PLAN.md 4.3). The file is served by the shell's `agh-ui` scheme; the app imports it as an ES module and
// links its stylesheet. The import is cached by `plugin|file|hash`: a changed file has a new hash, so it is imported again and the old module's state is
// not reused. Only the desktop app loads modules; a browser window shows a notice (the web build has no scheme handler).

/** The module as imported: its exports. */
export type ModuleNamespace = Readonly<Record<string, unknown>>;
/** What a module's factory is: it takes the entry's `api` and returns a node or a component. */
export type ModuleFactory = (api: never) => unknown;

type Runtime = { importer: (url: string) => Promise<ModuleNamespace>; desktop: () => boolean };

const defaults = (): Runtime => ({
  importer: (url) => import(/* @vite-ignore */ url) as Promise<ModuleNamespace>,
  desktop: () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window,
});
let runtime = defaults();

/** Tests replace the importer and the desktop check. */
export const configureLoader = (given: Partial<Runtime>): void => void (runtime = { ...runtime, ...given });
export const resetLoader = (): void => {
  runtime = defaults();
  forgetAll();
};

export const isDesktop = (): boolean => runtime.desktop();

/** The address of a module file: `<origin>/<plugin>/<file>?v=<hash>`. */
export const moduleUrl = (view: ModuleView, file: string): string => `${uiOriginFor(navigator.userAgent)}/${view.plugin}/${file}?v=${view.hash}`;

const imports = new Map<string, Promise<ModuleNamespace>>();
const bundled = new Map<string, () => Promise<ModuleNamespace>>();
const keyOf = (view: ModuleView): string => `${view.plugin}|${view.file}|${view.hash}`;
const bundledKeyOf = (plugin: string, file: string): string => `${plugin}|${file}`;

/** Register a bundled core plugin's isolated UI module loader so it loads without the desktop `agh-ui://` scheme. */
export function registerBundledUiModule(plugin: string, file: string, load: () => Promise<ModuleNamespace>): void {
  bundled.set(bundledKeyOf(plugin, file), load);
}

/** True when `view` is served by a registered bundled core plugin UI module. */
export function hasBundledUiModule(view: Pick<ModuleView, "plugin" | "file">): boolean {
  return bundled.has(bundledKeyOf(view.plugin, view.file));
}

function ensureCss(view: ModuleView): void {
  const links = [...document.querySelectorAll<HTMLLinkElement>(`link[data-ui-plugin="${view.plugin}"]`)];
  const wanted = view.css === undefined ? null : `${view.css}|${view.hash}`;
  for (const link of links) {
    if (link.dataset["uiKey"] !== wanted) {
      link.remove();
    }
  }
  if (wanted !== null && !links.some((link) => link.dataset["uiKey"] === wanted)) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = moduleUrl(view, view.css!);
    link.dataset["uiPlugin"] = view.plugin;
    link.dataset["uiKey"] = wanted;
    try {
      document.head.append(link);
    } catch (error) {
      console.warn(`UI plugin "${view.plugin}": its stylesheet could not be linked`, error);
    }
  }
}

/** The factory the module exports as `exportName`: the import runs once for each file and hash; a failed import is forgotten so Retry tries again. */
export async function loadUiModule(view: ModuleView, exportName = "default"): Promise<ModuleFactory> {
  const key = keyOf(view);
  let pending = imports.get(key);
  if (pending === undefined) {
    const loadBundled = bundled.get(bundledKeyOf(view.plugin, view.file));
    if (loadBundled !== undefined) {
      pending = loadBundled();
    } else {
      ensureCss(view);
      pending = runtime.importer(moduleUrl(view, view.file));
    }
    imports.set(key, pending);
    pending.catch(() => imports.delete(key));
  }
  const found = (await pending)[exportName];
  if (typeof found !== "function") {
    throw new Error(`module "${view.plugin}" does not export "${exportName}" as a function`);
  }
  return found as ModuleFactory;
}

function forgetAll(): void {
  imports.clear();
  for (const link of document.querySelectorAll("link[data-ui-plugin]")) {
    link.remove();
  }
}

/** Keep only what `current` still serves: the css of a plugin that left, and imports of files or hashes that are gone, are dropped. */
export function retainModules(current: readonly ModuleView[]): void {
  const keys = new Set(current.map(keyOf));
  for (const key of [...imports.keys()]) {
    if (!keys.has(key)) {
      imports.delete(key);
    }
  }
  const plugins = new Set(current.map((view) => view.plugin));
  for (const link of document.querySelectorAll<HTMLLinkElement>("link[data-ui-plugin]")) {
    if (!plugins.has(link.dataset["uiPlugin"] ?? "")) {
      link.remove();
    }
  }
}
