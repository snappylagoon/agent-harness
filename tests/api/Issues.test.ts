import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { issueView } from "../../apps/agent-harness-api/src/Issues";
import { call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// The issues routes over a real server: the wire shapes, the status of a refusal and the paging. The rules are in tests/sessions/Issues.test.ts.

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
