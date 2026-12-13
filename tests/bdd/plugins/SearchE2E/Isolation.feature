Feature: Tenant and owner isolation holds through the tools after the whole path ran, and deletion leaves nothing searchable
  Two tenants hold the same words for the same person, with the same turns, summaries, facts and vectors. A call serves the
  host's tenant and the caller's own view: it never reaches the other tenant by a search, a read, a guessed id, a glob path or a
  pattern. Owner-only is the default; a team policy widens it inside the tenant; whole turns are their own action. A deleted
  session leaves no edge, summary, vector, job or fact behind.

  Background:
    Given the host embeds with "fake:embed"
    And the side call "summaries.turn" runs on "summarizer:scripted"
    And the side call "memory.extract" runs on "extractor:scripted"
    And the chat sessions keep a summary of each turn
    And the chat sessions keep memory as:
      """
      enabled: true
      options: { visibility: owner }
      """
    And the agent may use only the tools ""
    And the provider "fake" replies:
      """
      - "Through the gate."
      """
    And the provider "summarizer" replies:
      """
      - '{"summary":"deploys use the blue pipeline"}'
      """
    And the provider "extractor" replies:
      """
      - '{"facts":[{"kind":"fact","text":"Deploys go through the blue pipeline","from_messages":["$MESSAGE_ID"],"tags":[]}]}'
      """
    And a kernel booted from the standard plugins
    And "ann" opens the session "a1"
    And "ann" opens the session "b1" in the tenant "other"
    And the session "a1" is told "How do we deploy the blue pipeline?"
    And the session "b1" is told "How do we deploy the blue pipeline?"
    And the embedder drains every kind

  Scenario: every mode of a session search by tenant acme finds acme's rows and never tenant other's
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "blue pipeline", "timeline": "all" }
      """
    Then the result at "hits" has at least 1 items
    And the result text contains "$sid_a1"
    And the result text does not contain "$sid_b1"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_deploy $twin_blue $twin_pipeline" }
      """
    Then the result at "hits" has at least 1 items
    And the result text contains "$sid_a1"
    And the result text does not contain "$sid_b1"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "hybrid", "query": "$twin_blue $twin_pipeline" }
      """
    Then the result text contains "$sid_a1"
    And the result text does not contain "$sid_b1"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "grep", "pattern": "deploy the (blue)? ?pipeline", "timeline": "all" }
      """
    Then the result text contains "$sid_a1"
    And the result text does not contain "$sid_b1"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_deploys $twin_blue", "sources": ["turn_summaries"] }
      """
    Then the hit 1 of the result is of the kind "turn_summary"
    And the result text contains "$sid_a1"
    And the result text does not contain "$sid_b1"
    When "ann" of tenant "other-$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_deploy $twin_blue $twin_pipeline" }
      """
    Then the result at "hits" has at least 1 items
    And the result text contains "$sid_b1"
    And the result text does not contain "$sid_a1"
    When "ann" of tenant "other-$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "blue pipeline", "sources": ["turn_summaries"] }
      """
    Then the result text contains "$sid_b1"
    And the result text does not contain "$sid_a1"

  Scenario: a glob that names the other tenant's session finds nothing, and a guessed path of one's own does
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "glob", "glob": "sessions/$sid_b1/turns/*/*" }
      """
    Then the result at "hits" has 0 items
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "glob", "glob": "sessions/*/turns/*/*" }
      """
    Then the result at "hits" has at least 1 items
    And the result text does not contain "$sid_b1"
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "glob", "glob": "sessions/$sid_a1/turns/1/first" }
      """
    Then the result at "hits" has 1 items

  Scenario: facts are the tenant's too: found by every mode in one tenant only, and a guessed fact id of the other is not found
    When "ann" of tenant "other-$TENANT" calls "memory_search" with
      """
      { "mode": "keyword", "query": "blue pipeline" }
      """
    Then the result at "facts" has 1 items
    And the id of the fact 1 of the result is kept as "bfact"
    When "ann" of tenant "$TENANT" calls "memory_read" with
      """
      { "id": "$kept_bfact" }
      """
    Then the call failed with "memory_not_found"
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "semantic", "query": "$twin_deploys $twin_blue $twin_pipeline" }
      """
    Then the result at "facts" has 1 items
    And the result text does not contain "$kept_bfact"
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "glob", "glob": "memory/facts/$kept_bfact" }
      """
    Then the result at "facts" has 0 items
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "grep", "pattern": "blue pipeline" }
      """
    Then the result at "facts" has 1 items
    And the result text does not contain "$kept_bfact"

  Scenario: a guessed session or turn of the other tenant is not found, by session_read, in any scope
    When "ann" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_b1", "scopes": ["turn_edges", "turn_summaries", "turn_full"] }
      """
    Then the call failed with "session_not_found"
    When "ann" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_a1", "scopes": ["turn_edges"], "turn_ids": ["$turn_b1_1"] }
      """
    Then the call failed with "turn_not_found"

  Scenario: the default policy is owner-only: another person of the tenant finds and reads nothing, by any mode
    When "bob" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "blue pipeline", "timeline": "all" }
      """
    Then the result at "hits" has 0 items
    When "bob" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_blue $twin_pipeline" }
      """
    Then the result at "hits" has 0 items
    When "bob" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_a1", "scopes": ["turn_edges"] }
      """
    Then the call failed with "session_not_found"
    When "bob" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "semantic", "query": "$twin_blue $twin_pipeline" }
      """
    Then the result at "facts" has 0 items

  Scenario: a team policy widens the view to the team's sessions of the host's tenant and nothing beyond it
    Given the access policy is a team policy
    And "bob" is in the team "payments"
    And the session "a1" is of the team "payments"
    And the session "b1" is of the team "payments"
    When "bob" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_blue $twin_pipeline" }
      """
    Then the hit 1 of the result is of the session "a1" at position 1
    And the result text does not contain "$sid_b1"
    When "bob" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_a1", "scopes": ["turn_edges", "turn_summaries", "turn_full"] }
      """
    Then the call completed
    When "bob" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_b1", "scopes": ["turn_edges"] }
      """
    Then the call failed with "session_not_found"
    And "carl" is in the team "risk"
    When "carl" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_a1", "scopes": ["turn_edges"] }
      """
    Then the call failed with "session_not_found"

  Scenario: a policy that forbids read_full still lets edges and summaries be searched and read, and refuses whole turns
    Given the access policy forbids reading whole turns
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_blue $twin_pipeline" }
      """
    Then the hit 1 of the result is of the session "a1" at position 1
    When "ann" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_a1", "scopes": ["turn_edges", "turn_summaries"] }
      """
    Then the call completed
    And the result at "turns.0.summary.text" is "deploys use the blue pipeline"
    When "ann" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_a1", "scopes": ["turn_edges", "turn_full"] }
      """
    Then the call failed with "read_full_forbidden"

  Scenario: a deleted session leaves no edge, summary, vector, job or fact, and no mode finds it, while the other tenant's stays
    Given what the session "a1" owns is noted
    When "ann" deletes the session "a1"
    Then the noted session "a1" left behind no edge, no summary, no vector and no job
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "blue pipeline", "timeline": "all" }
      """
    Then the result at "hits" has 0 items
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_blue $twin_pipeline" }
      """
    Then the result at "hits" has 0 items
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "glob", "glob": "sessions/*/turns/*/*" }
      """
    Then the result at "hits" has 0 items
    When "ann" of tenant "$TENANT" calls "memory_search" with
      """
      { "mode": "semantic", "query": "$twin_deploys $twin_blue $twin_pipeline" }
      """
    Then the result at "facts" has 0 items
    When "ann" of tenant "other-$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_blue $twin_pipeline" }
      """
    Then the hit 1 of the result is of the session "b1" at position 1
    When "ann" of tenant "other-$TENANT" calls "memory_search" with
      """
      { "mode": "keyword", "query": "blue pipeline" }
      """
    Then the result at "facts" has 1 items
