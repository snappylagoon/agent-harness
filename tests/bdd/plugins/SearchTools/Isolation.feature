Feature: The tools serve one tenant and the sessions their caller may view; what is hidden or another tenant's is not found
  The tenant is the host's and the caller is the call's, never an argument. Two tenants hold identical content for the same
  person: a call of one never gets the other's rows, by a search or by a guessed id. The default policy is owner-only; a team
  policy widens it, in the query itself.

  Background:
    Given the host embeds with nothing
    And a session "a1" of "ann" in tenant "acme"
    And a session "b1" of "ann" in tenant "other"
    And the session "a1" is of the type "support"
    And the session "b1" is of the type "support"
    And the type "support" keeps its facts for their owner
    And a turn 1 of "a1" started at "2031-05-01T10:00:00Z" asks "How do we deploy the blue pipeline?" and is answered "Through the gate."
    And a turn 1 of "b1" started at "2031-05-01T10:00:00Z" asks "How do we deploy the blue pipeline?" and is answered "Through the gate."
    And the summary of turn 1 of "a1" says "deploys use the blue pipeline"
    And the summary of turn 1 of "b1" says "deploys use the blue pipeline"
    And a fact "fa" in the session "a1" says "Deploys go through the blue pipeline"
    And a fact "fb" in the session "b1" says "Deploys go through the blue pipeline"

  Scenario: a search by a caller of tenant acme finds acme's rows and never tenant other's, though the person and the words are the same
    When "ann" of tenant "acme" calls "session" with
      """
      { "mode": "keyword", "query": "blue pipeline", "timeline": "all" }
      """
    Then the result at "hits" has 2 items
    And the result text contains "$a1"
    And the result text does not contain "$b1"
    When "ann" of tenant "acme" calls "memory" with
      """
      { "mode": "keyword", "query": "blue pipeline" }
      """
    Then the result lists each "id" of "facts" as "fa"
    When "ann" of tenant "other" calls "memory" with
      """
      { "mode": "keyword", "query": "blue pipeline" }
      """
    Then the result lists each "id" of "facts" as "fb"

  Scenario: a guessed id of the other tenant is not found, for a session, a turn and a fact
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$b1", "scopes": ["turn_edges"] }
      """
    Then the call failed with "session_not_found"
    When "ann" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$a1", "scopes": ["turn_edges"], "turn_ids": ["$turn_b1_1"] }
      """
    Then the call failed with "turn_not_found"
    When "ann" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "fb" }
      """
    Then the call failed with "memory_not_found"
    When "ann" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "memory/facts/fb" }
      """
    Then the call failed with "memory_not_found"
    When "ann" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "memory/facts/fa" }
      """
    Then the call completed
    And the result at "fact.id" is "fa"

  Scenario: by default a session is its owner's: another person of the tenant finds and reads nothing of it
    When "bob" of tenant "acme" calls "session" with
      """
      { "mode": "keyword", "query": "blue pipeline", "timeline": "all" }
      """
    Then the result at "hits" has 0 items
    When "bob" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$a1", "scopes": ["turn_edges", "turn_summaries"] }
      """
    Then the call failed with "session_not_found"
    When "bob" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "fa" }
      """
    Then the call failed with "memory_not_found"
    When "bob" of tenant "acme" calls "memory" with
      """
      { "mode": "keyword", "query": "blue pipeline" }
      """
    Then the result at "facts" has 0 items

  Scenario: a team policy lets a teammate search and read the team's session, and still only in the host's tenant
    Given the access policy is a team policy
    And "bob" is in the team "payments"
    And the session "a1" has the label "team" set to "payments"
    And the session "b1" has the label "team" set to "payments"
    When "bob" of tenant "acme" calls "session" with
      """
      { "mode": "keyword", "query": "blue pipeline", "timeline": "all" }
      """
    Then the result at "hits" has 2 items
    And the result text contains "$a1"
    And the result text does not contain "$b1"
    When "bob" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$a1", "scopes": ["turn_edges"] }
      """
    Then the call completed
    When "bob" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$b1", "scopes": ["turn_edges"] }
      """
    Then the call failed with "session_not_found"
    And "carl" is in the team "risk"
    When "carl" of tenant "acme" calls "session" with
      """
      { "op": "read", "session_id": "$a1", "scopes": ["turn_edges"] }
      """
    Then the call failed with "session_not_found"

  Scenario: the agent's scope is the most of the facts a call may reach, and a call's own filters only narrow it
    Given the agent may reach only the facts of the agents "nobody"
    When "ann" of tenant "acme" calls "memory" with
      """
      { "mode": "keyword", "query": "blue pipeline" }
      """
    Then the result at "facts" has 0 items
    When "ann" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "fa" }
      """
    Then the call failed with "memory_not_found"
