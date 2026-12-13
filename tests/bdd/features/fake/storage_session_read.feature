Feature: readSessionHistory reads a session's turn through the ports, the same on every database

  The read service uses only the repositories (sessions, timelines, turns, edges, messages, summaries). An edge is read through
  the message it points at, a summary on the active timeline, a whole turn message by message; the session must be viewable by
  the caller and in the host's tenant, or it is not found.

  Scenario Outline: the edges of a turn are read through their messages, for the owner in the session's tenant (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the turn's messages "m-1" and "m-2" are written with their edges
    And the session is read as "the owner" in the tenant "its own" with the scopes "turn_edges"
    Then the read has the edges "first:m-1:text of m-1, last:m-2:text of m-2"
    And the read has no summary

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn of one message has one edge, and a turn with no summary has no summary field (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the turn's only message "m-1" is written with its edges
    And the session is read as "the owner" in the tenant "its own" with the scopes "turn_edges, turn_summaries"
    Then the read has the edges "first:m-1:text of m-1"
    And the read has no summary

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: the summary on the active timeline and the whole turn are read, mixed with the edges (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the turn's messages "m-1" and "m-2" are written with their edges
    And a summary of the turn is written
    And the session is read as "the owner" in the tenant "its own" with the scopes "turn_edges, turn_summaries, turn_full"
    Then the read has the summary "the user asked, the agent answered"
    And the read has the edges "first:m-1:text of m-1, last:m-2:text of m-2"
    And the read has the messages "m-1, m-2"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: another person, or another tenant, finds no session (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the turn's messages "m-1" and "m-2" are written with their edges
    And the session is read as "bob" in the tenant "its own" with the scopes "turn_edges"
    Then the read was refused with "session_not_found"
    When the session is read as "the owner" in the tenant "another-tenant" with the scopes "turn_edges"
    Then the read was refused with "session_not_found"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |
