Feature: The embedder's life, end to end: down, partial, up again, another model, another size, a picture it cannot take
  Turns run in a real session and queue their edges. The embedder is a hashing fake that can be down, can fail on some inputs,
  can be changed to another model, and has a model of 256 dimensions. After each step the tools say what a person finds.

  Background:
    Given the host embeds with "fake:embed"
    And the provider "fake" replies:
      """
      - "Noted."
      """

  Scenario: with the embedder down the jobs are given up and search falls back to words, and when it is up again the queue is taken up
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And the embedding model of "fake" is down
    And the session "s1" is told "Deploys go through the blue pipeline"
    When the embedder drains every kind
    Then the tenant holds 2 "given up" jobs for "edge"
    And the tenant holds no vector of "edge" owners made by "fake:embed" of 1024 dimensions
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "hybrid", "query": "blue pipeline", "edge": "first" }
      """
    Then the result at "semantic" is "false"
    And the hit 1 of the result is of the session "s1" at position 1
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "blue pipeline", "edge": "first" }
      """
    Then the result at "semantic" is "false"
    And the hit 1 of the result is of the session "s1" at position 1
    When the embedding model of "fake" is up again
    And the given up owners are queued again
    And the embedder drains every kind
    Then the tenant holds 0 "given up" jobs for "edge"
    And the tenant holds vectors of "edge" owners made by "fake:embed" of 1024 dimensions
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_deploys $twin_blue $twin_pipeline", "edge": "first" }
      """
    Then the result at "semantic" is "true"
    And the hit 1 of the result is of the session "s1" at position 1

  Scenario: an owner given up on keeps the vectors it got and they are searched; the repair embeds the rest
    Given the fake embedding models have an input window of 100 tokens
    And the fake embedding models take 1 inputs per call
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn is stored in the session "s1" holding only a message of 400 words
    And the embedding model fails on inputs that contain "alpha390"
    When the embedder drains every kind
    Then the tenant holds 1 "given up" jobs for "edge"
    And the tenant holds vectors of "edge" owners made by "fake:embed" of 1024 dimensions
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_alpha5 $twin_alpha6 $twin_alpha7", "edge": "first" }
      """
    Then the result at "semantic" is "true"
    And the hit 1 of the result is of the session "s1" at position 1
    And the hit 1 of the result has a relevance above 0.05
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_alpha390", "edge": "first" }
      """
    Then the hit 1 of the result has a relevance below 0.01
    When the embedding model no longer fails on any input
    And the given up owners are queued again
    And the embedder drains every kind
    Then the tenant holds 0 "given up" jobs for "edge"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_alpha390", "edge": "first" }
      """
    Then the hit 1 of the result is of the session "s1" at position 1
    And the hit 1 of the result has a relevance above 0.01

  Scenario: a change of model queues everything again, drops the old vectors, and the new model's are found
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And the session "s1" is told "Deploys go through the blue pipeline"
    When the embedder drains every kind
    Then the tenant holds vectors of "edge" owners made by "fake:embed" of 1024 dimensions
    When the host changes its embedding model to "fake:multi" and everything is queued again
    Then at least 2 owners were queued again
    When the embedder drains every kind
    Then the tenant holds vectors of "edge" owners made by "fake:multi" of 1024 dimensions
    And the tenant holds no vector of "edge" owners made by "fake:embed" of 1024 dimensions
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_deploys $twin_blue $twin_pipeline", "edge": "first" }
      """
    Then the result at "semantic" is "true"
    And the hit 1 of the result is of the session "s1" at position 1

  Scenario: a model of another size is not assumed to have 1,024 dimensions, and the old size is dropped with the old model
    Given the fake provider has a model "narrow" that embeds in 256 dimensions
    And a kernel booted from the standard plugins
    And "ann" opens the session "s2"
    And the session "s2" is told "Deploys go through the blue pipeline"
    When the embedder drains every kind
    Then the tenant holds vectors of "edge" owners made by "fake:embed" of 1024 dimensions
    When the host changes its embedding model to "fake:narrow" and everything is queued again
    And the embedder drains every kind
    Then the tenant holds vectors of "edge" owners made by "fake:narrow" of 256 dimensions
    And the tenant holds no vector of "edge" owners made by "fake:embed" of 1024 dimensions
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin256_deploys $twin256_blue $twin256_pipeline", "edge": "first" }
      """
    Then the result at "semantic" is "true"
    And the hit 1 of the result is of the session "s2" at position 1
    And the hit 1 of the result has a relevance above 0.5

  Scenario: a picture on a text-only model is skipped, not failed, and its text is still found
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn is stored in the session "s1" asking "what is in this photo of the harbour" with a picture of 64 bytes and answered "A nice picture."
    When the embedder drains every kind
    Then the last drain gave up on 0 owners
    And the last drain recorded 1 skipped parts
    And the tenant holds 0 "given up" jobs for "edge"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_photo $twin_harbour", "edge": "first" }
      """
    Then the hit 1 of the result is of the session "s1" at position 1

  # Fixed in the live-fixes pass: an input of a batched call that fails is asked alone, and only the owner whose input fails spends an attempt; the
  # owners never asked (the model failing twice in a row) keep theirs.
  Scenario: an owner whose input always fails does not cost the owners behind it their attempts
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn is stored in the session "s1" holding only a message of 40 words
    And the session "s1" is told "Deploys go through the blue pipeline"
    And the embedding model fails on inputs that contain "alpha20"
    When the embedder drains every kind
    Then the tenant holds 1 "given up" jobs for "edge"
    And the tenant holds vectors of "edge" owners made by "fake:embed" of 1024 dimensions
