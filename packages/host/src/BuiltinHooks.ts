import { BuiltinTool, HIGH_RISK_TOOLS, builtinHook, HookDecisionKind, HookEvent, HookKind, commandLinesOf, namesSecretPath } from "@agent-harness/agent";
import type { HookInput, ScriptToolTrust } from "@agent-harness/agent";
import { SCRIPT_TOOL_TRUST } from "@agent-harness/agent";
import { AiPermissionMode, aiPermissionSettingsEffectiveMode, type AiPermissionSettings } from "@agent-harness/agent";
import { HARNESS_NAME, ISSUE_WRITE, IssueState, SCRIPT_TOOL_NAMES, SCRIPT_TOOL_PREFIX } from "@agent-harness/core";
import { countFound, scrubPatterns } from "@agent-harness/plugin-secrets";
import { UI_PLUGINS_DIR_ENV } from "@agent-harness/plugin-ui/Store";
import { UI_PLUGIN_MANIFEST_FILE, UI_PLUGIN_TOOLS, UiPluginWriteOp } from "@agent-harness/protocol/wire";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { CATALOG_DELEGATE_PREFIX } from "./BoundAgent";

/**
 * The hooks the host always runs: guards it owns, built on the hook system (docs/HOOKS.md) instead of a special case in the loop.
 * Each one names, by its matcher, the calls that invoke it; a call it does not match never reaches it. They are registered first
 * (the host's shared dispatcher runs before an agent's or a run's), fail closed, and do not count against a turn's hook cap.
 *
 * | Id | Event | Matcher | What it does |
 * |---|---|---|---|
 * | `builtin:secret_path_guard` | `pre_tool_use` | the shell tools (`HIGH_RISK_TOOLS.shell`) | a command that names a place of secrets (`.env`, a key, `.ssh`) is asked about: a person decides, whatever the mode, a folder given with full access or a standing approval; no model judges it |
 * | `builtin:issue_before_delegation` | `pre_tool_use` | the catalog delegates of a project chat (`agent_*`) | a delegation may leave `issue` out; one that gives a number is blocked unless that issue is open in the chat's project, the reason says to create it with `issue_write` (op `create`); a lookup that fails blocks |
 * | `builtin:ui_install_gate` | `pre_tool_use` | `ui_plugin_write` op `install` | installing a UI plugin is always asked about, naming the plugin and version: a person decides, whatever the mode (`full_access`, `bypass_permissions`, autonomous), Auto decide (`auto`) or a standing approval; no model judges it |
 * | `builtin:script_tool_gate` | `pre_tool_use` | `tool_write` op `create` or `update`, and `tool_run` or `script___*` of a tool whose trust is `needs_approval` | writing a script tool, or running one that is new to this workspace or changed, is always asked about: a person decides, whatever the mode, Auto decide (`auto`) or a standing approval; the script runs with the rights of the user |
 * | `builtin:ui_protected_paths` | `pre_tool_use` | the file tools that write, the shell tools and `ui_plugin_write` op `scaffold` | a call that writes into the live plugins folder (`AGENT_HARNESS_UI_PLUGINS_DIR`, or any `ui-plugins` folder) is blocked: the agent authors in a workspace folder and installs through `ui_plugin_write` op `install` |
 * | `builtin:protected_paths` | `pre_tool_use` | the file tools that write and the shell tools | a call that names a protected path (`PROTECTED_PATHS`: the permission, scope and hook code, the guards, golden manifests, shipped agents, CI, auth, secrets and sidecar launch code) is asked about unless the effective mode is Full access; a call that names the main checkout (`AGENT_HARNESS_MAIN_CHECKOUT`) is blocked |
 * | `builtin:secret_scrub` | `post_tool_use` | every tool | what looks like a secret in a result (`scrubPatterns`) is replaced by `[secret:detected:<kind>]` before the model reads it |
 */

export const BUILTIN_HOOK_IDS = Object.freeze({
  SecretPathGuard: "builtin:secret_path_guard",
  SecretScrub: "builtin:secret_scrub",
  IssueBeforeDelegation: "builtin:issue_before_delegation",
  UiInstallGate: "builtin:ui_install_gate",
  ScriptToolGate: "builtin:script_tool_gate",
  UiProtectedPaths: "builtin:ui_protected_paths",
  ProtectedPaths: "builtin:protected_paths",
});

/** What the host knows of an issue number for a chat: whether the chat has a project, and the issue's state there (null: no such issue). */
export type DelegationIssueLookup = { readonly project: boolean; readonly state: IssueState | null };
export type DelegationIssueLookupFn = (sessionId: string, number: number) => Promise<DelegationIssueLookup>;

const ISSUE_FIRST = `create the issue with ${ISSUE_WRITE} (op create), then delegate with its number as \`issue\``;
const blockIssue = (reason: string): { readonly decision: typeof HookDecisionKind.Block; readonly reason: string } => ({ decision: HookDecisionKind.Block, reason });

/**
 * The block of the issue-first guard, or null to allow: a delegation of a project chat may leave `issue` out; one that gives it needs the number of an issue that
 * exists in the chat's project and is not closed. A chat with no project, and a run with no session, delegate freely. Any error of
 * the lookup blocks (fail closed).
 */
export async function issueBeforeDelegationDecision(input: {
  readonly toolInput: unknown;
  readonly sessionId: string | null;
  readonly lookup: DelegationIssueLookupFn;
}): Promise<{ readonly decision: typeof HookDecisionKind.Block; readonly reason: string } | null> {
  if (input.sessionId === null) {
    return null;
  }
  const given = (input.toolInput as { issue?: unknown } | null | undefined)?.issue;
  if (given === undefined || given === null) {
    return null;
  }
  try {
    // the lookup comes first with the number, or 0 when none was given, only to learn whether the chat has a project
    const number = typeof given === "number" && Number.isInteger(given) && given >= 1 ? given : 0;
    const found = await input.lookup(input.sessionId, number);
    if (!found.project) {
      return null;
    }
    if (number === 0) {
      return blockIssue(`a delegation needs the number of its issue as \`issue\`: ${ISSUE_FIRST}`);
    }
    if (found.state === null) {
      return blockIssue(`there is no issue #${number} in this project: ${ISSUE_FIRST}`);
    }
    return found.state === IssueState.Closed ? blockIssue(`issue #${number} is closed: reopen it, or ${ISSUE_FIRST}`) : null;
  } catch (error) {
    return blockIssue(`the issue could not be checked (${error instanceof Error ? error.message : String(error)}): ${ISSUE_FIRST}`);
  }
}

/** The issue-first guard as a hook, over the host's lookup (it opens storage, which this file does not know). */
export function issueBeforeDelegationHook(lookup: DelegationIssueLookupFn): HookInput {
  return builtinHook({
    id: BUILTIN_HOOK_IDS.IssueBeforeDelegation,
    event: HookEvent.PreToolUse,
    kind: HookKind.Gate,
    matcher: `${CATALOG_DELEGATE_PREFIX}*`,
    handler: async (payload) => {
      const p = payload as { tool_input?: unknown; session_id?: string | null };
      return (await issueBeforeDelegationDecision({ toolInput: p.tool_input, sessionId: p.session_id ?? null, lookup })) ?? undefined;
    },
  });
}

/** The `ask` of the secret path guard, with what the person is shown. */
export function secretPathDecision(input: unknown): { readonly decision: typeof HookDecisionKind.Ask; readonly reason: string } | null {
  const lines = commandLinesOf(input);
  // an argv array is one command: its words are checked together as well as apart
  return [...lines, lines.join(" ")].some((command) => namesSecretPath(command))
    ? { decision: HookDecisionKind.Ask, reason: "the command names a place of keys or credentials (.env, a key file, .ssh): a person decides" }
    : null;
}

/** The result with look-alike secrets taken out, or null when there was nothing to take out (a result that is not text is left to the tool). */
export function scrubbedResult(response: unknown): { readonly text: string; readonly reason: string } | null {
  if (typeof response !== "string") {
    return null;
  }
  const scrubbed = scrubPatterns(response);
  const count = countFound(scrubbed.found);
  return count === 0 ? null : { text: scrubbed.text, reason: `${count} look-alike secret${count === 1 ? "" : "s"} scrubbed: ${Object.keys(scrubbed.found).join(", ")}` };
}

/**
 * The `ask` of the UI install gate, naming the plugin and its version (from the call's inline files or, best effort, the manifest in its `path`).
 * Why only a person can satisfy it (verified in the agent's `Approval.ts`): a hook's `ask` marks the call `forced`, and a forced call skips the allow
 * verdict of every mode (`bypass_permissions`, autonomous, Auto decide (`auto`)), the decision model's check and a standing approval, and goes to the
 * approval route. `PermissionSafety.test.ts` proves it with `ui_plugin_write` op `install`.
 */
export function uiInstallDecision(input: unknown): { readonly decision: typeof HookDecisionKind.Ask; readonly reason: string } {
  const given = typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  let manifest: Record<string, unknown> = {};
  try {
    const files = given["files"] as Record<string, unknown> | undefined;
    const text = files !== undefined && files !== null ? files[UI_PLUGIN_MANIFEST_FILE] : typeof given["path"] === "string" ? readFileSync(join(given["path"], UI_PLUGIN_MANIFEST_FILE), "utf8") : undefined;
    const parsed: unknown = typeof text === "string" ? JSON.parse(text) : {};
    manifest = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    // an unreadable manifest is named "unknown": the ask is the same
  }
  const named = (value: unknown): string => (typeof value === "string" && value !== "" ? value : "unknown");
  const folder = typeof given["path"] === "string" ? basename(given["path"]) : undefined;
  const plugin = named(given["id"] ?? manifest["id"] ?? folder);
  const version = named(given["version"] ?? manifest["version"]);
  return { decision: HookDecisionKind.Ask, reason: `installing the UI plugin "${plugin}" (version ${version}) changes what the app shows and can run code in it: a person decides` };
}

/** The ops of `tool_write` that put new script text on disk: each is always asked about. */
const SCRIPT_TOOL_ASK_OPS: readonly string[] = ["create", "update"];

/** What the gate needs to look up the trust of a tool: plain functions the host gives (the script tools plugin answers them); none means `unknown`, which lets the call through. */
export type ScriptToolTrustFn = (name: string, projectRoot: string | null) => ScriptToolTrust | Promise<ScriptToolTrust>;
export type ScriptToolProjectRootFn = (sessionId: string) => string | null | Promise<string | null>;

/** The description and the first lines of the script in the call, cut short so the person sees what will run. */
function scriptSummary(given: Record<string, unknown>): string {
  const manifest = typeof given["manifest"] === "object" && given["manifest"] !== null ? (given["manifest"] as Record<string, unknown>) : {};
  const description = typeof manifest["description"] === "string" ? manifest["description"] : typeof given["description"] === "string" ? given["description"] : "";
  const source = typeof given["source"] === "string" ? given["source"] : typeof given["script"] === "string" ? given["script"] : "";
  const head = source.trim().split(/\r?\n/).slice(0, 3).join(" / ").slice(0, 200);
  return [description === "" ? "" : `description: ${description}`, head === "" ? "" : `source starts: ${head}`].filter((part) => part !== "").join("; ");
}

/**
 * The decision of the script tool gate. A `tool_write` with op `create` or `update` always asks (any other op, and `tool_read`, do not). A run
 * (`tool_run` with `name`, or a call of `script___<name>`) asks when `trust` says `needs_approval`; `trusted` and `unknown` go on. An `ask` from a hook is
 * forced (see `uiInstallDecision`): it is asked in every permission mode.
 */
export function scriptToolDecision(input: { readonly toolName: string; readonly toolInput: unknown; readonly trust?: ScriptToolTrust }): { readonly decision: typeof HookDecisionKind.Ask; readonly reason: string } | null {
  const given = typeof input.toolInput === "object" && input.toolInput !== null && !Array.isArray(input.toolInput) ? (input.toolInput as Record<string, unknown>) : {};
  const text = (value: unknown): string => (typeof value === "string" && value !== "" ? value : "unknown");
  if (input.toolName === SCRIPT_TOOL_NAMES.write) {
    if (typeof given["op"] !== "string" || !SCRIPT_TOOL_ASK_OPS.includes(given["op"])) {
      return null;
    }
    const summary = scriptSummary(given);
    return { decision: HookDecisionKind.Ask, reason: `${given["op"]} the script tool "${text(given["name"])}" (scope ${text(given["scope"])}): the script runs with the rights of the user${summary === "" ? "" : ` (${summary})`}: a person decides` };
  }
  const name = input.toolName === SCRIPT_TOOL_NAMES.run ? text(given["name"]) : input.toolName.startsWith(SCRIPT_TOOL_PREFIX) ? input.toolName.slice(SCRIPT_TOOL_PREFIX.length) : null;
  if (name !== null && input.trust === SCRIPT_TOOL_TRUST.needsApproval) {
    return { decision: HookDecisionKind.Ask, reason: `the script tool "${name}" is new to this workspace or changed since it was last approved, and it runs with the rights of the user: a person decides` };
  }
  return null;
}

/** The script tool gate as a hook, over the trust lookup of the host (the `script-tools` service; none means no trust information and a run goes on). */
export function scriptToolGateHook(lookup: { readonly trustOf?: ScriptToolTrustFn; readonly projectRootOf?: ScriptToolProjectRootFn } = {}): HookInput {
  return builtinHook({
    id: BUILTIN_HOOK_IDS.ScriptToolGate,
    event: HookEvent.PreToolUse,
    kind: HookKind.Gate,
    matcher: [SCRIPT_TOOL_NAMES.write, SCRIPT_TOOL_NAMES.run, `${SCRIPT_TOOL_PREFIX}*`],
    handler: async (payload) => {
      const p = payload as { tool_name?: string; tool_input?: unknown; session_id?: string | null };
      const toolName = p.tool_name ?? "";
      const given = typeof p.tool_input === "object" && p.tool_input !== null ? (p.tool_input as Record<string, unknown>) : {};
      const name = toolName === SCRIPT_TOOL_NAMES.run ? given["name"] : toolName.startsWith(SCRIPT_TOOL_PREFIX) ? toolName.slice(SCRIPT_TOOL_PREFIX.length) : undefined;
      let trust: ScriptToolTrust | undefined;
      if (typeof name === "string" && lookup.trustOf !== undefined) {
        const root = p.session_id === null || p.session_id === undefined || lookup.projectRootOf === undefined ? null : await lookup.projectRootOf(p.session_id);
        trust = await lookup.trustOf(name, root);
      }
      return scriptToolDecision({ toolName, toolInput: p.tool_input, ...(trust === undefined ? {} : { trust }) }) ?? undefined;
    },
  });
}

/** The live plugins folder from the environment (the desktop app sets it to `<app data>/ui-plugins`); null when unset. */
export const liveUiPluginsFolder = (): string | null => {
  const given = process.env[UI_PLUGINS_DIR_ENV];
  return given === undefined || given === "" ? null : given;
};

const slashes = (text: string): string => text.replaceAll("\\", "/").replace(/\/+/g, "/").toLowerCase();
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

/**
 * The block of the protected-paths hook, or null to allow: a call whose target is the live plugins folder (or any path with a `ui-plugins` segment).
 * A file tool and `ui_plugin_write` op `scaffold` are judged by their path inputs, a shell tool by its command text and `cwd`.
 * Honest limit (plan 6.7): bash is not a sandbox. A command can build the path at run time (a variable, a glob, a script it wrote first) and
 * slip past a text match. The real protection is that nothing in the folder is served unless its integrity hash (written by the installer after the
 * validator and the person's approval) still matches, so a file written around the installer fails at load.
 */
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

/** The environment variable that names the main checkout: when set, a self-editing agent works only in its worktree and a path in the main checkout is blocked. */
export const MAIN_CHECKOUT_ENV = "AGENT_HARNESS_MAIN_CHECKOUT";

/**
 * The paths a self-editing agent may not change without a person deciding (plan 4): the rules that grant power, the guards that check them,
 * the golden manifests, the shipped agents, CI, and the code that holds auth, secrets and the sidecar launch, the pty and terminal code (a terminal is a shell) and the WebSocket Origin check, and the self-edit approval policy (`config/self-edit.policy.yaml`, S3.4). Forward slashes, lower case;
 * an entry ending in `/` is a folder (anything under it), another is a file. A path matches when it contains the entry where a name starts (after a separator, a space or a quote).
 */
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
  "apps/agent-harness-api/src/auth.ts",
  "packages/agent/src/tools/auth.ts",
  "packages/plugin-secrets/src/",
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

/**
 * The verdict of the protected-paths hook, or null to allow. The main checkout is a `block` (the agent works only in its worktree: a path, a command
 * text or a `cwd` inside `mainCheckout`, which a sibling `agent-harness-worktrees` folder is not); a protected path is an `ask`, which is forced, so
 * a person decides unless the effective permission mode is Full access. Main-checkout blocks and other guards still apply. File tools are judged by their path inputs, a shell tool also by its command text. Any mention in a command asks:
 * a pure read is asked about too, which is acceptable. Honest limit: bash is not a sandbox. This is a text match, so a command that builds the path
 * at run time (a variable, a glob, a script written first) or a relative path while the cwd is elsewhere slips past; the proof stage and review are the backstop.
 */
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

const BUILTIN_HOOK_SOURCES: readonly HookInput[] = [
  {
    id: BUILTIN_HOOK_IDS.SecretPathGuard,
    event: HookEvent.PreToolUse,
    kind: HookKind.Gate,
    matcher: [...HIGH_RISK_TOOLS.shell],
    handler: (payload) => secretPathDecision((payload as { tool_input?: unknown }).tool_input) ?? undefined,
  },
  {
    id: BUILTIN_HOOK_IDS.SecretScrub,
    event: HookEvent.PostToolUse,
    kind: HookKind.Gate,
    handler: (payload) => {
      const scrubbed = scrubbedResult((payload as { tool_response?: unknown }).tool_response);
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
      return uiProtectedPathDecision({ toolName: p.tool_name ?? "", toolInput: p.tool_input, folder: liveUiPluginsFolder() }) ?? undefined;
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

/** Every entry is minted with `builtinHook`: only the host makes a built-in. */
export const BUILTIN_HOOKS: readonly HookInput[] = BUILTIN_HOOK_SOURCES.map(builtinHook);
