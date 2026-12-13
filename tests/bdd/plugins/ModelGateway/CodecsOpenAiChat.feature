Feature: The openai-chat codec (OpenAI Chat Completions)
  A Chat Completions request is decoded to our own conversation and a model's stream is written back as chat.completion.chunk
  events. Pure functions. The shapes follow OpenAI's API reference (docs/MODEL_GATEWAY.md has the sources).

  Scenario: a conversation with a system prompt, an image, a parallel tool call and its results
    Given a request in the "openai-chat" format:
      """
      {
        "model": "gpt-x", "stream": true, "stream_options": {"include_usage": true},
        "max_completion_tokens": 500, "temperature": 0.2, "top_p": 0.9, "stop": "END",
        "tool_choice": {"type": "function", "function": {"name": "get_weather"}},
        "tools": [
          {"type": "function", "function": {"name": "get_weather", "description": "Weather", "parameters": {"type": "object", "properties": {"city": {"type": "string"}}}}},
          {"type": "function", "function": {"name": "get_time"}}
        ],
        "messages": [
          {"role": "developer", "content": "Be brief."},
          {"role": "system", "content": [{"type": "text", "text": "Use metric."}]},
          {"role": "user", "content": [
            {"type": "text", "text": "weather and time in Paris?"},
            {"type": "image_url", "image_url": {"url": "data:image/png;base64,iVBORw0KGgo="}},
            {"type": "image_url", "image_url": {"url": "https://example.com/a.png"}}
          ]},
          {"role": "assistant", "content": null, "tool_calls": [
            {"id": "call_1", "type": "function", "function": {"name": "get_weather", "arguments": "{\"city\":\"Paris\"}"}},
            {"id": "call_2", "type": "function", "function": {"name": "get_time", "arguments": "{}"}}
          ]},
          {"role": "tool", "tool_call_id": "call_1", "content": "sunny"},
          {"role": "tool", "tool_call_id": "call_2", "content": [{"type": "text", "text": "noon"}]},
          {"role": "user", "content": "thanks"}
        ]
      }
      """
    When the "openai-chat" codec decodes it
    Then the system text is "Be brief.\n\nUse metric."
    And the tools are "get_weather, get_time"
    And the conversation is:
      """
      user: text "weather and time in Paris?"
      user: file image/png
      user: text "[image from a URL not passed on]"
      assistant: tool_use get_weather {"city":"Paris"} (call_1)
      assistant: tool_use get_time {} (call_2)
      tool: tool_result call_1 ok "sunny"
      tool: tool_result call_2 ok "noon"
      user: text "thanks"
      """
    And the request settings include:
      """
      {"maxTokens": 500, "temperature": 0.2, "topP": 0.9, "stopSequences": ["END"], "stream": true, "includeUsage": true, "toolChoice": {"name": "get_weather"}}
      """

  Scenario: tool_choice none withdraws the tools, and the older max_tokens is read
    Given a request in the "openai-chat" format:
      """
      {"model": "m", "max_tokens": 64, "tool_choice": "none",
       "tools": [{"type": "function", "function": {"name": "a"}}],
       "messages": [{"role": "user", "content": "hi"}]}
      """
    When the "openai-chat" codec decodes it
    Then the tools are "none"
    And the request settings include:
      """
      {"maxTokens": 64, "stream": false, "includeUsage": false}
      """

  Scenario Outline: a request that is not a request is refused
    Given a request in the "openai-chat" format:
      """
      <body>
      """
    When the "openai-chat" codec decodes it
    Then the request is refused saying "<why>"

    Examples:
      | body                                                                                                                                                  | why                   |
      | "x"                                                                                                                                                   | not a JSON object     |
      | {"messages": []}                                                                                                                                      | non-empty list        |
      | {"messages": [{"role": "assistant", "content": "hi"}]}                                                                                                | must be from the user |
      | {"messages": [{"role": "function", "content": "hi"}]}                                                                                                 | unknown role          |
      | {"messages": [{"role": "user", "content": "q"}, {"role": "tool", "content": "x"}]}                                                                    | tool_call_id          |
      | {"messages": [{"role": "user", "content": "q"}, {"role": "assistant", "tool_calls": [{"id": "c", "function": {"name": "n", "arguments": "{oops"}}]}]} | not JSON              |
      | {"messages": [{"role": "user", "content": "q"}], "max_tokens": -1}                                                                                    | positive integer      |

  Scenario: streamed text, then the usage chunk the client asked for, then DONE
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hel"}
      - {kind: text, index: 0, text: "lo"}
      - {kind: content_stop, index: 0}
      - {kind: message_stop, stopReason: end_turn}
      - {kind: usage, usage: {inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1}}
      """
    When the answer is encoded as a "openai-chat" stream that reports usage
    Then the stream events are:
      """
      data {"id":"id_test","object":"chat.completion.chunk","created":1700000000,"model":"test-model","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}
      data {"choices":[{"delta":{"content":"Hel"},"finish_reason":null}]}
      data {"choices":[{"delta":{"content":"lo"},"finish_reason":null}]}
      data {"choices":[{"delta":{},"finish_reason":"stop"}]}
      data {"choices":[],"usage":{"prompt_tokens":13,"completion_tokens":5,"total_tokens":18,"prompt_tokens_details":{"cached_tokens":2}}}
      data [DONE]
      """

  Scenario: without stream_options there is no usage chunk
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hi"}
      - {kind: content_stop, index: 0}
      - {kind: message_stop, stopReason: max_tokens}
      - {kind: usage, usage: {inputTokens: 1, outputTokens: 1}}
      """
    When the answer is encoded as a "openai-chat" stream
    Then the stream events are:
      """
      data {"choices":[{"delta":{"role":"assistant"}}]}
      data {"choices":[{"delta":{"content":"Hi"}}]}
      data {"choices":[{"delta":{},"finish_reason":"length"}]}
      data [DONE]
      """

  Scenario: two tool calls in parallel are indexed deltas
    Given the model streams:
      """
      - {kind: reasoning, index: 0, text: "not sent", signature: null, redactedData: null}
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
    When the answer is encoded as a "openai-chat" stream
    Then the stream events are:
      """
      data {"choices":[{"delta":{"role":"assistant","content":""}}]}
      data {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":""}}]}}]}
      data {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\"city\":"}}]}}]}
      data {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"Paris\"}"}}]}}]}
      data {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_2","type":"function","function":{"name":"get_time","arguments":""}}]}}]}
      data {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"{}"}}]}}]}
      data {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}
      data [DONE]
      """

  Scenario: a call that fails after the stream began is an error object
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hel"}
      """
    And the call fails with the "transport" error "busy" coded "unavailable", retryable "yes"
    When the answer is encoded as a "openai-chat" stream
    Then the stream events are:
      """
      data {"choices":[{"delta":{"role":"assistant"}}]}
      data {"choices":[{"delta":{"content":"Hel"}}]}
      data {"error":{"message":"busy","type":"server_error","code":"server_is_overloaded"}}
      """

  Scenario Outline: a failed call is the status and body an OpenAI client reads
    Given the call fails with the "<kind>" error "<message>" coded "<code>", retryable "<retry>"
    When the failure is encoded as "openai-chat"
    Then the failure is the status <status> with the body:
      """
      {"error": {"message": "<text>", "type": "<type>", "param": null, "code": "<errcode>"}}
      """

    Examples:
      | kind      | message   | code             | retry | status | type                  | text                                                                  | errcode                |
      | throttle  | slow down | rate             | yes   | 429    | requests              | slow down                                                             | rate_limit_exceeded    |
      | transport | busy      | unavailable      | yes   | 503    | server_error          | busy                                                                  | server_is_overloaded   |
      | request   | bad input | invalid          | no    | 400    | invalid_request_error | bad input                                                             | invalid                |
      | request   | too long  | context_overflow | no    | 400    | invalid_request_error | This model's maximum context length was exceeded: too long            | context_length_exceeded |
      | transport | gone      | reset            | no    | 500    | server_error          | gone                                                                  | reset                  |

  Scenario: a whole completion for a request that did not stream
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hello"}
      - {kind: content_stop, index: 0}
      - {kind: tool_use_start, index: 1, toolUseId: call_1, name: get_weather}
      - {kind: tool_use_input, index: 1, partialJson: '{"city":"Paris"}'}
      - {kind: content_stop, index: 1}
      - {kind: message_stop, stopReason: tool_use}
      - {kind: usage, usage: {inputTokens: 3, outputTokens: 4, cacheReadTokens: 1}}
      """
    When the answer is encoded as a "openai-chat" message
    Then the message is:
      """
      {
        "id": "id_test", "object": "chat.completion", "created": 1700000000, "model": "test-model",
        "choices": [{
          "index": 0, "logprobs": null, "finish_reason": "tool_calls",
          "message": {"role": "assistant", "content": "Hello", "refusal": null, "tool_calls": [
            {"id": "call_1", "type": "function", "function": {"name": "get_weather", "arguments": "{\"city\":\"Paris\"}"}}
          ]}
        }],
        "usage": {"prompt_tokens": 4, "completion_tokens": 4, "total_tokens": 8,
                  "prompt_tokens_details": {"cached_tokens": 1}, "completion_tokens_details": {"reasoning_tokens": 0}}
      }
      """
