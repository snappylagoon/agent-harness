Feature: The plugin kernel
  Everything is a plugin mounted from config rows. A seam has one provider, a registry has many contributors, and what a
  plugin contributes goes away with it. The plugins here are tiny in-test ones: clock-a and clock-b provide the clock seam,
  reporter depends on it, tools-a registers the tools echo and shout (with an optional prefix), tools-dup registers echo too.

  Scenario: replacing the provider of a seam re-applies its dependents on the new provider
    Given a kernel with the plugins:
      | id       | plugin   |
      | clock    | clock-a  |
      | reporter | reporter |
    Then the log is:
      """
      clock-a provided
      reporter applied on clock-a
      """
    When the plugin "clock" is replaced by "clock-b"
    Then the log contains "reporter disposed"
    And the log contains "clock-b provided"
    And the log contains "reporter applied on clock-b"
    And the service "clock" is provided by "clock"
    And the plugin "reporter" is "active"

  Scenario: a second provider of a seam is refused and the first stays
    Given a kernel with the plugins:
      | id | plugin  |
      | a  | clock-a |
      | b  | clock-b |
    Then the plugin "a" is "active"
    And the plugin "b" is "failed" with an error mentioning "clock"
    And the service "clock" is provided by "a"

  Scenario: a plugin's registry entries vanish when it is unmounted
    Given a kernel with the plugins:
      | id    | plugin  |
      | tools | tools-a |
    Then the "tools" registry lists "echo, shout"
    When the plugin "tools" is unmounted
    Then the "tools" registry lists nothing

  Scenario: a failing plugin is isolated and the others carry on
    Given a kernel with the plugins:
      | id      | plugin       |
      | broken  | bad          |
      | missing | no-such-one  |
      | tools   | tools-a      |
    Then the plugin "broken" is "failed" with an error mentioning "boom"
    And the plugin "missing" is "failed" with an error mentioning "no-such-one"
    And the plugin "tools" is "active"
    And the "tools" registry lists "echo, shout"

  Scenario: a duplicate registry id is refused with an error that names the registry and the id
    Given a kernel with the plugins:
      | id    | plugin    |
      | one   | tools-a   |
      | other | tools-dup |
    Then the plugin "other" is "failed" with an error mentioning 'duplicate id "echo" in registry "tools"'
    And the "tools" registry lists "echo, shout"

  Scenario: config rows drive mounting: a row created, updated and removed
    Given a kernel booted from this plugins file:
      """
      plugins:
        - id: tools
          module: cordis:tools-a
          options: { prefix: "a-" }
      """
    Then the "tools" registry lists "a-echo, a-shout"
    When the plugins file becomes:
      """
      plugins:
        - id: tools
          module: cordis:tools-a
          options: { prefix: "b-" }
        - id: clock
          module: cordis:clock-a
      """
    Then the "tools" registry lists "b-echo, b-shout"
    And the service "clock" is provided by "clock"
    When the plugins file becomes:
      """
      plugins:
        - id: clock
          module: cordis:clock-a
        - id: tools
          module: cordis:tools-a
          enabled: false
      """
    Then the "tools" registry lists nothing
    And the plugin "tools" is "disabled"
    When the plugins file becomes:
      """
      plugins: []
      """
    Then the kernel has no plugins
    And the service "clock" is not provided

  Scenario: the snapshot reflects what is mounted, who provides what, and who contributed what
    Given a kernel with the plugins:
      | id       | plugin   |
      | clock    | clock-a  |
      | reporter | reporter |
      | tools    | tools-a  |
      | waiting  | needs-storage |
    Then the snapshot has the plugin "clock" as "active" providing "clock"
    And the plugin "waiting" is "pending"
    And the service "tools" is provided by "kernel"
    And the snapshot lists the "tools" entry "echo" owned by "tools"

  Scenario: registry changes are announced
    Given a kernel with the plugins:
      | id    | plugin  |
      | tools | tools-a |
    Then the change events are:
      """
      tools added echo
      tools added shout
      """
    When the plugin "tools" is unmounted
    Then the change events then gain:
      """
      tools removed echo
      tools removed shout
      """

  Scenario: a plugins file with a mistake is refused with the path of the mistake
    Then reading this plugins file fails mentioning "plugins.0.module":
      """
      plugins:
        - id: tools
          module: 7
      """
    And reading this plugins file fails mentioning 'duplicate plugin id "x"':
      """
      plugins:
        - { id: x, module: a }
        - { id: x, module: b }
      """
