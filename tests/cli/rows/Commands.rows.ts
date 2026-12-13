import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Row } from "./Row";

const FIXTURE = join(import.meta.dir, "..", "fixtures", "review.md");
const TEXT = readFileSync(FIXTURE, "utf8");
const arg = { name: "target", description: "", required: false, type: "string" };
const view = { id: "review", name: "review", namespace: null, description: "Review a change", kind: "prompt", arguments: [arg], argumentHint: "<target>", plugin: null, origin: "user", canEdit: true, enabled: true, disabledReason: null, allowed: true, requires: "run", access: "read", confirm: false, override: false, standing: "active", clientAction: null, model: null, allowedTools: null };
const detail = { ...view, template: "Review $ARGUMENTS", fileText: TEXT };

export const ROWS: readonly Row[] = [
  { name: "commands ls", argv: ["commands", "ls", "ses_1"], script: { "commands.list": { items: [view], nextCursor: null } }, method: "commands.list", params: { session_id: "ses_1" }, human: ["COMMAND", "/review <target>", "on", "Review a change"], json: { items: [{ id: "review" }] } },
  { name: "commands run", argv: ["commands", "run", "ses_1", "/review", "main"], script: { "commands.run": { kind: "action", command: "review", ok: true, message: "done", effects: [] } }, method: "commands.run", params: { session_id: "ses_1", command: "/review", arguments: "main", confirmed: false }, human: ["done"], json: { kind: "action" } },
  { name: "commands show", argv: ["commands", "show", "review"], script: { "commands.get": { command: detail } }, method: "commands.get", params: { command_id: "review" }, human: ["/review <target>", "editable:", "Review $ARGUMENTS"], json: { command: { id: "review" } } },
  { name: "commands save", argv: ["commands", "save", "--in", FIXTURE, "--id", "review"], script: { "commands.save": { command: detail } }, method: "commands.save", params: { text: TEXT, command_id: "review" }, human: ["saved /review (review)"], json: { command: { id: "review" } } },
  { name: "commands rm", argv: ["commands", "rm", "review", "--yes"], script: { "commands.delete": {} }, method: "commands.delete", params: { command_id: "review" }, human: ["removed review"], json: {} },
  { name: "commands import", argv: ["commands", "import", "--in", FIXTURE], script: { "commands.import": { valid: true, errors: [], preview: { name: "review", description: "Review a change", arguments: [], argumentHint: "", template: "Review $ARGUMENTS", fileText: TEXT }, exists: true, saved: null } }, method: "commands.import", params: { text: TEXT }, human: ["/review", "no (pass --save)"], json: { valid: true } },
  { name: "commands export", argv: ["commands", "export", "review", "--out", join(tmpdir(), "agha-review.md")], script: { "commands.export": { text: TEXT, fileName: "review.md" } }, method: "commands.export", params: { command_id: "review" }, human: ["wrote", "review.md"], json: { fileName: "review.md" } },
];
