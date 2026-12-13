Feature: The metadata of attachments (session_files), whatever database sits behind the repository port
  One row per attachment of a session. The repository only stores: the blobs are the file store's, and it hands back the handles of the
  ones that nothing references any more (packages/sessions/src/repositories/Files.ts)

  Scenario Outline: a file is stored and reads back as it was (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    Then the file "a" is stored and reads back as it was

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: a session lists its files oldest first, the removed ones only when asked (<database>, <include>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And these files are stored:
      | label | session | tenant | hash | state   | order |
      | c     | 1       | acme   | 1    | live    | 3     |
      | b     | 1       | acme   | 2    | deleted | 2     |
      | a     | 1       | acme   | 3    | live    | 1     |
    Then the first session lists "<include>" files: "<listed>"

    Examples:
      | database | include         | listed |
      | libsql   | without removed | a,c    |
      | libsql   | with removed    | a,b,c  |
      | sqlite   | without removed | a,c    |
      | sqlite   | with removed    | a,b,c  |
      | postgres | without removed | a,c    |
      | postgres | with removed    | a,b,c  |

  Scenario Outline: a session counts only its live files (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And a second session of the first one's tenant is committed
    And these files are stored:
      | label | session | tenant | hash | state   | order |
      | a     | 1       | acme   | 1    | live    | 1     |
      | b     | 1       | acme   | 2    | deleted | 2     |
      | c     | 1       | acme   | 3    | live    | 3     |
      | d     | 2       | acme   | 4    | live    | 4     |
    Then the first session counts 2 files

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: a message that references a file is recorded on it (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And these files are stored:
      | label | session | tenant | hash | state | order |
      | a     | 1       | acme   | 1    | live  | 1     |
    Then the file "a" is given the message "m-1"

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: live references to a blob are counted within its tenant (<database>, tenant <tenant>, blob <blob>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And a second session of the first one's tenant is committed
    And these files are stored:
      | label | session | tenant | hash | state   | order |
      | a     | 1       | acme   | 1    | live    | 1     |
      | b     | 2       | acme   | 1    | live    | 2     |
      | c     | 1       | other  | 1    | live    | 3     |
      | d     | 1       | acme   | 2    | deleted | 4     |
    Then the blob "<blob>" of tenant "<tenant>" has <refs> live references

    Examples:
      | database | tenant | blob | refs |
      | libsql   | acme   | 1    | 2    |
      | libsql   | other  | 1    | 1    |
      | libsql   | acme   | 2    | 0    |
      | sqlite   | acme   | 1    | 2    |
      | sqlite   | other  | 1    | 1    |
      | sqlite   | acme   | 2    | 0    |
      | postgres | acme   | 1    | 2    |
      | postgres | other  | 1    | 1    |
      | postgres | acme   | 2    | 0    |

  Scenario Outline: deleting a session's files returns the blobs nothing else references (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And a second session of the first one's tenant is committed
    And these files are stored:
      | label | session | tenant | hash | state   | order |
      | a     | 1       | acme   | 1    | live    | 1     |
      | b     | 1       | acme   | 2    | live    | 2     |
      | c     | 2       | acme   | 1    | live    | 3     |
      | d     | 1       | acme   | 3    | deleted | 4     |
    When the files of the first session are deleted
    Then the blobs returned are:
      | tenant | hash |
      | acme   | 2    |
      | acme   | 3    |
    And the rows left are "c"

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: deleting a session takes its file rows with it (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And these files are stored:
      | label | session | tenant | hash | state | order |
      | a     | 1       | acme   | 1    | live  | 1     |
    When the first session is deleted
    Then the rows left are ""

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: the collector is offered the blobs no live row references (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And a second session of the first one's tenant is committed
    And these files are stored:
      | label | session | tenant | hash | state   | order |
      | a     | 1       | acme   | 1    | live    | 1     |
      | b     | 1       | acme   | 2    | deleted | 2     |
      | c     | 1       | acme   | 3    | deleted | 3     |
      | d     | 2       | acme   | 3    | live    | 4     |
      | e     | 2       | other  | 1    | deleted | 5     |
    Then the collector is offered at most 10 unreferenced blobs and these are the ones:
      | tenant | hash |
      | acme   | 2    |
      | other  | 1    |

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: the collector's batch is capped (<database>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And these files are stored:
      | label | session | tenant | hash | state   | order |
      | a     | 1       | acme   | 1    | deleted | 1     |
      | b     | 1       | acme   | 2    | deleted | 2     |
    Then the collector asked for 1 unreferenced blob is offered 1

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: purging a blob removes its rows only when no live row references it (<database>, blob <blob>)
    Given a "<database>" store through the "mikro" ORM
    And a pending turn is committed
    And a second session of the first one's tenant is committed
    And these files are stored:
      | label | session | tenant | hash | state   | order |
      | a     | 1       | acme   | 1    | live    | 1     |
      | b     | 2       | acme   | 1    | deleted | 2     |
      | c     | 1       | acme   | 2    | deleted | 3     |
      | d     | 2       | acme   | 2    | deleted | 4     |
      | e     | 1       | other  | 2    | live    | 5     |
    When the blob "<blob>" of tenant "acme" is purged
    Then the rows left are "<left>"

    Examples:
      | database | blob | left      |
      | libsql   | 1    | a,b,c,d,e |
      | libsql   | 2    | a,b,e     |
      | sqlite   | 1    | a,b,c,d,e |
      | sqlite   | 2    | a,b,e     |
      | postgres | 1    | a,b,c,d,e |
      | postgres | 2    | a,b,e     |
