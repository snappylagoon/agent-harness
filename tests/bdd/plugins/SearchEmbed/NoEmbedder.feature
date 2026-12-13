Feature: Without an embedder, facts cluster by their normalised statement, inside their sharing boundary

  With no embedding model nothing is embedded, so nothing used to resolve a fact: it kept no cluster and forgetting it everywhere
  was refused as not resolved. The end of every turn now resolves by statement: the same statement in a boundary is one
  cluster, a statement nobody else holds is a cluster of its own. No judge, no contradiction detection.

  Background:
    Given the side call "memory.extract" runs on "extractor:scripted"
    And the memory has no embedder
    And the agent may use only the tools ""
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      """

  Scenario: the same statement in two sessions of one boundary is one cluster, and forgetting it everywhere works
    Given the provider "fake" replies:
      """
      - "Noted."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"deploys go through the  BLUE pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And "ann" opens the session "s2"
    And the session "s2" is told "Anything else worth noting?"
    # the end of each turn already resolved them (TurnRunner.endEdges); resolving again by hand changes nothing
    When the memory facts are resolved by their statements
    Then the facts "Deploys go through the blue pipeline" of the session "s1" and "deploys go through the  BLUE pipeline" of the session "s2" are one cluster
    When "ann" forgets the fact "Deploys go through the blue pipeline" of the session "s1" everywhere
    Then the tenant holds 0 facts in all

  Scenario: resolving again changes nothing, and a different statement is a cluster of its own
    Given the provider "fake" replies:
      """
      - "Noted."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"Releases are cut on Fridays","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And "ann" opens the session "s2"
    And the session "s2" is told "When do we release?"
    And the memory facts are resolved by their statements
    And the memory facts are resolved by their statements
    Then the facts "Deploys go through the blue pipeline" of the session "s1" and "Releases are cut on Fridays" of the session "s2" are not one cluster

  Scenario: the same statement held by two people is two clusters in an owner boundary
    Given the provider "fake" replies:
      """
      - "Noted."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And "bob" opens the session "s2"
    And the session "s2" is told "How do we deploy?"
    And the memory facts are resolved by their statements
    Then the facts "Deploys go through the blue pipeline" of the session "s1" and "Deploys go through the blue pipeline" of the session "s2" are not one cluster

  Scenario: the same statement in two tenants is two clusters
    Given the provider "fake" replies:
      """
      - "Noted."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And "ann" opens the session "s2" in the tenant "other"
    And the session "s2" is told "How do we deploy?"
    And the memory facts are resolved by their statements for every tenant
    Then the facts "Deploys go through the blue pipeline" of the session "s1" and "Deploys go through the blue pipeline" of the session "s2" are not one cluster
