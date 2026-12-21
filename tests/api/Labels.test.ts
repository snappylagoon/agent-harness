import { afterAll, beforeAll, expect, test } from "bun:test";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { call, cleanup, startServer, type Running } from "./Support";

const path = `${HARNESS_PREFIX}/labels`;
let running: Running;
beforeAll(async () => { running = await startServer(); });
afterAll(cleanup);

test("personal labels and assignment routes expose the reusable wire contract", async () => {
  const made = await call(running, "POST", path, { body: { name: "Useful", color: "#123456" } });
  expect(made.status).toBe(201);
  const label = made.json.data.label;
  const set = await call(running, "PUT", `${path}/assignments`, { body: { target_kind: "prompt", target_id: "prompt.md", label_ids: [label.id] } });
  expect(set.json.data).toEqual({ ok: true });
  expect((await call(running, "GET", `${path}/assignments?target_kind=prompt`)).json.data.items).toEqual([{ target_id: "prompt.md", label_id: label.id }]);
  expect((await call(running, "PATCH", `${path}/${label.id}`, { body: { name: "Favorite" } })).json.data.label).toMatchObject({ id: label.id, name: "favorite" });
  expect((await call(running, "DELETE", `${path}/${label.id}`)).json.data).toEqual({ ok: true });
  expect((await call(running, "GET", `${path}/assignments?target_kind=prompt`)).json.data.items).toEqual([]);
});

test("label routes enforce token scopes, caller identity and tenant identity", async () => {
  const made = await call(running, "POST", path, { body: { name: "Private" } });
  const id = made.json.data.label.id;
  expect((await call(running, "GET", path, { token: "agha_bob_secret" })).json.data.items).toEqual([]);
  expect((await call(running, "DELETE", `${path}/${id}`, { token: "agha_bob_secret" })).status).toBe(404);
  expect((await call(running, "GET", path, { token: "agha_other_tenant_secret" })).status).toBe(403);
  expect((await call(running, "POST", path, { token: "agha_reader_secret", body: { name: "Denied" } })).status).toBe(403);
});

test("project query parameters round trip through label writes and the issue API", async () => {
  const project = (await call(running, "POST", `${HARNESS_PREFIX}/projects`, { body: { name: "Labels" } })).json.data;
  const issue = (await call(running, "POST", `${HARNESS_PREFIX}/issues`, { body: { project_id: project.id, title: "Task", labels: ["bug"] } })).json.data;
  const label = (await call(running, "GET", `${path}?project_id=${project.id}`)).json.data.items[0];
  expect((await call(running, "GET", `${path}/assignments?project_id=${project.id}&target_kind=issue`)).json.data.items).toEqual([{ target_id: issue.id, label_id: label.id }]);
  expect((await call(running, "PATCH", `${path}/${label.id}`, { body: { project_id: project.id, name: "Defect", color: "#abcdef" } })).json.data.label).toMatchObject({ id: label.id, name: "defect" });
  expect((await call(running, "GET", `${HARNESS_PREFIX}/issues/${issue.id}`)).json.data.labels).toEqual(["defect"]);
  expect((await call(running, "DELETE", `${path}/${label.id}?project_id=${project.id}`)).status).toBe(200);
  expect((await call(running, "GET", `${HARNESS_PREFIX}/issues/${issue.id}`)).json.data.labels).toEqual([]);
});

test("simultaneous same-name creates return one label and a typed conflict", async () => {
  const results = await Promise.all(["Parallel", " PARALLEL "].map(name => call(running, "POST", path, { body: { name } })));
  expect(results.map(result => result.status).sort()).toEqual([201, 409]);
  expect(results.find(result => result.status === 409)!.json.error.code).toBe("label_conflict");
  const list = await call(running, "GET", path);
  expect(list.json.data.items.filter((label: { name: string }) => label.name === "parallel")).toHaveLength(1);
});

test("category edits preserve label identity and task assignments", async () => {
  const project = (await call(running, "POST", `${HARNESS_PREFIX}/projects`, { body: { name: "Categorized tasks" } })).json.data;
  const projectId = project.id;
  const issue = (await call(running, "POST", `${HARNESS_PREFIX}/issues`, { body: { project_id: projectId, title: "Task", labels: ["review"] } })).json.data;
  const scope = `project_id=${projectId}`;
  const { items: [label] } = (await call(running, "GET", `${path}?${scope}`)).json.data;
  const made = await call(running, "POST", `${path}/categories`, { body: { project_id: projectId, name: "Workflow" } });
  expect(made.status).toBe(201);
  const { id } = made.json.data.category;
  expect((await call(running, "PATCH", `${path}/${label.id}`, { body: { project_id: projectId, category_id: id } })).json.data.label).toMatchObject({ id: label.id, category_id: id });
  expect((await call(running, "PATCH", `${path}/categories/${id}`, { body: { project_id: projectId, name: "Stages" } })).json.data.category).toEqual({ id, name: "stages" });
  expect((await call(running, "DELETE", `${path}/categories/${id}?${scope}`)).json.data).toEqual({ ok: true });
  expect((await call(running, "GET", `${path}?${scope}`)).json.data.items).toEqual([label]);
  expect((await call(running, "GET", `${path}/assignments?${scope}&target_kind=issue`)).json.data.items).toEqual([{ target_id: issue.id, label_id: label.id }]);
});

test("simultaneous legacy issue writes reuse one project label ID", async () => {
  const project = (await call(running, "POST", `${HARNESS_PREFIX}/projects`, { body: { name: "Parallel issues" } })).json.data;
  const results = await Promise.all(["A", "B"].map(title => call(running, "POST", `${HARNESS_PREFIX}/issues`, { body: { project_id: project.id, title, labels: ["same"] } })));
  expect(results.map(result => result.status)).toEqual([200, 200]);
  const labels = (await call(running, "GET", `${path}?project_id=${project.id}`)).json.data.items;
  const assignments = (await call(running, "GET", `${path}/assignments?project_id=${project.id}&target_kind=issue`)).json.data.items;
  expect(labels).toHaveLength(1);
  expect(assignments).toHaveLength(2);
  expect(new Set(assignments.map((row: { label_id: string }) => row.label_id))).toEqual(new Set([labels[0].id]));
});
