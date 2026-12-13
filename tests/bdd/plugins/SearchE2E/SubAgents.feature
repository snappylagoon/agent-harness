Feature: A sub-agent's session is a session like any other for search: its own edges, its owner and tenant, and the policy decides who finds it
  A delegate runs as a child session (type subagent) of the lead's, owned by the lead's caller, in the lead's tenant. Its turn
  is journaled like any turn: edges, jobs, vectors. The lead's owner finds it; another tenant and another person do not.

  Background:
    Given the host embeds with "fake:embed"
    And the provider "fake" replies:
      """
      - "unused: the agent runs on the lead's model; this provider is here for its embedding model"
      """
    And the provider "lead" replies:
      """
      - { tools: [{ name: scribe, input: { task: "write the rollback checklist for the harbour migration", model: "scribe:scripted" } }] }
      - "The scribe is done."
      """
    And the provider "scribe" replies:
      """
      - "Checklist drafted: drain the queue, snapshot the volumes, switch the traffic."
      """
    And the agent is on the harness "<own>" with the model "lead:scripted"
    And the agent may use only the tools ""
    And the agent has a sub-agent "scribe" on the model "scribe:scripted" that may use only the tools ""
    And a kernel booted from the standard plugins
    And "ann" opens the session "s1"
    And "ann" opens the session "x1" in the tenant "other"
    And the session "s1" is told "have the scribe draft the rollback checklist"
    And the session "s1" started 1 sub-agent session owned by "ann" in the tenant of its lead
    And the sub-agent session of "s1" is called "c1"

  Scenario: the child's turn has its own edges, queued for the embedder, with the child's session and the lead's tenant
    Then the turn 1 of the session "s1" ended as "final_answer"
    And the turn 1 of the session "c1" ended as "final_answer"
    And the edges of the turn 1 of the session "c1" are "first:user, last:assistant"
    And the edges of the turn 1 of the session "s1" are "first:user, last:assistant"
    And the tenant has 4 embedding jobs queued for "edge"

  Scenario: the owner of the lead finds the child's turn by words and by meaning, and reads it, and the type filter tells the two apart
    When the embedder drains every kind
    And "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "rollback checklist", "session_types": ["subagent"], "edge": "first" }
      """
    Then the result at "hits" has 1 items
    And the hit 1 of the result is of the session "c1" at position 1
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_snapshot $twin_volumes $twin_traffic", "edge": "last" }
      """
    Then the hit 1 of the result is of the session "c1" at position 1
    When "ann" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_c1", "scopes": ["turn_edges", "turn_full"] }
      """
    Then the call completed
    And the result at "turns.0.edges.1.parts.0.text" is "Checklist drafted: drain the queue, snapshot the volumes, switch the traffic."
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "rollback checklist", "session_types": ["chat"], "edge": "first" }
      """
    Then the result at "hits" has 0 items

  Scenario: another person and another tenant do not find the child
    When the embedder drains every kind
    And "bob" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "rollback checklist" }
      """
    Then the result at "hits" has 0 items
    When "bob" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_c1", "scopes": ["turn_edges"] }
      """
    Then the call failed with "session_not_found"
    When "ann" of tenant "other-$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_snapshot $twin_volumes $twin_traffic" }
      """
    Then the result at "hits" has 0 items
    When "ann" of tenant "other-$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_c1", "scopes": ["turn_edges"] }
      """
    Then the call failed with "session_not_found"

  Scenario: a teammate who may view the lead's session may read the child by id
    Given the access policy is a team policy
    And "bob" is in the team "payments"
    And the session "s1" is of the team "payments"
    When "bob" of tenant "$TENANT" calls "session_read" with
      """
      { "session_id": "$sid_c1", "scopes": ["turn_edges"] }
      """
    Then the call completed
    And the result at "turns.0.edges.0.parts.0.text" is "write the rollback checklist for the harbour migration"

  Scenario: a teammate who may read the child finds it by search too
    Given the access policy is a team policy
    And "bob" is in the team "payments"
    And the session "s1" is of the team "payments"
    When "bob" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "harbour migration", "edge": "first" }
      """
    Then the hit 1 of the result is of the session "c1" at position 1

  # A sub-agent's session is the lead's work: deleting the lead deletes the sessions it started, at any depth, with what hangs off them.
  Scenario: deleting the lead's session leaves no edge, vector or job of the sub-agent sessions it started
    When the embedder drains every kind
    And what the session "c1" owns is noted
    And "ann" deletes the session "s1"
    Then the noted session "c1" left behind no edge, no summary, no vector and no job

  Scenario: deleting the lead's session is refused while a sub-agent's turn is in flight, and nothing is deleted
    When the embedder drains every kind
    And a turn of the session "c1" is in flight
    And what the session "c1" owns is noted
    Then "ann" cannot delete the session "s1": it is refused with "turn_running"
    And the noted session "c1" still has its edges

  Scenario: deleting the sub-agent's session on its own removes its edges, vectors and jobs from every search
    When the embedder drains every kind
    And what the session "c1" owns is noted
    And "ann" deletes the session "c1"
    Then the noted session "c1" left behind no edge, no summary, no vector and no job
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "keyword", "query": "rollback checklist", "session_types": ["subagent"] }
      """
    Then the result at "hits" has 0 items
    When "ann" of tenant "$TENANT" calls "session_search" with
      """
      { "mode": "semantic", "query": "$twin_snapshot $twin_volumes $twin_traffic" }
      """
    Then the result text does not contain "$sid_c1"
