import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Row } from "./Row";

const promptFile = join(mkdtempSync(join(tmpdir(), "agha-prompt-")), "op_summarize.md");
writeFileSync(promptFile, "---\ndescription: Summarise\n---\nHi $x");

const part = { description: "Summarise", template: "Hi $x", parameters: [{ name: "x", required: true, description: "" }] };
const detail = { id: "op_summarize", builtin: part, current: part, overridden: true, fileText: "---\ndescription: Summarise\n---\nHi $x", refused: null };

export const ROWS: readonly Row[] = [
  { name: "prompts ls", argv: ["prompts", "ls"], script: { "prompts.list": { items: [{ id: "op_summarize", description: "Summarise", parameters: [], overridden: true, refused: null }], nextCursor: null } }, method: "prompts.list", params: {}, human: ["PROMPT", "op_summarize", "overridden"], json: { items: [{ id: "op_summarize" }] } },
  { name: "prompts show", argv: ["prompts", "show", "op_summarize"], script: { "prompts.get": detail }, method: "prompts.get", params: { id: "op_summarize" }, human: ["id:", "op_summarize", "Hi $x"], json: { id: "op_summarize" } },
  { name: "prompts set", argv: ["prompts", "set", "op_summarize", "--in", promptFile], script: { "prompts.set": detail }, method: "prompts.set", params: { id: "op_summarize", text: "---\ndescription: Summarise\n---\nHi $x" }, human: ["set op_summarize"], json: { id: "op_summarize" } },
  { name: "prompts set with note", argv: ["prompts", "set", "op_summarize", "--in", promptFile, "--note", "why", "--expected-revision", "h1"], script: { "prompts.set": detail }, method: "prompts.set", params: { id: "op_summarize", text: "---\ndescription: Summarise\n---\nHi $x", note: "why", expected_revision: "h1" }, human: ["set op_summarize"], json: { id: "op_summarize" } },
  { name: "prompts reset", argv: ["prompts", "reset", "op_summarize", "--yes"], script: { "prompts.reset": { ...detail, overridden: false } }, method: "prompts.reset", params: { id: "op_summarize" }, human: ["reset op_summarize"], json: { overridden: false } },
];
