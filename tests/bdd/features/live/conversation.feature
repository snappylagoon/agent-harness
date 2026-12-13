@live
Feature: A conversation, on every harness
  A turn is bracketed by events, counts its tokens, and the next turn knows what was said in the last

  Scenario Outline: a turn's events are ordered and bracket the turn (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    When I ask "Reply with exactly the word: pong"
    Then the turn completes
    And the answer mentions "pong"
    And the events run from "request.received" to "turn.ended"
    And the events are numbered one after another
    And the events include "turn.started"
    And the events include "model.requested"
    And tokens were counted

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |

  Scenario Outline: the next turn remembers what was said (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    When I ask "My favourite colour is teal and my cat is called Miso. Just say OK."
    And I then ask "What is my favourite colour, and what is my cat called?"
    Then the turn completes
    And the answer mentions "teal"
    And the answer mentions "Miso"

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |
