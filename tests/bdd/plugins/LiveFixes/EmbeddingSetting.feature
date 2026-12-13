Feature: One embedding setting drives facts, turn edges and turn summaries
  Found live: with only `memory.embedding` set, facts were embedded but no turn edge or summary was queued, so `session_search` in
  `semantic` mode answered `{"semantic":true,"hits":[]}`. The host's one embedding now queues all three.

  Background:
    Given the memory embedder is "fake:embed"
    And the side call "summaries.turn" runs on "summarizer:scripted"
    And the chat sessions keep a summary of each turn
    And the provider "fake" replies:
      """
      - "Noted."
      """
    And the provider "summarizer" replies:
      """
      - '{"summary":"Deploys go through the blue pipeline."}'
      """

  Scenario: with only the one embedding set, edges and summaries are queued, embedded and found by meaning
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And the session "s1" is told "Deploys go through the blue pipeline"
    When the embedder drains every kind
    Then the tenant holds vectors of "edge" owners made by "fake:embed" of 1024 dimensions
    And the tenant holds vectors of "turn_summary" owners made by "fake:embed" of 1024 dimensions
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_deploys $twin_blue $twin_pipeline", "edge": "first" }
      """
    Then the result at "semantic" is "true"
    And the hit 1 of the result is of the session "s1" at position 1
