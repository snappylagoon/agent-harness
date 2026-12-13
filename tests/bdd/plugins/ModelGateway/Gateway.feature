Feature: The model gateway server
  One local server on 127.0.0.1 speaks three wire formats by path, behind a per-turn token, and answers every request by calling the
  agent's own client: so Claude Code and Codex can run on any model the client has. Here it is hit with raw HTTP, against a scripted
  model that records what it was asked. Offline.

  Scenario: Chat Completions, streamed
    Given the model replies:
      """
      - events:
          - {kind: text, index: 0, text: "Hello"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 7, outputTokens: 2}}
      """
    And a gateway serving "test:default"
    When I post to "/v1/chat/completions":
      """
      {"model": "gpt-x", "stream": true, "stream_options": {"include_usage": true},
       "messages": [{"role": "system", "content": "Be brief."}, {"role": "user", "content": "hi"}]}
      """
    Then the answer is the status 200
    And the answer is "text/event-stream"
    And the answer stream events are:
      """
      data {"object":"chat.completion.chunk","model":"gpt-x","choices":[{"delta":{"role":"assistant"}}]}
      data {"choices":[{"delta":{"content":"Hello"}}]}
      data {"choices":[{"delta":{},"finish_reason":"stop"}]}
      data {"choices":[],"usage":{"prompt_tokens":7,"completion_tokens":2,"total_tokens":9}}
      data [DONE]
      """
    And the model saw the system text "Be brief."
    And the model saw the conversation:
      """
      user: text "hi"
      """
    And the model was called for "test:default"

  Scenario: Chat Completions, not streamed
    Given the model replies:
      """
      - events:
          - {kind: text, index: 0, text: "Hello"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 7, outputTokens: 2}}
      """
    And a gateway serving "test:default"
    When I post to "/v1/chat/completions":
      """
      {"model": "gpt-x", "messages": [{"role": "user", "content": "hi"}]}
      """
    Then the answer is the status 200
    And the answer is "application/json"
    And the answer body is:
      """
      {"object": "chat.completion", "model": "gpt-x", "choices": [{"finish_reason": "stop", "message": {"role": "assistant", "content": "Hello"}}], "usage": {"total_tokens": 9}}
      """

  Scenario: Chat Completions, parallel tool calls and then their results
    Given the model replies:
      """
      - events:
          - {kind: tool_use_start, index: 0, toolUseId: call_1, name: get_weather}
          - {kind: tool_use_input, index: 0, partialJson: '{"city":"Paris"}'}
          - {kind: content_stop, index: 0}
          - {kind: tool_use_start, index: 1, toolUseId: call_2, name: get_time}
          - {kind: tool_use_input, index: 1, partialJson: '{}'}
          - {kind: content_stop, index: 1}
          - {kind: message_stop, stopReason: tool_use}
          - {kind: usage, usage: {inputTokens: 5, outputTokens: 3}}
      - events:
          - {kind: text, index: 0, text: "Sunny at noon."}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 20, outputTokens: 4}}
      """
    And a gateway serving "test:default"
    When I post to "/v1/chat/completions":
      """
      {"model": "m", "stream": true,
       "tools": [{"type": "function", "function": {"name": "get_weather", "parameters": {"type": "object"}}}, {"type": "function", "function": {"name": "get_time"}}],
       "messages": [{"role": "user", "content": "weather and time?"}]}
      """
    Then the answer stream events are:
      """
      data {}
      data {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"get_weather"}}]}}]}
      data {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"city\":\"Paris\"}"}}]}}]}
      data {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_2","function":{"name":"get_time"}}]}}]}
      data {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"{}"}}]}}]}
      data {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}
      data [DONE]
      """
    And the model saw the tools "get_weather, get_time"
    When I post to "/v1/chat/completions":
      """
      {"model": "m", "stream": true,
       "tools": [{"type": "function", "function": {"name": "get_weather", "parameters": {"type": "object"}}}, {"type": "function", "function": {"name": "get_time"}}],
       "messages": [
         {"role": "user", "content": "weather and time?"},
         {"role": "assistant", "content": null, "tool_calls": [
           {"id": "call_1", "type": "function", "function": {"name": "get_weather", "arguments": "{\"city\":\"Paris\"}"}},
           {"id": "call_2", "type": "function", "function": {"name": "get_time", "arguments": "{}"}}]},
         {"role": "tool", "tool_call_id": "call_1", "content": "sunny"},
         {"role": "tool", "tool_call_id": "call_2", "content": "noon"}]}
      """
    Then the answer stream events are:
      """
      data {}
      data {"choices":[{"delta":{"content":"Sunny at noon."}}]}
      data {"choices":[{"delta":{},"finish_reason":"stop"}]}
      data [DONE]
      """
    And the model saw the conversation:
      """
      user: text "weather and time?"
      assistant: tool_use get_weather {"city":"Paris"} (call_1)
      assistant: tool_use get_time {} (call_2)
      tool: tool_result call_1 ok "sunny"
      tool: tool_result call_2 ok "noon"
      """

  Scenario: Responses, streamed: the Codex path, a tool call, then its output
    Given the model replies:
      """
      - events:
          - {kind: text, index: 0, text: "Let me look."}
          - {kind: content_stop, index: 0}
          - {kind: tool_use_start, index: 1, toolUseId: call_1, name: exec_command}
          - {kind: tool_use_input, index: 1, partialJson: '{"cmd":"ls"}'}
          - {kind: content_stop, index: 1}
          - {kind: message_stop, stopReason: tool_use}
          - {kind: usage, usage: {inputTokens: 5, outputTokens: 3}}
      - events:
          - {kind: text, index: 0, text: "a.txt"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 9, outputTokens: 2}}
      """
    And a gateway serving "test:default"
    When I post to "/v1/responses":
      """
      {"model": "codex-model", "stream": true, "store": false, "instructions": "You are Codex.",
       "tools": [{"type": "function", "name": "exec_command", "parameters": {"type": "object"}}, {"type": "web_search"}],
       "input": [{"type": "message", "role": "user", "content": [{"type": "input_text", "text": "list files"}]}]}
      """
    Then the answer is the status 200
    And the answer is "text/event-stream"
    And the answer stream events are:
      """
      response.created {"response":{"model":"codex-model","status":"in_progress"}}
      response.in_progress {}
      response.output_item.added {"item":{"type":"message"}}
      response.content_part.added {}
      response.output_text.delta {"delta":"Let me look."}
      response.output_text.done {}
      response.content_part.done {}
      response.output_item.done {"item":{"type":"message","content":[{"text":"Let me look."}]}}
      response.output_item.added {"item":{"type":"function_call","call_id":"call_1","name":"exec_command"}}
      response.function_call_arguments.delta {"delta":"{\"cmd\":\"ls\"}"}
      response.function_call_arguments.done {}
      response.output_item.done {"item":{"type":"function_call","call_id":"call_1","arguments":"{\"cmd\":\"ls\"}"}}
      response.completed {"response":{"status":"completed","usage":{"input_tokens":5,"output_tokens":3,"total_tokens":8}}}
      """
    And the model saw the system text "You are Codex."
    And the model saw the tools "exec_command"
    When I post to "/v1/responses":
      """
      {"model": "codex-model", "stream": true, "instructions": "You are Codex.",
       "tools": [{"type": "function", "name": "exec_command", "parameters": {"type": "object"}}],
       "input": [
         {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "list files"}]},
         {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "Let me look."}]},
         {"type": "function_call", "call_id": "call_1", "name": "exec_command", "arguments": "{\"cmd\":\"ls\"}"},
         {"type": "function_call_output", "call_id": "call_1", "output": "a.txt"}]}
      """
    Then the answer stream events are:
      """
      response.created {}
      response.in_progress {}
      response.output_item.added {}
      response.content_part.added {}
      response.output_text.delta {"delta":"a.txt"}
      response.output_text.done {}
      response.content_part.done {}
      response.output_item.done {}
      response.completed {"response":{"status":"completed"}}
      """
    And the model saw the conversation:
      """
      user: text "list files"
      assistant: text "Let me look."
      assistant: tool_use exec_command {"cmd":"ls"} (call_1)
      tool: tool_result call_1 ok "a.txt"
      """

  Scenario: Responses, not streamed
    Given the model replies:
      """
      - events:
          - {kind: text, index: 0, text: "Hello"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 7, outputTokens: 2}}
      """
    And a gateway serving "test:default"
    When I post to "/v1/responses":
      """
      {"model": "m", "input": "hi"}
      """
    Then the answer body is:
      """
      {"object": "response", "status": "completed", "output": [{"type": "message", "content": [{"type": "output_text", "text": "Hello"}]}], "usage": {"input_tokens": 7, "output_tokens": 2}}
      """

  Scenario: Anthropic Messages, streamed, with the key header Claude Code's SDK sends
    Given the model replies:
      """
      - events:
          - {kind: tool_use_start, index: 0, toolUseId: toolu_1, name: Read}
          - {kind: tool_use_input, index: 0, partialJson: '{"file_path":"notes.txt"}'}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: tool_use}
          - {kind: usage, usage: {inputTokens: 5, outputTokens: 3}}
      """
    And a gateway serving "test:default"
    When I post to "/v1/messages" with the key header:
      """
      {"model": "claude-sonnet-5-5", "max_tokens": 1024, "stream": true,
       "system": [{"type": "text", "text": "x-anthropic-billing-header: v"}, {"type": "text", "text": "You are Claude Code."}],
       "tools": [{"name": "Read", "description": "Reads", "input_schema": {"type": "object"}}],
       "messages": [{"role": "user", "content": [{"type": "text", "text": "read notes.txt", "cache_control": {"type": "ephemeral"}}]}]}
      """
    Then the answer is the status 200
    And the answer stream events are:
      """
      message_start {"message":{"model":"claude-sonnet-5-5"}}
      content_block_start {"content_block":{"type":"tool_use","id":"toolu_1","name":"Read"}}
      content_block_delta {"delta":{"type":"input_json_delta","partial_json":"{\"file_path\":\"notes.txt\"}"}}
      content_block_stop {}
      message_delta {"delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":5,"output_tokens":3}}
      message_stop {}
      """
    And the model saw the system text "You are Claude Code."

  Scenario: Anthropic count_tokens is an estimate and calls no model
    Given a gateway serving "test:default"
    When I post to "/v1/messages/count_tokens":
      """
      {"model": "m", "messages": [{"role": "user", "content": "hello hello hello hello"}]}
      """
    Then the answer is the status 200
    And the answer body is:
      """
      {"input_tokens": 22}
      """
    And the model was never called

  Scenario Outline: a request without the per-turn token is refused, in the format of its path
    Given a gateway serving "test:default"
    When I post to "<path>" without a token:
      """
      <body>
      """
    Then the answer is the status 401
    And the answer body is:
      """
      <refusal>
      """
    And the model was never called

    Examples:
      | path                 | body                                              | refusal                                                    |
      | /v1/messages         | {"max_tokens": 5, "messages": [{"role": "user", "content": "x"}]} | {"type": "error", "error": {"type": "authentication_error"}} |
      | /v1/chat/completions | {"messages": [{"role": "user", "content": "x"}]}  | {"error": {"code": "invalid_api_key"}}                     |
      | /v1/responses        | {"input": "x"}                                    | {"error": {"code": "invalid_api_key"}}                     |

  Scenario: a wrong token is refused too
    Given a gateway serving "test:default"
    When I post to "/v1/responses" with the token "not-the-token":
      """
      {"input": "x"}
      """
    Then the answer is the status 401
    And the model was never called

  Scenario: a path the gateway does not serve is not found, and a GET is too
    Given a gateway serving "test:default"
    When I post to "/v1/embeddings":
      """
      {"input": "x"}
      """
    Then the answer is the status 404
    When I get "/v1/responses"
    Then the answer is the status 404
    And the model was never called

  Scenario Outline: a body that is not a request is a 400 in the format of its path
    Given a gateway serving "test:default"
    When I post to "<path>":
      """
      <body>
      """
    Then the answer is the status 400
    And the answer body is:
      """
      <error>
      """
    And the model was never called

    Examples:
      | path                 | body             | error                                                        |
      | /v1/messages         | {"messages": []} | {"type": "error", "error": {"type": "invalid_request_error"}} |
      | /v1/chat/completions | {"messages": []} | {"error": {"type": "invalid_request_error"}}                 |
      | /v1/responses        | {"input": 5}     | {"error": {"type": "invalid_request_error"}}                 |
      | /v1/responses        | not json         | {"error": {"type": "invalid_request_error"}}                 |

  Scenario: a model name that is routed is served by its address, and any other name by the turn's own model
    Given the model replies:
      """
      - events:
          - {kind: text, index: 0, text: "ok"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 1, outputTokens: 1}}
      """
    And a gateway serving "test:default" with the route "fast" to "test:fast"
    When I post to "/v1/chat/completions":
      """
      {"model": "fast", "messages": [{"role": "user", "content": "hi"}]}
      """
    Then the model was called for "test:fast"
    When I post to "/v1/chat/completions":
      """
      {"model": "gpt-9-expensive", "messages": [{"role": "user", "content": "hi"}]}
      """
    Then the model was called for "test:default"
    When I post to "/v1/responses":
      """
      {"model": "fast", "input": "hi"}
      """
    Then the model was called for "test:fast"

  Scenario: the output limit is capped at what the model can write
    Given a gateway serving "test:default"
    When I post to "/v1/responses":
      """
      {"model": "m", "input": "hi", "max_output_tokens": 100000}
      """
    Then the model was asked for at most 8000 output tokens

  Scenario Outline: a call refused before anything was said is an HTTP error, in the format of the path
    Given the model replies:
      """
      - error: {kind: throttle, code: rate, message: slow down, retryable: true}
      """
    And a gateway serving "test:default"
    When I post to "<path>":
      """
      <body>
      """
    Then the answer is the status 429
    And the answer body is:
      """
      <error>
      """

    Examples:
      | path                 | body                                                                           | error                                                          |
      | /v1/messages         | {"max_tokens": 5, "stream": true, "messages": [{"role": "user", "content": "x"}]} | {"type": "error", "error": {"type": "rate_limit_error"}}      |
      | /v1/chat/completions | {"stream": true, "messages": [{"role": "user", "content": "x"}]}               | {"error": {"code": "rate_limit_exceeded"}}                     |
      | /v1/responses        | {"stream": true, "input": "x"}                                                 | {"error": {"code": "rate_limit_exceeded"}}                     |
      | /v1/responses        | {"input": "x"}                                                                 | {"error": {"code": "rate_limit_exceeded"}}                     |

  Scenario: a call that fails after the stream began ends the stream with the format's failure
    Given the model replies:
      """
      - errorAfter:
          - {kind: text, index: 0, text: "Hel"}
        error: {kind: transport, code: reset, message: connection lost, retryable: true}
      """
    And a gateway serving "test:default"
    When I post to "/v1/responses":
      """
      {"stream": true, "input": "x"}
      """
    Then the answer is the status 200
    And the answer stream events are:
      """
      response.created {}
      response.in_progress {}
      response.output_item.added {}
      response.content_part.added {}
      response.output_text.delta {"delta":"Hel"}
      response.output_text.done {}
      response.content_part.done {}
      response.output_item.done {}
      response.failed {"response":{"status":"failed","error":{"code":"server_error","message":"connection lost"}}}
      """

  Scenario: Claude Code's own endpoint is a gateway: its environment points at the anthropic path
    Given the model replies:
      """
      - events:
          - {kind: text, index: 0, text: "hello from the partner model"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 4, outputTokens: 5}}
      """
    When the Claude Code binding starts its endpoint on "bedrock-eu:eu.amazon.nova-2-lite-v1:0"
    Then the CLI's environment names the endpoint and carries the token
    When Claude Code posts to the endpoint "/v1/messages":
      """
      {"model": "eu.amazon.nova-2-lite-v1:0", "max_tokens": 64, "stream": true, "messages": [{"role": "user", "content": "hi"}]}
      """
    Then the answer stream events are:
      """
      message_start {}
      content_block_start {"content_block":{"type":"text"}}
      content_block_delta {"delta":{"type":"text_delta","text":"hello from the partner model"}}
      content_block_stop {}
      message_delta {"delta":{"stop_reason":"end_turn"}}
      message_stop {}
      """
    And the model was called for "bedrock-eu:eu.amazon.nova-2-lite-v1:0"

  Scenario: Codex's endpoint is a gateway too, with a throw-away home that points Codex at it
    Given the model replies:
      """
      - events:
          - {kind: text, index: 0, text: "hello from the partner model"}
          - {kind: content_stop, index: 0}
          - {kind: message_stop, stopReason: end_turn}
          - {kind: usage, usage: {inputTokens: 4, outputTokens: 5}}
      """
    When the Codex binding starts its endpoint on "ollama:qwen3.5:9b"
    Then the CLI's environment names the endpoint and carries the token
    And the Codex home holds a config for one provider on the Responses wire
    When Codex posts to the endpoint "/v1/responses":
      """
      {"model": "ollama:qwen3.5:9b", "stream": true, "input": [{"type": "message", "role": "user", "content": [{"type": "input_text", "text": "hi"}]}]}
      """
    Then the answer stream events are:
      """
      response.created {}
      response.in_progress {}
      response.output_item.added {}
      response.content_part.added {}
      response.output_text.delta {"delta":"hello from the partner model"}
      response.output_text.done {}
      response.content_part.done {}
      response.output_item.done {}
      response.completed {"response":{"status":"completed"}}
      """
    And the model was called for "ollama:qwen3.5:9b"
    And stopping the endpoint removes the Codex home
