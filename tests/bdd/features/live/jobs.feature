@live
Feature: Background jobs, on every harness and provider
  A long tool does not hold the turn. It starts as a job and the turn goes on and ends. When the job ends, its result is
  delivered, and the conversation continues from it

  Scenario Outline: the turn ends while the job runs, and the result continues the conversation (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And the "run_tests" tool is available
    When I ask "Start the test suite with the run_tests tool. It runs in the background, so do not wait for it: just tell me it has been started."
    Then the turn completes
    And the "run_tests" tool was called
    And the job is still running
    When the job finishes with "212 passed, 0 failed"
    And the app continues the conversation with the job's result
    Then the answer mentions "212"

    @gate
    Examples:
      | harness     | provider |
      | own         | bedrock  |

    Examples:
      | harness     | provider |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |

  Scenario Outline: a background write is still approved first, and then runs (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And the "deploy" tool is available
    And a person who will approve every action
    When I ask "Use the deploy tool to deploy to staging."
    Then the person was asked about "deploy"
    And the deploy ran for "staging"

    @gate
    Examples:
      | harness     | provider |
      | own         | bedrock  |

    Examples:
      | harness     | provider |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |

  Scenario Outline: a refused background write never starts (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And the "deploy" tool is available
    And a person who will refuse every action
    When I ask "Use the deploy tool to deploy to staging."
    Then the person was asked about "deploy"
    And nothing was deployed

    @gate
    Examples:
      | harness     | provider |
      | own         | bedrock  |

    Examples:
      | harness     | provider |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |

  Scenario Outline: a job can be cancelled by id while its turn is long over (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And the "run_tests" tool is available
    When I ask "Start the test suite with the run_tests tool. It runs in the background, so do not wait for it: just tell me it has been started."
    Then the turn completes
    And the job is still running
    When I cancel the job
    Then the job was canceled

    @gate
    Examples:
      | harness     | provider |
      | own         | bedrock  |

    Examples:
      | harness     | provider |
      | own         | ollama   |
      | claude_code | bedrock  |
      | claude_code | ollama   |
      | pi          | bedrock  |
      | pi          | ollama   |
