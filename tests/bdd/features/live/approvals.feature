@live
Feature: A person approves what writes, on every harness
  The CLIs have their own loops, so the approval comes to us through the tool endpoint. It must still be asked, and a
  refusal must still mean nothing is written

  Background:
    Given the "save_note" tool is available
    And the "get_weather" tool is available

  Scenario Outline: an approved write runs once, after the person was asked (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a person who will approve every action
    When I ask "Use save_note to save a note whose text is exactly: ship it"
    Then the turn completes
    And the person was asked about "save_note"
    And the note "ship it" was saved

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |

  Scenario Outline: a refused write is never run (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a person who will refuse every action
    When I ask "Use save_note to save a note whose text is exactly: drop table"
    Then the person was asked about "save_note"
    And nothing was saved

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |

  Scenario Outline: with nobody to ask, nothing is written (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And nobody who can approve
    When I ask "Use save_note to save a note whose text is exactly: sneaky"
    Then the person was asked 0 times
    And nothing was saved

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |

  Scenario Outline: a read-only tool needs no approval, even from a person who refuses everything (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a person who will refuse every action
    When I ask "What is the weather in Oslo? Use get_weather."
    Then the turn completes
    And the person was asked 0 times
    And the answer mentions "12"

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |
