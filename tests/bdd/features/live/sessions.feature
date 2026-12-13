@live
Feature: A session is durable, on every harness
  A session lives in a database. A turn run by one process is continued by another process that remembers nothing

  Scenario Outline: a second process continues the session (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    When process one runs a session turn asking "My favourite colour is teal and my cat is called Miso. Just say OK."
    And a new process continues that session asking "What is my favourite colour, and what is my cat called?"
    Then the session's turns are on the same timeline, the second at depth 2
    And the session's last answer mentions "teal"
    And the session's last answer mentions "Miso"

    Examples:
      | harness     | provider |
      | own         | bedrock  |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |
