Feature: With no embedder, facts still resolve: the same fact in two sessions of a tenant is one cluster, and forgetting it works everywhere
  `embedding: none` has no vectors and no judge, so the turn's end clusters the facts it wrote by their normalised statement
  (`resolveMemoriesByStatement`). It used to leave them unresolved, and forgetting everywhere was refused (`not_resolved`).

  Background:
    Given the side call "memory.extract" runs on "extractor:scripted"
    And the agent may use only the tools ""
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      """
    And the provider "fake" replies:
      """
      - "Noted."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"deploys go through the  BLUE pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins

  Scenario: two sessions state the same fact with no embedder and share a cluster
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And "ann" opens the session "s2"
    And the session "s2" is told "Anything else worth noting?"
    Then the facts "Deploys go through the blue pipeline" of the session "s1" and "deploys go through the  BLUE pipeline" of the session "s2" are one cluster

  Scenario: forgetting it everywhere works, where it used to be refused as not resolved
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And "ann" opens the session "s2"
    And the session "s2" is told "Anything else worth noting?"
    And "ann" forgets the fact "Deploys go through the blue pipeline" of the session "s1" everywhere
    Then the tenant holds 0 facts in all
