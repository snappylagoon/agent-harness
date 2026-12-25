Feature: Codex runs a turn through the harness plugins
  codex is a harness plugin like claude_code and pi: it runs its own loop in a child process, here a stub executable that speaks
  what `codex app-server` speaks (codex-cli 0.178): JSON-RPC on stdio, a thread, a turn with streamed text and command items, and
  approval requests that the harness puts to the person (a yes is answered `accept`, a no ends the turn: `cancel`). A turn routed to it reaches the same events and the same transcript as a
  turn on our own loop. Offline.

  Background:
    Given the provider "fake" replies:
      """
      - "unused"
      """

  Scenario: a turn on codex streams the answer and ends completed
    Given the extra plugin "codex" from "$REPO/packages/plugin-harnesses/src/Codex.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$REPO/tests/bdd/plugins/Harnesses/StubCodex.ts", "codex says hello"]}'
    And a kernel booted from the standard plugins
    And the agent is on the harness "codex" with the model "fake:scripted"
    When I run the agent: "say hello"
    Then the agent's turn ended as "completed"
    And the agent's answer is "codex says hello"
    And the harness events of the turn include "turn.started, model.requested, model.generated, turn.ended"

  Scenario: a turn on codex runs a command and answers
    Given the extra plugin "codex" from "$REPO/packages/plugin-harnesses/src/Codex.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$REPO/tests/bdd/plugins/Harnesses/StubCodex.ts", "codex says hello", "0", "tools"]}'
    And a kernel booted from the standard plugins
    And the agent is on the harness "codex" with the model "fake:scripted"
    When I run the agent: "read the notes"
    Then the agent's turn ended as "completed"
    And the harness events of the turn include "tool.started, tool.result"
    And the turn's tool results were "shell:succeeded"
    And the turn's tool result for "shell" says "file says hi"
    And the transcript of the turn is:
      """
      assistant: reasoning
      assistant: tool_use shell {"command":"cat notes.txt"}
      tool: tool_result ok "file says hi"
      assistant: text "codex says hello"
      """

  Scenario Outline: a file change on codex carries its status, native text and diff
    Given the extra plugin "codex" from "$REPO/packages/plugin-harnesses/src/Codex.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$REPO/tests/bdd/plugins/Harnesses/StubCodex.ts", "codex says hello", "0", "<mode>"]}'
    And a kernel booted from the standard plugins
    And the agent is on the harness "codex" with the model "fake:scripted"
    When I run the agent: "patch the notes"
    Then the agent's turn ended as "completed"
    And the turn's tool results were "apply_patch:<state>"
    And the turn's tool result for "apply_patch" says "<first>"
    And the turn's tool result for "apply_patch" says "<second>"

    Examples:
      | mode       | state     | first                     | second                                     |
      | patch      | succeeded | output: applied notes.txt | --- a/notes.txt                            |
      | patch-fail | failed    | status: failed            | Failed to find expected lines in notes.txt |

  Scenario Outline: a command that codex asks to run is put to the person and answered by <person>: the turn ends <status>
    Given the extra plugin "codex" from "$REPO/packages/plugin-harnesses/src/Codex.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$REPO/tests/bdd/plugins/Harnesses/StubCodex.ts", "codex says", "0", "approve"]}'
    And a kernel booted from the standard plugins
    And the agent is on the harness "codex" with the model "fake:scripted"
    And the agent's approver answers "<person>"
    When I run the agent: "read the notes"
    Then the agent's turn ended as "<status>"

    Examples:
      | person | status    |
      | yes    | completed |
      | no     | canceled  |

  Scenario: a turn resumes the thread it is given
    Given the extra plugin "codex" from "$REPO/packages/plugin-harnesses/src/Codex.ts" with the options '{"allowAmbientLogin": true, "defaults": {"resume": "thr_earlier"}, "command": ["bun", "$REPO/tests/bdd/plugins/Harnesses/StubCodex.ts", "codex says hello"]}'
    And a kernel booted from the standard plugins
    And the agent is on the harness "codex" with the model "fake:scripted"
    When I run the agent: "carry on"
    Then the agent's answer is "codex says hello on thr_earlier"

  Scenario: a turn whose server dies ends failed with what it said on stderr
    Given the extra plugin "codex" from "$REPO/packages/plugin-harnesses/src/Codex.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$REPO/tests/bdd/plugins/Harnesses/StubCodex.ts", "codex says hello", "0", "crash"]}'
    And a kernel booted from the standard plugins
    And the agent is on the harness "codex" with the model "fake:scripted"
    When I run the agent: "say hello"
    Then the agent's turn ended as "failed"
    And the turn's failure mentions "out of cheese"

  Scenario: a turn the server reports failed ends failed
    Given the extra plugin "codex" from "$REPO/packages/plugin-harnesses/src/Codex.ts" with the options '{"allowAmbientLogin": true, "command": ["bun", "$REPO/tests/bdd/plugins/Harnesses/StubCodex.ts", "codex says hello", "0", "fail"]}'
    And a kernel booted from the standard plugins
    And the agent is on the harness "codex" with the model "fake:scripted"
    When I run the agent: "say hello"
    Then the agent's turn ended as "failed"
