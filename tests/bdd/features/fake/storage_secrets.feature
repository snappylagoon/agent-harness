Feature: The encrypted secret store's tables (secrets, secret_keys), whatever database sits behind the repository port
  The rows hold ciphertext and wrapped keys only. A list never returns a value, and every read is bounded by the tenant
  (packages/sessions/src/repositories/Secrets.ts)

  Scenario Outline: a secret is stored and reads back as it was, and its metadata has no value (<database>)
    Given a "<database>" store through the "mikro" ORM
    Then the secret "acme/user/ann/key" is stored and reads back as it was

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: one secret per tenant, scope, owner and name (<database>, <second>)
    Given a "<database>" store through the "mikro" ORM
    And the secret "acme/user/ann/key" is stored
    Then storing the secret "<second>" is "<outcome>"

    Examples:
      | database | second            | outcome  |
      | libsql   | acme/user/ann/key | refused  |
      | libsql   | acme/user/bob/key | accepted |
      | libsql   | acme/tenant/ann/key | accepted |
      | libsql   | other/user/ann/key | accepted |
      | sqlite   | acme/user/ann/key | refused  |
      | sqlite   | acme/user/bob/key | accepted |
      | postgres | acme/user/ann/key | refused  |
      | postgres | acme/user/bob/key | accepted |

  Scenario Outline: a list is by tenant, scope and owner, by name, and carries no value (<database>)
    Given a "<database>" store through the "mikro" ORM
    And these secrets are stored:
      | secret             |
      | acme/user/ann/b    |
      | acme/user/ann/a    |
      | acme/user/bob/c    |
      | acme/tenant/acme/d |
      | other/user/ann/e   |
    Then the secrets of "acme/user/ann" are "a,b" and carry no value
    And the secrets of "other/user/ann" are "e" and carry no value
    And the secrets of the tenant "acme" are "d,a,b,c" and carry no value

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: a replace and a delete touch only the tenant's own row (<database>)
    Given a "<database>" store through the "mikro" ORM
    And these secrets are stored:
      | secret          |
      | acme/user/ann/a |
    Then replacing the secret "acme/user/ann/a" as tenant "other" changes nothing
    And replacing the secret "acme/user/ann/a" as tenant "acme" changes its value and records the change
    And deleting the secret "acme/user/ann/a" removes it

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |

  Scenario Outline: data keys are kept by version, the newest live one is current, a retired one is not (<database>)
    Given a "<database>" store through the "mikro" ORM
    Then the data keys of "acme" are made, listed and retired as the port says

    Examples:
      | database |
      | libsql   |
      | sqlite   |
      | postgres |
