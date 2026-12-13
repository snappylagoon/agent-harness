@live
Feature: A coding CLI's own read-only tools
  A CLI harness may be given the CLI's own tools instead of ours. They read the working folder and ask nobody

  Scenario Outline: the CLI reads a file with its own tool (<harness> on <provider>)
    Given a working folder with a file "notes.txt" containing:
      """
      project: atlas
      owner: platform-team
      """
    And an agent on the "<harness>" harness using the "<provider>" provider
    And the agent may use the harness's own read-only tools
    When I ask "Read notes.txt in the working folder and tell me the value of owner."
    Then the turn completes
    And the answer mentions "platform-team"
    And the person was asked 0 times

    Examples:
      | harness     | provider |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |
