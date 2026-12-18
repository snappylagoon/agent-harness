# Script tools: the agent creates tools and skills as runnable scripts

Status: Built, 2026-12-17 (written against `dev` at `ec1f6681`). Steps s0, s1, w2, w3 and w4 are built (runner, store, plugin, skill link, app lists, automation adapter; automation execution stays refused). Step w5 adds the docs ([SCRIPT_TOOLS.md](../SCRIPT_TOOLS.md)), the internal skill `agha-add-tool` and the descriptions report. Live WebView2 proof: see [the report](reports/2026-12-17-script-tools-descriptions.md) (not run when this line was written). The host glue then moved into the plugin: see [2026-12-18-migrate-script-tools-plan.md](2026-12-18-migrate-script-tools-plan.md) (m0 to m4, m6 and m7 built; m5 deferred).

## Goal

The agent can create **tools** (bash, Python or TypeScript scripts) next to the **skills** it already creates with `skill_write`. Both exist in two scopes (user and project). A tool and a skill can be created together and stay linked. A created tool or skill is available in the **next turn** without a restart, and is shown in a **group**. One script-running engine serves both these tools and the automation scripts.

## Decisions (from the owner)

1. Scopes: **user** and **project**.
2. One shared script-running engine for tool scripts and automation scripts.
3. Skills and tools sync: create a tool and a skill together, or a skill and its tools together, in one call.
4. Hot reload: a created or changed tool or skill is offered from the next turn. Each is grouped.
5. Minimal tests. The proof is a live run in a WebView2-based window (Edge engine) with the AWS SSO model profile.

## What exists today (read before you build)

- Plugins contribute tools with `definePlugin` and `ctx.tools.register` (`packages/plugin-prompts/src/Tools.ts`). `skills-authored` (`packages/plugin-skills/src/Authored.ts`) is the closest model: name rule, create refuses a taken name, atomic write with read-back through the real loader and rollback, `versions.record`, `access: "write"`.
- A turn's tool set is fixed when the turn starts (`packages/agent/src/Turn.ts`, `Toolset.ts`). A tool registered mid-turn is offered from the next turn. `agent.turnTools` (`packages/plugin-agent/src/Host.ts`, `packages/host/src/Host.ts`) and `AiOwnTools` (`packages/agent/src/tools/Own.ts`) add tools per turn regardless of an agent's `tools.enabled` list.
- Tool groups are derived (`topic:<x>`, `mcp:<server>`) or custom; every registered tool needs a row in `TOOL_TOPICS` (`packages/core/src/ToolGroups.ts`); `tests/host/ToolTopics.test.ts` enforces it (`docs/TOOL_GROUPS.md`).
- The shell runner is `runShell` (`packages/agent/src/tools/Shell.ts`): timeout, tree kill, `windowsHide`, output cap with spill, scrubbed environment.
- The automation side runs through the `ManagedExecutor` port (`packages/protocol/src/AutomationExecution.ts`), `createManagedExecutor()` (`packages/playwright-runner`), and `AutomationRunDriver` (`packages/host/src/automation/Driver.ts`). The automation script catalogue is `automation_script_*` (`packages/host/src/automation/CatalogueTools.ts`); its descriptions are under the evidence gate (`tests/guards/evidence-gate.json`) and must not change.
- Packaged-app rules: `docs/BUNDLE_CONTRACT.md` and `.claude/skills/bundle-safety/SKILL.md` (module map `BUNDLED_MODULES`, loader-safe options `{ source: () => value }`, every spawn passes `windowsHide`, no `import.meta.url` file lookups, minimal child environment, a log).

## Design

### Shared engine (step s0)

One module, the **script runner**, owns running a script. It has one entry: run an interpreter on a file with a JSON input, under limits, and return a result. Both `tool_run` (and the per-tool exposure) and the automation path call it.

- Interpreters: `typescript` through the bundled Bun (`process.execPath` when it is Bun; the compiled sidecar needs `BUN_BE_BUN=1`; dev falls back to `Bun.which("bun")`), flags `--no-env-file --no-install` and `--config=<empty file>`; `bash` through bash (on Windows only Git Bash, never PowerShell; a clear `runtime_missing` error that says what to install); `python` through `uv` or a real `python3`/`python`/`py -3`, accepted only if `--version` exits 0 and prints `Python 3.x` (the Microsoft Store stub is rejected); flags `-I -X utf8`.
- Contract: one JSON object on stdin, validated against the manifest schema before the run; stdout is one JSON envelope `{ ok, text, files }`; a non-zero exit is a failure with the stderr tail; stdout that is not JSON is returned as capped raw text marked unstructured.
- Limits: working folder, timeout (default 30 s, max 600 s), output cap with spill (reuse `OutputCap`), process-tree kill, `windowsHide`, environment allow-list (`SystemRoot`, `TEMP`, `TMP`, resolver `PATH`, plus declared env names; secrets only through `secret:` references), a log in the data folder.
- The automation `ManagedExecutor` path uses the same runner for script execution where it runs scripts; its behaviour and the `automation_script_*` descriptions do not change.

### Tool store and scopes (step s1)

- A tool is a folder `tools/<name>/` with `tool.json` and the entry file. Name rule: lowercase words joined by single hyphens (the skill rule). Create never replaces; update is explicit.
- Manifest: `name`, `description`, `interpreter` (`bash|python|typescript`), `entry`, `args_schema` (JSON Schema, an object), `timeout_seconds`, `env` (names only), `permissions` (`access`: read|write, `network`: boolean, shown at approval, advisory), `version`, `sha256` (entry + manifest without `sha256`), `skill` (optional name of the linked skill), `created_by`, `created_at`.
- Scopes: **user** at `<app data>/tools/`, **project** at `<project root>/.agent-harness/tools/`. A project tool with the same name as a user tool wins, with a warning in the list. A project tool is untrusted on a new machine: its first run, and every changed hash, needs approval.
- Lifecycle: one reducer with a transition table (draft, validated, active, disabled, failed). A hash mismatch moves a tool to failed. An update returns it to draft; the previous version keeps running until the new one validates. A stale event (old version) is ignored.
- Plain option values only (`{ directory }` strings or `{ source: () => value }`), the module in `BUNDLED_MODULES`, a row in `config/plugins.desktop.yaml`.

### Tools, approval, hot reload and groups (step s2)

- Fixed tools (usable in the same turn): `tool_read` (op `list|get`, read access), `tool_write` (op `create|update|disable|enable|delete`, write access, asks every call, shows the full source and the scope), `tool_run(name, args)` (asks).
- Per-tool exposure from the next turn: every **active** tool is also offered as a native tool `script___<name>` through the per-turn tool path (`agent.turnTools` or `AiOwnTools`), with its own schema and description. The exposed list is rebuilt at each turn start, so create, update, disable and delete take effect at the next turn. Names never collide with a built-in or MCP tool; a collision is refused at create.
- Approval: creation and update force an approval in every permission mode (the `builtin:ui_install_gate` pattern). A run is approved by tool name plus hash, never by one grant for all scripts. A changed hash needs a new approval.
- Groups: a topic row in `TOOL_TOPICS` for the fixed tools, and a derived group for the per-tool names (`scripts`, and a group per scope if the group system allows it). `tests/host/ToolTopics.test.ts` stays green.
- Agent lists: add the fixed tool names to `config/agents/builder.agent.yaml` only. Do not edit `config/system_prompt.md`, `AGENTS.md` or `config/agents/orchestrator.agent.yaml` (evidence gate).

### Skills and tools in sync (step s3)

- `tool_write create` accepts an optional `skill` object (`name`, `description`, `body`) and creates the paired skill in the same scope in one call; `skill_write create` accepts an optional `tools` array (the same manifest and source) and creates the tools in the same scope. Both directions use one validated all-or-nothing write: if one part fails, the other is rolled back.
- The link is stored on both sides (`skill` in the manifest, `tools` in the `SKILL.md` front matter). Update and delete keep the pair consistent: deleting a tool removes it from the skill's list and warns; deleting a skill leaves its tools and clears `skill`.
- `skill_write` also gets the **project** scope (today it writes the user scope only) and an optional `files` input (a skill's `scripts/` folder uses the same writer and size caps as `writeSkillFolder`).
- Hot reload and groups: a created or changed skill is in the available skills at the next turn, with the same group rules the skills catalogue already has.

### Surface and docs (steps s4 and s5)

- The existing Tools and Skills views show the new items with their group and scope; a linked pair shows the link. No new page.
- `docs/SCRIPT_TOOLS.md` (indexed in `docs/README.md`), `docs/PLUGINS.md`, `docs/TOOL_GROUPS.md`, `docs/AUTOMATION.md` (the shared runner), `CHANGELOG.md`, an internal skill `agha-add-tool` for the how-to (not the system prompt), a short report for the new tool descriptions in `docs/specs/reports/`.

## Live proof (step s5)

A script `scripts/ScriptToolsLive.ts`, opt-in, never part of the default gates. It builds the standalone compiled host on a temp data folder and a free port, opens the UI in Edge through Playwright (the WebView2 engine; it does not start or stop the owner's desktop app), and uses the model profile `pc-aws-sso` with the AWS profile `apex-dev` (Bedrock, a small model, at most about 6 turns). It never uses `apex-prod`, never runs `aws sso login`, and stops with a clear message if the SSO token is expired. Scenario: the agent creates a TypeScript tool plus its skill in the user scope; at the next turn both show in their groups; the agent calls the tool and gets the result; a project-scope tool shows with its scope and asks for approval on first run; an edit of the file on disk makes the next run ask again; screenshots of each step.

## Out of scope

OS sandboxing (AppContainer, `sandbox-exec`, `bwrap`); a marketplace; changing the `automation_script_*` descriptions; macOS and Linux live proof (code must stay portable and say what is unproven).

## Risks the build must keep visible

A script runs with the user's rights; only the working folder, timeout, output cap, environment allow-list and tree kill are enforced; declared paths and network are advice. The approval text says so. The prompt cache prefix moves once when the per-tool exposure changes the tool list.
