/// <reference path="./Markdown.d.ts" />
import { CommandOrigin, definePlugin, PluginCapability } from "@agent-harness/kernel";

import { parseCommandFile } from "./Markdown";

// The five example commands of `config/commands/`, as text, so a compiled program carries them (docs/COMMANDS.md, "Examples").
import commitMessage from "../../../config/commands/commit-message.md" with { type: "text" };
import explainFile from "../../../config/commands/explain-file.md" with { type: "text" };
import review from "../../../config/commands/review.md" with { type: "text" };
import summarize from "../../../config/commands/summarize.md" with { type: "text" };
import testPlan from "../../../config/commands/test-plan.md" with { type: "text" };

const EXAMPLES: Readonly<Record<string, string>> = {
  "commit-message": commitMessage,
  "explain-file": explainFile,
  review,
  summarize,
  "test-plan": testPlan,
};

/**
 * Plugin `commands-examples`: registers the example prompt commands `/review`, `/explain-file`, `/summarize`, `/commit-message` and
 * `/test-plan`, the same files as `config/commands/` (they are the format's examples: copy one, change it, put it in your own folder).
 * Leave the row out to have none of them. A file of the same name in a commands directory is listed beside them and answers only with
 * `override: true`.
 */
export default definePlugin<Record<string, never>>({
  name: "commands-examples",
  inject: ["commands"],
  capabilities: [PluginCapability.ContributeCommands],
  apply(ctx) {
    for (const [base, text] of Object.entries(EXAMPLES)) {
      const { name, entry } = parseCommandFile(text, `config/commands/${base}.md`, [], base, CommandOrigin.Plugin);
      ctx.commands.register(name, { ...entry, name }, ctx);
    }
  },
});
