import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { builtinPrompts, promptFileText } from "@agent-harness/plugin-prompts";

// Writes the built-in prompt of every operation to config/prompts/examples/<prompt id>.md, in the format the prompts plugin
// reads. The examples are generated, never hand-edited, so they cannot drift from the code: a scenario checks that they equal
// the built-ins. To change one operation's prompt, copy its example up one level (config/prompts/<prompt id>.md) and edit it.
//
// Usage:  bun examples/ExportPrompts.ts [folder]        (default: config/prompts/examples)
const folder = resolve(process.argv[2] ?? "config/prompts/examples");
mkdirSync(folder, { recursive: true });
for (const [id, prompt] of Object.entries(builtinPrompts())) {
  writeFileSync(resolve(folder, `${id}.md`), promptFileText(prompt));
  console.log(`wrote ${id}.md`);
}
