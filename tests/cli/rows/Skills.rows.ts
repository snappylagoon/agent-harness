import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Row } from "./Row";

const view = { name: "review", description: "Review a change", loading: "on_demand", plugin: "skills", origin: "user", editable: true, inputs: [{ name: "target", description: "what" }] };

export const ROWS: readonly Row[] = [
  { name: "skills ls", argv: ["skills", "ls"], script: { "skills.list": { items: [view], nextCursor: null } }, method: "skills.list", params: {}, human: ["NAME", "ORIGIN", "EDITABLE", "review", "user", "yes", "on_demand", "target"], json: { items: [{ name: "review" }] } },
  { name: "skills show", argv: ["skills", "show", "review"], script: { "skills.get": { skill: { ...view, body: "Do the review.", userInvocable: true, allowedTools: ["read_file"] } } }, method: "skills.get", params: { name: "review" }, human: ["user invocable: true", "read_file", "Do the review."], json: { skill: { name: "review" } } },
  { name: "skills export", argv: ["skills", "export", "review", "--format", "inline", "--out", join(tmpdir(), "agha-review.skill.yaml")], script: { "skills.export": { fileName: "review.skill.yaml", format: "inline", text: "name: review\n", data: null } }, method: "skills.export", params: { name: "review", format: "inline" }, human: ["wrote", "review.skill.yaml"], json: { fileName: "review.skill.yaml" } },
];
