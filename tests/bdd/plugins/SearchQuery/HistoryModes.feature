Feature: Session history search over turn edges and turn summaries, in the modes that need no embedder

  An edge points at a message: its text is read in process from that message. A summary's text is its content. Both are
  searched by default; filters narrow them.

  Background:
    Given a session "s1" of "ann" in tenant "acme"
    And a turn 1 of "s1" started at "2026-03-01T10:00:00Z" asks "Why did the nightly invoice export fail" and is answered "The export failed because the invoice table was locked"
    And a turn 2 of "s1" started at "2026-03-02T10:00:00Z" holds only "Remember to renew the staging certificate"
    And a turn 3 of "s1" started at "2026-03-03T10:00:00Z" asks "Plan the invoice migration" and is answered "Migrate invoices in batches of one thousand"
    And the summary of turn 1 of "s1" says "Diagnosed a locked invoice table behind the export failure"
    And the summary of turn 2 of "s1" on another timeline says "A discarded branch about invoice certificates"

  Scenario: edges and summaries are searched together, newest turn first among equals
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "invoice"}
      """
    Then the hits are "s1/3/first, s1/3/last, s1/1/first, s1/1/last, s1/1/summary"
    And the search is not semantic

  Scenario: sources narrow the search
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "invoice", "sources": ["turn_summaries"]}
      """
    Then the hits are "s1/1/summary"
    And the hit 1 is of the kind "turn_summary" at "1/summary"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "invoice", "sources": ["turn_edges"], "edge": "first"}
      """
    Then the hits are "s1/3/first, s1/1/first"

  Scenario: a turn of one message returns one edge
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "staging certificate"}
      """
    Then the hits are "s1/2/first"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "staging certificate", "edge": "last"}
      """
    Then there are no hits

  Scenario: summaries of another timeline are left out unless asked for
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "discarded branch", "sources": ["turn_summaries"]}
      """
    Then there are no hits
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "discarded branch", "sources": ["turn_summaries"], "timeline": "all"}
      """
    Then the hits are "s1/2/summary"

  Scenario: a time range narrows by when the turn started
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "invoice", "sources": ["turn_edges"], "since": "2026-03-02T00:00:00Z"}
      """
    Then the hits are "s1/3/first, s1/3/last"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "invoice", "sources": ["turn_edges"], "until": "2026-03-02T00:00:00Z"}
      """
    Then the hits are "s1/1/first, s1/1/last"

  Scenario: session type and labels narrow
    Given a session "s2" of "ann" in tenant "acme"
    And the session "s2" is of the type "support"
    And the session "s2" has the label "team" set to "blue"
    And a turn 1 of "s2" started at "2026-03-04T10:00:00Z" holds only "The invoice portal is down"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "invoice portal", "session_types": ["support"]}
      """
    Then the hits are "s2/1/first"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "invoice", "sources": ["turn_edges"], "labels": {"team": "blue"}}
      """
    Then the hits are "s2/1/first"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "invoice", "labels": {"team": ["red"]}}
      """
    Then there are no hits

  Scenario: keyword snippets sit around the match
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "certificate", "sources": ["turn_edges"]}
      """
    Then the hit 1 has a snippet containing "renew the staging certificate"

  Scenario: grep finds a regular expression, newest first, with the match in the snippet
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "grep", "pattern": "batches of (one|two) thousand"}
      """
    Then the hits are "s1/3/last"
    And the hit 1 has a snippet containing "batches of one thousand"
    And the search is not truncated

  Scenario: glob matches virtual paths
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "glob", "glob": "sessions/$s1/turns/*/last"}
      """
    Then the hits are "s1/3/last, s1/1/last"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "glob", "glob": "sessions/*/turns/{1,2}/{first,summary}", "timeline": "all"}
      """
    Then the hits are "s1/2/first, s1/2/summary, s1/1/first, s1/1/summary"

  Scenario: the default mode without an embedder is keyword, and more terms held rank higher
    When "ann" of tenant "acme" searches session history with
      """
      {"query": "invoice table locked"}
      """
    Then the hits are "s1/1/last, s1/1/summary, s1/3/first, s1/3/last, s1/1/first"
    And the hit 1 has relevance above 0.99
