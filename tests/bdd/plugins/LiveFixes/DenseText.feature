Feature: A chunk the model refuses as too long is split and retried, never the end of its owner
  Found live: on a 2,048 token window every chunk of a pasted JSON, code or hex message overflowed (`context_overflow`), so the
  owner was retried three times and given up, and the message never got a vector. The estimate is now content aware, and an
  overflow the estimate did not foresee halves the window for that part and splits it again (up to three times), recording the
  finer chunks as the owner's chunks.

  Background:
    Given the host embeds with "fake:embed"
    And the fake embedding models have an input window of 100 tokens
    And the provider "fake" replies:
      """
      - "Noted."
      """

  Scenario: a chunk that overflows the real window is split and the owner is embedded, with no attempt spent
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And the fake embedder counts 1500 thousandths of a token a character and refuses an input over 100 tokens
    And a turn is stored in the session "s1" holding only a message of 3000 hex characters
    When the embedder drains every kind
    Then the last drain gave up on 0 owners
    And the tenant holds 0 "given up" jobs for "edge"
    And the tenant holds vectors of "edge" owners made by "fake:embed" of 1024 dimensions
    And the texts the embedder accepted cover 3000 characters in all
    And the embedding status of the tenant counts at least 1 edges, 0 summaries and 0 facts embedded by "fake:embed"

  Scenario: an input that overflows even at the finest split costs the owner an attempt, and it is given up in the end
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And the fake embedder counts 100000 thousandths of a token a character and refuses an input over 10 tokens
    And a turn is stored in the session "s1" holding only a message of 300 hex characters
    When the embedder drains every kind
    Then the tenant holds 1 "given up" jobs for "edge"
