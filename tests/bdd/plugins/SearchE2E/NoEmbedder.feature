Feature: With no embedder (embedding: none) everything still works by words, and says so, end to end
  The host embeds with nothing: the journal queues no job, nothing calls an embedding model, the tools offer keyword, grep and
  glob only, a forced semantic search is refused with the allowed modes, facts of two sessions are one cluster by their
  statement, and forgetting one everywhere works.

  Background:
    Given the host embeds with nothing
    And the side call "summaries.turn" runs on "summarizer:scripted"
    And the side call "memory.extract" runs on "extractor:scripted"
    And the chat sessions keep a summary of each turn
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      """
    And the agent may use only the tools ""
    And the provider "fake" replies:
      """
      - "The release goes out on Friday evening."
      - "Certificates are renewed in March."
      """
    And the provider "summarizer" replies:
      """
      - '{"summary":"A canary rollout rehearsal is planned before the Friday release."}'
      - '{"summary":"Certificate renewal timing was discussed."}'
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"deploys go through the  BLUE pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And "ann" opens the session "s2"
    And the session "s1" is told "When does the release go out?"
    And the session "s2" is told "When are the certificates renewed?"

  Scenario: nothing is queued and nothing calls an embedding model
    Then the tenant has 0 embedding jobs queued for "edge"
    And the tenant has 0 embedding jobs queued for "turn_summary"
    And the tenant has no vector and the embedding model was not called

  Scenario: keyword, grep and glob find edges and summaries, newest first, and say they are not semantic
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "release" }
      """
    Then the result at "semantic" is "false"
    And the hit 1 of the result is of the session "s1" at position 1
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "canary rollout", "sources": ["turn_summaries"] }
      """
    Then the result at "hits" has 1 items
    And the hit 1 of the result is of the kind "turn_summary"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "grep", "pattern": "certificate[sd]? (are|were) renew" }
      """
    Then the result at "hits" has at least 1 items
    And the hit 1 of the result is of the session "s2" at position 1
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "glob", "glob": "sessions/$sid_s1/turns/*/summary" }
      """
    Then the result at "hits" has 1 items
    And the hit 1 of the result is of the kind "turn_summary"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "glob", "glob": "sessions/$sid_s2/turns/1/first" }
      """
    Then the result at "hits" has 1 items
    And the hit 1 of the result is of the session "s2" at position 1

  Scenario: a forced semantic search is refused, naming the modes that exist, and the schemas list only those
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "release" }
      """
    Then the call failed with "mode_unavailable"
    And the failure says "keyword, grep, glob"
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "hybrid", "query": "pipeline" }
      """
    Then the call failed with "mode_unavailable"
    And the failure says "keyword, grep, glob"
    And the tool "session_search" of tenant "$TENANT" lists the modes "keyword, grep, glob"
    And the tool "memory_search" of tenant "$TENANT" lists the modes "keyword, grep, glob"

  Scenario: the default mode is keyword when no mode is given
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "query": "release" }
      """
    Then the result at "mode" is "keyword"
    And the hit 1 of the result is of the session "s1" at position 1
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "query": "blue pipeline" }
      """
    Then the result at "semantic" is "false"
    And the result at "facts" has at least 1 items

  Scenario: facts of two sessions are one cluster by their statement, found by keyword, grep and glob, and forgotten everywhere
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "keyword", "query": "blue pipeline" }
      """
    Then the result at "facts" has 1 items
    When "ann" of tenant "$TENANT" calls "memory_read" with
      """
      { "id": "$fact_1" }
      """
    Then the result at "cluster.sessions" is "2"
    And the result at "cluster.facts" has 2 items
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "grep", "pattern": "^[Dd]eploys go through the +(blue|BLUE)" }
      """
    Then the result at "facts" has 1 items
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "glob", "glob": "memory/facts/*" }
      """
    Then the result at "facts" has 1 items
    When "ann" forgets the fact "Deploys go through the blue pipeline" of the session "s1" everywhere
    Then the tenant holds 0 facts in all
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "keyword", "query": "blue pipeline" }
      """
    Then the result at "facts" has 0 items
