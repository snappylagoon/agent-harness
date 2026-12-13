Feature: The scans a search of session history reads from apply the caller's visibility and tenant in the query, the same on every database

  `uow.search` joins the session and puts the tenant, the owner ids and the labels in the SQL. An edge's text is read from the
  message document it points at. What the caller may not view is not read, and the tenant is a column of the row as well.

  Scenario Outline: edges are scanned with their message text, for the owner only, in their own tenant only (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the turn's messages "m-1" and "m-2" are written with their edges
    Then the edges scanned as "the owner" in the tenant "its own" are "first:m-1:text of m-1@1, last:m-2:text of m-2@1"
    And the edges scanned as "bob" in the tenant "its own" are ""
    And the edges scanned as "the owner" in the tenant "another-tenant" are ""
    And the edges scanned for a tenant "another-tenant" that is not the session's, by an owner who sees everything, are ""

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: a turn of one message is scanned as one edge (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the turn's only message "m-1" is written with its edges
    Then the edges scanned as "the owner" in the tenant "its own" are "first:m-1:text of m-1@1"

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |

  Scenario Outline: summaries are scanned on the active timeline, for the owner only, in their own tenant only (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When a summary of the turn is written
    Then the summaries scanned as "the owner" in the tenant "its own" on the active timeline are "the user asked, the agent answered@1"
    And the summaries scanned as "the owner" in the tenant "its own" on the all timeline are "the user asked, the agent answered@1"
    And the summaries scanned as "bob" in the tenant "its own" on the all timeline are ""
    And the summaries scanned as "the owner" in the tenant "another-tenant" on the all timeline are ""

    Examples:
      | orm   | database |
      | mikro | libsql   |
      | mikro | sqlite   |
      | mikro | postgres |
