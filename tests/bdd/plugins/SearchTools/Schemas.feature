Feature: The four tools show only the search modes the host's embedding allows, and refuse a stale one with the modes that exist
  The tools plugin's `embedding` option is explicit: `none` or a model. With none the schemas list keyword, grep and glob; with a
  model they add hybrid and semantic. A mode asked for that is not offered is the typed refusal `mode_unavailable`, naming the
  allowed ones. No tool takes a tenant or a caller: both are the host's.

  Scenario: with no embedding the schemas list keyword, grep and glob
    Given the host embeds with nothing
    Then the tool "memory_search" of tenant "acme" lists the modes "keyword, grep, glob"
    And the tool "session_search" of tenant "acme" lists the modes "keyword, grep, glob"

  Scenario: with an embedding model the schemas list all five modes
    Given the host embeds with "fake:embed"
    Then the tool "memory_search" of tenant "acme" lists the modes "hybrid, semantic, keyword, grep, glob"
    And the tool "session_search" of tenant "acme" lists the modes "hybrid, semantic, keyword, grep, glob"

  Scenario: the arguments of each tool are its own and none names a tenant or a caller
    Given the host embeds with nothing
    Then the tool "memory_search" of tenant "acme" has the arguments "mode, query, pattern, glob, kinds, since, limit, agent_refs, session_types, owner_ids, session_ids, tags, tags_mode, min_relevance"
    And the tool "memory_read" of tenant "acme" has the arguments "id"
    And the tool "session_search" of tenant "acme" has the arguments "mode, query, pattern, glob, sources, edge, session_types, labels, since, until, timeline, exclude_session_ids, limit"
    And the tool "session_read" of tenant "acme" has the arguments "session_id, scopes, file_id, from_unit, to_unit, from_position, to_position, turn_ids, timeline, limit, max_chars, cursor"
    And no tool of tenant "acme" has an argument for a tenant or a caller

  Scenario: a forced semantic search is refused naming the allowed modes, in memory and in session history
    Given the host embeds with nothing
    And a session "s1" of "ann" in tenant "acme"
    When "ann" of tenant "acme" calls "session_search" with
      """
      { "mode": "semantic", "query": "deploys" }
      """
    Then the call failed with "mode_unavailable"
    And the failure says "keyword, grep, glob"
    When "ann" of tenant "acme" calls "memory_search" with
      """
      { "mode": "hybrid", "query": "deploys" }
      """
    Then the call failed with "mode_unavailable"
    And the failure says "keyword, grep, glob"

  Scenario: with no embedding the default mode is keyword, with a model it is hybrid
    Given a session "s1" of "ann" in tenant "acme"
    And a turn 1 of "s1" started at "2031-05-01T10:00:00Z" asks "How do we deploy the blue pipeline?" and is answered "Through the gate."
    And the host embeds with nothing
    When "ann" of tenant "acme" calls "session_search" with
      """
      { "query": "blue pipeline" }
      """
    Then the call completed
    And the result at "mode" is "keyword"
    Given the host embeds with "fake:embed"
    When "ann" of tenant "acme" calls "session_search" with
      """
      { "query": "blue pipeline" }
      """
    Then the result at "mode" is "hybrid"

  Scenario: a pattern alone means grep, and a glob alone means glob
    Given the host embeds with nothing
    And a session "s1" of "ann" in tenant "acme"
    And a turn 1 of "s1" started at "2031-05-01T10:00:00Z" asks "How do we deploy the blue pipeline?" and is answered "Through the gate."
    When "ann" of tenant "acme" calls "session_search" with
      """
      { "pattern": "blue.pipeline" }
      """
    Then the result at "mode" is "grep"
    And the result at "hits" has 1 items
    When "ann" of tenant "acme" calls "session_search" with
      """
      { "glob": "sessions/*/turns/1/last" }
      """
    Then the result at "mode" is "glob"
    And the result at "hits" has 1 items
