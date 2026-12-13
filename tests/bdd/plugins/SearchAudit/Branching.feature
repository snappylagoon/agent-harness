Feature: Branching from a message makes a new session, copied through the turn of an assistant message

  Background:
    Given a session "s1" of "ann" in tenant "acme"
    And the host embeds with "fake:embed"
    And a turn 1 of "s1" started at "2026-03-01T10:00:00Z" asks "how do we rotate the credentials" and is answered "rotate them every quarter"
    And a turn 2 of "s1" started at "2026-03-01T11:00:00Z" asks "and the database passwords" and is answered "rotate those monthly"
    And a turn 3 of "s1" asks "what time is it", calls a tool and is answered "it is noon"
    And a turn 4 of "s1" is still running: it asks "who approves" and has said "one moment" so far

  Scenario: from a final answer it copies exactly through that turn, with edges of its own, and leaves the source alone
    When "ann" branches "s1" from the final answer of turn 2 as "b1"
    Then "b1" holds 2 turns on its own root timeline
    And the turns of "b1" are copies, with their messages, of turns 1 to 2 of "s1"
    And "b1" is owned by "ann" and forked from turn 2 of "s1"
    And each turn of "b1" has the edges "first, last"
    And each edge of "b1" is queued for embedding with "fake:embed"
    And the session "s1" still has 1 timelines and its longest holds 4 turns

  Scenario: it works from a timeline that is not the active one
    Given the session "s1" has a second timeline, the active one, that shares turn 1 and goes on with a turn 2 asking "something else" and answered "another answer"
    When "ann" branches "s1" from the final answer of turn 2 on its first timeline as "b1"
    Then the turns of "b1" are copies, with their messages, of turns 1 to 2 of "s1"
    And the session "s1" still has 2 timelines and its longest holds 4 turns

  Scenario Outline: a message that is not the final answer of a finished turn is refused (<what>)
    When "ann" branches "s1" from message "<message>" of turn <turn> as "b1"
    Then the branch is refused with "<code>"

    Examples:
      | what                       | message | turn | code                      |
      | no such message            | missing | 1    | message_not_found         |
      | the user's message         | 0       | 2    | not_an_assistant_message  |
      | in the middle of tool use  | 1       | 3    | not_a_final_answer        |
      | a turn that never ended    | 1       | 4    | turn_not_terminal         |

  Scenario: another owner is refused as for a session that does not exist
    When "bob" branches "s1" from the final answer of turn 1 as "b1"
    Then the branch is refused with "session_not_found"
    When "bob" branches a session that does not exist as "b2"
    Then the branch is refused with "session_not_found"

  Scenario: it is searchable, and survives the deletion of the source
    Given a session "s2" of "ann" in tenant "acme"
    And a turn 1 of "s2" started at "2026-03-02T10:00:00Z" asks "how often" and is answered "every fortnight"
    When "ann" branches "s2" from the final answer of turn 1 as "b1"
    And "ann" deletes the session "s2"
    Then the session "s2" is gone and "b1" keeps its 1 turns and their messages, with no pointer back
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "fortnight", "edge": "last"}
      """
    Then the hits are "b1/1/last"
