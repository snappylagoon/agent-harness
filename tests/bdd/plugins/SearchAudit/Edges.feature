Feature: A turn that did not end by itself still gets its last edge

  A turn's last edge is written when its own run ends. A turn closed by the recovery sweep (its process is gone), or one whose
  own end failed to write them, had only the first edge: the answer was never searchable.

  Background:
    Given a session "s1" of "ann" in tenant "acme"

  Scenario: the recovery sweep writes the last edge of the turn it closes
    Given a turn 1 of "s1" is running and silent for long, with its first edge only: it asks "how do we rotate the credentials" and its answer was "rotate them every quarter"
    When the recovery sweep runs
    Then turn 1 of "s1" has the edges "first, last"

  Scenario: a session branched from a message is searchable at once: its copied turns have edges of their own
    Given a turn 1 of "s1" started at "2026-03-01T10:00:00Z" asks "how do we rotate the credentials" and is answered "rotate them every quarter"
    When "ann" branches "s1" from the final answer of turn 1 as "fork"
    And "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "quarter", "edge": "last"}
      """
    Then the hits, in any order, are "fork/1/last, s1/1/last"
