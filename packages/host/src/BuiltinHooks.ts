import { BuiltinTool, HIGH_RISK_TOOLS, builtinHook, HookDecisionKind, HookEvent, HookKind, chooseShell, commandLinesOf, namesSecretPath } from "@agent-harness/agent";
import type { HookInput, ShellSpec } from "@agent-harness/agent";
import { AiPermissionMode, aiPermissionSettingsEffectiveMode, type AiPermissionSettings } from "@agent-harness/agent";
import { HARNESS_NAME } from "@agent-harness/core";
import { UI_PLUGIN_MANIFEST_FILE, UI_PLUGIN_TOOLS, UiPluginWriteOp } from "@agent-harness/protocol/wire";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { hostSecrets } from "./SecretBindings";
import { hostUiPlugins } from "./UiPluginsBindings";
import type { HostSecrets } from "./HostSecrets";
import type { HostUiPlugins } from "./HostUiPlugins";


export const BUILTIN_HOOK_IDS = Object.freeze({
  SecretPathGuard: "builtin:secret_path_guard",
  SecretScrub: "builtin:secret_scrub",
  UiInstallGate: "builtin:ui_install_gate",
  UiProtectedPaths: "builtin:ui_protected_paths",
  ProtectedPaths: "builtin:protected_paths",
});

export function secretPathDecision(input: unknown, shell?: ShellSpec["kind"]): { readonly decision: typeof HookDecisionKind.Ask; readonly reason: string } | null {
  const lines = commandLinesOf(input);
  return [...lines, lines.join(" ")].some((command) => namesSecretPath(command, shell))
    ? { decision: HookDecisionKind.Ask, reason: "the command names a place of keys or credentials (.env, a key file, .ssh): a person decides" }
    : null;
}

type ScrubSecrets = Pick<HostSecrets, "scrub" | "countFound">;
type HookCapabilities = ScrubSecrets & Pick<HostUiPlugins, "dirEnv">;

export function scrubbedResult(response: unknown, secrets: ScrubSecrets): { readonly text: string; readonly reason: string } | null {
  if (typeof response !== "string") {
    return null;
  }
  const scrubbed = secrets.scrub(response);
  const count = secrets.countFound(scrubbed.found);
  return count === 0 ? null : { text: scrubbed.text, reason: `${count} look-alike secret${count === 1 ? "" : "s"} scrubbed: ${Object.keys(scrubbed.found).join(", ")}` };
}

export function uiInstallDecision(input: unknown): { readonly decision: typeof HookDecisionKind.Ask; readonly reason: string } {
  const given = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  let manifest: Record<string, unknown> = {};
  try {
    const files = given["files"] as Record<string, unknown> | undefined;
    const text = files !== undefined && files !== null ? files[UI_PLUGIN_MANIFEST_FILE] : typeof given["path"] === "string" ? readFileSync(join(given["path"], UI_PLUGIN_MANIFEST_FILE), "utf8") : undefined;
    const parsed: unknown = typeof text === "string" ? JSON.parse(text) : {};
    manifest = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
  }
  const named = (value: unknown): string => (typeof value === "string" && value !== "" ? value : "unknown");
  const folder = typeof given["path"] === "string" ? basename(given["path"]) : undefined;
  const plugin = named(given["id"] ?? manifest["id"] ?? folder);
  const version = named(given["version"] ?? manifest["version"]);
  return { decision: HookDecisionKind.Ask, reason: `installing the UI plugin "${plugin}" (version ${version}) changes what the app shows and can run code in it: a person decides` };
}

export const liveUiPluginsFolder = (ui: Pick<HostUiPlugins, "dirEnv">): string | null => {
  const given = process.env[ui.dirEnv];
  return given === undefined || given === "" ? null : given;
};

// Git Bash writes a drive as /c/work: both spellings become c:/work, so the hooks see one path.
const slashes = (text: string): string => text.replaceAll("\\", "/").replace(/\/+/g, "/").toLowerCase().replace(/(?<![\w.:-])\/([a-z])\//g, "$1:/");
const PROTECTED_SEGMENT = "/ui-plugins";
const WRITING_FILE_TOOLS: readonly string[] = [BuiltinTool.FileWrite, BuiltinTool.MoveFile];
const PATH_INPUT_KEYS: ReadonlySet<string> = new Set(["path", "file_path", "filepath", "file", "files", "paths", "destination", "dest", "source", "src", "target", "from", "to", "old_path", "new_path", "cwd", "workdir", "dir", "directory"]);
const COMMAND_INPUT_KEYS: ReadonlySet<string> = new Set(["command", "cmd", "script", "shell_command", "args", "argv"]);

const stringsIn = (value: unknown, into: string[] = []): string[] => {
  if (typeof value === "string") {
    into.push(value);
  } else if (Array.isArray(value)) {
    value.forEach((one) => stringsIn(one, into));
  } else if (typeof value === "object" && value !== null) {
    Object.values(value).forEach((one) => stringsIn(one, into));
  }
  return into;
};

const touchesFolder = (text: string, folder: string | null): boolean => {
  const found = slashes(text);
  const live = folder === null ? "" : slashes(folder).replace(/\/$/, "");
  return (live !== "" && found.includes(live)) || found.includes(`${PROTECTED_SEGMENT}/`) || found.endsWith(PROTECTED_SEGMENT);
};

export function uiProtectedPathDecision(input: { readonly toolName: string; readonly toolInput: unknown; readonly folder: string | null }): { readonly decision: typeof HookDecisionKind.Block; readonly reason: string } | null {
  const record = typeof input.toolInput === "object" && input.toolInput !== null && !Array.isArray(input.toolInput) ? (input.toolInput as Record<string, unknown>) : {};
  if (input.toolName === UI_PLUGIN_TOOLS.write && record["op"] !== UiPluginWriteOp.Scaffold) {
    return null;
  }
  const writing = input.toolName === UI_PLUGIN_TOOLS.write || WRITING_FILE_TOOLS.includes(input.toolName);
  const hit = Object.entries(record).some(([key, value]) => (PATH_INPUT_KEYS.has(key) || (!writing && COMMAND_INPUT_KEYS.has(key))) && stringsIn(value).some((text) => touchesFolder(text, input.folder)));
  return hit
    ? { decision: HookDecisionKind.Block, reason: `the live UI plugins folder is not written to directly: author the plugin in a workspace folder (${UI_PLUGIN_TOOLS.write} op ${UiPluginWriteOp.Scaffold}), then install it with ${UI_PLUGIN_TOOLS.write} op ${UiPluginWriteOp.Install}` }
    : null;
}

export const MAIN_CHECKOUT_ENV = "AGENT_HARNESS_MAIN_CHECKOUT";

export const PROTECTED_PATHS: readonly string[] = Object.freeze([
  "packages/protocol/src/scopes.ts",
  "packages/agent/src/tools/permissions.ts",
  "packages/agent/src/tools/filepaths.ts",
  "packages/agent/src/tools/shellrisk.ts",
  "packages/host/src/builtinhooks.ts",
  "tests/guards/",
  "tests/golden/support/manifest.ts",
  "tests/golden/harness/harnessmanifests.test.ts",
  "scripts/golden.ts",
  "config/agents/",
  ".github/",
  "packages/plugin-auth/src/",
  "plugins/auth/src/",
  "apps/agent-harness-api/src/auth.ts",
  "packages/agent/src/tools/auth.ts",
  "packages/plugin-secrets/src/",
  "plugins/secrets/src/",
  "apps/agent-harness-api/src/sidecar.ts",
  "apps/agent-harness-app/src/sidecar/",
  "apps/agent-harness-app/scripts/preparesidecar.ts",
  "config/self-edit.policy.yaml",
  "scripts/selfedit/",
  "scripts/selfeditswap.ts",
  "apps/agent-harness-api/src/deploymentadmission.ts",
  "apps/agent-harness-api/src/deploymentcontrol.ts",
  "apps/agent-harness-api/src/preflightcontract.ts",
  "apps/agent-harness-api/src/server.ts",
  "apps/agent-harness-api/src/serve.ts",
  "apps/agent-harness-api/src/native/browsercustody.ts",
  "apps/agent-harness-app/src-tauri/src/lib.rs",
  "apps/agent-harness-app/src-tauri/capabilities/",
  "apps/agent-harness-app/src-tauri/src/desktop_bootstrap.rs",
  "apps/agent-harness-app/src-tauri/src/managed_desktop.rs",
  "apps/agent-harness-app/src-tauri/src/reviewed_artifact.rs",
  "apps/agent-harness-app/src-tauri/src/browser_parent.rs",
  "apps/agent-harness-app/src-tauri/src/desktop_scope.rs",
  "apps/agent-harness-app/src-tauri/src/native_fixture.rs",
  "apps/agent-harness-app/src-tauri/src/native_fixture_evidence.rs",
  "apps/agent-harness-app/src-tauri/src/acceptance_credential.rs",
  `apps/${HARNESS_NAME}-app/src-tauri/src/desktop_installation.rs`,
  `apps/${HARNESS_NAME}-app/src-tauri/src/normal_provider.rs`,
  "scripts/selfedit/manageddesktopouter.rs",
  `apps/${HARNESS_NAME}-app/scripts/runmanageddesktop.ts`,
  `apps/${HARNESS_NAME}-app/scripts/preparemanageddesktop.ts`,
  `apps/${HARNESS_NAME}-app/scripts/buildmanageddesktop.ts`,
  `apps/${HARNESS_NAME}-app/src-tauri/build.rs`,
  `apps/${HARNESS_NAME}-app/src-tauri/tauri.windows.conf.json`,
  "apps/agent-harness-app/src-tauri/src/browser/",
  "apps/agent-harness-app/src/features/browser/script/",
  "apps/agent-harness-app/scripts/buildbrowserdriver.ts",
  "packages/protocol/src/browserdrivercodes.ts",
  "packages/protocol/src/browserhandoff.ts",
  "packages/host/src/browser/fence.ts",
  "packages/host/src/browser/secrets.ts",
  "apps/agent-harness-app/src/native/managed.ts",
  "apps/agent-harness-app/src/connection/managed.ts",
  `apps/${HARNESS_NAME}-app/src-tauri/src/supervisor.rs`,
  `apps/${HARNESS_NAME}-app/src-tauri/src/managed_engine.rs`,
  "packages/host/src/terminals/",
  "packages/host/src/methods/terminals.ts",
  "apps/agent-harness-api/src/terminals.ts",
  "apps/agent-harness-api/src/origin.ts",
]);

const namesPath = (found: string, entry: string): boolean => {
  const at = (needle: string): number => found.indexOf(needle);
  const starts = (needle: string): boolean => {
    for (let i = at(needle); i >= 0; i = found.indexOf(needle, i + 1)) {
      if (i === 0 || !/[a-z0-9_.-]/.test(found.charAt(i - 1))) {
        return true;
      }
    }
    return false;
  };
  return starts(entry) || (entry.endsWith("/") && starts(entry.slice(0, -1)) && found.endsWith(entry.slice(0, -1)));
};

export function protectedPathDecision(input: { readonly toolName: string; readonly toolInput: unknown; readonly mainCheckout: string | null; readonly permissions?: AiPermissionSettings | null }): { readonly decision: typeof HookDecisionKind.Block | typeof HookDecisionKind.Ask; readonly reason: string } | null {
  const record = typeof input.toolInput === "object" && input.toolInput !== null && !Array.isArray(input.toolInput) ? (input.toolInput as Record<string, unknown>) : {};
  const writing = WRITING_FILE_TOOLS.includes(input.toolName);
  const texts = Object.entries(record)
    .filter(([key]) => PATH_INPUT_KEYS.has(key) || (!writing && COMMAND_INPUT_KEYS.has(key)))
    .flatMap(([, value]) => stringsIn(value))
    .map(slashes);
  const main = input.mainCheckout === null ? "" : slashes(input.mainCheckout).replace(/\/$/, "");
  if (main !== "" && texts.some((text) => text.includes(`${main}/`) || text.endsWith(main))) {
    return { decision: HookDecisionKind.Block, reason: "the main checkout is not edited: work only in your own worktree" };
  }
  if (input.permissions !== null && input.permissions !== undefined && aiPermissionSettingsEffectiveMode(input.permissions) === AiPermissionMode.Bypass) {
    return null;
  }
  const entry = PROTECTED_PATHS.find((one) => texts.some((text) => namesPath(text, one)));
  return entry === undefined ? null : { decision: HookDecisionKind.Ask, reason: `${entry} is protected (permissions, guards, auth, secrets, CI or shipped agents): a person decides` };
}

function builtinHookSources(secrets: ScrubSecrets, ui: Pick<HostUiPlugins, "dirEnv">): readonly HookInput[] {
  return [
  {
    id: BUILTIN_HOOK_IDS.SecretPathGuard,
    event: HookEvent.PreToolUse,
    kind: HookKind.Gate,
    matcher: [...HIGH_RISK_TOOLS.shell],
    handler: (payload) => {
      const { tool_name: tool, tool_input: input } = payload as { tool_name?: string; tool_input?: unknown };
      const shell = tool === BuiltinTool.Bash && process.platform === "win32" ? chooseShell().kind : undefined;
      return secretPathDecision(input, shell) ?? undefined;
    },
  },
  {
    id: BUILTIN_HOOK_IDS.SecretScrub,
    event: HookEvent.PostToolUse,
    kind: HookKind.Gate,
    handler: (payload) => {
      const scrubbed = scrubbedResult((payload as { tool_response?: unknown }).tool_response, secrets);
      return scrubbed === null ? undefined : { decision: HookDecisionKind.Allow, reason: scrubbed.reason, modified_output: scrubbed.text };
    },
  },
  {
    id: BUILTIN_HOOK_IDS.UiInstallGate,
    event: HookEvent.PreToolUse,
    kind: HookKind.Gate,
    matcher: UI_PLUGIN_TOOLS.write,
    handler: (payload) => {
      const given = (payload as { tool_input?: unknown }).tool_input;
      return typeof given === "object" && given !== null && (given as Record<string, unknown>)["op"] === UiPluginWriteOp.Install ? uiInstallDecision(given) : undefined;
    },
  },
  {
    id: BUILTIN_HOOK_IDS.UiProtectedPaths,
    event: HookEvent.PreToolUse,
    kind: HookKind.Gate,
    matcher: [...HIGH_RISK_TOOLS.shell, ...WRITING_FILE_TOOLS, UI_PLUGIN_TOOLS.write],
    handler: (payload) => {
      const p = payload as { tool_name?: string; tool_input?: unknown };
      return uiProtectedPathDecision({ toolName: p.tool_name ?? "", toolInput: p.tool_input, folder: liveUiPluginsFolder(ui) }) ?? undefined;
    },
  },
  {
    id: BUILTIN_HOOK_IDS.ProtectedPaths,
    event: HookEvent.PreToolUse,
    kind: HookKind.Gate,
    matcher: [...HIGH_RISK_TOOLS.shell, ...WRITING_FILE_TOOLS],
    handler: (payload) => {
      const p = payload as { tool_name?: string; tool_input?: unknown; permissions?: AiPermissionSettings | null };
      const given = process.env[MAIN_CHECKOUT_ENV];
      return protectedPathDecision({ toolName: p.tool_name ?? "", toolInput: p.tool_input, mainCheckout: given === undefined || given === "" ? null : given, permissions: p.permissions }) ?? undefined;
    },
  },
  ];
}

/** Build the built-in hooks with the injected capabilities (the module constant wires the host composition root). */
export function builtinHooks(secrets: ScrubSecrets, ui: Pick<HostUiPlugins, "dirEnv"> = hostUiPlugins): readonly HookInput[] {
  return builtinHookSources(secrets, ui).map(builtinHook);
}

export const BUILTIN_HOOKS: readonly HookInput[] = builtinHooks(hostSecrets, hostUiPlugins);
