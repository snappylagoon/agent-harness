Feature: A sub-agent's approval waits at the origin session, answered from another process (scripted models)
  The turn runs in one OS process (examples/LiveEscalation.ts) and a person answers from another, both on one SQLite file with
  the MULTI_PROCESS preset. Nobody up the chain has an approver, so the ask is stored at the origin session

  @slow
  Scenario Outline: a sub-agent's write waits at the origin session and runs once the person there approves (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a chain of agents "lead>scribe"
    When the host process starts the lead in the background asking "Have your sub-agent save a note whose text is exactly: remember the milk"
    Then the person finds an approval for "save_note" waiting at the root session
    And that approval was raised by the session of the agent "scribe"
    And that approval carries the note "remember the milk"
    And the notes file has no lines
    When the person approves it at the root session from their own connection
    And the host process ends having printed its result
    Then the notes file has the line "remember the milk" exactly once
    And the session of the agent "scribe" ended its only turn as "final_answer"
    And the stored approval was answered by the person as "answered"

    Examples:
      | harness     | provider   |
      | own         | scripted   |

  @slow
  Scenario Outline: a refusal at the origin stops the sub-agent: nothing is written (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a chain of agents "lead>scribe"
    When the host process starts the lead in the background asking "Have your sub-agent save a note whose text is exactly: remember the milk"
    Then the person finds an approval for "save_note" waiting at the root session
    When the person refuses it at the root session from their own connection
    And the host process ends having printed its result
    Then the notes file has no lines
    And the session of the agent "scribe" ended its only turn as "canceled"
    And the stored approval was answered by the person as "answered"

    Examples:
      | harness     | provider   |
      | own         | scripted   |

  @slow
  Scenario Outline: in a chain of three agents the same ask is visible from every session on the way (<harness> on <provider>)
    Given an agent on the "<harness>" harness using the "<provider>" provider
    And a chain of agents "lead>manager>scribe"
    When the host process starts the lead in the background asking "Have your sub-agent save a note whose text is exactly: remember the milk"
    Then the person finds an approval for "save_note" waiting at the root session
    And that approval's path runs through the sessions of the agents "manager, scribe"
    And the person sees the same approval from the session of the agent "manager"
    And the person sees the same approval from the session of the agent "scribe"
    When the person approves it at the root session from their own connection
    And the host process ends having printed its result
    Then the notes file has the line "remember the milk" exactly once

    Examples:
      | harness     | provider   |
      | own         | scripted   |
