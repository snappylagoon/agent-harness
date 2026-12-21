Feature: A conversation that outgrows its model's window is compacted, and the compaction can be explained
  An agent built from the registries runs our own loop with a compaction node in front of every model call. The node reads the
  window of the model it calls (its card), sums what the provider counted on the last call, and past a share of the window puts a
  summary in place of the earlier turns in what the model is sent. The transcript stays whole. The compaction is a step of the
  trace like a model call: which model wrote it, what it covers and what it cost. Offline: the model is scripted, and the scripted
  reply to the summarising call is the summary.

  Scenario: a long session is summarised, in what the model is sent only, and the trace says so
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1", usage: { input: 800, output: 50 } }
      - '{"summary": "the user asked Q1 and was told A1", "left_out": "nothing of note"}'
      - { text: "A2", usage: { input: 60, output: 20 } }
      - { text: "A3", usage: { input: 70, output: 20 } }
      """
    And a kernel booted from the standard plugins
    And the agent compacts past 70 percent of its window, keeping 1 recent turns
    When I open a session on the storage seam
    And I send "Q1" in the session
    And I send "Q2" in the session
    And I send "Q3" in the session
    Then turn 2 of the session ended as "final_answer"
    And 1 events of kind "operation.completed" were emitted
    And the session holds 3 turns on its timeline
    When I explain the session from its stored data
    Then the trace has no problems
    And the trace has 1 summary steps
    And summary step 1 of the trace was written by "fake:scripted", hangs from turn 2 and covers 2 messages
    And summary step 1 of the trace says what it cost
    And the rendered trace contains "summaries.session ok"
    And the trace's turn 2 model request 1 was sent 2 messages
    And the trace's turn 3 model request 1 was sent 4 messages

  Scenario: switching to a smaller-window model compacts before proceeding with the request
    Given the provider "big" has a context window of 100000 tokens and replies of up to 100 tokens
    And the provider "big" replies:
      """
      - { text: "A1 from the big model", usage: { input: 5000, output: 1000 } }
      """
    And the provider "small" has a context window of 2000 tokens and replies of up to 100 tokens
    And the provider "small" replies:
      """
      - '{"summary": "the user asked Q1 on the big model and got A1", "left_out": ""}'
      - { text: "A2 from the small model", usage: { input: 120, output: 30 } }
      """
    And a kernel booted from the standard plugins
    And the agent is on the harness "<own>" with the model "big:scripted"
    And the agent compacts past 70 percent of its window, keeping 2 recent turns
    When I open a session on the storage seam
    And I send "Q1" in the session
    And the agent is on the harness "<own>" with the model "small:scripted"
    And I send "Q2" in the session
    Then turn 2 of the session ended as "final_answer"
    And 1 events of kind "operation.completed" were emitted
    When I explain the session from its stored data
    Then the trace has no problems
    And the trace has 1 summary steps
    And summary step 1 of the trace was written by "small:scripted", hangs from turn 2 and covers 2 messages
    And the trace's turn 2 model request 1 was sent 2 messages
