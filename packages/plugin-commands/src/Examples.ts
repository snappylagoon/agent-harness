/// <reference path="./Markdown.d.ts" />
import { CommandOrigin, definePlugin, PluginCapability } from "@agent-harness/kernel";

import { parseCommandFile } from "./Markdown";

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
