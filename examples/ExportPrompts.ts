import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { builtinPrompts, promptFileText } from "@agent-harness/plugin-prompts";

const folder = resolve(process.argv[2] ?? "config/prompts/examples");
mkdirSync(folder, { recursive: true });
for (const [id, prompt] of Object.entries(builtinPrompts())) {
  writeFileSync(resolve(folder, `${id}.md`), promptFileText(prompt));
  console.log(`wrote ${id}.md`);
}
