@codex-binary
Feature: The real codex CLI, through the gateway, on a scripted model
  Only where the `codex` binary is installed. Codex is started by the harness as `codex app-server` with a throw-away CODEX_HOME that points it at the
  local gateway (its Responses wire), so it talks to a scripted model on this machine and **no paid API is called**. What it
  proves is that a real codex-cli accepts the generated configuration and arguments, speaks to the gateway, and that its
  `codex app-server` conversation (initialize, thread, turn, streamed items) is read by the harness.

  @slow
  Scenario: codex answers with what the scripted model says
    Given the model replies:
      """
      - events:
          - {kind: text, index: 0, text: "gateway says hi"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 12, outputTokens: 4}}
      """
    When the real codex CLI runs a turn on "fake:scripted": "say hi"
    Then the turn's answer is "gateway says hi"
    And the turn ran through the model gateway
    And the model's first message was "say hi"
    And the model was offered the tool "exec_command"
    And the model was not offered the tool "web_search"

  @slow
  Scenario: codex runs the tool the model asked for, and the model is given its result
    Given the model replies:
      """
      - events:
          - {kind: reasoning, index: 0, text: "I will run echo", signature: null, redactedData: null}
          - {kind: content_stop, index: 0}
          - {kind: tool_use_start, index: 1, toolUseId: call_1, name: exec_command}
          - {kind: tool_use_input, index: 1, partialJson: '{"cmd":"echo gateway-live","yield_time_ms":3000}'}
          - {kind: content_stop, index: 1}
          - {kind: message_stop, stopReason: tool_use}
          - {kind: usage, usage: {inputTokens: 12, outputTokens: 4}}
      - events:
          - {kind: text, index: 0, text: "done"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 20, outputTokens: 1}}
      """
    When the real codex CLI runs a turn on "fake:scripted": "run echo"
    Then the turn's answer is "done"
    And the model was given a result for the call "call_1"
