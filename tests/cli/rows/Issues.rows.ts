import type { Row } from "./Row";

const at = "2026-12-02T09:00:00.000Z";
const issue = { id: "iss_1", tenant: "default", projectId: "prj_1", sessionId: null, parentId: null, number: 1, title: "Fix the login", body: "", state: "open", closeReason: null, assigneeKind: "agent", assigneeRef: "explorer", createdByKind: "person", createdByRef: "u1", externalRef: null, position: 0, labels: ["bug"], links: [{ role: "origin", sessionId: "ses_1", turnId: "trn_1", jobId: null, agentRef: null, createdAt: at }, { role: "worker", sessionId: "ses_2", turnId: "trn_2", jobId: "job_1", agentRef: "builder", createdAt: at }], createdAt: at, updatedAt: at, closedAt: null };
const event = { id: "ise_1", issueId: "iss_1", seq: 2, kind: "commented", actorKind: "person", actorRef: "u1", data: { text: "Reproduced" }, createdAt: at };
const SHOWN = ["iss_1", "#1", "Fix the login", "agent:explorer", "bug"];
const LINKS = ["origin session=ses_1 turn=trn_1 job=- agent=-", "worker session=ses_2 turn=trn_2 job=job_1 agent=builder"];

export const ROWS: readonly Row[] = [
  { name: "issues create", argv: ["issues", "create", "Fix the login", "--project", "shop", "--label", "bug", "--assignee", "agent:explorer"], script: { "issues.create": issue }, method: "issues.create", params: { title: "Fix the login", project_id: "shop", labels: ["bug"], assignee: { kind: "agent", ref: "explorer" } }, human: SHOWN, json: { id: "iss_1", number: 1 } },
  { name: "issues get", argv: ["issues", "get", "iss_1"], script: { "issues.get": issue }, method: "issues.get", params: { issue_id: "iss_1" }, human: [...SHOWN, ...LINKS], json: { id: "iss_1", state: "open", links: [{ role: "origin" }, { role: "worker" }] } },
  { name: "issues list", argv: ["issues", "list", "--session", "ses_1", "--state", "open", "--label", "bug"], script: { "issues.list": { items: [issue], nextCursor: null } }, method: "issues.list", params: { session_id: "ses_1", state: "open", label: "bug" }, human: SHOWN, json: { items: [{ id: "iss_1" }] } },
  // update reads the issue first (the expected updated_at); tests/cli/Issues.test.ts checks the write that follows.
  { name: "issues update", argv: ["issues", "update", "iss_1", "--title", "Fix login"], script: { "issues.get": issue, "issues.update": { ...issue, title: "Fix login" } }, method: "issues.get", params: { issue_id: "iss_1" }, human: ["Fix login"], json: { title: "Fix login" } },
  { name: "issues comment", argv: ["issues", "comment", "iss_1", "Reproduced"], script: { "issues.comment": event }, method: "issues.comment", params: { issue_id: "iss_1", text: "Reproduced" }, human: ["commented", "person:u1", "Reproduced"], json: { id: "ise_1", seq: 2 } },
  { name: "issues events", argv: ["issues", "events", "iss_1"], script: { "issues.events": { items: [event], nextCursor: null } }, method: "issues.events", params: { issue_id: "iss_1" }, human: ["commented", "person:u1"], json: { items: [{ id: "ise_1" }] } },
];
