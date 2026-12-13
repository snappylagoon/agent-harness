Feature: session_search can leave sessions out, so a model does not find the request it is serving
  Live (docs/specs/reports/LIVE_BEDROCK_CHECK.md, defect 9): a keyword search for an earlier session returned the session in progress, its own
  prompt, as the first hit. The tool call does not carry the calling session's id (the invocation holds the call id, the tool,
  the input and the caller only), so the model names the sessions to leave out: `exclude_session_ids`. It only narrows: the
  tenant and the caller's visibility are applied first, in the scan.

  Background:
    Given the host embeds with nothing
    And a session "now" of "ann" in tenant "acme"
    And a session "before" of "ann" in tenant "acme"
    And a session "theirs" of "bob" in tenant "acme"
    And a session "foreign" of "ann" in tenant "other"
    And a turn 1 of "now" started at "2031-05-02T10:00:00Z" asks "Which tool do we publish software with? conveyor" and is answered "Let me look."
    And a turn 1 of "before" started at "2031-05-01T10:00:00Z" asks "We publish software with the conveyor tool" and is answered "Noted."
    And a turn 1 of "theirs" started at "2031-05-01T10:00:00Z" asks "conveyor is bob's private plan" and is answered "Ok."
    And a turn 1 of "foreign" started at "2031-05-01T10:00:00Z" asks "conveyor in another tenant" and is answered "Ok."

  Scenario: without the argument the current session is a hit, as seen live
    When "ann" of tenant "acme" calls "session_search" with
      """
      { "mode": "keyword", "query": "conveyor", "sources": ["turn_edges"], "edge": "first", "timeline": "all" }
      """
    Then the result text contains "$now"
    And the result text contains "$before"

  Scenario: the argument leaves the named session out and keeps the rest
    When "ann" of tenant "acme" calls "session_search" with
      """
      { "mode": "keyword", "query": "conveyor", "sources": ["turn_edges"], "edge": "first", "timeline": "all", "exclude_session_ids": ["$now"] }
      """
    Then the result text does not contain "$now"
    And the result text contains "$before"

  Scenario: excluding never widens what the caller may see: another person's and another tenant's sessions stay hidden
    When "ann" of tenant "acme" calls "session_search" with
      """
      { "mode": "keyword", "query": "conveyor", "timeline": "all", "exclude_session_ids": ["$before"] }
      """
    Then the result text does not contain "$theirs"
    And the result text does not contain "$foreign"
    And the result text does not contain "$before"

  Scenario: an unknown id in the list is harmless
    When "ann" of tenant "acme" calls "session_search" with
      """
      { "mode": "keyword", "query": "conveyor", "timeline": "all", "exclude_session_ids": ["nothing-of-this-name"] }
      """
    Then the call completed
    And the result text contains "$before"
