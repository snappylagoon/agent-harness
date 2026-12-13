Feature: A turn spends a budget, and stops when it is spent

  Background:
    Given an agent on the "own" harness using the "scripted" provider
    And the "get_weather" tool is available

  Scenario: one step is enough to answer without tools
    Given a budget of 1 step
    And a scripted model that:
      | answer | Hello. |
    When I ask "Hi"
    Then the turn completes

  Scenario: a turn that needs a second model call cannot have it on a budget of one step
    Given a budget of 1 step
    And a scripted model that:
      | call   | get_weather               | {"city": "Oslo"} |
      | answer | It is 12 degrees in Oslo. |                  |
    When I ask "Weather in Oslo?"
    Then the turn is not exhausted by anything but its budget
