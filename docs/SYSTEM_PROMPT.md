# The system prompt

The model has a system prompt of its own: a short markdown file, `config/system_prompt.md`, that says who it is, how it works, what it does about folders, secrets and approvals, and where its own configuration lives (`mcp_install`, `skill_write`, the `agha-*` skills, among them `agha-edit-models` for the model catalogue and `agha-edit-prompts` for the operation prompts, whose tools `prompt_get` and `prompt_edit` come from the `prompts-tools` plugin). It is shaped after [pi](https://github.com/badlogic/pi-mono)'s: small, in plain sections, replaced by one file and added to by another. Nothing is built into the code: the text is the file.

## Where the text comes from

| File | Where | What it does |
|---|---|---|
| `config/system_prompt.md` | the program ships it (`--system-prompt <file>`, `AGENT_HARNESS_SYSTEM_PROMPT`) | the default prompt; edit it to change what every install says |
| `system_prompt.md` | the person's folder (`--system-prompt-dir <dir>`, `AGENT_HARNESS_SYSTEM_PROMPT_DIR`) | **replaces** the shipped one, if the file is there and not empty |
| `system_prompt.append.md` | the same folder | **added after** whichever prompt is in force, so a rule is one line, with no copy of the whole text |

The agent's own `instructions` (the host's `agent` option) come after the prompt, and the session's own settings and a turn's request work as before. A file that is missing or empty counts as absent, and one that cannot be read is skipped: a turn never fails for a prompt.

**The files are read again at the start of every turn**, so an edit applies to the next message, with no restart and no rebuild. (The shipped file is the exception in the desktop app: it is copied at build, `bun run app:sidecar`; a `system_prompt.md` in the app's data folder needs no build.)

An example addition is `config/examples/system_prompt.append.md`: copy it into the person's folder and edit it.

In the desktop app the person's folder is the app data folder (on Windows `%APPDATA%\com.agentharness.desktop`; the identifier is in `src-tauri/tauri.conf.json`). To add a rule: create `system_prompt.append.md` there with the rule. To rewrite the prompt: copy `config/system_prompt.md` there as `system_prompt.md` and edit it. Delete the file to go back.

## Edit it in Settings

In **Settings > Sessions > General > Prompts** an operator sees the prompt in force and can change it (docs/APP.md, "Edit the system prompt in Settings"). The row says where the text comes from: **Built-in**, **Replaced** (a `system_prompt.md` is in the folder) or **Added to** (a `system_prompt.append.md` is). The dialog has **In use** (the final text the model gets), **Add** (writes `system_prompt.append.md`; one rule per line) and **Replace** (writes `system_prompt.md`; it starts from the built-in text). **Reset** removes the replacement after a confirmation. A blank text removes the file it belongs to.

The edit is saved at once and is host-wide: it applies to every session from the next message, and it costs one cold turn (see below). It is not part of a session type, so Save settings does not touch it.

The methods are `system_prompt.get`, `system_prompt.set` and `system_prompt.reset` (`GET`, `PUT` and `DELETE /api/v1/harness/system_prompt`, scope `config:admin`, docs/specs/PROTOCOL_CATALOGUE.md). `get` gives `builtin`, `replacement`, `addition`, `effective`, `writable` and `revision`. `set` takes `replacement` and `addition` (a key left out stays; null or blank removes the file) and an optional `expected_revision` (`version_conflict` when the files changed meanwhile). A text above 64 KiB is `system_prompt_too_large` and nothing is written. The host writes atomically (a temporary file, then a rename), creates the folder when it is missing, and refuses a file name that is a link or a folder (`system_prompt_invalid`). With no `--system-prompt-dir` the host can read the prompt but `set` and `reset` answer `system_prompt_not_configured` (501). A change publishes the event `system_prompt.changed`. The code is `packages/host/src/methods/SystemPrompt.ts`.

## In the code

`packages/host/src/SystemPrompt.ts` (`readSystemPrompt`, `SystemPromptSource`) reads the files; `registryAgentSource` (`packages/host/src/Host.ts`) calls it each time it builds the agent for a turn and puts the text in the agent's `instructions`; the host's `systemPrompt` option (`{ file, dir }`) carries the paths; `apps/agent-harness-api/src/Serve.ts` reads the flags and variables; the desktop app passes the shipped file (a bundled resource, `resources/system_prompt.md`) and its data folder (`src/native/Tauri.ts`). The prompt applies to the agent the `agent` option of the host defines; a host given its own `agents` source builds its own instructions.

The model's working folder and its skills are not in this file: the host adds them to the system text as their own pieces (the `workspace` piece, the list of skills), shown in the context meter. The folders a person gave are not in the system text either: they are told in a note of the user message (docs/PLUGINS.md, "Folders you add"). The date, platform, OS version, shell and time zone are told the same way, in an `environment` note (docs/AGENT_SESSIONS.md), so the system text stays the same all day. With the default `bash` tool the `workspace` piece also names the real shell and the OS, so the model writes the right dialect (docs/PLUGINS.md, "The model is told its folder"). The person's name and email, when the opt-in `user` note is on, are told the same way. The notes a turn can carry are `workspace_folders`, `project`, `environment`, `git`, `user` and `meter` (`NoteName`, `packages/host/src/NoteName.ts`); a session's `notes.enabled` setting picks among the last four (default `environment` and `git`; docs/CONFIGURATION.md). The opt-in `meter` note is one line, `[meter] turn 7 | context 79k / 200k tokens (40%) | cost $0.42 | 12 min elapsed` (`packages/host/src/MeterNote.ts`), left out on the first turn; it reads the same last-call numbers as the context meter ring (docs/APP.md, "The context meter"). The fixed text of the system prompt, a tool description and each note is under the evidence gate (docs/GOLDEN.md, "Benchmark"). Skills are listed by name, and the tools are sent in name order, so a plugin reload or an MCP reconnect does not reorder the request.

The files are read again for every turn, so an edit applies to the next message; it also costs one cold turn, because the system text is the start of the request and a provider's cache only reuses a request that starts with the same bytes.

## Tests

`tests/host/SystemPrompt.test.ts`: the replacement, the addition, empty and missing files, an edit seen by the next turn, and that the shipped file exists and names the tools and skills it points to. Checked in the desktop app with a real model: the prompt reaches the model, and an addition made in the app data folder changes the next reply.

`tests/host/SystemPromptEdit.test.ts` (get, set, reset, the size cap, no folder, a folder where a file should be, the revision, the event), `tests/api/SystemPrompt.test.ts` (the routes and the scope), the conformance cases `system_prompt.*`, `tests/app/SystemPromptModel.test.ts` (the editor's states) and `tests/app/SystemPromptUi.test.tsx` (the dialog).
