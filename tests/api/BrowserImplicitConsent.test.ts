import { afterEach, expect, test } from "bun:test";
import { AiErrorCode } from "@agent-harness/core";
import { prepareBrowserAction, type BrowserServiceAuthority } from "@agent-harness/sessions/services";
import { browserRefusalText } from "@agent-harness/plugin-browser-tools";
import { ANN, cleanup, startServer } from "./Support";
afterEach(cleanup);

// An approved or bypassed tool call is the consent: no Browser consent tab entry, any public http(s) origin, a screenshot. Nothing local, private or non-http(s).
const scope: BrowserServiceAuthority = { tenant: "default", controller: { controllerInstanceId: "fixture_controller", controllerEpoch: 1 }, fixtureLive: () => false };
async function open(url: string, implicitConsent: boolean) {
  const { host } = await startServer({}, { ownHost: false });
  const { session } = await host.createSession({ caller: ANN });
  host.browserAutomationRelay.bindController(scope.controller);
  const prepare = () => host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: session.id, requestId: "open", action: { kind: "open", url }, ...(implicitConsent ? { implicitConsent } : {}) }, scope));
  return { host, session, prepare };
}

test.each(["https://www.google.com/", "https://en.wikipedia.org/wiki/Lisbon", "http://example.org/"])("an approved tool call opens the public origin %s with no consent record", async url => {
  const f = await open(url, true);
  const action = await f.prepare();
  expect(action.request.authority).toEqual({ navigation: { kind: "any_public" }, screenshots: true });
  expect(await f.host.withEnv(env => env.uow.browserAutomation.list("grant", f.session.id, 20))).toHaveLength(1);
});

test.each([
  ["http://localhost:3000/", "rule: only public"],
  ["http://127.0.0.1:8080/", "rule: only public"],
  ["https://10.0.0.1/", "rule: only public"],
  ["https://intranet.local/", "rule: only public"],
])("an approved tool call still cannot open %s", async (url, message) => {
  const f = await open(url, true);
  await expect(f.prepare()).rejects.toMatchObject({ code: AiErrorCode.InvalidInput, message: expect.stringContaining(message) });
});

test("without the approved tool call and without a grant the refusal names the rule and the remedy", async () => {
  const f = await open("https://www.google.com/", false);
  await expect(f.prepare()).rejects.toMatchObject({ code: AiErrorCode.ForbiddenScope, message: expect.stringContaining("Automation scripts > Browser consent") });
});

test.each([
  [new Error("rule: no consent grant for origin https://a.example. Approve this exact origin in Automation scripts > Browser consent"), "no consent grant for origin https://a.example", "Browser consent"],
  [Object.assign(new Error("[]"), { issues: [{ path: ["action", "url"], message: "canonical HTTP(S) URL required" }] }), "invalid input action.url: canonical HTTP(S) URL required", "take a fresh snapshot"],
  [new Error("browser generation controller unavailable"), "controller unavailable", "start the desktop app normally"],
])("the refusal text for %#", (error, rule, remedy) => {
  const text = browserRefusalText(error);
  expect(text).toContain(rule);
  expect(text).toContain(remedy);
});
