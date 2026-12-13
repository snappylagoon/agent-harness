Feature: The anthropic codec (what Claude Code speaks)
  Anthropic's Messages API is decoded to our own conversation and a model's stream is written back as the server-sent events Claude
  Code reads. Pure functions: no server, no model. The shapes are those recorded from Claude Code 2.1 and Anthropic's streaming docs.

  Scenario: a Claude Code request is a conversation, with its extras left out
    Given a request in the "anthropic" format:
      """
      {
        "model": "claude-sonnet-5-5", "max_tokens": 32000, "stream": true, "temperature": 1,
        "thinking": {"type": "adaptive"}, "metadata": {"user_id": "u"},
        "system": [
          {"type": "text", "text": "x-anthropic-billing-header: cc_version=2.1.293"},
          {"type": "text", "text": "You are Claude Code.", "cache_control": {"type": "ephemeral"}}
        ],
        "tools": [
          {"name": "Read", "description": "Reads a file", "input_schema": {"type": "object", "properties": {"file_path": {"type": "string"}}}},
          {"type": "web_search_20250305", "name": "web_search"}
        ],
        "messages": [
          {"role": "user", "content": [{"type": "text", "text": "read notes.txt"}]},
          {"role": "assistant", "content": [
            {"type": "thinking", "thinking": "I should read it", "signature": "sig"},
            {"type": "tool_use", "id": "toolu_1", "name": "Read", "input": {"file_path": "notes.txt"}}
          ]},
          {"role": "user", "content": [
            {"type": "tool_result", "tool_use_id": "toolu_1", "content": [{"type": "text", "text": "file says hi"}]},
            {"type": "text", "text": "thanks"}
          ]},
          {"role": "system", "content": "environment: linux"}
        ]
      }
      """
    When the "anthropic" codec decodes it
    Then the system text is "You are Claude Code."
    And the tools are "Read"
    And the conversation is:
      """
      user: text "read notes.txt"
      assistant: reasoning
      assistant: tool_use Read {"file_path":"notes.txt"} (toolu_1)
      tool: tool_result toolu_1 ok "file says hi"
      user: text "thanks"
      user: text "environment: linux"
      """
    And the request settings include:
      """
      {"maxTokens": 32000, "stream": true, "temperature": 1}
      """

  Scenario Outline: a request that is not a request is refused
    Given a request in the "anthropic" format:
      """
      <body>
      """
    When the "anthropic" codec decodes it
    Then the request is refused saying "<why>"

    Examples:
      | body                                                                     | why                   |
      | [1]                                                                      | not a JSON object     |
      | {"max_tokens": 5, "messages": []}                                        | non-empty list        |
      | {"messages": [{"role": "user", "content": "hi"}]}                        | max_tokens            |
      | {"max_tokens": 5, "messages": [{"role": "assistant", "content": "hi"}]}  | must be from the user |
      | {"max_tokens": 5, "messages": [{"role": "robot", "content": "hi"}]}      | unknown role          |

  Scenario: streamed text and its usage
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hel"}
      - {kind: text, index: 0, text: "lo"}
      - {kind: content_stop, index: 0}
      - {kind: message_stop, stopReason: end_turn}
      - {kind: usage, usage: {inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1}}
      """
    When the answer is encoded as a "anthropic" stream
    Then the stream events are:
      """
      message_start {"message":{"id":"id_test","type":"message","role":"assistant","model":"test-model","content":[],"stop_reason":null}}
      content_block_start {"index":0,"content_block":{"type":"text","text":""}}
      content_block_delta {"index":0,"delta":{"type":"text_delta","text":"Hel"}}
      content_block_delta {"index":0,"delta":{"type":"text_delta","text":"lo"}}
      content_block_stop {"index":0}
      message_delta {"delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":2,"cache_creation_input_tokens":1}}
      message_stop {"type":"message_stop"}
      """

  Scenario: thinking and then two tool calls in parallel
    Given the model streams:
      """
      - {kind: reasoning, index: 0, text: "hmm", signature: null, redactedData: null}
      - {kind: reasoning, index: 0, text: "", signature: "sig-1", redactedData: null}
      - {kind: content_stop, index: 0}
      - {kind: tool_use_start, index: 1, toolUseId: call_1, name: get_weather}
      - {kind: tool_use_input, index: 1, partialJson: '{"city":'}
      - {kind: tool_use_input, index: 1, partialJson: '"Paris"}'}
      - {kind: content_stop, index: 1}
      - {kind: tool_use_start, index: 2, toolUseId: call_2, name: get_time}
      - {kind: tool_use_input, index: 2, partialJson: '{}'}
      - {kind: content_stop, index: 2}
      - {kind: message_stop, stopReason: tool_use}
      - {kind: usage, usage: {inputTokens: 3, outputTokens: 4}}
      """
    When the answer is encoded as a "anthropic" stream
    Then the stream events are:
      """
      message_start {}
      content_block_start {"index":0,"content_block":{"type":"thinking"}}
      content_block_delta {"index":0,"delta":{"type":"thinking_delta","thinking":"hmm"}}
      content_block_delta {"index":0,"delta":{"type":"signature_delta","signature":"sig-1"}}
      content_block_stop {"index":0}
      content_block_start {"index":1,"content_block":{"type":"tool_use","id":"call_1","name":"get_weather","input":{}}}
      content_block_delta {"index":1,"delta":{"type":"input_json_delta","partial_json":"{\"city\":"}}
      content_block_delta {"index":1,"delta":{"type":"input_json_delta","partial_json":"\"Paris\"}"}}
      content_block_stop {"index":1}
      content_block_start {"index":2,"content_block":{"type":"tool_use","id":"call_2","name":"get_time"}}
      content_block_delta {"index":2,"delta":{"type":"input_json_delta","partial_json":"{}"}}
      content_block_stop {"index":2}
      message_delta {"delta":{"stop_reason":"tool_use"},"usage":{"input_tokens":3,"output_tokens":4}}
      message_stop {}
      """

  Scenario: a call that fails after the stream began is an error event
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hel"}
      """
    And the call fails with the "throttle" error "slow down" coded "rate", retryable "yes"
    When the answer is encoded as a "anthropic" stream
    Then the stream events are:
      """
      message_start {}
      content_block_start {"index":0}
      content_block_delta {"index":0}
      error {"type":"error","error":{"type":"rate_limit_error","message":"slow down (rate)"}}
      """

  Scenario Outline: a failed call is the status and body Claude Code reads
    Given the call fails with the "<kind>" error "<message>" coded "<code>", retryable "<retry>"
    When the failure is encoded as "anthropic"
    Then the failure is the status <status> with the body:
      """
      {"type": "error", "error": {"type": "<type>", "message": "<text>"}}
      """

    Examples:
      | kind      | message   | code             | retry | status | type                  | text                                            |
      | throttle  | slow down | rate             | yes   | 429    | rate_limit_error      | slow down (rate)                                |
      | transport | busy      | unavailable      | yes   | 529    | overloaded_error      | busy (unavailable)                              |
      | request   | bad input | invalid          | no    | 400    | invalid_request_error | bad input (invalid)                             |
      | request   | too long  | context_overflow | no    | 400    | invalid_request_error | prompt is too long: too long (context_overflow) |
      | transport | gone      | reset            | no    | 500    | api_error             | gone (reset)                                    |

  Scenario: a whole message for a request that did not stream
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hello"}
      - {kind: content_stop, index: 0}
      - {kind: tool_use_start, index: 1, toolUseId: call_1, name: get_weather}
      - {kind: tool_use_input, index: 1, partialJson: '{"city":"Paris"}'}
      - {kind: content_stop, index: 1}
      - {kind: message_stop, stopReason: tool_use}
      - {kind: usage, usage: {inputTokens: 3, outputTokens: 4}}
      """
    When the answer is encoded as a "anthropic" message
    Then the message is:
      """
      {
        "id": "id_test", "type": "message", "role": "assistant", "model": "test-model",
        "content": [
          {"type": "text", "text": "Hello"},
          {"type": "tool_use", "id": "call_1", "name": "get_weather", "input": {"city": "Paris"}}
        ],
        "stop_reason": "tool_use", "stop_sequence": null,
        "usage": {"input_tokens": 3, "output_tokens": 4, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 0}
      }
      """
