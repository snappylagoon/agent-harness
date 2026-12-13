Feature: Codex runs a turn through the harness plugins
  codex is a harness plugin like claude_code and pi: it runs its own loop in a child process, here a stub executable that prints what
  `codex exec --json` printed when it was recorded (codex-cli 0.161): a command run and its output, then an answer. A turn routed to it
  reaches the same events and the same transcript as a turn on our own loop. Offline.

  Background:
    Given the provider "fake" replies:
      """
      - "unused"
      """
    And the extra plugin "codex" from "$REPO/packages/plugin-harnesses/src/Codex.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$REPO/tests/bdd/plugins/Harnesses/StubCodex.ts", "codex says hello", "0", "tools"]}'
    And a kernel booted from the standard plugins

  Scenario: a turn on codex runs the CLI, which runs a command and answers
    Given the agent is on the harness "codex" with the model "fake:scripted"
    When I run the agent: "read the notes"
    Then the agent's turn ended as "completed"
    And the agent's answer is "codex says hello"
    And the harness events of the turn include "turn.started, model.requested, model.generated, tool.started, tool.result, turn.ended"
    And the turn's tool results were "shell:succeeded"
    And the turn's tool result for "shell" says "file says hi"
    And the transcript of the turn is:
      """
      assistant: reasoning
      assistant: tool_use shell {"command":"cat notes.txt"}
      tool: tool_result ok "file says hi"
      assistant: text "codex says hello"
      """
