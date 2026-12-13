Feature: Session history search by meaning, with the host's embedder

  The query is embedded with the host's model and compared with the vectors of the same model and size that turn edges and
  turn summaries hold. An owner scores by its best vector; the word channel and the vector channel fuse by rank, and the relevance
  a hit carries is absolute. The vectors here are written straight into the store: the drain that makes them is another package's.

  Background:
    Given the host embeds with "fake:embed"
    And a session "s1" of "ann" in tenant "acme"
    And a turn 1 of "s1" started at "2026-03-01T10:00:00Z" asks "Release procedure for the platform" and is answered "See the runbook"
    And a turn 2 of "s1" started at "2026-03-02T10:00:00Z" asks "Paris is lovely in spring" and is answered "Yes it is"
    And the first edge of turn 1 of "s1" has a vector of "Deploys go through the blue pipeline"
    And the first edge of turn 2 of "s1" has a vector of "Paris is lovely"

  Scenario: semantic mode ranks by the nearest vector, and an edge with no vector is not in it
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "semantic", "query": "blue pipeline deploys"}
      """
    Then the hits are "s1/1/first, s1/2/first"
    And the search is semantic
    And the hit 1 is semantic
    And the hit 1 has relevance above 0.6
    And the hit 2 has relevance below 0.2

  Scenario: keyword mode does not find what only the vector says
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "blue pipeline deploys"}
      """
    Then there are no hits
    And the search is not semantic

  Scenario: hybrid fuses the words and the vectors
    Given a turn 3 of "s1" started at "2026-03-03T10:00:00Z" holds only "blue pipeline deploys on friday"
    And the first edge of turn 3 of "s1" has a vector of "blue pipeline deploys on friday"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "hybrid", "query": "blue pipeline deploys"}
      """
    Then the hits are "s1/3/first, s1/1/first, s1/2/first"
    And the search is semantic
    And the hit 1 has relevance above 0.99

  Scenario: the default mode with an embedder is hybrid
    When "ann" of tenant "acme" searches session history with
      """
      {"query": "blue pipeline deploys"}
      """
    Then the search is semantic
    And the hit 1 has relevance above 0.6

  Scenario: a summary is found by its vector too
    Given the summary of turn 2 of "s1" says "Small talk about a city"
    And the summary of turn 2 of "s1" has a vector of "Deploys go through the blue pipeline"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "semantic", "query": "blue pipeline deploys", "sources": ["turn_summaries"]}
      """
    Then the hits are "s1/2/summary"
    And the hit 1 is of the kind "turn_summary" at "2/summary"

  Scenario: a vector of another model, or of another size, is ignored
    Given the last edge of turn 1 of "s1" has a vector of "blue pipeline deploys" made by "other:model"
    And the last edge of turn 2 of "s1" has a vector of "blue pipeline deploys" cut to 8 dimensions
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "semantic", "query": "blue pipeline deploys", "edge": "last"}
      """
    Then there are no hits

  Scenario: when the query cannot be embedded the words answer and the search says so
    Given the embedder is down
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "hybrid", "query": "release procedure"}
      """
    Then the hits are "s1/1/first"
    And the search is not semantic
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "semantic", "query": "release procedure"}
      """
    Then the hits are "s1/1/first"
    And the search is not semantic

  Scenario: relevance is absolute, so an unrelated edge is below the floor however few rows there are
    Given a session "s2" of "bob" in tenant "acme"
    And a turn 1 of "s2" started at "2026-03-05T10:00:00Z" holds only "Paris is lovely in spring"
    And the first edge of turn 1 of "s2" has a vector of "Paris is lovely in spring"
    When "bob" of tenant "acme" searches session history with
      """
      {"mode": "hybrid", "query": "zebra migration schedule"}
      """
    Then the hits are "s2/1/first"
    And the hit 1 has relevance below 0.1

  Scenario: another tenant's identical vectors are never compared
    Given a session "g1" of "ann" in tenant "globex"
    And a turn 1 of "g1" started at "2026-03-06T10:00:00Z" holds only "Release procedure for the platform"
    And the first edge of turn 1 of "g1" has a vector of "Deploys go through the blue pipeline"
    When "ann" of tenant "globex" searches session history with
      """
      {"mode": "semantic", "query": "blue pipeline deploys"}
      """
    Then the hits are "g1/1/first"
