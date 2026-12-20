Status: Skill routing verified live with Codex and Antigravity.

# Agha research and code review routing

The earlier Agha benchmark proved progressive skill retrieval via Codex and recorded an empty Antigravity result. For this change, each case started a fresh session in an empty scratch workspace on the signed-in CLI. It used the shipped Agha index and both packaged skills and asked the model to find a workflow reference through the skill tool before answering.

| Request | Successful calls | Codex | Antigravity 1.6.1 |
| --- | --- | --- | --- |
| How should I cite a claim backed by a workspace file? | Load `agha-research`, then read `references/workflow.md` | Completed with citation guidance | Completed with citation guidance |
| What should each finding in a code review include? | Load `agha-code-review`, then read `references/workflow.md` | Completed with finding structure and severity order | Completed with finding structure and severity order |

Antigravity's direct ACP control answered a plain prompt without MCP. The initial skill runs received `end_turn` after a denied tool call and no answer text. Antigravity describes a hosted MCP call as an `execute` request with the server, tool and arguments in its input. The adapter now resolves that envelope for tools offered by the Agha MCP bridge and applies the same approval policy as the bridge. The native command restrictions still apply to native calls. The scripted peer verifies both the available route and rejection of calls to an external server or an unavailable tool.

The focused golden run (G67, G66 and G00-docs) passed 202 tests and the docs check. The evidence guard passed 40 tests.

Three focused agent settings and history UI checks passed. The two split-pane agent creation checks timed out waiting for a second pane and reproduced on the existing dev checkout. The broader UI run was stopped after repeated failures produced excessive diagnostic output.
