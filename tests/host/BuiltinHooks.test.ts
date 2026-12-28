import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { HookDecisionKind, HookDispatcher, HookEvent } from "@agent-harness/agent";
import type { ShellSpec } from "@agent-harness/agent";

import { UI_PLUGINS_DIR_ENV } from "@agent-harness/plugin-ui/Store";

import { BUILTIN_HOOKS, BUILTIN_HOOK_IDS, MAIN_CHECKOUT_ENV, PROTECTED_PATHS, protectedPathDecision, scrubbedResult, secretPathDecision, uiInstallDecision, uiProtectedPathDecision } from "../../packages/host/src/BuiltinHooks";
import { hostSecrets } from "../../packages/host/src/SecretBindings";

const alnum = (length: number): string => "aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0zC".repeat(2).slice(0, length);

describe("the secret path guard asks about a command that names a place of secrets", () => {
  test.each<[string, unknown, boolean]>([
    ["cat of a .env", { command: "cat .env" }, true],
    ["a key under .ssh", { command: "cat ~/.ssh/id_rsa" }, true],
    ["a git revision and a path", { command: "git show HEAD:.env" }, true],
    ["a pipeline", { command: "ls | xargs cat .env.local" }, true],
    ["the argv form", { argv: ["type", "secrets.json"] }, true],
    ["a plain read", { command: "cat README.md" }, false],
    ["the exact workspace search keeps quoted grep patterns as data", { command: String.raw`cd "C:/Users/PC/Documents/GitHub/genspire-workspace" && echo "=== grep Batch/independent/extract across workspace (excluding node_modules/.git) ===" && grep -rIn "Batch A\|Batch B\|batch-a\|batch A" --include="*.md" --include="*.json" --include="*.ts" --include="*.yaml" . 2>/dev/null | grep -v node_modules | grep -v "/.git/" | head -50` }, false],
    ["a grep .git file operand is still a credential path", { command: "grep -n needle .git/config" }, true],
    ["a grep pattern file under .git is still a credential path", { command: "grep -f .git/config README.md" }, true],
    ["the workspace tree search uses .git as a find pattern", { command: `cd "C:/Users/PC/Documents/GitHub/genspire-workspace" && echo "=== ${HARNESS_NAME}-plugins tree ===" && find ${HARNESS_NAME}-plugins -maxdepth 3 -not -path '*/.git/*' | sort | head -80` }, false],
    ["a filter before a counting action", { command: "find . -not -path './.git/*' -not -path './node_modules/*' -type f -exec wc -c {} +" }, false],
    ["an action argument resembling a predicate", { command: "find . -exec tool -path .git/config {} +" }, true],
    ["a find start path is guarded", { command: "find .git -name config" }, true],
    ["a find file reference is guarded", { command: "find . -newer .git/config" }, true],
    ["a find output file is guarded", { command: "find . -path '*' -fprint .git/config" }, true],
    ["a find redirection is guarded", { command: "find . -path '*' > .git/config" }, true],
    ["a spill file of bash output", { command: "grep -n error C:\\Users\\me\\AppData\\Roaming\\app\\tool-output\\3333aaaa\\bash-1765540000000-1a2b3c4d.txt" }, false],
    ["no command at all", { path: ".env" }, false],
  ])("%s", (_name, input, asks) => {
    expect(secretPathDecision(input)?.decision ?? null).toBe(asks ? HookDecisionKind.Ask : null);
  });
});

describe("PowerShell worktree marker metadata", () => {
  const metadata = 'Get-Item "workspaces/ui-menu-slots/repo/.git" | Select-Object FullName,Mode,Length,Attributes';
  test.each<[string, string, ShellSpec["kind"], boolean]>([
    ["metadata with normal Git inspection", metadata + '; git -C "workspaces/ui-menu-slots/repo" rev-parse --show-toplevel; git status --short', "powershell", false],
    ["a literal Windows path and explicit properties", 'Get-Item -LiteralPath "C:\\My work\\repo\\.git" | Select-Object -Property Length, Attributes', "pwsh", false],
    ["Git internals", 'Get-Content "repo/.git/config"', "powershell", true],
    ["Git internals with a metadata projection", 'Get-Item "repo/.git/config" | Select-Object Length', "powershell", true],
    ["metadata and another credential path", metadata + '; Get-Content ".env"', "powershell", true],
    ["an extra pipeline stage", metadata + ' | Get-Content', "powershell", true],
    ["an unrecognized projection", 'Get-Item "repo/.git" | Select-Object *', "powershell", true],
    ["a marker under a credentials folder", 'Get-Item ".ssh/repo/.git" | Select-Object FullName', "powershell", true],
    ["outside PowerShell", metadata, "bash", true],
  ])("%s", (_name, command, shell, asks) => {
    expect(secretPathDecision({ command }, shell)?.decision ?? null).toBe(asks ? HookDecisionKind.Ask : null);
  });
});

const MAIN = `C:/work/${HARNESS_NAME}`;
const ask = HookDecisionKind.Ask;
const protectedRows: [string, string, unknown, typeof HookDecisionKind.Ask | typeof HookDecisionKind.Block | null][] = [
  ["protocol scopes", "file_write", { op: "write", path: "packages/protocol/src/Scopes.ts" }, ask],
  ["tool permissions", "file_write", { op: "edit", path: "packages/agent/src/tools/Permissions.ts" }, ask],
  ["file paths", "file_write", { op: "write", path: "packages/agent/src/tools/FilePaths.ts" }, ask],
  ["shell risk", "file_write", { op: "write", path: "packages/agent/src/tools/ShellRisk.ts" }, ask],
  ["builtin hooks", "file_write", { op: "write", path: "packages/host/src/BuiltinHooks.ts" }, ask],
  ["guards folder", "file_write", { op: "write", path: "tests/guards/Ratchet.ts" }, ask],
  ["golden manifest", "file_write", { op: "edit", path: "tests/golden/support/Manifest.ts" }, ask],
  ["golden manifests test", "file_write", { op: "edit", path: "tests/golden/harness/HarnessManifests.test.ts" }, ask],
  ["golden script", "file_write", { op: "write", path: "scripts/Golden.ts" }, ask],
  ["shipped agents", "file_write", { op: "write", path: "config/agents/assistant.agent.yaml" }, ask],
  ["CI", "file_write", { op: "write", path: ".github/workflows/ci.yml" }, ask],
  ["auth plugin", "file_write", { op: "write", path: "packages/plugin-auth/src/Launch.ts" }, ask],
  ["relocated auth plugin", "file_write", { op: "write", path: "plugins/auth/src/Launch.ts" }, ask],
  ["api auth", "file_write", { op: "write", path: `apps/${HARNESS_NAME}-api/src/Auth.ts` }, ask],
  ["agent auth tool", "file_write", { op: "write", path: "packages/agent/src/tools/Auth.ts" }, ask],
  ["secrets plugin", "file_write", { op: "write", path: "packages/plugin-secrets/src/Store.ts" }, ask],
  ["relocated secrets plugin", "file_write", { op: "write", path: "plugins/secrets/src/Store.ts" }, ask],
  ["api sidecar", "file_write", { op: "write", path: `apps/${HARNESS_NAME}-api/src/Sidecar.ts` }, ask],
  ["app sidecar folder", "file_write", { op: "write", path: `apps/${HARNESS_NAME}-app/src/sidecar/Manager.ts` }, ask],
  ["sidecar prepare script", "file_write", { op: "write", path: `apps/${HARNESS_NAME}-app/scripts/PrepareSidecar.ts` }, ask],
  ["self-edit policy", "file_write", { op: "write", path: "config/self-edit.policy.yaml" }, ask],
  ["pty and terminal code", "file_write", { op: "write", path: "packages/host/src/terminals/BunPtyDriver.ts" }, ask],
  ["terminal methods", "file_write", { op: "write", path: "packages/host/src/methods/Terminals.ts" }, ask],
  ["api terminals", "file_write", { op: "write", path: `apps/${HARNESS_NAME}-api/src/Terminals.ts` }, ask],
  ["websocket origin check", "file_write", { op: "write", path: `apps/${HARNESS_NAME}-api/src/Origin.ts` }, ask],
  ["a windows path", "file_write", { op: "write", path: "C:\\w\\wt\\Tests\\Guards\\x.ts" }, ask],
  ["a harmless path", "file_write", { op: "write", path: "packages/core/src/Other.ts" }, null],
  ["a shell command naming one", "bash", { command: "echo x >> packages/host/src/BuiltinHooks.ts" }, ask],
  ["a shell cwd", "bash", { command: "ls", cwd: "config/agents" }, ask],
  ["a harmless shell command", "bash", { command: "git status" }, null],
  ["the main checkout", "bash", { command: "ls", cwd: `${MAIN}/packages` }, HookDecisionKind.Block],
  ["a worktree beside the main checkout", "file_write", { op: "write", path: `C:/work/${HARNESS_NAME}-worktrees/x/a.ts` }, null],
];

describe("the protected paths hook", () => {
  test.each([
    ["manual", "x/.github/a.yml", HookDecisionKind.Ask],
    ["auto", "x/.github/a.yml", HookDecisionKind.Ask],
    ["autonomous", "x/.github/a.yml", HookDecisionKind.Ask],
    ["bypass_permissions", "x/.github/a.yml", null],
    ["bypass_permissions", `${MAIN}/.github/a.yml`, HookDecisionKind.Block],
  ] as const)("effective %s permission on %s", (mode, path, expected) => {
    expect(protectedPathDecision({ toolName: "file_write", toolInput: { path }, mainCheckout: MAIN, permissions: { mode } })?.decision ?? null).toBe(expected);
  });

  test.each(protectedRows)("%s", (_name, toolName, toolInput, expected) => {
    expect(protectedPathDecision({ toolName, toolInput, mainCheckout: MAIN })?.decision ?? null).toBe(expected);
  });

  test("the reason names the matched path; without the env nothing blocks", () => {
    expect(protectedPathDecision({ toolName: "file_write", toolInput: { path: "x/.github/a.yml" }, mainCheckout: null })?.reason).toContain(".github/");
    expect(protectedPathDecision({ toolName: "bash", toolInput: { command: `ls ${MAIN}` }, mainCheckout: null })).toBeNull();
    expect(PROTECTED_PATHS.every((entry) => entry === entry.toLowerCase())).toBe(true);
  });

  test("it is registered for the shell tools and the writing file tools, and reads the main checkout from the env", async () => {
    const hook = BUILTIN_HOOKS.find((one) => one.id === BUILTIN_HOOK_IDS.ProtectedPaths);
    const minted = new HookDispatcher();
    minted.register(hook!);
    expect([hook?.event, hook?.kind, minted.hooks()[0]?.builtin]).toEqual([HookEvent.PreToolUse, "gate", true]);
    expect(hook?.matcher).toEqual(expect.arrayContaining(["bash", "file_write", "move_file"]));
    const earlier = process.env[MAIN_CHECKOUT_ENV];
    process.env[MAIN_CHECKOUT_ENV] = MAIN;
    try {
      const verdict = await hook?.handler({ tool_name: "file_write", tool_input: { path: `${MAIN}/a.ts` } } as never, {} as never);
      expect((verdict as { decision?: string } | undefined)?.decision).toBe(HookDecisionKind.Block);
    } finally {
      if (earlier === undefined) {
        delete process.env[MAIN_CHECKOUT_ENV];
      } else {
        process.env[MAIN_CHECKOUT_ENV] = earlier;
      }
    }
  });
});

describe("the UI install gate", () => {
  test.each<[string, unknown]>([
    ["named inline files", { files: { "ui.plugin.json": JSON.stringify({ id: "demo", version: "1.2.0" }) } }],
    ["no input at all", undefined],
    ["a plugin id and version", { id: "demo", version: "1.2.0" }],
  ])("asks for %s", (_name, input) => {
    expect(uiInstallDecision(input).decision).toBe(HookDecisionKind.Ask);
  });

  test("names the plugin and the version in its reason", () => {
    expect(uiInstallDecision({ files: { "ui.plugin.json": JSON.stringify({ id: "demo", version: "1.2.0" }) } }).reason).toContain('"demo" (version 1.2.0)');
  });
});

describe("the UI protected paths guard blocks a write into the live plugins folder", () => {
  const live = "C:\\Users\\ann\\AppData\\app\\ui-plugins";
  test.each<[string, string, unknown, boolean]>([
    ["file_write into the folder", "file_write", { op: "write", path: `${live}\\demo\\ui.plugin.json`, content: "{}" }, true],
    ["file_write with a ui-plugins segment", "file_write", { op: "edit", path: "/data/ui-plugins/demo/ui.plugin.json" }, true],
    ["a shell command naming the folder", "bash", { command: `cp x.json "${live}/demo/"` }, true],
    ["a shell command run in the folder", "bash", { command: "ls", cwd: "/data/ui-plugins/demo" }, true],
    ["the scaffold aimed at the folder", "ui_plugin_write", { op: "scaffold", path: `${live}/new` }, true],
    ["file_write in a workspace", "file_write", { op: "write", path: "work/demo/ui.plugin.json" }, false],
    ["file content that mentions the folder", "file_write", { op: "write", path: "notes.md", content: `see ${live}/demo` }, false],
    ["a shell command elsewhere", "bash", { command: "ls work" }, false],
  ])("%s", (_name, toolName, toolInput, blocks) => {
    expect(uiProtectedPathDecision({ toolName, toolInput, folder: live })?.decision ?? null).toBe(blocks ? HookDecisionKind.Block : null);
  });
});

describe("the secret scrub", () => {
  test("takes a look-alike out of text and says how many", () => {
    const out = scrubbedResult(`ok\nAPI_TOKEN=${alnum(24)}\nAKIAIOSFODNN7EXAMPLE`, hostSecrets);
    expect(out?.text).toBe("ok\nAPI_TOKEN=[secret:detected:named_value]\n[secret:detected:aws_access_key]");
    expect(out?.reason).toContain("2 look-alike secrets");
  });

  test.each<[string, unknown]>([["plain text", "3 files changed"], ["a result that is not text", { rows: 3 }]])("leaves %s alone", (_name, response) => {
    expect(scrubbedResult(response, hostSecrets)).toBeNull();
  });
});

describe("registered on a dispatcher", () => {
  const dispatcher = new HookDispatcher();
  for (const hook of BUILTIN_HOOKS) {
    dispatcher.register(hook);
  }
  const base = { session_id: "s", tenant: "default", turn_id: "t", at: new Date().toISOString(), seq: 1, tool_use_id: "u", step: 1, access: "delete" } as const;

  test("only the shell tools invoke the guard", async () => {
    const shell = await dispatcher.gate(HookEvent.PreToolUse, { ...base, event: "pre_tool_use", tool_name: "bash", tool_input: { command: "cat .env" } } as never);
    expect(shell.decision).toBe(HookDecisionKind.Ask);
    expect(shell.ran).toBe(3);
    const other = await dispatcher.gate(HookEvent.PreToolUse, { ...base, event: "pre_tool_use", tool_name: "file_read", tool_input: { command: "cat .env" } } as never);
    expect(other.ran).toBe(0);
  });

  test("the list holds the two UI hooks beside the others", () => {
    expect(Object.values(BUILTIN_HOOK_IDS).sort()).toEqual([
      "builtin:protected_paths",
      "builtin:secret_path_guard",
      "builtin:secret_scrub",
      "builtin:ui_install_gate",
      "builtin:ui_protected_paths",
    ]);
    expect(BUILTIN_HOOKS.map((hook) => hook.id)).toContain(BUILTIN_HOOK_IDS.UiInstallGate);
  });

  test("the install gate asks for ui_plugin_write op install and the protected paths guard blocks a write into the live folder", async () => {
    const asked = await dispatcher.gate(HookEvent.PreToolUse, { ...base, event: "pre_tool_use", tool_name: "ui_plugin_write", tool_input: { op: "install", id: "demo" } } as never);
    expect(asked.decision).toBe(HookDecisionKind.Ask);
    const earlier = process.env[UI_PLUGINS_DIR_ENV];
    process.env[UI_PLUGINS_DIR_ENV] = "/srv/live-folder";
    try {
      const write = (path: string) => dispatcher.gate(HookEvent.PreToolUse, { ...base, event: "pre_tool_use", tool_name: "file_write", tool_input: { path } } as never);
      expect((await write("/srv/live-folder/demo/ui.plugin.json")).decision).toBe(HookDecisionKind.Block);
      expect((await write("work/demo.json")).decision).not.toBe(HookDecisionKind.Block);
    } finally {
      if (earlier === undefined) {
        delete process.env[UI_PLUGINS_DIR_ENV];
      } else {
        process.env[UI_PLUGINS_DIR_ENV] = earlier;
      }
    }
  });

  test("every tool result passes the scrub, which runs before a hook a person added", async () => {
    const seen: unknown[] = [];
    dispatcher.register({ id: "mine", event: HookEvent.PostToolUse, kind: "gate" as never, handler: (payload) => void seen.push((payload as { tool_response?: unknown }).tool_response) });
    const verdict = await dispatcher.gate(HookEvent.PostToolUse, { ...base, event: "post_tool_use", tool_name: "anything", tool_input: {}, tool_response: `TOKEN=${alnum(20)}` } as never);
    expect(verdict.modifiedOutput).toBe("TOKEN=[secret:detected:named_value]");
    expect(seen).toEqual(["TOKEN=[secret:detected:named_value]"]);
    expect(dispatcher.hooks(HookEvent.PostToolUse).map((hook) => hook.id)).toEqual([BUILTIN_HOOK_IDS.SecretScrub, "mine"]);
  });

  test("the built-ins do not count against a turn's hook cap", async () => {
    const small = new HookDispatcher({ maxInvocationsPerTurn: 1 });
    for (const hook of BUILTIN_HOOKS) {
      small.register(hook);
    }
    for (let i = 0; i < 5; i += 1) {
      const verdict = await small.gate(HookEvent.PostToolUse, { ...base, event: "post_tool_use", tool_name: "x", tool_input: {}, tool_response: `TOKEN=${alnum(20)}` } as never);
      expect(verdict.modifiedOutput).toBe("TOKEN=[secret:detected:named_value]");
    }
  });
});

describe("the shell hooks refuse the same commands under every shell kind", () => {
  const live = "C:\\Users\\ann\\AppData\\app\\ui-plugins";
  const block = HookDecisionKind.Block;
  type Row = [string, string, typeof ask | null, typeof ask | typeof block | null, typeof block | null];
  const rows: Row[] = [
    ["reading .env", "cat .env", ask, null, null],
    ["reading ~/.ssh", "cat ~/.ssh/id_rsa", ask, null, null],
    ["a quoted Windows path under .ssh", 'cat "C:\\Users\\x\\.ssh\\id_rsa"', ask, null, null],
    ["an unquoted Windows path under .ssh", "cat C:\\Users\\x\\.ssh\\id_rsa", ask, null, null],
    ["a drive-style path under .ssh", "cat /c/Users/x/.ssh/id_rsa", ask, null, null],
    ["writing into ui-plugins", "echo x > /data/ui-plugins/demo/a.json", null, null, block],
    ["writing into the live folder by its drive-style path", "echo x > /c/Users/ann/AppData/app/ui-plugins/demo/a.json", null, null, block],
    ["editing a protected path", "echo x >> packages/host/src/BuiltinHooks.ts", null, ask, null],
    ["editing the main checkout", `echo x > ${MAIN}/a.ts`, null, block, null],
    ["editing the main checkout by its drive-style path", "echo x > /c/work/" + `${HARNESS_NAME}/a.ts`, null, block, null],
    ["a harmless command", "git status", null, null, null],
    ["a harmless read", "cat README.md", null, null, null],
  ];

  describe.each<ShellSpec["kind"]>(["powershell", "pwsh", "git_bash"])("%s", (kind) => {
    test.each(rows)("%s", (_name, command, secret, protectedDecision, ui) => {
      const input = { command };
      expect(secretPathDecision(input, kind)?.decision ?? null).toBe(secret);
      expect(protectedPathDecision({ toolName: "bash", toolInput: input, mainCheckout: MAIN })?.decision ?? null).toBe(protectedDecision);
      expect(uiProtectedPathDecision({ toolName: "bash", toolInput: input, folder: live })?.decision ?? null).toBe(ui);
    });
  });
});
