import { expect, test } from "bun:test";
import { EventType, parseProjectFact } from "@agent-harness/event-bus";

test.each([EventType.ProjectCreated, EventType.ProjectUpdated, EventType.ProjectDeleted])("%s narrows identity-only data", (type) => {
  expect(parseProjectFact(type, { project_id: "p", secret: "discarded" })).toEqual({ type, data: { project_id: "p" } });
});

test.each([
  { session_id: "s", project_id: "p", previous_project_id: null, workspace: null },
  { session_id: "s", project_id: "q", previous_project_id: "p", workspace: "task" },
  { session_id: "s", project_id: "p", previous_project_id: "p", workspace: "other" },
  { session_id: "s", project_id: null, previous_project_id: "p", workspace: null },
])("membership fact narrows $project_id after $previous_project_id", (data) => {
  expect(parseProjectFact(EventType.SessionProjectChanged, data)).toEqual({ type: EventType.SessionProjectChanged, data });
});

test.each([
  [EventType.ProjectCreated, null], [EventType.ProjectDeleted, []], [EventType.ProjectUpdated, { project_id: " " }],
  [EventType.SessionProjectChanged, { session_id: "s", project_id: "p" }],
  [EventType.SessionProjectChanged, { session_id: 1, project_id: "p", previous_project_id: null, workspace: null }],
  [EventType.SessionProjectChanged, { session_id: "s", project_id: null, previous_project_id: null, workspace: null }],
  [EventType.SessionProjectChanged, { session_id: "s", project_id: null, previous_project_id: "p", workspace: "orphan" }],
  [EventType.UiWorkspaceNavigationRequested, { project_id: "p" }],
])("rejects malformed or non-fact input %#", (type, data) => {
  expect(parseProjectFact(type as string, data)).toBeNull();
});
