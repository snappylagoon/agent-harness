import { DOCUMENT_KINDS } from "@agent-harness/protocol";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Row } from "./Row";

const requires = { skills: [{ name: "review", hash: null }], mcp: [], tools: [] };
const missing = { skills: ["review"], mcp: [], tools: [] };
const view = { id: "researcher", name: "researcher", description: "Finds things", origin: "user", canEdit: true, revision: "abc123def456", model: null, requires, missing };
const detail = { ...view, definition: { agent: "researcher" }, yaml: "agent: researcher\ndescription: Finds things\n" };
const FIXTURE = join(import.meta.dir, "..", "fixtures", "researcher.agent.yaml");
const YAML = readFileSync(FIXTURE, "utf8");

export const ROWS: readonly Row[] = [
  { name: "agents ls", argv: ["agents", "ls"], script: { "agents.list": { items: [view], nextCursor: null } }, method: "agents.list", params: {}, human: ["ID", "researcher", "user", "Finds things"], json: { items: [{ id: "researcher" }] } },
  { name: "agents show", argv: ["agents", "show", "researcher"], script: { "agents.get": { agent: detail } }, method: "agents.get", params: { agent_id: "researcher" }, human: ["revision:", "abc123def456", "missing skills: review", "agent: researcher"], json: { agent: { id: "researcher" } } },
  { name: "agents save", argv: ["agents", "save", "--in", FIXTURE, "--scope", "project", "--id", "researcher"], script: { "agents.save": { agent: detail } }, method: "agents.save", params: { yaml: YAML, agent_id: "researcher", scope: "project" }, human: ["saved researcher (user, revision abc123def456)"], json: { agent: { id: "researcher" } } },
  { name: "agents rm", argv: ["agents", "rm", "researcher", "--yes"], script: { "agents.delete": {} }, method: "agents.delete", params: { agent_id: "researcher" }, human: ["removed researcher"], json: {} },
  { name: "agents save with note", argv: ["agents", "save", "--in", FIXTURE, "--id", "researcher", "--note", "tighter", "--expected-revision", "abc123def456"], script: { "agents.save": { agent: detail, version: 4 } }, method: "agents.save", params: { yaml: YAML, agent_id: "researcher", note: "tighter", expected_revision: "abc123def456" }, human: ["saved researcher", "version 4"], json: { version: 4 } },
  { name: "agents versions", argv: ["agents", "versions", "user:researcher"], script: { "versions.list": { items: [], nextCursor: null } }, method: "versions.list", params: { kind: DOCUMENT_KINDS[0], key: "user:researcher" }, human: ["no versions"], json: { items: [] } },
  { name: "agents import", argv: ["agents", "import", "--in", FIXTURE, "--save"], script: { "agents.import": { valid: true, errors: [], preview: { name: "researcher", description: "Finds things", revision: "abc123def456", model: null, requires, missing, definition: {}, yaml: YAML }, exists: false, saved: detail } }, method: "agents.import", params: { yaml: YAML, save: true }, human: ["name:", "researcher", "saved:", "missing skills: review"], json: { valid: true } },
  { name: "agents export", argv: ["agents", "export", "researcher", "--include-skills", "--out", join(tmpdir(), "agha-researcher.agent.yaml")], script: { "agents.export": { yaml: YAML, fileName: "researcher.agent.yaml", inlined: ["review"], omitted: [] } }, method: "agents.export", params: { agent_id: "researcher", include_skills: true }, human: ["wrote", "researcher.agent.yaml", "inlined: review"], json: { fileName: "researcher.agent.yaml" } },
];
