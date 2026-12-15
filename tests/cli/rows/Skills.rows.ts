import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Row } from "./Row";

const view = { name: "review", description: "Review a change", loading: "on_demand", plugin: "skills", origin: "user", editable: true, inputs: [{ name: "target", description: "what" }], referenceCount: 2, brokenCount: 1 };
const references = { tools: [{ name: "read_file", source: "declared", status: "found", server: null, plugin: null, candidates: [] }, { name: "write_file", source: "detected", status: "missing", server: null, plugin: null, candidates: [] }], mcpServers: [] };

export const ROWS: readonly Row[] = [
  { name: "skills ls", argv: ["skills", "ls"], script: { "skills.list": { items: [view], nextCursor: null } }, method: "skills.list", params: {}, human: ["NAME", "ORIGIN", "EDITABLE", "REFS", "BROKEN", "review", "user", "yes", "on_demand", "target"], json: { items: [{ name: "review" }] } },
  { name: "skills show", argv: ["skills", "show", "review"], script: { "skills.get": { skill: { ...view, references, body: "Do the review.", userInvocable: true, allowedTools: ["read_file"] } } }, method: "skills.get", params: { name: "review" }, human: ["user invocable: true", "read_file", "tool write_file", "missing", "Do the review."], json: { skill: { name: "review" } } },
  { name: "skills export", argv: ["skills", "export", "review", "--format", "inline", "--out", join(tmpdir(), "agha-review.skill.yaml")], script: { "skills.export": { fileName: "review.skill.yaml", format: "inline", text: "name: review\n", data: null } }, method: "skills.export", params: { name: "review", format: "inline" }, human: ["wrote", "review.skill.yaml"], json: { fileName: "review.skill.yaml" } },
];
