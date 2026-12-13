Feature: Storage, whatever ORM and database sits behind the repository ports
  Every ORM adapter over every database it claims must do exactly this (packages/storage/src/Storage.ts). A row of an Examples table is one
  combination. To plug in an ORM or a database, make its rows pass: nothing above the repository ports may need to change

  Scenario Outline: what is written is read back intact, times, text and JSON included (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    When the first connection writes a session with a turn and commits
    Then the second connection reads the session and the turn back with every field intact

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  Scenario Outline: a commit is durable and visible to another connection, a rollback leaves no trace (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    When the first connection writes a session with a turn and commits
    Then the second connection sees the session

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  Scenario Outline: a rolled-back write is not there (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    When the first connection writes a session with a turn and rolls back
    Then the second connection does not see the session

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  Scenario Outline: a turn is claimed once when two connections race for it (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    And a pending turn is committed
    When both connections try to claim the turn at the same time
    Then exactly one claim succeeded

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  Scenario Outline: a job's delivery is claimed once when two connections race for it (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    And a job that has ended is committed
    When both connections try to claim the job's delivery at the same time
    Then exactly one delivery was claimed

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  Scenario Outline: a session's children are listed through its parent link (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a second connection to the same store
    And a session with two child sessions is committed
    Then the second connection lists two children of the session

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  Scenario Outline: deleting a session takes its turns with it (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    When the first connection deletes the session and commits
    Then the turn of that session is gone

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  Scenario Outline: the database itself refuses a rating that is not 1, 2 or 3 (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    Then storing a rating of 7 on the turn is refused, and a rating of 2 is kept

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  Scenario Outline: the database itself refuses feedback on a message that is not there (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    Then feedback on a message that is not there is refused, and on one that is there it is kept and reads back as the record

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  Scenario Outline: the database itself refuses a repair of a call that is not there (<orm> over <database>)
    Given a "<database>" store through the "<orm>" ORM
    And a pending turn is committed
    Then a repair of a call that is not there is refused, and of one that is there it is kept and reads back

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |
