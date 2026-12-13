Feature: File stores wait for each other's write lock without blocking, by default
  A SQLite-family file store (libSQL, SQLite) begins every transaction with BEGIN IMMEDIATE and waits for another connection's
  write lock with async sleeps (busyMs, 5 s by default), never with SQLite's blocking busy_timeout. Two connections in one process
  therefore cannot stall each other, and two processes lose nothing, with no option set (docs/SQLITE.md)

  Scenario Outline: two connections in one process on one file: the one that has to wait does not block the event loop, then fails (busyMs <busy>, <database>)
    Given a "<database>" file store opened with busyMs <busy>
    And a second connection to the same file store
    When the first connection holds an uncommitted write
    And the second connection tries to write a row
    Then the second connection's write failed with the code "SQLITE_BUSY"
    And the second connection gave up after at least <waited> ms
    And the event loop was never blocked for more than 400 ms meanwhile

    Examples:
      | database | busy | waited |
      | libsql   | 0    | 0      |
      | libsql   | 800  | 700    |
      | sqlite   | 0    | 0      |
      | sqlite   | 800  | 700    |

  Scenario Outline: a connection that waits gets the lock when the holder commits, in the same process (<database>)
    Given a "<database>" file store opened with the default options
    And a second connection to the same file store
    When the first connection holds an uncommitted write
    And the second connection tries to write a row while the first commits after 200 ms
    Then the second connection's write succeeded after at least 150 ms
    And the event loop was never blocked for more than 400 ms meanwhile
    And both writes are stored

    Examples:
      | database |
      | libsql   |
      | sqlite   |

  Scenario Outline: a reader on a second connection waits for the writer's commit, then sees it: reads begin immediate too (<database>)
    Given a "<database>" file store opened with the default options
    And a second connection to the same file store
    When the first connection holds an uncommitted write
    And the second connection reads the row while the first commits after 200 ms
    Then the second connection read the committed row after at least 150 ms

    Examples:
      | database |
      | libsql   |
      | sqlite   |

  Scenario Outline: concurrent units on two connections in one process lose nothing and fail nothing with the default options (<database>)
    Given a "<database>" file store opened with the default options
    And a second connection to the same file store
    When 5 concurrent tasks on each connection make 8 read-wait-write transactions
    Then every transaction committed and all of them are stored
    And the event loop was never blocked for more than 500 ms meanwhile

    Examples:
      | database |
      | libsql   |
      | sqlite   |

  Scenario Outline: the deferred choice is explicit, and then the same race fails (<database>)
    Given a "<database>" file store opened with the deferred options
    And a second connection to the same file store
    When 5 concurrent tasks on each connection make 8 read-wait-write transactions
    Then some transactions failed with SQLITE_BUSY

    Examples:
      | database |
      | libsql   |
      | sqlite   |
