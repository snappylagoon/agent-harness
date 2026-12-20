import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { issueView } from "@agent-harness/api/Issues";
import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";


const I = `${HARNESS_PREFIX}/issues`;
const temp = mkdtempSync(join(tmpdir(), "api-iss-"));
let running: Running;

beforeAll(async () => {
  running = await startServer({ projects: join(temp, "projects") });
});
afterAll(async () => {
  await cleanup();
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe("an issue over REST", () => {
  test("create, list with a filter and a page, update, comment, events, and the refusals", async () => {
    const project = (await call(running, "POST", `${HARNESS_PREFIX}/projects`, { body: { name: "Board" } })).json.data;
    const made = await call(running, "POST", I, { body: { project_id: project.id, title: "First", labels: ["Bug"] } });
    expect(made.status).toBe(200);
    expect(made.json.data).toMatchObject({ project_id: project.id, number: 1, state: "open", labels: ["bug"], close_reason: null, links: [] });
    await call(running, "POST", I, { body: { project_id: project.id, title: "Second" } });

    const first = await call(running, "GET", `${I}?project_id=${project.id}&limit=1`);
    expect(first.json.data.items.map((one: { title: string }) => one.title)).toEqual(["First"]);
    expect(first.json.data.next_cursor).toBe("1");
    expect((await call(running, "GET", `${I}?project_id=${project.id}&label=bug`)).json.data.items).toHaveLength(1);

    const id = made.json.data.id;
    const closed = await call(running, "PATCH", `${I}/${id}`, { body: { state: "closed", close_reason: "completed" } });
    expect(closed.json.data).toMatchObject({ state: "closed", close_reason: "completed" });
    expect((await call(running, "PATCH", `${I}/${id}`, { body: { state: "in_review" } })).status).toBe(409);
    expect((await call(running, "PATCH", `${I}/${id}`, { body: { title: "x", expected_updated_at: made.json.data.updated_at } })).json.error.code).toBe("issue_conflict");

    expect((await call(running, "POST", `${I}/${id}/comments`, { body: { text: "done" } })).json.data).toMatchObject({ kind: "commented", data: { text: "done" } });
    expect((await call(running, "GET", `${I}/${id}/events`)).json.data.items.map((one: { kind: string }) => one.kind)).toEqual(["created", "state_changed", "commented"]);
    expect((await call(running, "GET", `${I}/nope`)).status).toBe(404);
  });
});

test("the issue view maps a link to the snake_case wire shape without its own id", () => {
  const at = new Date(0);
  const link = { id: "l", issueId: "i", role: "worker", sessionId: "ses", turnId: "trn", jobId: null, agentRef: "builder", createdAt: at } as const;
  const view = issueView({ issue: { id: "i" } as never, labels: [], links: [link] });
  expect(view.links).toEqual([{ role: "worker", sessionId: "ses", turnId: "trn", jobId: null, agentRef: "builder", createdAt: at }]);
});

test("issue descriptions round-trip as Markdown source and can be found by project number", async () => {
  const project = (await call(running, "POST", HARNESS_PREFIX + "/projects", { body: { name: "Markdown references" } })).json.data;
  const body = "    indented code\n\nSee **#2**.  \nNext line.\n";
  const made = await call(running, "POST", I, { body: { project_id: project.id, title: "Markdown", body } });
  expect(made.status).toBe(200);
  const page = await call(running, "GET", I + "?project_id=" + project.id + "&number=1");
  expect(page.json.data.items).toMatchObject([{ id: made.json.data.id, body, milestone_id: null }]);
});

test("assigning, completing and clearing a task updates its milestone progress", async () => {
  const project = (await call(running, "POST", HARNESS_PREFIX + "/projects", { body: { name: "Milestone progress" } })).json.data;
  const route = HARNESS_PREFIX + "/projects/" + project.id + "/milestones";
  const milestone = (await call(running, "POST", route, { body: { title: "Release" } })).json.data;
  const made = (await call(running, "POST", I, { body: { project_id: project.id, title: "Ship", milestone_id: milestone.id } })).json.data;
  const issue = I + "/" + made.id;
  const unrelated = (await call(running, "POST", I, { body: { project_id: project.id, title: "Later" } })).json.data;
  expect((await call(running, "GET", I + "?project_id=" + project.id + "&milestone_id=" + milestone.id)).json.data.items.map((row: { id: string }) => row.id)).toEqual([made.id]);
  expect((await call(running, "PATCH", issue, { body: { state: "closed", close_reason: "completed" } })).status).toBe(200);
  expect((await call(running, "PATCH", I + "/" + unrelated.id, { body: { milestone_id: milestone.id, state: "closed", close_reason: "not_planned" } })).status).toBe(200);
  expect((await call(running, "GET", route)).json.data.items).toMatchObject([{ total: 2, completed: 1 }]);
  expect((await call(running, "PATCH", issue, { body: { milestone_id: null } })).status).toBe(200);
  expect((await call(running, "GET", route)).json.data.items).toMatchObject([{ total: 1, completed: 0 }]);
});

test("milestones can close and reopen and refuse stale writes", async () => {
  const project = (await call(running, "POST", HARNESS_PREFIX + "/projects", { body: { name: "Milestone lifecycle" } })).json.data;
  const route = HARNESS_PREFIX + "/projects/" + project.id + "/milestones";
  const created = (await call(running, "POST", route, { body: { title: "Release" } })).json.data;
  expect(created.state).toBe("open");
  const resource = route + "/" + created.id;
  const closed = (await call(running, "PATCH", resource, { body: { state: "closed", expected_updated_at: created.updated_at } })).json.data;
  expect(closed.state).toBe("closed");
  expect((await call(running, "PATCH", resource, { body: { state: "open", expected_updated_at: created.updated_at } })).status).toBe(409);
  expect((await call(running, "PATCH", resource, { body: { state: "open", title: "Release 2", expected_updated_at: closed.updated_at } })).json.data).toMatchObject({ state: "open", title: "Release 2" });
});

test("an issue cannot take a milestone from another project", async () => {
  const makeProject = async (name: string) => (await call(running, "POST", HARNESS_PREFIX + "/projects", { body: { name } })).json.data;
  const source = await makeProject("Milestone source");
  const target = await makeProject("Milestone target");
  const milestone = (await call(running, "POST", HARNESS_PREFIX + "/projects/" + source.id + "/milestones", { body: { title: "Private to source" } })).json.data;
  const response = await call(running, "POST", I, { body: { project_id: target.id, title: "Wrong board", milestone_id: milestone.id } });
  expect(response.json.error.code).toBe("issue_invalid");
});
