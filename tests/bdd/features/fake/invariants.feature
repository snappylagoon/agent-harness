Feature: Invariants of the project
  Things that must stay true whatever else changes

  Scenario: the project's name is spelled in one place, so renaming it is one constant
    Then the project's name is spelled in one place

  Scenario: a package never imports itself by name; a plugin package only its helpers, never an entry
    Then no package imports itself by its own name, but a plugin package may import its own helpers

  Scenario: only the unit-path files build a session environment by hand; the rest asks the host
    Then the session environment is built by hand only in the unit-path files

  Scenario: the database speaks snake_case (code is camelCase, mapped one by one in the entities)
    Then every table, column and index of the schema is spelled in snake_case

  Scenario: tool names, tool arguments and wire enum values are snake_case (AGENTS.md)
    Then every tool the registries and builtins register, and the search tools in both embedding modes, is spelled in snake_case

  @slow
  Scenario Outline: two processes on one file, with the default deferred transactions, find a read's snapshot stale (<orm> over <database>)
    # the workers meet after every read (tests/db/Barrier.ts), so each round finds a stale snapshot: a few rounds say it
    When two processes each make 20 read-wait-write transactions on one "<database>" store through the "<orm>" ORM in "deferred" mode
    Then some transactions failed with a "SQLITE_BUSY" error

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |

  @slow
  Scenario Outline: two processes on one store with the MULTI_PROCESS mode (SQLite family: BEGIN IMMEDIATE and an async wait for the lock; PostgreSQL: its own locks) lose nothing and fail nothing (<orm> over <database>)
    When two processes each make 150 read-wait-write transactions on one "<database>" store through the "<orm>" ORM in "immediate" mode
    Then no transaction failed and none was lost

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |
      | mikro   | postgres |

  @slow
  Scenario Outline: two processes on one file with no options at all lose nothing and fail nothing: immediate and an async wait are the default (<orm> over <database>)
    When two processes each make 150 read-wait-write transactions on one "<database>" store through the "<orm>" ORM in "default" mode
    Then no transaction failed and none was lost

    Examples:
      | orm     | database |
      | mikro   | libsql   |
      | mikro   | sqlite   |

  Scenario: bun test only runs our own tests, never a third-party clone or an experiment
    Then bun test is scoped to our own tests folder
