@live
Feature: Sub-agents, on every harness and provider
  The lead may be our own loop or a coding CLI: it calls a sub-agent as a tool, the sub-agent is always one of our agents

  Background:
    Given a working folder with a file "notes.txt" containing:
      """
      project: atlas
      owner: platform-team
      version: 7
      """

  Scenario Outline: the lead delegates a lookup, and uses the sub-agent's answer (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a sub-agent "researcher" that can read the working folder
    When I ask "Use the researcher sub-agent: tell it to read notes.txt and find the value of owner. Then tell me the owner."
    Then the turn completes
    And the lead called the sub-agent "researcher"
    And the sub-agent "researcher" ended as "completed"
    And the sub-agent "researcher" spent tokens
    And the answer mentions "platform-team"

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

  Scenario Outline: a sub-agent's write asks the lead's person, and runs once if approved (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a sub-agent "scribe" that can save notes
    And a person who will approve every action
    When I ask "Use the scribe sub-agent: tell it to save a note whose text is exactly: ship it"
    Then the person was asked about "save_note"
    And the note "ship it" was saved
    And the sub-agent "scribe" ended as "completed"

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

  Scenario Outline: a refused write by a sub-agent is never done (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a sub-agent "scribe" that can save notes
    And a person who will refuse every action
    When I ask "Use the scribe sub-agent: tell it to save a note whose text is exactly: remember the milk"
    Then the person was asked about "save_note"
    And nothing was saved
    And the sub-agent "scribe" ended as "canceled"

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

  Scenario Outline: with nobody to ask, a sub-agent writes nothing (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a sub-agent "scribe" that can save notes
    And nobody who can approve
    When I ask "Use the scribe sub-agent: tell it to save a note whose text is exactly: sneaky"
    Then the person was asked 0 times
    And nothing was saved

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

  Scenario Outline: a sub-agent that runs out of steps fails the call, and the lead still answers (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a sub-agent "forecaster" that can check the weather
    And the sub-agent "forecaster" has a budget of 1 step
    When I ask "Use the forecaster sub-agent: tell it to use its weather tool for Oslo. Then say what happened."
    Then the turn completes
    And the sub-agent "forecaster" ended as "exhausted"
    And a "forecaster" call ended as "failed"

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

  Scenario Outline: two sub-agents in one turn (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a sub-agent "researcher" that can read the working folder
    And a sub-agent "forecaster" that can check the weather
    When I ask "Use the researcher sub-agent to read the owner from notes.txt, and the forecaster sub-agent for the weather in Oslo. Tell me both."
    Then the turn completes
    And the sub-agent "researcher" ran 1 time
    And the sub-agent "forecaster" ran 1 time
    And the answer mentions "platform-team"
    And the answer mentions "12"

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
