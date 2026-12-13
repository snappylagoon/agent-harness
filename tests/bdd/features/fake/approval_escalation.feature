Feature: Approvals that move up the chain of sessions
  A sub-agent that needs a person's approval, when nobody up its chain of parent sessions has an approver of their own,
  raises the ask at the origin session (the one with no parent). It is answered there, and from every session on the way.

  Background:
    Given an agent on the "own" harness using the "scripted" provider
    And a session store
    And a lead that calls the sub-agent "middle"
    And the sub-agent "middle" hands its work on to the sub-agent "scribe"
    And the sub-agent "scribe" saves the note "ship it"

  Scenario: a sub-agent's write is answered at the origin session
    When I ask the lead in its session "Have the middle hand it to the scribe" without waiting for the answer
    Then an approval for "save_note" waits at the origin session
    And that approval was raised by the session of "scribe"
    And nothing was saved
    When the origin session approves it
    And the lead finishes
    Then the lead's turn ended as "final_answer"
    And the note "ship it" was saved
    And the stored approval was answered by the origin session's person
    And no approval waits at the origin session

  Scenario: the same ask is visible from every session on the way
    When I ask the lead in its session "Have the middle hand it to the scribe" without waiting for the answer
    Then an approval for "save_note" waits at the origin session
    And its path runs from the origin session through "middle, scribe"
    And the session of "middle" lists the same approval
    And the session of "scribe" lists the same approval
    When the session of "middle" approves it
    And the lead finishes
    Then the note "ship it" was saved

  Scenario: a refusal at the origin stops the sub-agent and nothing is written
    When I ask the lead in its session "Have the middle hand it to the scribe" without waiting for the answer
    Then an approval for "save_note" waits at the origin session
    When the origin session refuses it
    And the lead finishes
    Then nothing was saved
    And the sub-agent session of "scribe" ended its turn as "canceled"
    And no approval waits at the origin session

  Scenario: an explicit approver in the middle of the chain answers first
    Given the sub-agent "middle" has an approver of its own that approves
    When I ask the lead in its session "Have the middle hand it to the scribe" without waiting for the answer
    And the lead finishes
    Then the lead's turn ended as "final_answer"
    And the note "ship it" was saved
    And the person was asked about "save_note"
    And no approval was stored

  Scenario: a background sub-agent's ask waits at the origin after the lead's turn ended
    Given a lead that calls the sub-agent "scribe"
    And the sub-agent "scribe" runs in the background
    When I ask the lead in its session "Have the scribe do it in the background" without waiting for the answer
    And the lead finishes
    Then the lead's turn ended as "final_answer"
    And an approval for "save_note" waits at the origin session
    And nothing was saved
    When the origin session approves it
    Then the sub-agent session of "scribe" ended its turn as "final_answer"
    And the note "ship it" was saved
