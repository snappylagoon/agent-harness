Feature: The kernel follows changes: registry hook, live seams, plugins file, recycle advice
  Small deployments (a few rows) showing the kernel-level pieces on their own: a plugin that follows a registry with
  onRegistryChange, a consumer that follows the clock seam through swaps, a plugins file that is edited while the kernel
  watches it, and the recycle advice in the snapshot.

  Background:
    Given the file "plugins/Follower.ts" contains:
      """
      import { definePlugin, onRegistryChange } from "$KERNEL";

      // follows the providers registry: it is told of every entry that comes and goes, for as long as it is mounted
      export default definePlugin({
        name: "follower",
        inject: ["providers"],
        apply(ctx) {
          const log = (globalThis as unknown as { __endToEndLog: string[] }).__endToEndLog;
          log.push(`applied with ${ctx.providers.ids().join("+") || "no providers"}`);
          onRegistryChange(ctx, "providers", (change) => log.push(`${change.kind} ${change.id}`));
        },
      });
      """
    And the file "plugins/Tools.ts" contains:
      """
      import { definePlugin, PluginCapability } from "$KERNEL";

      const VERSION = "v1";

      export default definePlugin({
        name: "tools-greet",
        capabilities: [PluginCapability.ContributeTools],
        inject: ["tools"],
        apply(ctx) {
          ctx.tools.register("greet", { handler: (input) => `hello ${String(input.name)} (${VERSION})` }, ctx);
        },
      });
      """

  Scenario: a row naming a workspace package specifier is bundled from its source file, like a file row
    Given the file "plugins.yaml" contains:
      """
      plugins:
        - id: clock
          module: "@agent-harness/plugin-clock/Manual"
          options: { start: "2031-05-06T07:08:09Z" }
      """
    And a kernel booted from "plugins.yaml", watching its sources and the file
    Then the plugin "clock" is "active"
    And the plugins "clock" all run from a bundle
    When I reload "clock"
    Then the plugin "clock" has swapped 0 times
    And the plugin "clock" is "active"

  Scenario: editing the source of a package behind a specifier row swaps the running code
    Given the file "pkg/greet/package.json" contains:
      """
      { "name": "@scratch/greet", "type": "module", "exports": { "./*": "./src/*.ts" } }
      """
    And the file "pkg/greet/src/Tools.ts" contains:
      """
      import { definePlugin, PluginCapability } from "$KERNEL";

      const VERSION = "v1";

      export default definePlugin({
        name: "tools-greet",
        capabilities: [PluginCapability.ContributeTools],
        inject: ["tools"],
        apply(ctx) {
          ctx.tools.register("greet", { handler: (input) => `hello ${String(input.name)} (${VERSION})` }, ctx);
        },
      });
      """
    And a workspace package "@scratch/greet" whose source is the folder "pkg/greet"
    And package specifiers are resolved from the scenario's folder
    And the file "plugins.yaml" contains:
      """
      plugins:
        - id: greet
          module: "@scratch/greet/Tools"
      """
    And a kernel booted from "plugins.yaml", watching its sources and the file
    Then the plugins "greet" all run from a bundle
    When I call the tool "greet" with the name "Ada"
    Then the answer is "hello Ada (v1)"
    When in the file "pkg/greet/src/Tools.ts" "const VERSION = \"v1\"" is replaced by "const VERSION = \"v2\""
    Then within 8 seconds the tool "greet" greets "Ada" with "hello Ada (v2)"

  Scenario: a plugin follows a registry it uses through onRegistryChange, and stops with the plugin
    Given the file "plugins.yaml" contains:
      """
      plugins:
        - id: follower
          module: $WORK/plugins/Follower.ts
        - id: first
          module: $REPO/packages/plugin-providers/src/Fake.ts
          options: { id: first }
      """
    And a kernel booted from "plugins.yaml", watching its sources and the file
    Then the plugin "follower" is "active"
    And the follower saw "added first"
    When the plugins file gains the row "second" from "$REPO/packages/plugin-providers/src/Fake.ts" with the options '{"id": "second"}'
    Then within 8 seconds the "providers" registry lists "first, second"
    And the follower saw "added second"
    When the plugins file drops the rows "second"
    Then within 8 seconds the "providers" registry lists "first"
    And the follower saw "removed second"
    When the plugins file drops the rows "follower"
    And the log is cleared
    And the plugins file drops the rows "first"
    Then within 8 seconds the "providers" registry lists nothing
    And the log lists ""

  Scenario: a consumer that reads the clock through the seam follows a swap of the clock plugin, with no re-apply
    Given the file "plugins.yaml" contains:
      """
      allow:
        builtin: [contribute_tools]
      plugins:
        - id: clock
          module: $REPO/packages/plugin-clock/src/Manual.ts
          options: { start: "2031-05-06T07:08:09Z" }
        - id: builtin
          module: $REPO/packages/plugin-tools/src/Builtin.ts
          options: { root: "$WORK", tools: ["current_time", "http_get", "file_read", "file_write"] }
      """
    And a kernel booted from "plugins.yaml", watching its sources and the file
    When I call the tool "current_time" for the time
    Then the answer mentions "2031-05-06T07:08:09"
    Given the bundle of "builtin" is remembered as "before"
    When the plugins file sets the options of "clock" to '{"start": "2044-01-02T03:04:05Z"}'
    Then within 8 seconds the plugins file is applied
    When I call the tool "current_time" for the time
    Then the answer mentions "2044-01-02T03:04:05"
    And the plugin "builtin" has swapped 0 times
    And the bundle of "builtin" is still "before"

  Scenario: without a clock plugin the same tool reads the system time, and a clock that appears is followed
    Given the file "plugins.yaml" contains:
      """
      allow:
        builtin: [contribute_tools]
      plugins:
        - id: builtin
          module: $REPO/packages/plugin-tools/src/Builtin.ts
          options: { root: "$WORK", tools: ["current_time", "http_get", "file_read", "file_write"] }
      """
    And a kernel booted from "plugins.yaml", watching its sources and the file
    When I call the tool "current_time" for the time
    Then the answer mentions "UTC"
    When the plugins file gains the row "clock" from "$REPO/packages/plugin-clock/src/Manual.ts" with the options '{"start": "2050-06-07T08:09:10Z"}'
    Then within 8 seconds the plugins file is applied
    When I call the tool "current_time" for the time
    Then the answer mentions "2050-06-07T08:09:10"

  Scenario: an invalid plugins file is refused as a whole, and the next good one is applied
    Given the file "plugins.yaml" contains:
      """
      allow:
        greet: [contribute_tools]
      plugins:
        - id: greet
          module: $WORK/plugins/Tools.ts
      """
    And a kernel booted from "plugins.yaml", watching its sources and the file
    Then the "tools" registry lists "greet"
    When the plugins file is overwritten with:
      """
      allow:
        greet: [contribute_tools]
      plugins:
        - id: greet
          module: $WORK/plugins/Tools.ts
        - id: greet
          module: $WORK/plugins/Tools.ts
      """
    Then within 8 seconds the plugins file is applied
    And the plugins file was refused with an error mentioning "duplicate plugin id"
    And the "tools" registry lists "greet"
    When the plugins file is overwritten with:
      """
      allow:
        greet: [contribute_tools]
      plugins:
        - id: greet
          module: $WORK/plugins/Tools.ts
          options: {}
      """
    Then within 8 seconds the plugins file is applied
    And the plugins file is accepted
    And the "tools" registry lists "greet"

  Scenario: the snapshot shows swaps and bundle per plugin and advises a recycle after the configured swaps
    Given the recycle is advised after 3 swaps
    And the file "plugins.yaml" contains:
      """
      allow:
        greet: [contribute_tools]
      plugins:
        - id: greet
          module: $WORK/plugins/Tools.ts
      """
    And a kernel booted from "plugins.yaml", watching its sources and the file
    Then the plugin "greet" has swapped 0 times
    And the snapshot advises no recycle
    When each of the plugins "greet=plugins/Tools.ts" is edited and reloaded 3 times
    Then the plugin "greet" has swapped 3 times
    And the snapshot advises a recycle mentioning "3 swaps"
