Feature: What a session learns is kept as facts, embedded, and recalled by a later session of the same person
  A session of a type that keeps memory has its final answers read by a side call, which lists the statements worth keeping.
  Each is a fact of the session, written with no vector. An embedder, run by the host, gives them vectors. A later session
  of the same person, and no one else, is handed the facts that bear on what it is asked. The models are scripted and the
  embedder hashes words, so nothing here needs a network. The scenarios run on every database the suite is pointed at.

  Background:
    Given the side call "memory.extract" runs on "extractor:scripted"
    And the side call "memory.recall" runs on "judge:scripted"
    And the memory embedder is "fake:embed"
    And the agent may use only the tools ""
    And the agent may reach the facts of the tenant as:
      """
      recall: true
      """

  Scenario: a fact kept in one session is embedded and recalled in a later session of the same owner
    Given the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      operations:
        recall: { enabled: true, options: { sources: tenant, judge: false } }
      """
    And the provider "fake" replies:
      """
      - "Noted: deploys go through the blue pipeline."
      - "The blue pipeline is documented in the runbook."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":["deploy"]}]}'
      - '{"facts":[]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    Then the turn ended as "final_answer"
    And the session "s1" holds the fact "Deploys go through the blue pipeline"
    And the fact "Deploys go through the blue pipeline" of the session "s1" is tagged "deploy"
    And the fact "Deploys go through the blue pipeline" of the session "s1" has "no vector"
    When the embedder runs
    Then the embedder embedded 1 facts
    And the fact "Deploys go through the blue pipeline" of the session "s1" has "a vector"
    When "ann" opens the session "s2"
    And the session "s2" is told "Which pipeline do deploys use?"
    Then the last request to "fake" contains "Deploys go through the blue pipeline"

  Scenario: a question that shares nothing with a kept fact is not handed the fact
    Given the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      operations:
        recall: { enabled: true, options: { sources: tenant, judge: false } }
      """
    And the provider "fake" replies:
      """
      - "Noted."
      - "Paris."
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      - '{"facts":[]}'
      """
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the embedder runs
    And "ann" opens the session "s2"
    And the session "s2" is told "What is the capital of France?"
    Then the last request to "fake" does not contain "blue pipeline"

  Scenario Outline: who is handed a fact is the type's visibility, the person and the tenant, in the query itself
    Given the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: <visibility> }
      operations:
        recall: { enabled: true, options: { sources: tenant, judge: false } }
      """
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
    When "ann" opens the session "s1" in the tenant "main"
    And the session "s1" is told "How do we deploy?"
    And the embedder runs
    And "<who>" opens the session "s2" in the tenant "<tenant>"
    And the session "s2" is told "Which pipeline do deploys use?"
    Then what the last request to "fake" shows of "Deploys go through the blue pipeline" is "<shown>"
    And "<who>" searching the tenant "<tenant>" for "blue pipeline deploys" finds <found>

    Examples:
      | visibility | who | tenant | shown     | found   |
      | session    | ann | main   | withheld  | nothing |
      | owner      | ann | main   | given     | something |
      | owner      | bob | main   | withheld  | nothing |
      | tenant     | bob | main   | given     | something |
      | tenant     | bob | other  | withheld  | nothing |
      | tenant     | ann | other  | withheld  | nothing |
