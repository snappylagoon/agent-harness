Feature: A fact lives as long as the people who own it want it: embedding, replacement, forgetting, deletion and reboot
  Facts are rows of their session. The embedder links the same fact across sessions into a cluster, a newer fact replaces an
  older one, a person can have a fact forgotten everywhere, and a deleted session takes only its own facts with it.

  Background:
    Given the side call "memory.extract" runs on "extractor:scripted"
    And the side call "memory.recall" runs on "judge:scripted"
    And the memory embedder is "fake:embed"
    And the agent may use only the tools ""
    And the agent may reach the facts of the tenant as:
      """
      recall: true
      """
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      operations:
        recall: { enabled: true, options: { sources: tenant, judge: false } }
      """

  Scenario: with no embedder facts are found by their words alone, and a search says it was not semantic
    Given the memory has no embedder
    And the provider "fake" replies:
      """
      - "Noted."
      - "Here you go."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    Then the fact "Deploys go through the blue pipeline" of the session "s1" has "no vector"
    When "ann" opens the session "s2"
    And the session "s2" is told "Which pipeline do deploys use?"
    Then the last request to "fake" contains "Deploys go through the blue pipeline"
    And a search by "ann" for "blue pipeline" is not semantic and finds "Deploys go through the blue pipeline"

  Scenario: a model that cannot extract costs the turn its facts and nothing else
    Given the provider "fake" replies:
      """
      - "All the same, here is my answer."
      """
    And the provider "extractor" replies:
      """
      - "this is not json at all"
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    Then the turn ended as "final_answer"
    And the session "s1" holds 0 facts
    And the answer of turn 1 is "All the same, here is my answer."

  Scenario: a statement a session already keeps is not kept twice, and the same fact in two sessions is one cluster
    Given the provider "fake" replies:
      """
      - "Noted."
      - "Noted again."
      - "The blue pipeline, as before."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"deploys go through the  BLUE pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline!","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the session "s1" is told "And deploys, once more?"
    Then the session "s1" holds 1 facts
    When "ann" opens the session "s2"
    And the session "s2" is told "Anything else worth noting?"
    And the embedder runs
    Then the facts "Deploys go through the blue pipeline" of the session "s1" and "Deploys go through the blue pipeline!" of the session "s2" are one cluster

  Scenario: a newer fact of another session supersedes the older one, and the older one returns when the newer session is deleted
    Given the memory resolution judge is "judge:scripted"
    And the provider "fake" replies:
      """
      - "Noted."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[{"kind":"fact","text":"Deploys go through the green pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And the provider "judge" replies:
      """
      - '{"same":[],"updates":["$FACT_ID"],"contradicts":[]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the embedder runs
    And "ann" opens the session "s2"
    And the session "s2" is told "We moved deploys to green."
    And the embedder runs
    Then the fact "Deploys go through the blue pipeline" of the session "s1" is superseded
    And "ann" searching the tenant for "deploys pipeline" finds "Deploys go through the green pipeline"
    When "ann" deletes the session "s2"
    Then the fact "Deploys go through the blue pipeline" of the session "s1" is not superseded
    And "ann" searching the tenant for "deploys pipeline" finds "Deploys go through the blue pipeline"

  Scenario: forgetting a fact everywhere removes it and its vector from every session, and extraction does not keep it again
    Given the provider "fake" replies:
      """
      - "Noted."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And "ann" opens the session "s2"
    And the session "s2" is told "Anything else worth noting?"
    And the embedder runs
    Then the tenant holds 2 facts with a vector
    When "ann" forgets the fact "Deploys go through the blue pipeline" of the session "s1" everywhere
    Then the tenant holds 0 facts in all
    And "ann" searching the tenant for "blue pipeline deploys" finds nothing
    When "ann" opens the session "s3"
    And the session "s3" is told "Anything else worth noting?"
    Then the session "s3" holds 0 facts

  Scenario: facts and their vectors survive a reboot of the kernel, and the embedder goes on after it
    Given the provider "fake" replies:
      """
      - "Noted."
      - "Here you go."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the kernel is rebooted over the same store
    Then the session "s1" holds the fact "Deploys go through the blue pipeline"
    When the embedder runs
    And the kernel is rebooted over the same store
    Then the tenant holds 1 facts with a vector
    When "ann" opens the session "s2"
    And the session "s2" is told "Which pipeline do deploys use?"
    Then the last request to "fake" contains "Deploys go through the blue pipeline"

  Scenario: regenerating an answer keeps the session's facts without duplicating them
    Given the provider "fake" replies:
      """
      - "Noted."
      - "Noted, differently."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And "ann" regenerates the first answer of the session "s1"
    Then the session "s1" holds 1 facts

  Scenario: an embedding model that is down costs facts their vectors, never the search, and the queue is taken up again after it
    Given the provider "fake" replies:
      """
      - "Noted."
      - "Here you go."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the embedding model of "fake" is down
    And the embedder runs
    Then the embedder embedded 0 facts
    And the embedder gave up on 1 facts
    And the fact "Deploys go through the blue pipeline" of the session "s1" has "no vector"
    And a search by "ann" for "blue pipeline" is not semantic and finds "Deploys go through the blue pipeline"
    When the embedding model of "fake" is up again
    And the facts given up on are queued again
    And the embedder runs
    Then the embedder embedded 1 facts
    And the fact "Deploys go through the blue pipeline" of the session "s1" has "a vector"
