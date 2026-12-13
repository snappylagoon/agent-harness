import { createAiClient, createClient, createEndpointRef } from "@agent-harness/client-sdk";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { documentDir, join, resolveResource } from "@tauri-apps/api/path";
import { open } from "@tauri-apps/plugin-dialog";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";

import type { Connection, ConnectProgress } from "../connection/Connect";
import { flushLayouts } from "../features/layout/LayoutStore";
import { createSwapChannel } from "../connection/Swap";
import { SidecarManager } from "../sidecar/Manager";
import { TauriSpawner } from "../sidecar/TauriSpawner";
import { nativeBrowser } from "./Browser";
import { resolveAgentModel } from "./AgentModel";
import { pickFilesWithInput, setNative } from "./Native";

// The Tauri side of the app, loaded only when the shell is running. Written from the Tauri v2 docs and type-checked against the
// packages' declarations; it has not been run (no Rust toolchain on the machine that wrote it): docs/APP.md, "What was not run".

/** The plugins file the build copies next to the app (src-tauri/tauri.conf.json `bundle.resources`). */
const PLUGINS_RESOURCE = "resources/plugins.yaml";
const LABS_RESOURCE = "resources/model_labs.yaml";
const SYSTEM_PROMPT_RESOURCE = "resources/system_prompt.md";
const PROVIDERS_RESOURCE = "resources/model_providers.yaml";
const WORKSPACES_FOLDER = "Agent Harness";
const QUIT_EVENT = "quit-requested";
const QUIT_COMMAND = "quit";
const ACTIVE_SIDECAR_COMMAND = "active_sidecar";
const FRAME_HEADERS_COMMAND = "frame_headers";
/**
 * The event the supervisor (S2.10, native side) emits when the updated engine binary is ready: payload `{ program }`, the absolute path of the versioned
 * binary. The Rust emit is a pending piece of the supervisor (S2.10): no Rust was added for it here. Unverified; nothing emits it yet (docs/SELF_EDIT.md).
 */
export const SIDECAR_RESTART_EVENT = "sidecar-restart";
export type SidecarRestartPayload = { readonly program: string };

/**
 * The base folder of the sessions' working folders: `Documents/Agent Harness`, where the person can find what the model wrote
 * (`<base>/<session id>`, made when a tool first needs it, so nothing appears in Documents until then). Where the platform gives no
 * Documents folder, `workspaces` in the app data folder.
 */
async function workspacesDir(dataDir: string, override: string | null): Promise<string> {
  if (override !== null) {
    return override;
  }
  try {
    return await join(await documentDir(), WORKSPACES_FOLDER);
  } catch {
    return await join(dataDir, "workspaces");
  }
}

/** `AWS_PROFILE` for the sidecar when `VITE_AWS_PROFILE` was set at start-up; nothing otherwise. */
function awsProfileEnv(profile: string | undefined): Record<string, string> {
  return profile === undefined || profile === "" ? {} : { AWS_PROFILE: profile };
}

export async function startSidecarConnection(progress: ConnectProgress): Promise<Connection> {
  // the shell reports what its launcher overrode (the WebView2 end-to-end run: a clean data folder, a scripted plugins file, the live model); null for a normal start
  const [dataDir, pluginsOverride, workspacesOverride, modelOverride] = await invoke<[string, string | null, string | null, string | null]>("launch_overrides");
  // the versioned binary the last swap activated (the pointer file); null: the sidecar the app ships
  const activeProgram = await invoke<string | null>(ACTIVE_SIDECAR_COMMAND).catch(() => null);
  // the swap channel is made after the endpoint exists; the manager reads it through this late binding
  let swapRef: ReturnType<typeof createSwapChannel> | null = null;
  const manager = new SidecarManager({
    swapPending: () => swapRef?.pending() === true,
    spawner: new TauriSpawner(dataDir),
    env: {
      AGENT_HARNESS_PLUGINS: pluginsOverride ?? (await resolveResource(PLUGINS_RESOURCE)),
      AGENT_HARNESS_MODEL_LABS: await resolveResource(LABS_RESOURCE),
      AGENT_HARNESS_MODEL_PROVIDERS: await resolveResource(PROVIDERS_RESOURCE),
      // the user layer over the two shipped files (edits of models and providers); the engine makes it when the first edit is written
      AGENT_HARNESS_MODELS_USER: await join(dataDir, "models.user.yaml"),
      AGENT_HARNESS_AGENT_MODEL: resolveAgentModel(modelOverride, import.meta.env["VITE_AGENT_MODEL"] as string | undefined),
      // a developer's AWS SSO profile for a Bedrock model (docs/APP.md, "Trying real models"); the shell plugin is not trusted to pass the terminal's AWS_PROFILE on
      ...awsProfileEnv(import.meta.env["VITE_AWS_PROFILE"] as string | undefined),
      // the system prompt the app ships; a `system_prompt.md` in the app data folder replaces it and a `system_prompt.append.md` there adds to it (docs/SYSTEM_PROMPT.md)
      AGENT_HARNESS_SYSTEM_PROMPT: await resolveResource(SYSTEM_PROMPT_RESOURCE),
      AGENT_HARNESS_SYSTEM_PROMPT_DIR: dataDir,
      AGENT_HARNESS_FILES_DIR: await join(dataDir, "files"),
      // the trace store: without it the Trace screen has nothing to show (the host refuses trace_not_configured)
      AGENT_HARNESS_TRACE_DIR: await join(dataDir, "traces"),
      AGENT_HARNESS_WORKSPACES_DIR: await workspacesDir(dataDir, workspacesOverride),
      // the folders the person gave the file tools besides each session's own (docs/PLUGINS.md, "Folders you add"): one small file in the app data folder
      AGENT_HARNESS_WORKSPACE_FOLDERS: await join(dataDir, "workspace-folders.json"),
      // the user's command files (docs/COMMANDS.md): one markdown file per /command; the engine makes the folder when it first runs
      AGENT_HARNESS_COMMANDS_DIR: await join(dataDir, "commands"),
      // the user's agents (docs/AGENTS.md): one *.agent.yaml per agent; the engine makes the folder when it first runs
      AGENT_HARNESS_AGENTS_DIR: await join(dataDir, "agents"),
      // the user's operation prompts (config/prompts/README.md): one op_<operation>.md per overridden prompt; the engine makes the folder when it first runs
      AGENT_HARNESS_PROMPTS_DIR: await join(dataDir, "prompts"),
      // the user's UI contributions (docs/PLUGINS.md, "UI contributions"): manifests dropped here appear in the app; the engine makes the folder when it first runs
      AGENT_HARNESS_UI_DIR: await join(dataDir, "ui"),
      // the UI plugins the agent installs (docs/UI_PLUGINS.md): one folder per plugin, made by the engine when it first runs
      AGENT_HARNESS_UI_PLUGINS_DIR: await join(dataDir, "ui-plugins"),
      AGENT_HARNESS_PLUGIN_OVERRIDES: await join(dataDir, "plugin-overrides.json"),
      // the webview's own origin (http://localhost:1420 in dev, http://tauri.localhost in a build) may call the sidecar: the server sends no CORS header otherwise
      AGENT_HARNESS_CORS_ORIGINS: window.location.origin,
    },
  });
  manager.onStatus(progress);
  const { url, token } = await manager.restart(activeProgram === null ? {} : { program: activeProgram });
  const ref = createEndpointRef({ baseUrl: url, token });
  const client = createClient({ endpoint: ref });
  const ai = createAiClient({ endpoint: ref });
  const swap = createSwapChannel(ref);
  swapRef = swap;
  // Unverified (not compiled or run here). The supervisor's event asks for the replacement: the manager stops the old child, starts the new program and
  // the endpoint ref moves, so the client, the bus and the screens follow. A failed restart ends `failed` and the error goes to the caller (the supervisor rolls back).
  const restartSidecar = async (program: string): Promise<void> => {
    swap.markPending();
    const next = await manager.restart({ program });
    swap.provide({ baseUrl: next.url, token: next.token });
  };
  await listen<SidecarRestartPayload>(SIDECAR_RESTART_EVENT, (event) => void restartSidecar(event.payload.program).catch(() => undefined));

  setNative({
    browser: nativeBrowser(),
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
  });

  const dispose = async (): Promise<void> => {
    // the layout waits 500 ms before it is written: a quit inside that wait keeps it
    flushLayouts();
    await client.close();
    await manager.stop();
  };
  // The tray's Quit asks the page to stop the sidecar first; the Rust side exits on its own after a timeout if the page never answers.
  await listen(QUIT_EVENT, () => void dispose().finally(() => invoke(QUIT_COMMAND)));
  window.addEventListener("pagehide", () => void manager.stop());
  return { mode: "tauri", client, ai, swap, label: url, dispose };
}
