Feature: The API tokens of the auth seam (api_tokens), whatever database sits behind the repository port
  One row per token: the public id and the keyed hash of the secret, never the token. Only getForAuth returns the hash
  (packages/sessions/src/repositories/ApiTokens.ts)

  Scenario Outline: a token is stored and reads back for authentication as it was (<database>)
    Given a "<database>" store through the "mikro" ORM
    Then the api token "a" is stored and reads back as it was

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: a list shows the tenant's tokens without their hash, narrowed by caller (<database>, tenant <tenant>, caller <caller>)
    Given a "<database>" store through the "mikro" ORM
    And these api tokens are stored:
      | id | tenant | caller |
      | a  | acme   | ann    |
      | b  | acme   | bob    |
      | c  | other  | ann    |
      | d  | acme   | ann    |
    Then the list of tenant "<tenant>" for caller "<caller>" is "<listed>" with no hash

    Examples:
      | database | tenant | caller | listed |
      | libsql   | acme   |        | a,b,d  |
      | libsql   | acme   | ann    | a,d    |
      | libsql   | other  |        | c      |
      | sqlite   | acme   |        | a,b,d  |
      | sqlite   | acme   | ann    | a,d    |
      | sqlite   | other  |        | c      |
      | postgres | acme   |        | a,b,d  |
      | postgres | acme   | ann    | a,d    |
      | postgres | other  |        | c      |

  Scenario Outline: touching a token sets its last use (<database>)
    Given a "<database>" store through the "mikro" ORM
    And these api tokens are stored:
      | id | tenant | caller |
      | a  | acme   | ann    |
    Then touching the api token "a" at minute 5 sets its last use to minute 5

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: a token is revoked once and the first revocation stands (<database>)
    Given a "<database>" store through the "mikro" ORM
    And these api tokens are stored:
      | id | tenant | caller |
      | a  | acme   | ann    |
    Then revoking the api token "a" at minutes "1,2" answers "true,false" and it stays revoked at minute 1

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |
