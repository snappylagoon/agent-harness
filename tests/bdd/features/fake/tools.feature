Feature: Tools, on our own loop with a scripted model
  The loop calls the tool the model asked for, records the call, and hands the result back

  Background:
    Given an agent on the "own" harness using the "scripted" provider
    And the "get_weather" tool is available
    And the "get_stock" tool is available

  Scenario: a tool is called and its result goes back to the model
    Given a scripted model that:
      | call   | get_weather                 | {"city": "Lisbon"} |
      | answer | It is 21 degrees in Lisbon. |                    |
    When I ask "What is the weather in Lisbon?"
    Then the turn completes
    And the "get_weather" tool was called 1 time
    And a "get_weather" call ended as "succeeded"
    And the answer mentions "21"
    And tokens were counted

  Scenario: a tool that fails is reported to the model, which tells the person, and the turn still completes
    Given a scripted model that:
      | call   | get_stock                           | {"ticker": "ZZZZ"} |
      | answer | I could not find that ticker, ZZZZ. |                    |
    When I ask "What does ZZZZ trade at?"
    Then the turn completes
    And a "get_stock" call ended as "failed"
    And the answer mentions "ZZZZ"

  Scenario: input that does not fit the tool's schema never reaches the tool
    Given a scripted model that:
      | call   | get_weather                    | {"town": "Lisbon"} |
      | answer | Sorry, I could not look it up. |                    |
    When I ask "What is the weather in Lisbon?"
    Then the turn completes
    And a "get_weather" call ended as "failed"

  Scenario: the turn's events are numbered, ordered, and bracket the turn
    Given a scripted model that:
      | answer | Hello. |
    When I ask "Hi"
    Then the turn completes
    And the events run from "request.received" to "turn.ended"
    And the events are numbered one after another
    And the events include "turn.started"
    And the events include "model.requested"
    And the events include "model.generated"
