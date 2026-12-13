@live
Feature: A turn's budget, on every harness
  A budget of one step lets a model answer, but not answer again after a tool: the turn is exhausted, not crashed

  Scenario Outline: a tool turn needs two steps, and one is all there is (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And the "get_weather" tool is available
    And a budget of 1 step
    When I ask "What is the weather in Oslo? You must use get_weather."
    Then the turn is not exhausted by anything but its budget

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |
