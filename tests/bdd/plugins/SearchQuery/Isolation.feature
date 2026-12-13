Feature: Session history search never crosses a tenant or a person the policy does not allow

  A search joins the sessions and puts the caller's visibility in the query: another tenant's rows, or another person's under
  the owner-only default, are not read at all. Hidden means not found: a guessed id finds nothing either.

  Background:
    Given a session "acme-ann" of "ann" in tenant "acme"
    And a turn 1 of "acme-ann" started at "2026-03-01T10:00:00Z" asks "How do we rotate the billing credentials" and is answered "Rotate the billing credentials every quarter"
    And a session "globex-ann" of "ann" in tenant "globex"
    And a turn 1 of "globex-ann" started at "2026-03-01T11:00:00Z" asks "How do we rotate the billing credentials" and is answered "Rotate the billing credentials every quarter"
    And a session "acme-bob" of "bob" in tenant "acme"
    And a turn 1 of "acme-bob" started at "2026-03-01T12:00:00Z" asks "How do we rotate the billing credentials" and is answered "Rotate the billing credentials every quarter"

  Scenario: two tenants with identical words never see each other's rows
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "keyword", "query": "rotate billing credentials"}
      """
    Then the hits are "acme-ann/1/first, acme-ann/1/last"
    When "ann" of tenant "globex" searches session history with
      """
      {"mode": "keyword", "query": "rotate billing credentials"}
      """
    Then the hits are "globex-ann/1/first, globex-ann/1/last"

  Scenario: a guessed session id of another tenant or another person finds nothing, in every mode
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "glob", "glob": "sessions/$globex-ann/**"}
      """
    Then there are no hits
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "glob", "glob": "sessions/$acme-bob/**", "timeline": "all"}
      """
    Then there are no hits
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "grep", "pattern": "billing", "timeline": "all"}
      """
    Then the hits are "acme-ann/1/first, acme-ann/1/last"

  Scenario: the owner-only default shows a person only their own sessions
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "glob", "glob": "**"}
      """
    Then the hits are "acme-ann/1/first, acme-ann/1/last"

  Scenario: a team policy widens what a member sees, and only to the team
    Given the access policy is a team policy
    And "carol" is in the team "red"
    And the session "acme-bob" has the label "team" set to "red"
    When "carol" of tenant "acme" searches session history with
      """
      {"mode": "glob", "glob": "**"}
      """
    Then the hits are "acme-bob/1/first, acme-bob/1/last"
    When "ann" of tenant "acme" searches session history with
      """
      {"mode": "glob", "glob": "**"}
      """
    Then the hits are "acme-ann/1/first, acme-ann/1/last"

  Scenario Outline: the policy's visibility and its canView agree, and the search finds exactly what they allow
    Given the access policy is a team policy
    And "carol" is in the team "red"
    And the session "acme-bob" has the label "team" set to "red"
    And the session "globex-ann" has the label "team" set to "red"
    Then the policy's visibility agrees with what it lets "<person>" view
    And a history search of everything by "<person>" in tenant "<tenant>" finds exactly the sessions the policy lets them view

    Examples:
      | person | tenant |
      | ann    | acme   |
      | bob    | acme   |
      | carol  | acme   |
      | carol  | globex |
      | dave   | acme   |
