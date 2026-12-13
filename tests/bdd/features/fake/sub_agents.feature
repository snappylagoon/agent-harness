Feature: Sub-agents, on our own loop with scripted models
  An agent can call another agent as a tool. The sub-agent gets a task and answers; what it writes asks the lead's person

  Background:
    Given an agent on the "own" harness using the "scripted" provider

  Scenario: the lead delegates a task, and the sub-agent's answer is the tool's result
    Given a sub-agent "researcher" that can read the working folder
    And the sub-agent "researcher" is scripted to:
      | answer | platform-team |
    And a scripted model that:
      | call   | researcher                  | {"task": "find the owner in notes.txt"} |
      | answer | The owner is platform-team. |                                         |
    When I ask "Who owns it? Ask the researcher."
    Then the turn completes
    And the lead called the sub-agent "researcher"
    And a "researcher" call ended as "succeeded"
    And the sub-agent "researcher" ran 1 time
    And the sub-agent "researcher" ended as "completed"
    And the sub-agent "researcher" spent tokens
    And the answer mentions "platform-team"

  Scenario: the sub-agent starts with its task and nothing of the lead's conversation
    Given a sub-agent "researcher" that can read the working folder
    And the sub-agent "researcher" is scripted to:
      | answer | done |
    And a scripted model that:
      | call   | researcher | {"task": "just this"} |
      | answer | ok         |                       |
    When I ask "A long private conversation the sub-agent must not see"
    Then the turn completes
    And the sub-agent "researcher" saw only its task

  Scenario: a sub-agent's write is approved by the lead's person, once, and happens
    Given a sub-agent "scribe" that can save notes
    And the sub-agent "scribe" is scripted to:
      | call   | save_note | {"text": "ship it"} |
      | answer | saved     |                     |
    And a scripted model that:
      | call   | scribe   | {"task": "save the note: ship it"} |
      | answer | All done |                                    |
    And a person who will approve every action
    When I ask "Have the scribe save a note"
    Then the turn completes
    And the person was asked about "save_note"
    And the person was asked 1 time
    And the note "ship it" was saved
    And the sub-agent "scribe" ended as "completed"

  Scenario: a refused write is not done, the sub-agent is stopped, and the lead is told
    Given a sub-agent "scribe" that can save notes
    And the sub-agent "scribe" is scripted to:
      | call   | save_note | {"text": "drop table"} |
      | answer | saved     |                        |
    And a scripted model that:
      | call   | scribe                   | {"task": "save the note: drop table"} |
      | answer | I was not able to do it. |                                       |
    And a person who will refuse every action
    When I ask "Have the scribe save a note"
    Then the turn completes
    And the person was asked about "save_note"
    And nothing was saved
    And the sub-agent "scribe" ended as "canceled"
    And a "scribe" call ended as "failed"

  Scenario: with nobody to ask, the sub-agent is not offered a tool that writes
    Given a sub-agent "scribe" that can save notes
    And the sub-agent "scribe" is scripted to:
      | call   | save_note | {"text": "sneaky"} |
      | answer | saved     |                    |
    And a scripted model that:
      | call   | scribe   | {"task": "save the note: sneaky"} |
      | answer | Not done |                                   |
    And nobody who can approve
    When I ask "Have the scribe save a note"
    Then the person was asked 0 times
    And nothing was saved

  Scenario: a sub-agent that runs out of steps fails the call, and the lead goes on
    Given a sub-agent "forecaster" that can check the weather
    And the sub-agent "forecaster" has a budget of 1 step
    And the sub-agent "forecaster" is scripted to:
      | call   | get_weather | {"city": "Oslo"} |
      | answer | 12          |                  |
    And a scripted model that:
      | call   | forecaster                       | {"task": "weather in Oslo"} |
      | answer | The forecaster could not finish. |                             |
    When I ask "What is the weather in Oslo?"
    Then the turn completes
    And the sub-agent "forecaster" ended as "exhausted"
    And a "forecaster" call ended as "failed"
    And the answer mentions "could not finish"

  Scenario: a lead calls two sub-agents in turn
    Given a sub-agent "researcher" that can read the working folder
    And a sub-agent "forecaster" that can check the weather
    And the sub-agent "researcher" is scripted to:
      | answer | platform-team |
    And the sub-agent "forecaster" is scripted to:
      | call   | get_weather | {"city": "Oslo"} |
      | answer | 12 degrees  |                  |
    And a scripted model that:
      | call   | researcher                      | {"task": "owner"}           |
      | call   | forecaster                      | {"task": "weather in Oslo"} |
      | answer | platform-team, and 12 degrees.  |                             |
    When I ask "Owner and weather?"
    Then the turn completes
    And the sub-agent "researcher" ran 1 time
    And the sub-agent "forecaster" ran 1 time
    And the answer mentions "12 degrees"

  Scenario: three agents deep is the most, and a fourth is refused when it is built, not when it runs
    When building a lead with 3 sub-agents stacked under it
    Then building it succeeds

  Scenario: a stack that is too deep cannot be built
    When building a lead with 4 sub-agents stacked under it
    Then building it fails saying "at most"
