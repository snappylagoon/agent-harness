import { AgentError, HARNESS_PREFIX, createClient, createLocalClient, type AgentClient } from "@agent-harness/client-sdk";
import { createFakeLocal, fail } from "@agent-harness/client-sdk/testing";

// Both clients are the same AgentClient type and work without a server or model.
const fake = createFakeLocal(
  {
    "projects.list": { items: [], next_cursor: null },
    "projects.get": fail("project_not_found", "No project p-missing"),
  },
  {},
  { validate: true },
);
const local: AgentClient = createLocalClient(fake.dispatch);

const remote: AgentClient = createClient({
  baseUrl: "http://offline.invalid",
  token: "demo-token",
  fetch: async (input, init) => {
    const url = new URL(input);
    if (init?.method === "GET" && url.pathname === `${HARNESS_PREFIX}/projects`) {
      return new Response(JSON.stringify({ ok: true, data: { items: [], next_cursor: null } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({ ok: false, error: { code: "not_found", message: `No offline route for ${url.pathname}`, details: null } }),
      { status: 404, headers: { "content-type": "application/json" } },
    );
  },
});

const localProjects = await local.projects.list();
const remoteProjects = await remote.projects.list();

let failureCode: string | null = null;
try {
  await local.projects.get({ projectId: "p-missing" });
  throw new Error("expected the scripted failure");
} catch (error) {
  if (!(error instanceof AgentError)) throw error;
  failureCode = error.code;
  console.log(`scripted failure: ${error.code} (${error.message})`);
}

console.log(JSON.stringify({
  localProjects: localProjects.items.length,
  remoteProjects: remoteProjects.items.length,
  fakeCalls: fake.calls.map((call) => call.method),
  failureCode,
}));
