Feature: memory op read gives one fact with its cluster and its edit history, under the rules of a search
  A fact is read only where a search would find it. Its cluster shows the facts that stand for the same thing in other sessions
  the reader may see, and how many sessions hold it; a member the reader may not see is not listed and not counted. Its history
  is its line of versions, oldest first.

  Background:
    Given the host embeds with nothing
    And a session "a1" of "ann" in tenant "acme"
    And a session "a2" of "ann" in tenant "acme"
    And a session "a3" of "bob" in tenant "acme"
    And the session "a1" is of the type "support"
    And the session "a2" is of the type "support"
    And the session "a3" is of the type "support"
    And the type "support" keeps its facts for their owner
    And a fact "f1" in the session "a1" says "Deploys go through the blue pipeline"
    And a fact "f2" in the session "a2" says "deploys go through the blue pipeline"
    And a fact "f4" in the session "a3" says "Deploys go through the blue pipeline"
    And the fact "f1" is in the cluster "c1"
    And the fact "f2" is in the cluster "c1"
    And the fact "f4" is in the cluster "c1"

  Scenario: a fact comes with the cluster of the same fact in the reader's other sessions, and a hidden member is not listed or counted
    When "ann" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "f1" }
      """
    Then the call completed
    And the result at "fact.statement" is "Deploys go through the blue pipeline"
    And the result at "fact.current" is "true"
    And the result at "cluster.sessions" is "2"
    And the result at "cluster.facts" has 2 items
    And the result text does not contain "f4"
    And the result at "history" has 1 items

  Scenario: an edited fact's history is its line of versions, oldest first, and the old version says what superseded it
    Given the fact "f3" is an edit of the session "a1" written at "2031-06-01T10:00:00Z"
    And the fact "f1" is superseded by "f3"
    When "ann" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "f3" }
      """
    Then the result lists each "id" of "history" as "f1, f3"
    And the result at "history.0.current" is "false"
    And the result at "history.1.current" is "true"
    When "ann" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "f1" }
      """
    Then the result at "fact.current" is "false"
    And the result at "fact.superseded_by" is "f3"
    And the result lists each "id" of "history" as "f1, f3"

  Scenario: bob reads his own fact and sees none of ann's in its cluster
    When "bob" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "f4" }
      """
    Then the result at "cluster.sessions" is "1"
    And the result at "cluster.facts" has 1 items
    When "bob" of tenant "acme" calls "memory" with
      """
      { "op": "read", "id": "f1" }
      """
    Then the call failed with "memory_not_found"
