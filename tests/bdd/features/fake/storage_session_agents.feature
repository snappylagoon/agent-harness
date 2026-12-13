Feature: The binding of sessions to agents (session_agents), whatever database sits behind the repository port
  One row per binding; a session has at most one active primary row, held by a partial unique index
  (packages/sessions/src/repositories/SessionAgents.ts)

  Scenario Outline: a binding reads back as it was and a rebinding keeps the history (<database>)
    Given a "<database>" store through the "mikro" ORM
    When session "s1" is bound to agent "reviewer"
    And session "s1" is bound to agent "writer"
    Then the active binding of session "s1" is "writer" and its history is "writer,reviewer"

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: only one primary binding of a session is active (<database>, <first> then <second> of session s<other>)
    Given a "<database>" store through the "mikro" ORM
    When a "<first>" binding of session "s1" is added and stays active
    Then adding a "<second>" binding of session "s<other>" is "<answer>"

    Examples:
      | database | first   | second  | other | answer   |
      | libsql   | primary | primary | 1     | refused  |
      | libsql   | primary | delegate | 1    | accepted |
      | libsql   | primary | primary | 2     | accepted |
      | sqlite   | primary | primary | 1     | refused  |
      | sqlite   | primary | delegate | 1    | accepted |
      | sqlite   | primary | primary | 2     | accepted |
      | postgres | primary | primary | 1     | refused  |
      | postgres | primary | delegate | 1    | accepted |
      | postgres | primary | primary | 2     | accepted |

  Scenario Outline: the agent of a session is its active primary binding, else its agentRef (<database>)
    Given a "<database>" store through the "mikro" ORM
    And sessions "s1" and "s2" of agentRef "legacy", each with a started turn
    When session "s1" is bound to agent "reviewer"
    Then the sessions listed by agent "reviewer" are "s1", and by agent "legacy" are "s2"
    And the usage grouped by agent has the keys "legacy,reviewer"

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |
