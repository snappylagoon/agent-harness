Feature: Sub-agents that have sessions
  Run through a session, a sub-agent is a session of its own that a person can open: linked to the lead's turn, with its
  own turn, messages and tool calls.

  Background:
    Given an agent on the "own" harness using the "scripted" provider
    And a session store

  Scenario: a delegate through a session leaves an inspectable child session linked to the lead's turn
    Given a sub-agent "forecaster" that can check the weather
    And the sub-agent "forecaster" is scripted to:
      | call   | get_weather        | {"city": "Lisbon"} |
      | answer | It is 21 in Lisbon |                    |
    And a scripted model that:
      | call   | forecaster       | {"task": "weather in Lisbon"} |
      | answer | Lisbon is warm.  |                               |
    When I ask the lead in its session "How is Lisbon?"
    Then the lead's turn ended as "final_answer"
    And the lead's session has 1 sub-agent session
    And the session of "forecaster" is a sub-agent session linked to the lead's turn
    And the lead's result for "forecaster" names that session

  Scenario: the child's tool calls and messages are readable
    Given a sub-agent "forecaster" that can check the weather
    And the sub-agent "forecaster" is scripted to:
      | call   | get_weather        | {"city": "Lisbon"} |
      | answer | It is 21 in Lisbon |                    |
    And a scripted model that:
      | call   | forecaster       | {"task": "weather in Lisbon"} |
      | answer | Lisbon is warm.  |                               |
    When I ask the lead in its session "How is Lisbon?"
    Then the session of "forecaster" has its tool calls: "get_weather"
    And the session of "forecaster" holds the task "weather in Lisbon" and the answer "It is 21 in Lisbon"

  Scenario: listing the sub-agent sessions of a turn
    Given a sub-agent "forecaster" that can check the weather
    And a sub-agent "scribe" that can save notes
    And the sub-agent "forecaster" is scripted to:
      | answer | 21 |
    And the sub-agent "scribe" is scripted to:
      | answer | noted |
    And a scripted model that:
      | call   | forecaster | {"task": "weather"} |
      | call   | scribe     | {"task": "note it"} |
      | answer | Done.      |                     |
    When I ask the lead in its session "Check the weather and note it"
    Then the lead's turn has 2 sub-agent sessions
    And the lead's session has 2 sub-agent sessions

  Scenario: a refused write in the child leaves nothing written
    Given a sub-agent "scribe" that can save notes
    And the sub-agent "scribe" is scripted to:
      | call   | save_note | {"text": "drop table"} |
      | answer | saved     |                        |
    And a scripted model that:
      | call   | scribe                   | {"task": "save the note: drop table"} |
      | answer | I was not able to do it. |                                       |
    And a person who will refuse every action
    When I ask the lead in its session "Have the scribe save a note"
    Then nothing was saved
    And the person was asked about "save_note"
    And the session of "scribe" ended its turn as "canceled"

  Scenario: stopping the lead stops the child
    Given a sub-agent "scribe" that can save notes
    And the sub-agent "scribe" is scripted to:
      | call   | save_note | {"text": "after the stop"} |
      | answer | saved     |                           |
    And the sub-agent "scribe" takes 400 ms for each model call
    And a scripted model that:
      | call   | scribe | {"task": "save the note"} |
      | answer | Done.  |                           |
    And a person who will approve every action
    When I ask the lead in its session "Have the scribe save a note" and the person stops it after 150 ms
    Then the lead's turn ended as "canceled"
    And the session of "scribe" ended its turn as "canceled"
    And nothing was saved
