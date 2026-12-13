Feature: What a turn is handed from memory is judged, bounded and shown in its trace
  Before its first model call a turn is given the facts that bear on what it was asked: the host finds candidates, a gate cuts
  the ones that do not bear on it, a judge chooses among them, and a budget bounds what is injected. Nothing reaches the model
  that was not chosen, and a failure of the judge or of extraction never fails the turn.

  Background:
    Given the side call "memory.extract" runs on "extractor:scripted"
    And the side call "memory.recall" runs on "judge:scripted"
    And the memory embedder is "fake:embed"
    And the agent may use only the tools ""
    And the agent may reach the facts of the tenant as:
      """
      recall: true
      """

  Scenario: the judge chooses the facts, and the trace shows what was recalled and what was written, with the models
    Given the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      operations:
        recall: { enabled: true, options: { sources: tenant, judge: true } }
      """
    And the provider "fake" replies:
      """
      - "Noted."
      - "Blue, as you said."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":["deploy"]}]}'
      - '{"facts":[]}'
      """
    And the provider "judge" replies:
      """
      - '{"ids":["$FACT_ID"]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the embedder runs
    And "ann" opens the session "s2"
    And the session "s2" is told "Which pipeline do deploys use?"
    Then the last request to "fake" contains "Deploys go through the blue pipeline"
    When "ann" explains the session "s1" from its stored data
    Then the trace shows 1 facts extracted by "extractor:scripted", 1 kept
    And the trace shows no memory recalled
    When "ann" explains the session "s2" from its stored data
    Then the trace shows memory recalled "Deploys go through the blue pipeline"
    And the trace shows 0 facts extracted by "extractor:scripted", 0 kept
    And the trace has no problems about memory

  Scenario: a judge that chooses nothing injects nothing
    Given the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      operations:
        recall: { enabled: true, options: { sources: tenant, judge: true } }
      """
    And the provider "fake" replies:
      """
      - "Noted."
      - "I do not know."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """
    And the provider "judge" replies:
      """
      - '{"ids":[]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the embedder runs
    And "ann" opens the session "s2"
    And the session "s2" is told "Which pipeline do deploys use?"
    Then the last request to "fake" does not contain "blue pipeline"
    When "ann" explains the session "s2" from its stored data
    Then the trace shows no memory recalled

  Scenario: a judge that cannot answer injects nothing, and the turn still answers
    Given the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      operations:
        recall: { enabled: true, options: { sources: tenant, judge: true } }
      """
    And the provider "fake" replies:
      """
      - "Noted."
      - "Answered all the same."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """
    And the provider "judge" replies:
      """
      - "I would rather not say"
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the embedder runs
    And "ann" opens the session "s2"
    And the session "s2" is told "Which pipeline do deploys use?"
    Then the turn ended as "final_answer"
    And the last request to "fake" does not contain "blue pipeline"

  Scenario: what is injected is bounded by the number of facts
    Given the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      operations:
        recall: { enabled: true, options: { sources: tenant, judge: false, max_items: 2 } }
      """
    And the provider "fake" replies:
      """
      - "Noted."
      - "Here you go."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]},{"kind":"fact","text":"The green pipeline is for staging deploys","from_messages":["$MESSAGE_ID"],"tags":[]},{"kind":"fact","text":"Pipeline deploys need two approvals","from_messages":["$MESSAGE_ID"],"tags":[]},{"kind":"fact","text":"Rollbacks of pipeline deploys are manual","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "Tell me about deploys."
    Then the session "s1" holds 4 facts
    When the embedder runs
    And "ann" opens the session "s2"
    And the session "s2" is told "Which pipeline do deploys use?"
    Then the last request to "fake" holds 2 recalled facts

  Scenario: what is injected is bounded by tokens
    Given the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      operations:
        recall: { enabled: true, options: { sources: tenant, judge: false, max_items: 8, max_tokens: 55 } }
      """
    And the provider "fake" replies:
      """
      - "Noted."
      - "Here you go."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]},{"kind":"fact","text":"The green pipeline is for staging deploys","from_messages":["$MESSAGE_ID"],"tags":[]},{"kind":"fact","text":"Pipeline deploys need two approvals","from_messages":["$MESSAGE_ID"],"tags":[]},{"kind":"fact","text":"Rollbacks of pipeline deploys are manual","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "Tell me about deploys."
    And the embedder runs
    And "ann" opens the session "s2"
    And the session "s2" is told "Which pipeline do deploys use?"
    Then the last request to "fake" holds 1 recalled facts

  Scenario: a type that keeps no memory runs no extraction and recalls nothing
    Given the chat sessions keep memory as:
      """
      enabled: false
      operations:
        recall: { enabled: false }
      """
    And the provider "fake" replies:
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
    Then the session "s1" holds 0 facts
    And the provider "extractor" was asked 0 times
