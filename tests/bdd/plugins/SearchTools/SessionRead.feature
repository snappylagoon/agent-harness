Feature: session op read reads a session's turns by scope: edges, summaries, whole turns, in pages with a size cap
  `scopes` is a list that can mix `turn_edges`, `turn_summaries` and `turn_full`. A turn holds only the dimensions asked for. A
  turn with one message has one edge. A turn with no summary has no `summary` field. Whole turns are their own action
  (`read_full`) and are paged and capped, with the cut said.

  Background:
    Given the host embeds with nothing
    And a session "s1" of "ann" in tenant "acme"
    And a turn 1 of "s1" started at "2031-05-01T10:00:00Z" asks "How do we deploy?" and is answered "Through the blue pipeline."
    And a turn 2 of "s1" started at "2031-05-02T10:00:00Z" holds only "Remember the gate."
    And the summary of turn 1 of "s1" says "deploys go through the blue pipeline"
    And the summary of turn 2 of "s1" on another timeline says "a summary of a branch"

  Scenario: edges alone: both ends of a turn, and the one edge of a turn with one message, and nothing else
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges"] }
      """
    Then the call completed
    And the result lists each "position" of "turns" as "1, 2"
    And the result at "turns.0.edges" has 2 items
    And the result lists each "edge" of "turns.0.edges" as "first, last"
    And the result at "turns.0.edges.0.parts.0.text" is "How do we deploy?"
    And the result at "turns.0.edges.1.parts.0.text" is "Through the blue pipeline."
    And the result at "turns.1.edges" has 1 items
    And the result at "turns.1.edges.0.parts.0.text" is "Remember the gate."
    And the result at "turns.0.summary" is left out
    And the result at "turns.0.messages" is left out

  Scenario: summaries alone: the active timeline's, left out when a turn has none, and another timeline's excluded by default
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_summaries"] }
      """
    Then the result at "turns.0.summary.text" is "deploys go through the blue pipeline"
    And the result at "turns.0.edges" is left out
    And the result at "turns.1.summary" is left out
    And the result text does not contain "a summary of a branch"
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_summaries"], "timeline": "all" }
      """
    Then the result at "turns.1.summaries" has 1 items
    And the result at "turns.1.summaries.0.text" is "a summary of a branch"

  Scenario: scopes mix, and each turn holds exactly the dimensions asked
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges", "turn_summaries", "turn_full"], "from_position": 1, "to_position": 1 }
      """
    Then the result at "turns" has 1 items
    And the result at "turns.0.edges" has 2 items
    And the result at "turns.0.summary.text" is "deploys go through the blue pipeline"
    And the result at "turns.0.messages" has 2 items
    And the result at "turns.0.messages.1.parts.0.text" is "Through the blue pipeline."

  Scenario: turns are chosen by a list of ids, and an id outside the session is not found
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges"], "turn_ids": ["$turn_s1_2"] }
      """
    Then the result lists each "position" of "turns" as "2"
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges"], "turn_ids": ["nothing-like-an-id"] }
      """
    Then the call failed with "turn_not_found"
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges"], "turn_ids": ["$turn_s1_2"], "from_position": 1 }
      """
    Then the call failed with "invalid_input"

  Scenario: a file in a message is described, never inlined
    Given a turn 3 of "s1" started at "2031-05-03T10:00:00Z" asks with a picture "PNGDATA" and is answered "A diagram."
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges"], "from_position": 3 }
      """
    Then the result at "turns.0.edges.0.parts.0.text" is "look at this"
    And the result at "turns.0.edges.0.parts.1.kind" is "file"
    And the result at "turns.0.edges.0.parts.1.media_type" is "image/png"
    And the result at "turns.0.edges.0.parts.1.source" is "bytes"
    And the result at "turns.0.edges.0.parts.1.bytes" is "7"
    And the result text does not contain "UE5HREFUQQ"

  Scenario: whole turns are paged by cursor, and a page that is full leaves the next turn to the next page
    Given a turn 5 of "s1" started at "2031-05-05T10:00:00Z" holds 3 messages of 100 characters each
    And a turn 6 of "s1" started at "2031-05-06T10:00:00Z" holds 3 messages of 100 characters each
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_full"], "from_position": 5, "max_chars": 500 }
      """
    Then the result lists each "position" of "turns" as "5"
    And the result at "truncated" is "false"
    And the result at "next_cursor" is not null
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_full"], "from_position": 5, "max_chars": 500, "cursor": "$cursor" }
      """
    Then the result lists each "position" of "turns" as "6"
    And the result at "next_cursor" is "null"

  Scenario: a limit pages by turns
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges"], "limit": 1 }
      """
    Then the result lists each "position" of "turns" as "1"
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges"], "limit": 1, "cursor": "$cursor" }
      """
    Then the result lists each "position" of "turns" as "2"
    And the result at "next_cursor" is "null"
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges"], "cursor": "not-a-cursor" }
      """
    Then the call failed with "invalid_cursor"

  Scenario: a turn bigger than the cap is cut, and the cut is said, so a page always makes progress
    Given a turn 7 of "s1" started at "2031-05-07T10:00:00Z" holds 4 messages of 300 characters each
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_full"], "from_position": 7, "max_chars": 500 }
      """
    Then the call completed
    And the result at "truncated" is "true"
    And the result at "turns.0.truncated" is "true"
    And the result at "turns.0.messages_omitted" is "2"
    And every text of the result is at most 500 characters in all

  Scenario: a policy without read_full still reads edges and summaries, and refuses whole turns
    Given the access policy forbids reading whole turns
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges", "turn_summaries"] }
      """
    Then the call completed
    And the result at "turns.0.summary.text" is "deploys go through the blue pipeline"
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges", "turn_full"] }
      """
    Then the call failed with "read_full_forbidden"

  Scenario: the arguments are checked
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": [] }
      """
    Then the call failed with "invalid_input"
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$s1", "scopes": ["turn_edges"], "tenant": "other" }
      """
    Then the call failed with "invalid_input"
