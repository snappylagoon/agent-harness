Feature: A pattern a model wrote cannot hold the process: grep and glob run under a real time bound

  A regular expression that backtracks without end cannot be interrupted in the thread that runs it, so the scan runs in a
  worker that is terminated when the time is up, and the result says it was cut short (`bound.reason` is `timeout`).

  Background:
    Given a session "s1" of "ann" in tenant "acme"
    And a turn 1 of "s1" started at "2026-03-01T10:00:00Z" asks "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab" and is answered "fine"

  Scenario: a nested quantifier grep over a long text returns at its timeout, truncated, with nothing found
    When "ann" of tenant "acme" searches session history with a timeout of 400 ms
      """
      {"mode": "grep", "pattern": "(a+)+$"}
      """
    Then the search returned within 4000 ms
    And the search is truncated by "timeout"
    And there are no hits

  Scenario: a grep that is fine still matches through the worker
    When "ann" of tenant "acme" searches session history with a timeout of 5000 ms
      """
      {"mode": "grep", "pattern": "^fine$"}
      """
    Then the hits are "s1/1/last"
    And the search is not truncated

  Scenario: a glob of many stars over a long fact id returns at its timeout
    Given the type "chat" shares its facts with the tenant
    And a fact "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaabx" in the session "s1" says "x"
    When "ann" of tenant "acme" searches memory with a timeout of 400 ms
      """
      {"mode": "glob", "glob": "**a**a**a**a**a**a**a**a**a**a**a**a**a**a**a**a**a**a**a**b"}
      """
    Then the search returned within 4000 ms
    And the search is truncated by "timeout"
    And the memory hits are ""

  Scenario: a pattern that filters a ranked memory search is bounded by the search's timeout too
    Given the type "chat" shares its facts with the tenant
    And a fact "f-1" in the session "s1" says "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab"
    When "ann" of tenant "acme" searches memory with a search timeout of 0.5 seconds and
      """
      {"mode": "keyword", "text": "statement", "pattern": "(a+)+$"}
      """
    Then the search was refused with "search_timeout"
    And the search returned within 5000 ms
