import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { newProject, newSessionProject } from "@agent-harness/sessions";

import { createClient } from "@agent-harness/client-sdk/index";
import { keys } from "@agent-harness/app/client/Query";
import { startBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";

import { ANN, cleanup, startServer } from "../api/Support";
import type { Running } from "../api/Support";
import { sleep, until } from "./CountingClient";

// The app's bus refresh on the REAL host over its real transport (HTTP and WebSocket): a session made by another client after the refresh started
// invalidates the sessions (the sidebar list follows it).

let running: Running;
beforeAll(async () => {
  running = await startServer();
}, 60_000);
afterAll(cleanup);

test("committed automation source changes refresh the catalogue through the real host stream", async () => {
  const mine = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  const { session } = await running.host.createSession({ caller: ANN });
  const calls: string[][] = [];
  const stop = startBusInvalidation(mine, (list) => calls.push(list.map((key) => JSON.stringify(key))));
  try {
    await until(() => calls.length === 1, "the first catalogue snapshot");
    await running.host.createAutomationScript({ caller: ANN, sessionId: session.id, name: "Bus fixture", source: "// never execute", manifest: { apiVersion: 1, language: "typescript" } });
    await until(() => calls.length === 2, "the committed source fact");
    expect(calls[1]).toEqual([JSON.stringify(keys.automation.all)]);
  } finally { stop(); await mine.close(); }
}, 20000);

test("a session made through another client invalidates the sessions", async () => {
  const mine = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  const other = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  const calls: string[] = [];
  const stop = startBusInvalidation(mine, (list) => calls.push(JSON.stringify(list)));
  try {
    await until(() => calls.length === 1, "the first look");
    await sleep(500);
    await other.sessions.create({ title: "Dock late" });
    await until(() => calls.length >= 2 && calls.some((call, at) => at > 0 && call.includes(JSON.stringify(keys.sessions.all))), "the invalidation after the session was made");
  } finally {
    stop();
    mine.close();
    other.close();
  }
  void ANN;
}, 20_000);

test("committed project deletion refreshes project, membership and issue snapshots through the real host stream", async () => {
  const mine = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  const other = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  const sessionId = (await other.sessions.create({ title: "Project member" })).session.id;
  const project = newProject({ tenant: "default", name: "Project facts", slug: "project-facts", rootPath: join(running.dir, "project-facts"), ownerId: ANN.id });
  await running.host.withEnv(async env => {
    await env.uow.projects.create(project);
    await env.uow.sessionProjects.bind(newSessionProject({ sessionId, projectId: project.id }));
  });
  const calls: string[][] = [];
  const stop = startBusInvalidation(mine, list => calls.push(list.map(key => JSON.stringify(key)).sort()));
  try {
    await until(() => calls.length === 1, "the first project snapshot");
    await running.host.withEnv(env => env.uow.projects.remove("default", project.id));
    await until(() => calls.length === 2, "the committed project deletion");
    expect(calls[1]).toEqual([keys.projects.all, keys.sessions.all, keys.tree.all, keys.issues.all].map(key => JSON.stringify(key)).sort());
  } finally {
    stop();
    mine.close();
    other.close();
  }
}, 20_000);
