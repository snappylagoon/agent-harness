Feature: A person approves what writes
  A tool that can write waits for a person's yes. A refusal stops the turn, and nothing is written

  Background:
    Given an agent on the "own" harness using the "scripted" provider
    And the "save_note" tool is available
    And the "get_weather" tool is available

  Scenario: an approved write runs, once, and the person was shown what it would do
    Given a person who will approve every action
    And a scripted model that:
      | call   | save_note       | {"text": "ship it"} |
      | answer | Saved the note. |                     |
    When I ask "Save a note saying ship it"
    Then the turn completes
    And the person was asked about "save_note"
    And the person was asked 1 time
    And the note "ship it" was saved

  Scenario: a refused write is not run, and the turn stops
    Given a person who will refuse every action
    And a scripted model that:
      | call   | save_note       | {"text": "drop table"} |
      | answer | Saved the note. |                        |
    When I ask "Save a note saying drop table"
    Then the turn ends as "canceled"
    And the person was asked about "save_note"
    And a "save_note" call ended as "denied"
    And nothing was saved

  Scenario: with nobody to ask, a tool that writes is not offered, so it cannot run
    Given nobody who can approve
    And a scripted model that:
      | call   | save_note    | {"text": "sneaky"} |
      | answer | I could not. |                    |
    When I ask "Save a note saying sneaky"
    Then the person was asked 0 times
    And nothing was saved

  Scenario: a read-only tool needs no approval, even from a person who would refuse everything
    Given a person who will refuse every action
    And a scripted model that:
      | call   | get_weather               | {"city": "Oslo"} |
      | answer | It is 12 degrees in Oslo. |                  |
    When I ask "Weather in Oslo?"
    Then the turn completes
    And the person was asked 0 times
    And the answer mentions "12"
