Feature: A deployment of plugins, edited live
  One plugins file mounts a model catalogue, providers, three harnesses, tools, skills, storage and a clock. Plugins that are
  files (everything here) run from bundles, so editing their source on disk swaps the running code without restarting the
  kernel. An agent turn reaches all of it through the registries only. The provider is a scripted stand-in for Bedrock
  (offline); claude_code runs a stub executable; the real Bedrock row is mounted too and never called.

  Background:
    Given the file "model_labs.yaml" contains:
      """
      labs:
        - id: test
          name: Test
          models:
            - id: alpha
              name: Alpha
              context_length: 100000
              architecture: { input_modalities: [text], output_modalities: [text] }
              top_provider: { max_completion_tokens: 4000 }
              supported_parameters: [max_tokens, stop, tools, tool_choice, temperature, top_p]
      """
    # the Bedrock plugin serves the rows of protocol bedrock_converse (here bedrock-us); bedrock-eu is the scripted plugin's
    And the file "model_providers.yaml" contains:
      """
      providers:
        - id: bedrock-eu
          protocol: fake
          models:
            - { id: eu.test.alpha, lab_model: test/alpha, key: alpha }
        - id: bedrock-us
          protocol: bedrock_converse
          connection: { region: us-east-1 }
      """
    And the file "data/keep.txt" contains:
      """
      the storage folder
      """
    And the file "plugins/Provider.ts" contains:
      """
      import { definePlugin } from "$KERNEL";
      import { bindingEntry } from "$REPO/packages/plugin-providers/src/Entry";
      import { ScriptedBinding } from "$REPO/packages/plugin-providers/src/Fake";
      import { AiProviderSchema } from "@agent-harness/core/models/Catalogue";

      const VERSION = "v1";

      export default definePlugin({
        name: "provider-scripted",
        inject: ["providers"],
        apply(ctx) {
          const provider = AiProviderSchema.parse({ id: "bedrock-eu", protocol: "fake" });
          const binding = new ScriptedBinding([`reply ${VERSION}`]);
          ctx.providers.register("bedrock-eu", bindingEntry(provider, () => binding, "scripted stand-in for Bedrock"), ctx);
        },
      });
      """
    And the file "plugins/ClaudeCode.ts" contains:
      """
      import { cliHarness } from "$REPO/packages/plugin-harnesses/src/Cli";
      import { harnessPlugin } from "$REPO/packages/plugin-harnesses/src/Support";
      import { CLI_CAPABILITIES } from "@agent-harness/harnesses";
      import { ClaudeCodeBinding } from "@agent-harness/harnesses/bindings/index";

      const VERSION = "v1";
      const DELAY = 0;

      export default harnessPlugin({
        name: "claude_code",
        description: "the claude CLI (a stub here)",
        capabilities: CLI_CAPABILITIES,
        build: (options, plugin) =>
          cliHarness(new ClaudeCodeBinding(), options, { ...plugin, allowAmbientLogin: true, command: ["bun", "$STUB", `claude ${VERSION}`, String(DELAY)] }),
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
          ctx.tools.register(
            "greet",
            { description: "Greets by name.", handler: (input) => `hello ${String(input.name)} (${VERSION})` },
            ctx,
          );
        },
      });
      """
    And the file "skills/review/SKILL.md" contains:
      """
      ---
      name: review
      description: How to review a change
      ---
      Review the change, version one.
      """
    And the file "plugins.yaml" contains:
      """
      allow:
        builtin: [contribute_tools]
        greet: [contribute_tools]
        skills: [contribute_skills]
      plugins:
        - id: clock
          module: $REPO/packages/plugin-clock/src/Manual.ts
          options: { start: "2031-05-06T07:08:09Z" }
        - id: storage
          module: $REPO/packages/plugin-storage/src/Storage.ts
          options: { url: "libsql:$WORK/data/e2e.db" }
        - id: models
          module: $REPO/packages/plugin-models/src/Catalogue.ts
          options: { labs: "$WORK/model_labs.yaml", providers: "$WORK/model_providers.yaml" }
        - id: provider
          module: $WORK/plugins/Provider.ts
        - id: bedrock
          module: $REPO/packages/plugin-providers/src/Bedrock.ts
        - id: own
          module: $REPO/packages/plugin-harnesses/src/AgentHarness.ts
        - id: claude
          module: $WORK/plugins/ClaudeCode.ts
        - id: pi
          module: $REPO/packages/plugin-harnesses/src/Pi.ts
          options: { allowAmbientLogin: true, command: ["bun", "$STUB", "pi says"] }
        - id: router
          module: $REPO/packages/plugin-harnesses/src/Router.ts
        - id: builtin
          module: $REPO/packages/plugin-tools/src/Builtin.ts
          options: { root: "$WORK", tools: ["current_time", "http_get", "file_read", "file_write"] }
        - id: greet
          module: $WORK/plugins/Tools.ts
        - id: skills
          module: $REPO/packages/plugin-skills/src/Directory.ts
          options: { directory: "$WORK/skills" }
      """
    And a kernel booted from "plugins.yaml", watching its sources and the file

  Scenario: an agent turn reaches models, providers, harnesses, tools, skills, storage and the clock through the registries only
    Then the plugins "clock, storage, models, provider, bedrock, own, claude, pi, router, builtin, greet, skills" all run from a bundle
    And the "models" registry lists "bedrock-eu:eu.test.alpha, local:nemotron-3.5-asr, local:parakeet-tdt-v2, local:parakeet-tdt-v3, local:parakeet-unified-en, local:whisper-large-v3-turbo, local:whisper-tiny"
    And the "providers" registry lists "bedrock-eu, bedrock-us"
    And the "harnesses" registry lists "<own>, claude_code, pi"
    And the "tools" registry lists "current_time, greet, file_read, file_write, http_get"
    And the "skills" registry lists "review"
    And the "models" registry entry "bedrock-eu:eu.test.alpha" is owned by "models"
    And the "tools" registry entry "greet" is owned by "greet"
    And the storage seam is "mikro-libsql"
    And the router builds a harness named "pi" for "pi"
    And the router builds a harness named "claude_code" for "claude-code"
    When I ask the model "bedrock-eu:eu.test.alpha": "hello"
    Then the answer is "reply v1"
    When I run an agent turn on "<own>" with the model "bedrock-eu:eu.test.alpha": "hello"
    Then the answer is "reply v1"
    When I run an agent turn on "claude_code" with the model "bedrock-eu:eu.test.alpha": "hello"
    Then the answer is "claude v1"
    When I call the tool "greet" with the name "Ada"
    Then the answer is "hello Ada (v1)"
    When I call the tool "current_time" for the time
    Then the answer mentions "2031-05-06T07:08:09"
    And the skill "review" renders "Review the change, version one."
    And the plugin "bedrock" is "active"

  Scenario: editing the model catalogue on disk changes what the next turn can use
    Then the "models" registry lists "bedrock-eu:eu.test.alpha, local:nemotron-3.5-asr, local:parakeet-tdt-v2, local:parakeet-tdt-v3, local:parakeet-unified-en, local:whisper-large-v3-turbo, local:whisper-tiny"
    When the file "model_providers.yaml" is overwritten with:
      """
      providers:
        - id: bedrock-eu
          protocol: fake
          models:
            - { id: eu.test.alpha, lab_model: test/alpha, key: alpha }
            - { id: eu.test.beta, lab_model: test/alpha, key: beta, context_length: 50000, max_completion_tokens: 2000 }
        - id: bedrock-us
          protocol: bedrock_converse
          connection: { region: us-east-1 }
      """
    Then within 5 seconds the "models" registry lists "bedrock-eu:eu.test.alpha, bedrock-eu:eu.test.beta, local:nemotron-3.5-asr, local:parakeet-tdt-v2, local:parakeet-tdt-v3, local:parakeet-unified-en, local:whisper-large-v3-turbo, local:whisper-tiny"
    And within 5 seconds asking the model "bedrock-eu:eu.test.beta" gives "reply v1"
    When the file "model_providers.yaml" is overwritten with:
      """
      providers:
        - id: bedrock-eu
          protocol: fake
          models:
            - { id: eu.test.beta, lab_model: test/alpha, key: beta, context_length: 50000, max_completion_tokens: 2000 }
        - id: bedrock-us
          protocol: bedrock_converse
          connection: { region: us-east-1 }
      """
    Then within 5 seconds the "models" registry lists "bedrock-eu:eu.test.beta, local:nemotron-3.5-asr, local:parakeet-tdt-v2, local:parakeet-tdt-v3, local:parakeet-unified-en, local:whisper-large-v3-turbo, local:whisper-tiny"
    When I ask the model "bedrock-eu:eu.test.alpha": "hello"
    Then the answer mentions "serves no model"

  Scenario: a catalogue that does not parse is ignored and the last good one keeps serving
    When the file "model_providers.yaml" is overwritten with:
      """
      providers: [ { id: broken
      """
    And I wait 600 milliseconds
    Then the "models" registry lists "bedrock-eu:eu.test.alpha, local:nemotron-3.5-asr, local:parakeet-tdt-v2, local:parakeet-tdt-v3, local:parakeet-unified-en, local:whisper-large-v3-turbo, local:whisper-tiny"
    And the plugin "models" is "active"

  Scenario: editing a provider plugin's source on disk changes the next answer
    Given the bundle of "provider" is remembered as "first"
    When in the file "plugins/Provider.ts" "const VERSION = \"v1\"" is replaced by "const VERSION = \"v2\""
    Then within 8 seconds asking the model "bedrock-eu:eu.test.alpha" gives "reply v2"
    And the plugin "provider" has swapped 1 times
    And the bundle of "provider" differs from "first"
    And the "models" registry lists "bedrock-eu:eu.test.alpha, local:nemotron-3.5-asr, local:parakeet-tdt-v2, local:parakeet-tdt-v3, local:parakeet-unified-en, local:whisper-large-v3-turbo, local:whisper-tiny"

  Scenario: swapping claude_code's source reaches new code for new turns while an old turn finishes
    When in the file "plugins/ClaudeCode.ts" "const DELAY = 0" is replaced by "const DELAY = 1500"
    Then within 8 seconds the plugin "claude" has swapped 1 times
    When I start the slow turn "old" on "claude_code"
    And in the file "plugins/ClaudeCode.ts" "const DELAY = 1500" is replaced by "const DELAY = 0"
    And in the file "plugins/ClaudeCode.ts" "const VERSION = \"v1\"" is replaced by "const VERSION = \"v2\""
    Then within 8 seconds an agent turn on "claude_code" answers "claude v2"
    And the slow turn "old" finishes with "claude v1"
    And the harness of "claude_code" was released after its turn
    And the "harnesses" registry lists "<own>, claude_code, pi"

  Scenario: editing a tool plugin's source changes what the agent's next call does
    When I call the tool "greet" with the name "Ada"
    Then the answer is "hello Ada (v1)"
    When in the file "plugins/Tools.ts" "const VERSION = \"v1\"" is replaced by "const VERSION = \"v2\""
    Then within 8 seconds the tool "greet" greets "Ada" with "hello Ada (v2)"

  Scenario: editing a skill on disk shows in the registry
    Then the skill "review" renders "Review the change, version one."
    When the file "skills/review/SKILL.md" is overwritten with:
      """
      ---
      name: review
      description: How to review a change
      ---
      Review the change, version two.
      """
    Then within 5 seconds the skill "review" renders "Review the change, version two."
    When the file "skills/ship/SKILL.md" contains:
      """
      ---
      name: ship
      description: How to ship
      ---
      Ship it.
      """
    Then within 5 seconds the "skills" registry lists "review, ship"

  Scenario: a broken edit rolls back and the previous version keeps serving, then a good edit goes through
    When the file "plugins/Tools.ts" is overwritten with:
      """
      export default {{{ ;
      """
    And I reload "greet"
    Then the last reload of "greet" was "rolled-back" at the "build" stage
    And the plugin "greet" is "active"
    When I call the tool "greet" with the name "Ada"
    Then the answer is "hello Ada (v1)"
    When the file "plugins/Tools.ts" is overwritten with:
      """
      import { definePlugin, PluginCapability } from "$KERNEL";

      export default definePlugin({
        name: "tools-greet",
        capabilities: [PluginCapability.ContributeTools],
        inject: ["tools"],
        apply(ctx) {
          ctx.tools.register("greet", { handler: () => "never" }, ctx);
          throw new Error("this version cannot mount");
        },
      });
      """
    And I reload "greet"
    Then the last reload of "greet" was "rolled-back" at the "mount" stage
    And the "tools" registry lists "current_time, greet, file_read, file_write, http_get"
    When I call the tool "greet" with the name "Ada"
    Then the answer is "hello Ada (v1)"
    When the file "plugins/Tools.ts" is overwritten with:
      """
      import { definePlugin, PluginCapability } from "$KERNEL";

      export default definePlugin({
        name: "tools-greet",
        capabilities: [PluginCapability.ContributeTools],
        inject: ["tools"],
        apply(ctx) {
          ctx.tools.register("greet", { handler: (input) => `hello again ${String(input.name)}` }, ctx);
        },
      });
      """
    And I reload "greet"
    And I call the tool "greet" with the name "Ada"
    Then the answer is "hello again Ada"

  @slow
  Scenario: after more than a hundred swaps across plugins the sweep leaves one bundle per plugin and memory stays bounded
    Given the memory is noted
    When each of the plugins "greet=plugins/Tools.ts, provider=plugins/Provider.ts, claude=plugins/ClaudeCode.ts" is edited and reloaded 36 times
    Then the plugin "greet" has swapped 36 times
    And the plugin "provider" has swapped 36 times
    And the plugin "claude" has swapped 36 times
    And the kernel counted at least 108 swaps and swept at least 3 times by itself
    When I sweep
    Then the bundle folder holds one bundle per plugin mounted from a file
    And the memory has grown by less than 40 MB since it was noted
    And the snapshot advises no recycle
    When I call the tool "greet" with the name "Ada"
    Then the answer is "hello Ada (swap36)"
    And within 5 seconds asking the model "bedrock-eu:eu.test.alpha" gives "reply swap36"

  Scenario: removing rows from the plugins file removes their tools, models, providers and harnesses
    When the plugins file drops the rows "greet, claude, provider, skills, models"
    Then within 8 seconds the "tools" registry lists "current_time, file_read, file_write, http_get"
    And the "models" registry lists nothing
    And the "skills" registry lists nothing
    And the "providers" registry lists "bedrock-us"
    And the "harnesses" registry lists "<own>, pi"
    When I ask the model "bedrock-eu:eu.test.alpha": "hello"
    Then the answer mentions "no provider"
    When I run an agent turn on "claude_code" with the model "bedrock-eu:eu.test.alpha": "hello"
    Then the answer mentions "no harness"
    And the plugin "builtin" is "active"
