Feature: The five search modes, their refusals and their bounds, for session history and for memory

  `hybrid`, `semantic`, `keyword`, `grep` and `glob`. Without an embedding model only `keyword`, `grep` and `glob` exist, and a
  mode that is not offered is refused naming the ones that are. A model-written regular expression is capped, budgeted and timed.

  Background:
    Given a session "s1" of "ann" in tenant "acme"
    And a turn 1 of "s1" started at "2026-03-01T10:00:00Z" asks "Why did the nightly invoice export fail" and is answered "The export failed because the invoice table was locked"
    And a turn 2 of "s1" started at "2026-03-02T10:00:00Z" holds only "Remember to renew the staging certificate"
    And a turn 3 of "s1" started at "2026-03-03T10:00:00Z" asks "Plan the invoice migration" and is answered "Migrate invoices in batches of one thousand"

  Scenario: the modes on offer depend on the embedder
    Then the available modes are "hybrid, semantic, keyword, grep, glob" with the host's embedding and "keyword, grep, glob" without

  Scenario Outline: a mode that needs an embedder is refused without one, naming the allowed modes
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "<mode>", "query": "invoice"}
      """
    Then the search was refused with "mode_unavailable"
    And the refusal allows "keyword, grep, glob"

    Examples:
      | mode     |
      | semantic |
      | hybrid   |

  Scenario: a word that is no mode is refused too
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "fuzzy", "query": "invoice"}
      """
    Then the search was refused with "invalid_input"
    And the refusal allows "keyword, grep, glob"

  Scenario: a mode asks for what it needs
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword"}
      """
    Then the search was refused with "invalid_input"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "grep"}
      """
    Then the search was refused with "invalid_input"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "glob"}
      """
    Then the search was refused with "invalid_input"

  Scenario: a regular expression that is too long is refused
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "grep", "pattern": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
      """
    Then the search was refused with "pattern_too_long"

  Scenario Outline: a pattern that is not a regular expression or a glob is refused
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "<mode>", "<field>": "<bad>"}
      """
    Then the search was refused with "bad_pattern"

    Examples:
      | mode | field   | bad   |
      | grep | pattern | (     |
      | grep | pattern | [a-   |
      | glob | glob    | a/{b  |

  Scenario: a scan budget cuts the grep and says so
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "grep", "pattern": "zzz-nothing", "scan_rows": 2}
      """
    Then there are no hits
    And the search is truncated by "scan_budget"

  Scenario: a timeout cuts the grep and says so
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "grep", "pattern": "zzz-nothing", "clock_ms_per_row": 1000, "timeout_ms": 1500}
      """
    Then there are no hits
    And the search is truncated by "timeout"

  Scenario: a grep that found enough before the budget ran out is not truncated
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "grep", "pattern": "invoice", "scan_rows": 2, "limit": 1}
      """
    Then the hits are "s1/3/first"
    And the search is not truncated

  Scenario: memory search takes the same modes, and refuses the same
    Given the type "chat" shares its facts with the tenant
    And a fact "f-1" in the session "s1" says "Deploys go through the blue pipeline"
    And a fact "f-2" in the session "s1" says "The staging database is reset nightly"
    When "ann" of tenant "acme" searches memory with
      """
      {"mode": "keyword", "text": "blue pipeline"}
      """
    Then the memory hits are "f-1"
    When "ann" of tenant "acme" searches memory with
      """
      {"mode": "grep", "pattern": "reset (nightly|weekly)"}
      """
    Then the memory hits are "f-2"
    And the search is not truncated
    When "ann" of tenant "acme" searches memory with
      """
      {"mode": "glob", "glob": "memory/facts/f-*"}
      """
    Then the memory hits are "f-1, f-2"
    When "ann" of tenant "acme" searches memory with
      """
      {"mode": "glob", "glob": "memory/facts/f-2"}
      """
    Then the memory hits are "f-2"
    When "ann" of tenant "acme" searches memory with
      """
      {"mode": "grep", "pattern": "zzz-nothing", "scan_rows": 1}
      """
    Then the search is truncated by "scan_budget"
    When "ann" of tenant "acme" searches memory with
      """
      {"mode": "semantic", "text": "blue pipeline"}
      """
    Then the search was refused with "mode_unavailable"
    And the refusal allows "keyword, grep, glob"
    When "ann" of tenant "acme" searches memory with
      """
      {"mode": "grep", "pattern": "("}
      """
    Then the search was refused with "bad_pattern"

  Scenario: memory semantic mode with an embedder runs the vector channel only
    Given the host embeds with "fake:embed"
    And the type "chat" shares its facts with the tenant
    And a fact "f-1" in the session "s1" says "Deploys go through the blue pipeline"
    When "ann" of tenant "acme" searches memory with
      """
      {"mode": "semantic", "text": "blue pipeline deploys"}
      """
    Then the search is semantic
    And the memory hits are ""
    When "ann" of tenant "acme" searches memory with
      """
      {"mode": "hybrid", "text": "blue pipeline deploys"}
      """
    Then the memory hits are "f-1"
