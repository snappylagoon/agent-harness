Feature: A compaction that stayed over its budget says so in its run and in the trace
  The `summaries.session` run's result carries `overBudget`, the summary's `tokens` and the `targetTokens` it was asked for, and the
  trace's summary step shows them, so a summary that grew past its budget can be seen from stored data alone.

  Scenario: an over-long summary is flagged in the run and the trace
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1", usage: { input: 800, output: 50 } }
      - '$LONG_SUMMARY'
      - '$LONG_SUMMARY'
      - { text: "A2", usage: { input: 60, output: 20 } }
      - { text: "A3", usage: { input: 70, output: 20 } }
      """
    And a kernel booted from the standard plugins
    And the agent compacts past 70 percent of its window, keeping 1 recent turns
    When I open a session on the storage seam
    And I send "Q1" in the session
    And I send "Q2" in the session
    And I send "Q3" in the session
    Then 1 events of kind "operation.completed" were emitted
    And the last "operation.completed" event says the summary is over its budget
    When I explain the session from its stored data
    Then the trace has no problems
    And summary step 1 of the trace is over its budget, with its size and target
    
  Scenario: a summary within its budget is shown as such
    Given the provider "fake" has a context window of 1000 tokens and replies of up to 100 tokens
    And the provider "fake" replies:
      """
      - { text: "A1", usage: { input: 800, output: 50 } }
      - '{"summary": "the user asked Q1 and was told A1", "left_out": ""}'
      - { text: "A2", usage: { input: 60, output: 20 } }
      - { text: "A3", usage: { input: 70, output: 20 } }
      """
    And a kernel booted from the standard plugins
    And the agent compacts past 70 percent of its window, keeping 1 recent turns
    When I open a session on the storage seam
    And I send "Q1" in the session
    And I send "Q2" in the session
    And I send "Q3" in the session
    And I explain the session from its stored data
    Then summary step 1 of the trace is within its budget
