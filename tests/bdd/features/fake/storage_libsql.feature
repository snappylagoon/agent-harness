Feature: Storage over libSQL, what is particular to it
  MikroORM over libSQL (packages/storage-mikro-libsql) shares the conformance scenarios of storage_backends.feature. These are what only
  libSQL has: a local file served by an in-process engine ("file mode"). They state what was measured, so a change is noticed

  # two connections in one process, the wait for the write lock, the event loop and a reader that waits for a writer: storage_file_defaults.feature (libSQL and SQLite)

  Scenario: a libSQL file store says it has no concurrent units and can be shared by processes
    Given a libSQL file store with a busy timeout of 0 ms
    Then its capabilities are rowLocks "no", skipLocked "no", concurrentUnits "no", multiProcess "yes"

  @slow
  Scenario Outline: two processes on one libSQL file, <mode> transactions
    Given a libSQL file store with a busy timeout of 0 ms
    And a turn for each of the two workers is committed
    When two processes each make <rounds> read-wait-write transactions on that file in "<mode>" mode
    Then <outcome>

    Examples:
      | mode      | rounds | outcome                                        |
      | deferred  | 10     | some libSQL transactions failed                |
      | immediate | 100    | no libSQL transaction failed and none was lost |
      | default   | 100    | no libSQL transaction failed and none was lost |

  Scenario: a transaction that rolls back after several statements leaves nothing (file)
    Given a libSQL file store with a busy timeout of 0 ms
    And a second libSQL connection to the same store
    When the first connection writes a session, a timeline, two turns and a job, then rolls back
    Then the second connection finds none of it
    And the first connection finds none of it
    And the first connection can write and commit afterwards

  Scenario: a unit that fails after several statements leaves nothing
    Given a libSQL file store with a busy timeout of 0 ms
    When a unit writes a session and a turn, and then fails
    Then the store has no session
