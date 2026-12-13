Feature: The memory resolution's judge reads the configuration's prompt
  When the embedder resolves facts, a judge model says how a new fact relates to the kept facts nearest it. It runs from the
  session side, outside any agent, and takes its prompt as an agent's operation does: the settings, then config/prompts
  (op_memory_resolve.md), then the built-in default.

  Background:
    Given the side call "memory.extract" runs on "extractor:scripted"
    And the memory embedder is "fake:embed"
    And the memory resolution judge is "judge:scripted"
    And the agent may use only the tools ""
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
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
      - '{"facts":[{"kind":"fact","text":"Deploys go through the green pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And the provider "judge" replies:
      """
      - '{"same":[],"updates":["$FACT_ID"],"contradicts":[]}'
      """

  Scenario: a prompt in config/prompts reaches the judge's system text
    Given the file "prompts/op_memory_resolve.md" contains:
      """
      Say how the new fact relates to the kept ones, JUDGE-FROM-FOLDER.
      """
    And the extra plugin "prompts" from "$REPO/packages/plugin-prompts/src/Directory.ts" with the options '{"directory": "$WORK/prompts"}'
    And a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the embedder runs
    And "ann" opens the session "s2"
    And the session "s2" is told "We moved deploys to green."
    And the embedder runs
    Then the system text of the last request to "judge" contains "JUDGE-FROM-FOLDER"
    And the system text of the last request to "judge" does not contain "You compare a new fact"
    And the fact "Deploys go through the blue pipeline" of the session "s1" is superseded

  Scenario: with no prompts plugin the judge is sent the built-in default
    Given a kernel booted from the standard plugins
    When "ann" opens the session "s1"
    And the session "s1" is told "How do we deploy?"
    And the embedder runs
    And "ann" opens the session "s2"
    And the session "s2" is told "We moved deploys to green."
    And the embedder runs
    Then the system text of the last request to "judge" contains "You compare a new fact"
    And the fact "Deploys go through the blue pipeline" of the session "s1" is superseded
