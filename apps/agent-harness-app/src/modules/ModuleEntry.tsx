import { PanePlacement } from "@agent-harness/protocol/PanePlacement";
import { createElement, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { useClient } from "../client/ClientProvider";
import { Spinner } from "@/components/ui/spinner";
import { useTheme } from "../features/theme/ThemeProvider";
import { clearPluginState, readPluginState, writePluginState } from "../lib/PluginState";
import { PANE_STATE_MAX_CHARS, PANE_TITLE_MAX_CHARS, PANE_URL_MAX_CHARS, PaneKind } from "../features/layout/Constants";
import { usePane } from "../features/layout/PaneContext";
import type { PaneContextValue } from "../features/layout/PaneContext";
import { parsePlacement } from "../features/layout/Placement";
import { navigate, useHashPath } from "../router/Router";
import { recordPluginCrash } from "../slots/Crashes";
import type { ModuleView } from "../slots/Narrow";
import { APP_CONTRACT, UiSlot } from "../slots/Slots";
import { hasBundledUiModule, isDesktop, loadUiModule } from "./Loader";
import type { ModuleFactory } from "./Loader";
import { boxKey, boxLifetime, pickFiles, readBox, sameBox, sendBox, updateBox, useBox, useComposerHost } from "./ComposerApi";
import { useSessionLines } from "./ChatLines";
import type { ComposerHost } from "./ComposerApi";
import { scopedClient } from "./ScopedClient";


export type ModuleComposerApi = {
  readonly sessionId: string | null;
  readonly projectId: string | null;
  send(text: string, options?: { readonly files?: readonly File[] }): Promise<void>;
  readonly draft: string;
  setDraft(text: string): void;
  readonly busy: boolean;
  stop(): void;
  readonly model: { readonly id: string | null; readonly label: string | null };
  readonly attachments: readonly { readonly name: string; readonly size: number; readonly type: string }[];
  addAttachments(): Promise<void>;
  removeAttachment(index: number): void;
};

export type ModuleChatApi = {
  readonly items: readonly { readonly kind: "user" | "assistant" | "tool" | "error"; readonly id: string; readonly text: string }[];
  openSession(id: string): void;
  back(): void;
};

export type ModulePaneApi = {
  readonly id: string;
  readonly kind?: string;
  readonly sessionId?: string;
  readonly projectId?: string | null;
  readonly activeSessionId?: string | null;
  readonly terminalId?: string;
  readonly url?: string;
  setUrl(url: string): void;
  openAtTurn(sessionId: string, turnId: string): void;
  readonly state: { get(): unknown; set(value: unknown): void };
  setTitle(text: string): void;
  close(): void;
  open(options: { readonly entry: string; readonly placement?: string }): void;
};

export type ModuleApi = {
  readonly composer?: ModuleComposerApi;
  readonly pane?: ModulePaneApi;
  readonly chat?: ModuleChatApi;
  readonly contract: number;
  readonly client: Readonly<Record<string, unknown>>;
  navigate(to: string): void;
  toast(message: string, kind?: "info" | "error"): void;
  readonly theme: { readonly mode: "light" | "dark" };
  readonly store: { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void };
};

function guarded<A extends unknown[], R>(plugin: string, fn: (...args: A) => R): (...args: A) => R | undefined {
  return (...args) => {
    try {
      return fn(...args);
    } catch (error) {
      recordPluginCrash(plugin);
      console.error(`UI plugin "${plugin}": a call it made failed`, error);
      return undefined;
    }
  };
}

type LiveApis = { readonly composer?: ModuleComposerApi; readonly chat?: ModuleChatApi; readonly pane?: ModulePaneApi };

export function paneApiFor(plugin: string, entryId: string, pane: PaneContextValue): ModulePaneApi {
  const key = `pane.${entryId.slice(entryId.indexOf("/") + 1)}`;
  return {
    id: pane.paneId ?? "",
    ...(pane.ref === null ? {} : { kind: pane.ref.kind }),
    ...(pane.sessionId === null ? {} : { sessionId: pane.sessionId }),
    ...(pane.projectId === undefined ? {} : { projectId: pane.projectId }),
    ...(pane.activeSessionId === undefined ? {} : { activeSessionId: pane.activeSessionId }),
    ...(pane.ref?.terminalId == null ? {} : { terminalId: pane.ref.terminalId }),
    ...(pane.ref?.url == null ? {} : { url: pane.ref.url }),
    setUrl: guarded(plugin, (url: string) => (pane.ref?.kind === PaneKind.Browser ? pane.actions?.setUrl(String(url).slice(0, PANE_URL_MAX_CHARS)) : undefined)) as ModulePaneApi["setUrl"],
    openAtTurn: guarded(plugin, (sessionId: string, turnId: string) => navigate(`/sessions/${encodeURIComponent(sessionId)}?turn=${encodeURIComponent(turnId)}`)) as ModulePaneApi["openAtTurn"],
    state: {
      get: guarded(plugin, () => readPluginState<unknown>(plugin, key)) as ModulePaneApi["state"]["get"],
      set: guarded(plugin, (value: unknown) => {
        const size = JSON.stringify(value)?.length ?? 0;
        if (size > PANE_STATE_MAX_CHARS) {
          console.warn(`UI plugin "${plugin}": pane state not saved, it is ${size} characters and the limit is ${PANE_STATE_MAX_CHARS}`);
          return;
        }
        writePluginState(plugin, key, value);
      }) as ModulePaneApi["state"]["set"],
    },
    setTitle: guarded(plugin, (text: string) => pane.actions?.setTitle(String(text).slice(0, PANE_TITLE_MAX_CHARS))) as ModulePaneApi["setTitle"],
    close: guarded(plugin, () => pane.actions?.close()) as ModulePaneApi["close"],
    open: guarded(plugin, (options: { readonly entry: string; readonly placement?: string }) => {
      const placement = options.placement === undefined ? PanePlacement.Beside : parsePlacement(options.placement);
      if (placement !== null && typeof options.entry === "string" && options.entry !== "") {
        pane.actions?.openPlugin(`${entryId.slice(0, entryId.indexOf("/"))}/${options.entry}`, placement);
      }
    }) as ModulePaneApi["open"],
  };
}

export function composerApiFor(plugin: string, host: ComposerHost, box: { readonly draft: string; readonly files: readonly File[] }): ModuleComposerApi {
  const { ctx } = host;
  const key = boxKey(ctx.sessionId);
  const setFiles = (files: readonly File[]): void => updateBox(key, (current) => ({ ...current, files }));
  const send = guarded(plugin, async (text: string, options?: { readonly files?: readonly File[] }) => {
    await sendBox(key, text, options?.files ?? readBox(key).files, ctx.send);
  });
  return {
    sessionId: ctx.sessionId ?? null,
    projectId: host.projectId,
    send: async (text, options) => void (await send(text, options)),
    draft: box.draft,
    setDraft: guarded(plugin, (text: string) => updateBox(key, (current) => ({ ...current, draft: text }))) as ModuleComposerApi["setDraft"],
    busy: ctx.running,
    stop: guarded(plugin, () => ctx.stop?.()) as ModuleComposerApi["stop"],
    model: host.model,
    attachments: box.files.map((file) => ({ name: file.name, size: file.size, type: file.type })),
    addAttachments: async () => { const lifetime = boxLifetime(key); const files = await pickFiles(); if (sameBox(key, lifetime)) updateBox(key, (current) => ({ ...current, files: [...current.files, ...files] })); },
    removeAttachment: guarded(plugin, (index: number) => { const target = box.files[index]; setFiles(readBox(key).files.filter((file) => file !== target)); }) as ModuleComposerApi["removeAttachment"],
  };
}

export function apiFor(plugin: string, mode: () => "light" | "dark", client: unknown, scopes: readonly string[], live: () => LiveApis = () => ({})): ModuleApi {
  return {
    get composer() {
      return live().composer;
    },
    get chat() {
      return live().chat;
    },
    get pane() {
      return live().pane;
    },
    contract: APP_CONTRACT,
    client: scopedClient(client, scopes, plugin),
    navigate: guarded(plugin, (to: string) => navigate(to)) as ModuleApi["navigate"],
    toast: guarded(plugin, (message: string, kind: "info" | "error" = "info") => void (kind === "error" ? toast.error(message) : toast(message))) as ModuleApi["toast"],
    get theme() {
      return { mode: mode() };
    },
    store: {
      get: (key) => (readPluginState<string>(plugin, `store.${key}`) ?? null),
      set: guarded(plugin, (key: string, value: string) => writePluginState(plugin, `store.${key}`, value)) as ModuleApi["store"]["set"],
      remove: guarded(plugin, (key: string) => clearPluginState(plugin, `store.${key}`)) as ModuleApi["store"]["remove"],
    },
  };
}

export const MODULE_UNAVAILABLE = "Module plugins need the desktop app";

export function ModuleUnavailable({ plugin }: { plugin: string }) {
  return (
    <p role="status" data-ui-module-unavailable={plugin} className="text-sm text-muted-foreground">
      {MODULE_UNAVAILABLE}
    </p>
  );
}

type Loaded = { readonly state: "loading" } | { readonly state: "ready"; readonly factory: ModuleFactory } | { readonly state: "failed"; readonly error: Error };

function Ready({ plugin, factory, scopes, entryId, slot }: { plugin: string; factory: ModuleFactory; scopes: readonly string[]; entryId: string; slot: string }) {
  const client = useClient();
  const { resolved } = useTheme();
  const latest = useRef(resolved);
  latest.current = resolved;
  const host = useComposerHost();
  const box = useBox(boxKey(host?.ctx.sessionId));
  const pane = usePane();
  const route = /^\/sessions\/([^/?#]+)/.exec(useHashPath())?.[1] ?? null;
  const lines = useSessionLines(pane.paneId !== null ? pane.sessionId : (host?.ctx.sessionId ?? route));
  const liveRef = useRef<LiveApis>({});
  liveRef.current = {
    ...(host === null ? {} : { composer: composerApiFor(plugin, host, box) }),
    ...(slot === UiSlot.AppPane && pane.paneId !== null ? { pane: paneApiFor(plugin, entryId, pane) } : {}),
    chat: {
      items: lines,
      openSession: guarded(plugin, (id: string) => navigate(`/sessions/${id}`)) as ModuleChatApi["openSession"],
      back: guarded(plugin, () => window.history.back()) as ModuleChatApi["back"],
    },
  };
  const api = useMemo(() => apiFor(plugin, () => latest.current, client, scopes, () => liveRef.current), [plugin, client, scopes.join(",")]);
  const made = useMemo(() => (factory as (given: ModuleApi) => unknown)(api), [factory, api]);
  const body = typeof made === "function" ? createElement(made as () => ReactNode) : (made as ReactNode);
  return (
    <div className={`ui-plugin-${plugin}`} data-ui-module={plugin}>
      {body}
    </div>
  );
}

function Loading({ title, plugin, view, exportName, entryId, slot }: { title: string; plugin: string; view: ModuleView; exportName: string; entryId: string; slot: string }) {
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  useEffect(() => {
    let alive = true;
    loadUiModule(view, exportName).then(
      (factory) => alive && setLoaded({ state: "ready", factory }),
      (error: unknown) => alive && setLoaded({ state: "failed", error: error instanceof Error ? error : new Error(String(error)) }),
    );
    return () => {
      alive = false;
    };
  }, [view, exportName]);
  if (loaded.state === "failed") {
    throw loaded.error;
  }
  if (loaded.state === "loading") {
    return (
      <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground" data-ui-module-loading={plugin}>
        <Spinner />
        <span>Loading {title}</span>
      </div>
    );
  }
  return <Ready plugin={plugin} factory={loaded.factory} scopes={view.scope} entryId={entryId} slot={slot} />;
}

export function ModuleEntry({ title, view, exportName, entryId, slot }: { title: string; view: ModuleView; exportName: string; entryId: string; slot: string }) {
  if (!isDesktop() && !hasBundledUiModule(view)) {
    return <ModuleUnavailable plugin={view.plugin} />;
  }
  return <Loading key={view.hash} title={title} plugin={view.plugin} view={view} exportName={exportName} entryId={entryId} slot={slot} />;
}
