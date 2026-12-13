Feature: The openai-responses codec (OpenAI Responses, what Codex speaks)
  A Responses request, as Codex 0.161 sends it, is decoded to our own conversation and a model's stream is written back as the
  typed events Codex reads. Pure functions. Fixtures are the request shape recorded from a real `codex exec` against a local
  server, and the events Codex's SSE parser handles (docs/MODEL_GATEWAY.md has the sources).

  Scenario: a Codex request: instructions, developer and user items, a call and its output, hosted tools left out
    Given a request in the "openai-responses" format:
      """
      {
        "model": "bedrock-eu:eu.amazon.nova-2-lite-v1:0", "stream": true, "store": false, "parallel_tool_calls": true,
        "tool_choice": "auto", "reasoning": {"summary": "auto"}, "include": ["reasoning.encrypted_content"],
        "prompt_cache_key": "thread-1", "client_metadata": {"thread_id": "thread-1"},
        "instructions": "You are Codex.",
        "tools": [
          {"type": "function", "name": "exec_command", "description": "Runs a command", "parameters": {"type": "object", "properties": {"cmd": {"type": "string"}}, "required": ["cmd"]}, "strict": false},
          {"type": "namespace", "name": "multi_agent_v1", "description": "sub-agents", "tools": [{"type": "function", "name": "close_agent", "parameters": {"type": "object"}}]},
          {"type": "web_search", "external_web_access": false}
        ],
        "input": [
          {"type": "message", "id": "msg_1", "role": "developer", "content": [{"type": "input_text", "text": "<permissions>read-only</permissions>"}]},
          {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "list the files"}]},
          {"type": "reasoning", "id": "rs_1", "summary": [], "encrypted_content": "gAAAA"},
          {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "I will look.", "annotations": []}]},
          {"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": "exec_command", "arguments": "{\"cmd\":\"ls\"}"},
          {"type": "function_call", "id": "fc_2", "call_id": "call_2", "name": "exec_command", "arguments": "{\"cmd\":\"pwd\"}"},
          {"type": "function_call_output", "call_id": "call_1", "output": "a.txt"},
          {"type": "function_call_output", "call_id": "call_2", "output": [{"type": "input_text", "text": "/work"}]},
          {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "thanks"}]}
        ]
      }
      """
    When the "openai-responses" codec decodes it
    Then the system text is "You are Codex.\n\n<permissions>read-only</permissions>"
    And the tools are "exec_command"
    And the conversation is:
      """
      user: text "list the files"
      assistant: text "I will look."
      assistant: tool_use exec_command {"cmd":"ls"} (call_1)
      assistant: tool_use exec_command {"cmd":"pwd"} (call_2)
      tool: tool_result call_1 ok "a.txt"
      tool: tool_result call_2 ok "/work"
      user: text "thanks"
      """
    And the request settings include:
      """
      {"stream": true, "includeUsage": false}
      """

  Scenario: a plain string input, with the output limit and a forced tool
    Given a request in the "openai-responses" format:
      """
      {"model": "m", "input": "hi", "max_output_tokens": 256, "temperature": 0.5,
       "tool_choice": {"type": "function", "name": "lookup"},
       "tools": [{"type": "function", "name": "lookup", "parameters": null}]}
      """
    When the "openai-responses" codec decodes it
    Then the conversation is:
      """
      user: text "hi"
      """
    And the tools are "lookup"
    And the request settings include:
      """
      {"maxTokens": 256, "temperature": 0.5, "toolChoice": {"name": "lookup"}, "stream": false}
      """

  Scenario Outline: a request that is not a request is refused
    Given a request in the "openai-responses" format:
      """
      <body>
      """
    When the "openai-responses" codec decodes it
    Then the request is refused saying "<why>"

    Examples:
      | body                                                                                       | why                   |
      | 5                                                                                          | not a JSON object     |
      | {"model": "m"}                                                                             | string or a list      |
      | {"input": []}                                                                              | carries anything      |
      | {"input": [{"role": "assistant", "content": "x"}]}                                         | must be from the user |
      | {"input": [{"role": "narrator", "content": "x"}]}                                          | unknown role          |
      | {"input": [{"role": "user", "content": "q"}, {"type": "function_call", "name": "n"}]}      | call_id               |
      | {"input": [{"role": "user", "content": "q"}, {"type": "function_call_output", "output": "x"}]} | no call_id        |
      | {"input": "q", "max_output_tokens": 0}                                                     | positive integer      |

  Scenario: streamed text, with the whole response at the end
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hel"}
      - {kind: text, index: 0, text: "lo"}
      - {kind: content_stop, index: 0}
      - {kind: message_stop, stopReason: end_turn}
      - {kind: usage, usage: {inputTokens: 10, outputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 1}}
      """
    When the answer is encoded as a "openai-responses" stream
    Then the stream events are:
      """
      response.created {"response":{"id":"id_test","object":"response","status":"in_progress","model":"test-model","output":[]},"sequence_number":0}
      response.in_progress {"response":{"status":"in_progress"},"sequence_number":1}
      response.output_item.added {"output_index":0,"item":{"type":"message","id":"msg_id_test_0","role":"assistant","status":"in_progress","content":[]},"sequence_number":2}
      response.content_part.added {"item_id":"msg_id_test_0","output_index":0,"content_index":0,"part":{"type":"output_text","text":""},"sequence_number":3}
      response.output_text.delta {"item_id":"msg_id_test_0","output_index":0,"content_index":0,"delta":"Hel","sequence_number":4}
      response.output_text.delta {"delta":"lo","sequence_number":5}
      response.output_text.done {"text":"Hello","sequence_number":6}
      response.content_part.done {"part":{"type":"output_text","text":"Hello"},"sequence_number":7}
      response.output_item.done {"output_index":0,"item":{"type":"message","status":"completed","content":[{"type":"output_text","text":"Hello"}]},"sequence_number":8}
      response.completed {"response":{"id":"id_test","status":"completed","output":[{"type":"message","content":[{"text":"Hello"}]}],"usage":{"input_tokens":13,"input_tokens_details":{"cached_tokens":2},"output_tokens":5,"output_tokens_details":{"reasoning_tokens":0},"total_tokens":18}},"sequence_number":9}
      """

  Scenario: reasoning, a tool call, and a second one in parallel
    Given the model streams:
      """
      - {kind: reasoning, index: 0, text: "thinking", signature: null, redactedData: null}
      - {kind: content_stop, index: 0}
      - {kind: tool_use_start, index: 1, toolUseId: call_1, name: exec_command}
      - {kind: tool_use_input, index: 1, partialJson: '{"cmd":'}
      - {kind: tool_use_input, index: 1, partialJson: '"ls"}'}
      - {kind: content_stop, index: 1}
      - {kind: tool_use_start, index: 2, toolUseId: call_2, name: exec_command}
      - {kind: tool_use_input, index: 2, partialJson: '{"cmd":"pwd"}'}
      - {kind: content_stop, index: 2}
      - {kind: message_stop, stopReason: tool_use}
      - {kind: usage, usage: {inputTokens: 3, outputTokens: 4}}
      """
    When the answer is encoded as a "openai-responses" stream
    Then the stream events are:
      """
      response.created {}
      response.in_progress {}
      response.output_item.added {"output_index":0,"item":{"type":"reasoning","id":"rs_id_test_0","summary":[]}}
      response.reasoning_summary_part.added {"summary_index":0}
      response.reasoning_summary_text.delta {"delta":"thinking","summary_index":0}
      response.reasoning_summary_text.done {"text":"thinking"}
      response.reasoning_summary_part.done {"part":{"type":"summary_text","text":"thinking"}}
      response.output_item.done {"output_index":0,"item":{"type":"reasoning","summary":[{"type":"summary_text","text":"thinking"}]}}
      response.output_item.added {"output_index":1,"item":{"type":"function_call","id":"fc_id_test_1","call_id":"call_1","name":"exec_command","arguments":"","status":"in_progress"}}
      response.function_call_arguments.delta {"item_id":"fc_id_test_1","output_index":1,"delta":"{\"cmd\":"}
      response.function_call_arguments.delta {"delta":"\"ls\"}"}
      response.function_call_arguments.done {"item_id":"fc_id_test_1","name":"exec_command","arguments":"{\"cmd\":\"ls\"}"}
      response.output_item.done {"output_index":1,"item":{"type":"function_call","call_id":"call_1","arguments":"{\"cmd\":\"ls\"}","status":"completed"}}
      response.output_item.added {"output_index":2,"item":{"type":"function_call","call_id":"call_2"}}
      response.function_call_arguments.delta {"output_index":2,"delta":"{\"cmd\":\"pwd\"}"}
      response.function_call_arguments.done {"arguments":"{\"cmd\":\"pwd\"}"}
      response.output_item.done {"output_index":2,"item":{"call_id":"call_2","arguments":"{\"cmd\":\"pwd\"}"}}
      response.completed {"response":{"status":"completed","output":[{"type":"reasoning"},{"type":"function_call","call_id":"call_1"},{"type":"function_call","call_id":"call_2"}]}}
      """

  Scenario: a model that ran out of output ends the response as incomplete
    Given the model streams:
      """
      - {kind: text, index: 0, text: "cut of"}
      - {kind: content_stop, index: 0}
      - {kind: message_stop, stopReason: max_tokens}
      - {kind: usage, usage: {inputTokens: 1, outputTokens: 1}}
      """
    When the answer is encoded as a "openai-responses" stream
    Then the stream events are:
      """
      response.created {}
      response.in_progress {}
      response.output_item.added {}
      response.content_part.added {}
      response.output_text.delta {"delta":"cut of"}
      response.output_text.done {"text":"cut of"}
      response.content_part.done {}
      response.output_item.done {}
      response.incomplete {"response":{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"}}}
      """

  Scenario: a call that fails after the stream began is a failed response
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hel"}
      """
    And the call fails with the "throttle" error "slow down" coded "rate", retryable "yes"
    When the answer is encoded as a "openai-responses" stream
    Then the stream events are:
      """
      response.created {}
      response.in_progress {}
      response.output_item.added {}
      response.content_part.added {}
      response.output_text.delta {"delta":"Hel"}
      response.output_text.done {"text":"Hel"}
      response.content_part.done {}
      response.output_item.done {}
      response.failed {"response":{"status":"failed","error":{"code":"rate_limit_exceeded","message":"slow down"}}}
      """

  Scenario Outline: a failed call is the status and body an OpenAI client reads
    Given the call fails with the "<kind>" error "<message>" coded "<code>", retryable "<retry>"
    When the failure is encoded as "openai-responses"
    Then the failure is the status <status> with the body:
      """
      {"error": {"message": "<text>", "type": "<type>", "param": null, "code": "<errcode>"}}
      """

    Examples:
      | kind      | message   | code             | retry | status | type                  | text                                                       | errcode                 |
      | throttle  | slow down | rate             | yes   | 429    | requests              | slow down                                                  | rate_limit_exceeded     |
      | request   | too long  | context_overflow | no    | 400    | invalid_request_error | This model's maximum context length was exceeded: too long | context_length_exceeded |
      | transport | gone      | reset            | no    | 500    | server_error          | gone                                                       | reset                   |

  Scenario: a whole response for a request that did not stream
    Given the model streams:
      """
      - {kind: text, index: 0, text: "Hello"}
      - {kind: content_stop, index: 0}
      - {kind: tool_use_start, index: 1, toolUseId: call_1, name: exec_command}
      - {kind: tool_use_input, index: 1, partialJson: '{"cmd":"ls"}'}
      - {kind: content_stop, index: 1}
      - {kind: message_stop, stopReason: tool_use}
      - {kind: usage, usage: {inputTokens: 3, outputTokens: 4}}
      """
    When the answer is encoded as a "openai-responses" message
    Then the message is:
      """
      {
        "id": "id_test", "object": "response", "created_at": 1700000000, "status": "completed", "model": "test-model",
        "output": [
          {"type": "message", "id": "msg_id_test_0", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": "Hello", "annotations": []}]},
          {"type": "function_call", "id": "fc_id_test_1", "call_id": "call_1", "name": "exec_command", "arguments": "{\"cmd\":\"ls\"}", "status": "completed"}
        ],
        "usage": {"input_tokens": 3, "input_tokens_details": {"cached_tokens": 0}, "output_tokens": 4, "output_tokens_details": {"reasoning_tokens": 0}, "total_tokens": 7},
        "error": null, "incomplete_details": null
      }
      """
