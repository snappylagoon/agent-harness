@live
Feature: Tools, on every harness and provider
  Whatever runs the loop, a tool is called, recorded and answered from, the same way

  Background:
    Given a working folder with a file "notes.txt" containing:
      """
      project: atlas
      owner: platform-team
      version: 7
      """
    And the "get_weather" tool is available
    And the "get_stock" tool is available
    And the working folder's file tools are available

  Scenario Outline: a read tool is called and its result is used (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    When I ask "Read the file notes.txt with your tool and tell me the value of owner."
    Then the turn completes
    And the "read_file" tool was called
    And the answer mentions "platform-team"

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |

  Scenario Outline: two calls to one tool in one turn (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    When I ask "What is the weather in Lisbon and in Oslo? Use get_weather for each city."
    Then the turn completes
    And the "get_weather" tool was called 2 times
    And the answer mentions "21"
    And the answer mentions "12"

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |

  Scenario Outline: a tool that fails is reported, and the turn still completes (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    When I ask "Call get_stock for the ticker ZZZZ and tell me what happened."
    Then the turn completes
    And a "get_stock" call ended as "failed"

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |
