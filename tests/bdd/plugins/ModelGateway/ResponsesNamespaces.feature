Feature: Codex offers an MCP server's tools in a namespace, and the gateway passes them to the model
  Found live (docs/specs/reports/LIVE_SEARCH_CHECK.md, 4 and 7): the model of a Codex turn was offered only Codex's ten built-in tools. Codex sends the tools of
  an MCP server as `{"type":"namespace","name":"mcp__atlas","tools":[...]}`, and the codec took `function` tools only, so none of ours ever reached
  the model, which then looped on `list_mcp_resources`. The tools of an `mcp__*` namespace are now flattened to `mcp__atlas__session_search`, and a
  call to one is written back as the tool in its namespace, as Codex reads it.

  Scenario: the tools of an mcp namespace are offered to the model, and its call is written back in the namespace
    Given the model replies:
      """
      - events:
          - {kind: tool_use_start, index: 0, toolUseId: call_1, name: mcp__atlas__session_search}
          - {kind: tool_use_input, index: 0, partialJson: '{"query":"rollout"}'}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: tool_use}
          - {kind: usage, usage: {inputTokens: 7, outputTokens: 2}}
      """
    And a gateway serving "test:default"
    When I post to "/v1/responses":
      """
      {"model": "test:default", "instructions": "You are Codex.", "input": "find the rollout",
       "tools": [
         {"type": "function", "name": "list_mcp_resources", "parameters": {"type": "object"}},
         {"type": "namespace", "name": "multi_agent_v1", "tools": [{"type": "function", "name": "close_agent", "parameters": {"type": "object"}}]},
         {"type": "namespace", "name": "mcp__atlas", "description": "our tools", "tools": [{"type": "function", "name": "session_search", "description": "search", "parameters": {"type": "object", "properties": {"query": {"type": "string"}}}}]}
       ]}
      """
    Then the answer is the status 200
    And the model was offered the tool "mcp__atlas__session_search"
    And the model saw the tools "list_mcp_resources, mcp__atlas__session_search"
    And the answer body is:
      """
      {"output": [{"type": "function_call", "call_id": "call_1", "namespace": "mcp__atlas", "name": "session_search", "arguments": "{\"query\":\"rollout\"}"}]}
      """

  Scenario: a call of an earlier step, with its namespace, reaches the model as the flat name
    Given the model replies:
      """
      - events:
          - {kind: text, index: 0, text: "done"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 7, outputTokens: 2}}
      """
    And a gateway serving "test:default"
    When I post to "/v1/responses":
      """
      {"model": "test:default", "input": [
         {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "find the rollout"}]},
         {"type": "function_call", "call_id": "call_1", "namespace": "mcp__atlas", "name": "session_search", "arguments": "{\"query\":\"rollout\"}"},
         {"type": "function_call_output", "call_id": "call_1", "output": "found"}],
       "tools": [{"type": "namespace", "name": "mcp__atlas", "tools": [{"type": "function", "name": "session_search", "parameters": {"type": "object"}}]}]}
      """
    Then the answer is the status 200
    And the model saw the conversation:
      """
      user: text "find the rollout"
      assistant: tool_use mcp__atlas__session_search {"query":"rollout"} (call_1)
      tool: tool_result call_1 ok "found"
      """
