# Core plugins: titles, descriptions and categories

Status: Done 2026-12-18 (plan step cc2). The owner should review the wording.

Each of the 28 bundled `packages/plugin-*` folders now holds one `plugin.json`. The file gives the id, title, description, category, experimental flag and capabilities that `plugins.list` shows. One `plugin.json` covers one package. A package can hold many `definePlugin` names, so the description covers the whole package. The id is the package name without the `@agent-harness/plugin-` prefix. The capabilities are the union of the capabilities that the plugins of the package declare. The test is `tests/kernel/BundledManifests.test.ts`.

| Package | Id | Title | Category | Experimental | Capabilities | Description | Plugin names in the package |
|---|---|---|---|---|---|---|---|
| plugin-agent | agent | Agent kit | other | false | - | Helpers for the agent loop. They add context compaction, tool running, prompts, skills and provenance. | none in the bundled module list |
| plugin-agents | agents | Agents | other | false | contribute_agents | Reads agent files from the shipped examples, your folder, projects and bundles. It adds each one to the agents list. | `agents-directory` |
| plugin-auth | auth | Auth | other | false | - | Checks who calls the API. It supports API tokens, static tokens and launch tokens, with lockout and audit events. | `auth` |
| plugin-browser-tools | browser-tools | Browser tools | browser | false | turn_tools, browser_automation | Gives agents tools to drive a web browser. Page text is fenced as untrusted content. | `browser-tools` |
| plugin-capability-sample | capability-sample | Capability sample | other | true | hooks_gate, turn_tools, events_publish, events_subscribe:plugin.capability-sample.*, hooks_observe | A sample plugin. It shows hooks, turn tools, events and data. It scrubs a sample secret from tool results. | `capability-sample`, `capability-sample-probe` |
| plugin-clock | clock | Clock | other | false | - | Tells agents the time. It has a system clock and a manual clock for tests. | `clock-system`, `clock-manual` |
| plugin-code-review | code-review | Code review | review | false | contribute_tools, contribute_agents | Keeps review records, findings and gates. It adds the review tool and the pr-reviewer agent. | `code-review` |
| plugin-commands | commands | Commands | other | false | contribute_commands | Adds slash commands: built-in ones, your files and examples. They cover sessions, turns, memory, files and models. | `commands-client`, `commands-debug`, `commands-directory`, `commands-examples`, `commands-files`, `commands-memory`, `commands-models`, `commands-sessions`, `commands-turns` |
| plugin-computer-tools | computer-tools | Computer tools | computer | true | turn_tools, computer_automation | Gives agents tools to see and control the desktop. It is experimental and off by default. Screen text is untrusted. | `computer-tools` |
| plugin-data | data | Data | data | false | - | Stores plugin data in collections with scopes, files and vectors. It checks size limits and consent. | `data` |
| plugin-extractors | extractors | File extractors | data | false | - | Reads text from files: plain text, Word, PowerPoint, Excel and PDF. Old Office files are refused. | none in the bundled module list |
| plugin-harnesses | harnesses | Harnesses | other | false | - | Adds the agent harnesses: our own loop, Claude Code, Pi, Codex, Grok and Antigravity. A router picks one. | `agent-harness`, `antigravity`, `grok`, `harness-router` |
| plugin-issue-gate | issue-gate | Issue gate | review | false | hooks_gate, delegate_options | Checks the issue on a delegated task. It must be a real, open issue of the project. It also sets the delegate options. | `issue-gate` |
| plugin-marketplace | marketplace | Marketplace and bundles | integration | false | contribute_skills, contribute_commands, contribute_agents | Installs plugin bundles. A bundle puts skills, commands and agents in one folder. | `bundles-directory`, `marketplace` |
| plugin-mcp | mcp | MCP servers | integration | false | contribute_tools, contribute_commands | Connects MCP servers from config, at run time or from bundles. Registers their tools. | `mcp-servers` |
| plugin-models | models | Model catalogue | models | false | contribute_tools | Lists the known models and their settings. Gives the model tools to read the catalogue. | `models-catalogue`, `models-inline`, `models-tools` |
| plugin-notes-data | notes-data | Notes sample | data | false | - | Example plugin. It keeps a notes collection with text, a file attachment and a vector. | `notes-data` |
| plugin-projects | projects | Projects | other | false | - | Finds git projects. Parses remotes and builds keys that stop duplicate projects. | `projects` |
| plugin-prompts | prompts | Prompts | other | false | contribute_prompts, contribute_tools | Loads prompt files from config/prompts into the prompts registry. Adds prompt tools. | `prompts-directory`, `prompts-tools` |
| plugin-providers | providers | Model providers | models | false | - | Connects Anthropic, Google, OpenAI, OpenRouter, Bedrock, Ollama and local models. | `provider-anthropic`, `provider-bedrock`, `provider-fake`, `provider-google`, `provider-local`, `provider-ollama`, `provider-openai`, `provider-openrouter` |
| plugin-script-tools | script-tools | Script tools | other | false | contribute_tools, hooks_gate, turn_tools | Lets the model write tools as scripts. Keeps them in a user and a project folder. | `script-tools` |
| plugin-seams | seams | Session seams | other | false | - | Provides the session seams: embedding, access, files, screen, tenant, trace store and extractors. | `access`, `embedding`, `extractors`, `files`, `localTranscriber`, `screen`, `tenant`, `traceStore` |
| plugin-secrets | secrets | Secrets | other | false | - | Resolves secret references. Reads from the environment, files or an encrypted database. Redacts values. | `secrets` |
| plugin-skills | skills | Skills | other | false | contribute_tools, contribute_skills, contribute_commands | Loads skills and commands from folders. Lets the model author new skills. | `skills-directory`, `skills-authored`, `skills-internal` |
| plugin-storage | storage | Storage | data | false | - | Opens the storage seam. It holds sessions, turns and other records. | `storage` |
| plugin-tools | tools | Built-in tools | other | false | contribute_tools | Gives the model its core tools: files, issues, memory, runtime and delegation to other agents. | `tools-builtin`, `tools-issues`, `delegate-talk`, `tools-delegates`, `tools-files`, `tools-runtime`, `tools-memory` |
| plugin-trace | trace | Trace archive | data | false | - | Archives the session trace and its provenance records. | `trace-archive` |
| plugin-ui | ui | UI entries | other | false | contribute_ui, contribute_tools | Reads config/ui manifest files. Puts their entries in the slots of the desktop app. | `ui-directory`, `ui-plugins`, `ui-tools` |

## Notes

- The last column is read from the default export of each module in `BUNDLED_MODULES`. A package with "none" has no bundled module of its own.
- Please review the titles, the descriptions and the categories. The test checks only the shape, the id, the version, the length and the capabilities.
