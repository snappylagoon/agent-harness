Feature: One embedder gives vectors to turn edges, turn summaries and facts, by content, retried chunk by chunk

  An edge points at a message; the embedder reads that message and embeds all of it: text as chunks that fit the model's
  window, an image when the model takes images, and records everything else as skipped. Nothing is capped. A failure keeps the
  vectors already written and costs the owner one attempt; the owner is given up on after the host's attempts and what it has
  stays searchable. Usage is the tenant's.

  Background:
    Given the provider "fake" replies:
      """
      - "Noted."
      """
    And the memory embedder is "fake:embed"

  Scenario: a long text becomes several chunk vectors that together cover all of it
    Given the fake embedding models have an input window of 100 tokens
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" has a user message of 400 words
    When the embedder drains every kind
    Then the "first" edge of the last turn of "s1" has several vectors
    And the texts the embedder was given cover all 400 "alpha" words
    And the job of the "first" edge of the last turn of "s1" is "done" after 0 attempts

  Scenario: a short text is one vector, of the model that made it
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" has the user message "deploys go through the blue pipeline"
    When the embedder drains every kind
    Then the "first" edge of the last turn of "s1" has 1 vectors
    And the "first" edge of the last turn of "s1" has vectors of the model "fake:embed" only
    And a scan of the edge vectors of the model "fake:embed" finds the last turn of "s1"

  Scenario: an image is embedded by a model that takes images, next to its text
    Given the memory embedder is "fake:multi"
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" asks "what is in this picture" with an image of 64 bytes
    When the embedder drains every kind
    Then the "first" edge of the last turn of "s1" has an "text" vector at part 0
    And the "first" edge of the last turn of "s1" has an "image" vector at part 1
    And the fake embedder embedded 1 files

  Scenario: an image is skipped, not failed, by a text-only model, and the skip is recorded
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" asks "what is in this picture" with an image of 64 bytes
    When the embedder drains every kind
    Then the "first" edge of the last turn of "s1" has 1 vectors
    And the fake embedder embedded 0 files
    And the job of the "first" edge of the last turn of "s1" is "done" and notes "part 1 image: unsupported_media"
    And the last drain embedded 1 owners and recorded 1 skipped parts

  Scenario: a message of only an image on a text-only model is done with no vectors and is never taken again
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" has only an image of 64 bytes
    When the embedder drains every kind
    Then the "first" edge of the last turn of "s1" has 0 vectors
    And the job of the "first" edge of the last turn of "s1" is "done" and notes "unsupported_media"
    When the embedder drains every kind
    Then the last drain made 0 calls

  Scenario: a retry embeds only the chunks that are missing: nothing already written is embedded again
    Given the fake embedding models have an input window of 100 tokens
    And the fake embedding models take 1 inputs per call
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" has a user message of 400 words
    And the embedding model fails on inputs that contain "alpha250"
    When the embedder drains every kind
    Then the job of the "first" edge of the last turn of "s1" is "given_up" after 3 attempts
    And the "first" edge of the last turn of "s1" has several vectors
    And the embedding status of the tenant shows 0 pending, 1 given up and 0 embedded edges
    When the embedding model no longer fails on any input
    And the given up owners are queued again
    And the embedder drains every kind
    Then the job of the "first" edge of the last turn of "s1" is "done" after 0 attempts
    And the texts the embedder was given cover all 400 "alpha" words
    And no text was embedded twice

  Scenario: an owner given up on keeps its partial vectors, and a scan finds them
    Given the fake embedding models have an input window of 100 tokens
    And the fake embedding models take 1 inputs per call
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" has a user message of 400 words
    And the embedding model fails on inputs that contain "alpha390"
    When the embedder drains every kind
    Then the last drain gave up on 1 owners
    And the "first" edge of the last turn of "s1" has several vectors
    And a scan of the edge vectors of the model "fake:embed" finds the last turn of "s1"

  Scenario: a model that is down costs one attempt a pass and never spins, and works when it is up again
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" has the user message "deploys go through the blue pipeline"
    And the embedding model of "fake" is down
    When the embedder drains every kind
    Then the "first" edge of the last turn of "s1" has 0 vectors
    And the job of the "first" edge of the last turn of "s1" is "given_up" after 3 attempts
    And the last drain made at most 3 calls
    When the embedding model of "fake" is up again
    And the given up owners are queued again
    And the embedder drains every kind
    Then the "first" edge of the last turn of "s1" has 1 vectors
    And the job of the "first" edge of the last turn of "s1" is "done" after 0 attempts

  Scenario: a turn summary is chunked and embedded like a message
    Given the fake embedding models have an input window of 100 tokens
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" has the user message "short"
    And the last turn of the session "s1" has a summary of 300 words
    When the embedder drains every kind
    Then the summary of the last turn of "s1" has several vectors
    And the texts the embedder was given cover all 300 "beta" words

  Scenario: the embedding of a turn's messages and summary is that turn's spend, added after it ended
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And the embedding usage is watched
    And a turn in the session "s1" has the user message "deploys go through the blue pipeline"
    And the last turn of the session "s1" has a summary of 5 words
    And the last turn of the session "s1" has ended
    When the embedder drains every kind
    Then the embedding usage of the messages and the summary is in the last turn of "s1"

  Scenario: a change of model queues edges and summaries again, and a re-embedded owner keeps only the new model's vectors
    Given a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And a turn in the session "s1" has the user message "deploys go through the blue pipeline"
    And the last turn of the session "s1" has a summary of 5 words
    When the embedder drains every kind
    Then the embedding status of the tenant counts 1 edges and 1 summaries embedded by "fake:embed"
    When the embedding model is changed to "fake:multi" and everything is queued again
    Then 2 owners were queued again
    When the embedder drains every kind
    Then the embedding status of the tenant counts 1 edges and 1 summaries embedded by "fake:multi"
    And the embedding status of the tenant counts 0 edges and 0 summaries embedded by "fake:embed"
    And the "first" edge of the last turn of "s1" has vectors of the model "fake:multi" only
    And the summary of the last turn of "s1" has vectors of the model "fake:multi" only
