import { expect, test } from "bun:test";
import { EventType, parseTaskFolderFact, TASK_FOLDER_FACT_PHASES } from "@agent-harness/event-bus";
import { TASK_FOLDER_PHASES } from "@agent-harness/protocol";

const live = { project_id: "p", name: "t1", repos: ["a", "docs"], branches: { a: "t1", docs: null }, phase: "ready" };

test("the phase values equal TaskFolderPhase", () => {
  expect([...TASK_FOLDER_FACT_PHASES]).toEqual([...TASK_FOLDER_PHASES]);
});

test.each([EventType.TaskFolderCreated, EventType.TaskFolderChanged])("%s narrows a valid payload and drops extra fields", (type) => {
  expect(parseTaskFolderFact(type, { ...live, tenant: "default" })).toEqual({ type, data: live });
});

test.each([
  [{ project_id: "p", name: "t1" }, undefined],
  [{ project_id: "p", name: "t1", phase: "removing" }, "removing"],
])("removed narrows %j", (data, phase) => {
  const expected = phase === undefined ? { project_id: "p", name: "t1" } : { project_id: "p", name: "t1", phase };
  expect(parseTaskFolderFact(EventType.TaskFolderRemoved, data)).toEqual({ type: EventType.TaskFolderRemoved, data: expected });
});

test.each([
  ["not an object", null],
  ["an array", []],
  ["no project_id", { ...live, project_id: undefined }],
  ["blank name", { ...live, name: " " }],
  ["repos not an array", { ...live, repos: "a" }],
  ["repo not a string", { ...live, repos: [1] }],
  ["branches not an object", { ...live, branches: [] }],
  ["branch of the wrong type", { ...live, branches: { a: 3 } }],
  ["unknown phase", { ...live, phase: "done" }],
  ["no phase", { ...live, phase: undefined }],
])("created is null for %s", (_label, data) => {
  expect(parseTaskFolderFact(EventType.TaskFolderCreated, data)).toBeNull();
});

test.each([
  ["no project_id", { name: "t1" }],
  ["unknown phase", { project_id: "p", name: "t1", phase: "gone" }],
])("removed is null for %s", (_label, data) => {
  expect(parseTaskFolderFact(EventType.TaskFolderRemoved, data)).toBeNull();
});

test("another event type is null", () => {
  expect(parseTaskFolderFact(EventType.ProjectCreated, live)).toBeNull();
});
