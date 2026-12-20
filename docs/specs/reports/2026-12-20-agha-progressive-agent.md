Status: Offline catalog checks and live Codex read passed. Full live harness verification is pending.

# Agha progressive agent evidence

The scripted routing check in `tests/agent/LazyCatalog.test.ts` executes a turn with an inline index, loads a matching skill and its tool, and reads a deterministic result. The first request offers bash and discovery controls. The on-demand body is absent until loaded. A denied tool never enters any request's tool list.

Command: `bun test --timeout=15000 --test-name-pattern "a progressive agent" tests/agent/LazyCatalog.test.ts`. Result: one test passed with seven assertions.

This checks the engine contract with a scripted generator. It does not measure live model routing or demonstrate that any external harness can authenticate and run a complete turn.


## Harness results

| Harness | Check | Result |
| --- | --- | --- |
| Agha | Scripted model, host catalog, permissions and background child job | Passed offline |
| Codex 0.177.4 | Actual signed-in App Server in a new temporary directory | Loaded the matching skill and called the deferred tool through MCP. Returned the expected confirmation. |
| Antigravity | Actual ACP turn through the installed runtime | Returned an empty answer without calling the tool, including after selecting one of eight advertised models. A plain baseline prompt also failed with `harness_unsupported`. |
| Claude Code | Availability probe and offline MCP relay | CLI missing. Relay exercised offline. |
| Grok | Availability probe and offline ACP relay | CLI missing. Relay exercised offline. |
| Pi 1.8.0 | Installed executable version and offline MCP relay | Outside the versions recorded by this repository. Relay exercised offline. |

The offline bridge covers refusal before loading, execution after loading, a write with approval, and a denied tool. The live Codex check used a deterministic read tool. Live write approvals and delegation across all harnesses remain part of the merge gate.

The final offline run used `bun run golden --tier=fast --only=G67,G66,G00-docs`. All 110 tests and the docs check passed, including the Council regression suite. The evidence gate passed 38 checks.
