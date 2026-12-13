Feature: A pass of the embedder does bounded work, and an owner too large for one pass goes on in the next

  A message of megabytes is thousands of chunks. One pass that embeds them all holds its unit for minutes; one that fails the
  owner for the chunks it did not reach would give up on it for nothing.

  Background:
    Given the provider "fake" replies:
      """
      - "Noted."
      """
    And the memory embedder is "fake:embed"

  Scenario: a huge message is embedded over several passes, and no attempt is spent on the chunks a pass left
    Given the fake embedding models have an input window of 100 tokens
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" has a user message of 40000 words
    When the embedder runs one pass
    Then that pass made at most the bound of inputs, and failed no owner
    When the embedder drains every kind
    Then the texts the embedder was given cover all 40000 "alpha" words
    And the job of the "first" edge of the last turn of "s1" is "done" after 0 attempts
