Feature: Coding CLIs run through a turn, as plugins
  claude_code and pi are harness plugins that run their own loop in a child process. Here the processes are stub executables that
  print what the real ones printed when they were recorded: a tool use, its result, then an answer. A turn routed to either one
  reaches the same events and the same transcript as a turn on our own loop. Offline.

  Background:
    Given the provider "fake" replies:
      """
      - "unused"
      """
    And the extra plugin "claude" from "$REPO/packages/plugin-harnesses/src/ClaudeCode.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$STUB", "claude says hello", "0", "tools"]}'
    And the extra plugin "pi" from "$REPO/packages/plugin-harnesses/src/Pi.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$STUBPI", "pi says hello", "0", "tools"]}'
    And a kernel booted from the standard plugins

  Scenario: a turn on pi runs the CLI, which calls its read tool and answers
    Given the agent is on the harness "pi" with the model "fake:scripted"
    When I run the agent: "read the notes"
    Then the agent's turn ended as "completed"
    And the agent's answer is "pi says hello"
    And the harness events of the turn include "turn.started, model.requested, model.generated, tool.started, tool.result, turn.ended"
    And the turn's tool results were "read:succeeded"
    And the turn's tool result for "read" says "file says hi"
    And the transcript of the turn is:
      """
      assistant: tool_use read {"path":"notes.txt"}
      tool: tool_result ok "file says hi"
      assistant: text "pi says hello"
      """

  Scenario: a turn on claude_code runs the CLI, which calls its Read tool and answers
    Given the agent is on the harness "claude_code" with the model "fake:scripted"
    When I run the agent: "read the notes"
    Then the agent's turn ended as "completed"
    And the agent's answer is "claude says hello"
    And the harness events of the turn include "turn.started, model.requested, model.generated, tool.started, tool.result, turn.ended"
    And the turn's tool results were "Read:succeeded"
    And the turn's tool result for "Read" says "file says hi"
    And the transcript of the turn is:
      """
      assistant: tool_use Read {"file_path":"notes.txt"}
      tool: tool_result ok "file says hi"
      assistant: text "claude says hello"
      """
