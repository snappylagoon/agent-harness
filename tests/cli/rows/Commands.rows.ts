import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Row } from "./Row";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "review.md");
const TEXT = readFileSync(FIXTURE, "utf8");
const arg = { name: "target", description: "", required: false, type: "string" };
const commandView = { id: "rename", name: "rename", namespace: null, description: "Rename a session", kind: "action", arguments: [arg], argumentHint: "[target]", plugin: "commands-sessions", origin: "builtin", enabled: true, disabledReason: null, allowed: true, requires: "admin", access: "write", confirm: false, standing: "active", clientAction: null };
const promptView = { id: "review", name: "review", namespace: null, description: "Review a change", arguments: [arg], argumentHint: "<target>", plugin: null, origin: "user", canEdit: true, enabled: true, disabledReason: null, override: false, standing: "active" };
const promptDetail = { ...promptView, template: "Review $ARGUMENTS", fileText: TEXT };

export const ROWS: readonly Row[] = [
  { name: "commands ls", argv: ["commands", "ls", "ses_1"], script: { "commands.list": { items: [commandView], nextCursor: null } }, method: "commands.list", params: { session_id: "ses_1" }, human: ["COMMAND", "/rename [target]", "on", "Rename a session"], json: { items: [{ id: "rename" }] } },
  { name: "commands run", argv: ["commands", "run", "ses_1", "/rename", "main"], script: { "commands.run": { kind: "action", command: "rename", ok: true, message: "done", effects: [] } }, method: "commands.run", params: { session_id: "ses_1", command: "/rename", arguments: "main", confirmed: false }, human: ["done"], json: { kind: "action" } },
  { name: "user-prompts ls", argv: ["user-prompts", "ls", "ses_1"], script: { "user_prompts.list": { items: [promptView], nextCursor: null } }, method: "user_prompts.list", params: { session_id: "ses_1" }, human: ["PROMPT", "!review <target>", "on", "Review a change"], json: { items: [{ id: "review" }] } },
  { name: "user-prompts show", argv: ["user-prompts", "show", "review"], script: { "user_prompts.get": { prompt: promptDetail } }, method: "user_prompts.get", params: { prompt_id: "review" }, human: ["!review <target>", "editable:", "Review $ARGUMENTS"], json: { prompt: { id: "review" } } },
  { name: "user-prompts save", argv: ["user-prompts", "save", "--in", FIXTURE, "--id", "review"], script: { "user_prompts.save": { prompt: promptDetail } }, method: "user_prompts.save", params: { text: TEXT, prompt_id: "review" }, human: ["saved !review (review)"], json: { prompt: { id: "review" } } },
  { name: "user-prompts rm", argv: ["user-prompts", "rm", "review", "--yes"], script: { "user_prompts.delete": {} }, method: "user_prompts.delete", params: { prompt_id: "review" }, human: ["removed review"], json: {} },
  { name: "user-prompts import", argv: ["user-prompts", "import", "--in", FIXTURE], script: { "user_prompts.import": { valid: true, errors: [], preview: { name: "review", description: "Review a change", arguments: [], argumentHint: "", template: "Review $ARGUMENTS", fileText: TEXT }, exists: true, saved: null } }, method: "user_prompts.import", params: { text: TEXT }, human: ["!review", "no (pass --save)"], json: { valid: true } },
  { name: "user-prompts export", argv: ["user-prompts", "export", "review", "--out", join(tmpdir(), "agha-review.md")], script: { "user_prompts.export": { text: TEXT, fileName: "review.md" } }, method: "user_prompts.export", params: { prompt_id: "review" }, human: ["wrote", "review.md"], json: { fileName: "review.md" } },
];
