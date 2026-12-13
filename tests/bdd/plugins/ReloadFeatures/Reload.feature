Feature: Plugins reload live from their source on Bun

  A plugin is bundled with the kernel and Cordis kept external, evaluated off to the side and swapped in. A broken edit
  never replaces the running plugin. Old bundles are swept; Bun's own module cache is kept out of the way.

  Background:
    Given a reloader watching the plugin "greeter" that greets with "hello"

  Scenario: Editing a plugin's source changes its behaviour live
    Then the greeter says "hello Ada!"
    When the greeter's source is edited to greet with "bonjour"
    Then within 5 seconds the greeter says "bonjour Ada!"
    And the plugin was swapped 1 time

  Scenario: The kernel keeps its class identity across a reload
    When the greeter's source is edited to greet with "ciao"
    Then within 5 seconds the greeter says "ciao Ada!"
    And the greeter's shared kernel object is the host's own, before and after

  Scenario: A plugin that depends on the greeter is applied again on the new version
    Given a consumer of the "greeter" service
    Then the consumer has seen "hello Ada!" and is live
    When the greeter's source is edited to greet with "hola"
    Then within 5 seconds the consumer has seen "hola Ada!"
    And the consumer was applied 2 times and disposed 1 time

  Scenario Outline: A broken edit is reported and the old plugin stays mounted
    Given a consumer of the "greeter" service
    When the greeter's source is edited to be broken: <fault>
    And the reloader is told the greeter changed
    Then the reload is reported "rolled-back" at the "<stage>" stage with an error
    And the greeter says "hello Ada!"
    And the consumer is live
    And the plugin was swapped 0 times

    Examples:
      | fault           | stage |
      | syntax error    | build |
      | throws on load  | load  |
      | throws in apply | mount |

  Scenario: A fix after a broken edit is applied
    When the greeter's source is edited to be broken: syntax error
    And the reloader is told the greeter changed
    And the greeter's source is edited to greet with "salut"
    And the reloader is told the greeter changed
    Then the reload is reported "applied"
    And the greeter says "salut Ada!"

  Scenario: Changing a local dependency reloads the plugins that use it, and only those
    Given a second, independent plugin "clock"
    When the greeter's dependency "lib/punct.ts" is edited to end with "?"
    Then within 5 seconds the greeter says "hello Ada?"
    And the plugin "greeter" was swapped 1 time
    And the plugin "clock" was swapped 0 times

  Scenario: An identical rebuild touches nothing
    When the reloader is told the greeter changed
    Then the reload is reported "unchanged"
    And the plugin was swapped 0 times

  Scenario: Sweep removes the stale bundles
    When the greeter is edited and reloaded 5 times
    Then the cache folder holds 6 bundles
    When the reloader sweeps
    Then the cache folder holds 1 bundle
    And the greeter says "v5 Ada!"

  Scenario: Many swaps keep memory under a bound
    Given a heavy plugin "heavy"
    When the heavy plugin is reloaded 60 times with a sweep after each 20
    Then the memory growth over the last 40 swaps is under 15 MB
    And the heavy plugin runs the latest version

  Scenario: The reloader advises a recycle after too many swaps
    Given the reloader advises a recycle after 3 swaps
    When the greeter is edited and reloaded 3 times
    Then a recycle was advised

  Scenario: Removing a plugin disposes its listeners, timers and registry entries
    Given a second, independent plugin "clock"
    Then the clock is ticking and answers pings
    When the plugin "clock" is removed
    Then the clock no longer ticks or answers pings
    And the registry holds no entry for "clock"
