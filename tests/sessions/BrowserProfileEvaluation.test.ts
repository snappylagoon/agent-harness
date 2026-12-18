import { afterEach, expect, test } from "bun:test";
import { AiErrorCode, browserRestrictionVerdict, type BrowserNavigationAuthority, type BrowserRestrictionRule, type BrowserProfileRestriction } from "@agent-harness/core";
import { authorizeBrowser, prepareBrowserAction, claimBrowserAction, acceptBrowserReceipt, type BrowserServiceAuthority } from "@agent-harness/sessions/services";
import { browserRefusalText } from "@agent-harness/plugin-browser-tools";
import { ANN, cleanup, startServer } from "../api/Support";
afterEach(cleanup);

type Mode = "allow_list" | "deny_list";
const profile = (mode: Mode, patterns: string[], name = "P", revision = "r1") => ({ id: `id_${name}`, name, revision, mode, patterns });
const restrict = (...profiles: ReturnType<typeof profile>[]): BrowserProfileRestriction => ({ profiles });

test.each<[string, string, ReturnType<typeof profile>[] | undefined, BrowserRestrictionRule | undefined]>([
  ["absent restriction allows", "https://a.example", undefined, undefined],
  ["no profiles allows", "https://a.example", [], undefined],
  ["allow list hit", "https://a.example", [profile("allow_list", ["a.example"])], undefined],
  ["wildcard covers a subdomain", "https://www.a.example", [profile("allow_list", ["*.a.example"])], undefined],
  ["wildcard does not cover the apex", "https://a.example", [profile("allow_list", ["*.a.example"])], "not_in_allow_list"],
  ["uppercase origin", "https://WWW.A.Example", [profile("allow_list", ["*.a.example"])], undefined],
  ["empty allow list refuses all", "https://a.example", [profile("allow_list", [])], "not_in_allow_list"],
  ["allow list miss", "https://b.example", [profile("allow_list", ["a.example"])], "not_in_allow_list"],
  ["deny list hit", "https://a.example", [profile("deny_list", ["a.example"])], "deny"],
  ["deny list miss allows", "https://b.example", [profile("deny_list", ["a.example"])], undefined],
  ["intersection: a miss on one allow list refuses", "https://a.example", [profile("allow_list", ["a.example"], "X"), profile("allow_list", ["b.example"], "Y")], "not_in_allow_list"],
  ["intersection: both hit allows", "https://a.example", [profile("allow_list", ["a.example", "b.example"], "X"), profile("allow_list", ["a.example"], "Y")], undefined],
  ["union of denies", "https://b.example", [profile("deny_list", ["a.example"], "X"), profile("deny_list", ["b.example"], "Y")], "deny"],
  ["deny beats allow", "https://a.example", [profile("allow_list", ["a.example"], "X"), profile("deny_list", ["a.example"], "Y")], "deny"],
  ["unparseable origin is refused", "not an origin", [profile("deny_list", ["a.example"])], "not_in_allow_list"],
])("browserRestrictionVerdict: %s", (_name, origin, profiles, rule) => {
  expect(browserRestrictionVerdict(profiles === undefined ? undefined : restrict(...profiles), origin)?.rule).toBe(rule);
});

test("the verdict names the refusing profile", () => {
  expect(browserRestrictionVerdict(restrict(profile("allow_list", ["a.example"], "X"), profile("deny_list", ["b.example"], "Y")), "https://b.example")).toMatchObject({ profileId: "id_Y", profileName: "Y", rule: "deny" });
});

const scope: BrowserServiceAuthority = { tenant: "default", controller: { controllerInstanceId: "profile_controller", controllerEpoch: 1 }, fixtureLive: () => false };
async function setup() {
  const { host } = await startServer({}, { ownHost: false });
  const { session } = await host.createSession({ caller: ANN });
  host.browserAutomationRelay.bindController(scope.controller);
  const grant = (navigation: BrowserNavigationAuthority, requestId = "g") => host.withEnv(env => authorizeBrowser(env, { caller: ANN, sessionId: session.id, requestId, navigation, screenshots: false, expiresAt: Date.now() + 60_000 }, scope));
  const prepare = (input: { requestId?: string; pageId?: string; action: Parameters<typeof prepareBrowserAction>[1]["action"]; implicitConsent?: boolean; restriction?: BrowserProfileRestriction }) => host.withEnv(env => prepareBrowserAction(env, { caller: ANN, sessionId: session.id, requestId: input.requestId ?? "r", ...input }, scope));
  return { host, session, grant, prepare };
}
const open = (url: string) => ({ kind: "open", url }) as const;
const denyA = restrict(profile("deny_list", ["a.example"], "Blocked"));
const onlyB = restrict(profile("allow_list", ["b.example"], "OnlyB"));

test.each<[string, string, string | undefined, boolean, BrowserProfileRestriction | undefined, string]>([
  ["deny over an any_public grant", "https://a.example/", "any_public", false, denyA, "is in the deny list of profile Blocked"],
  ["deny over an approved_origins grant", "https://a.example/", "approved", false, denyA, "is in the deny list of profile Blocked"],
  ["deny over the implicit grant", "https://a.example/", undefined, true, denyA, "is in the deny list of profile Blocked"],
  ["allow list miss", "https://a.example/", "any_public", false, onlyB, "is not in the allow list of profile OnlyB"],
  ["allow list hit still needs consent", "https://b.example/", undefined, false, onlyB, "no consent grant"],
  ["allowing localhost does not open it", "http://localhost:3000/", undefined, true, restrict(profile("allow_list", ["localhost.example"])), "only public"],
  ["allowing a private IP does not open it", "https://10.0.0.1/", undefined, true, restrict(profile("deny_list", ["x.example"])), "only public"],
])("open: %s", { timeout: 30_000 }, async (_name, url, grantKind, implicitConsent, restriction, message) => {
  const f = await setup();
  if (grantKind === "any_public") await f.grant({ kind: "any_public" });
  if (grantKind === "approved") await f.grant({ kind: "approved_origins", origins: [new URL(url).origin] });
  await expect(f.prepare({ action: open(url), implicitConsent, ...(restriction ? { restriction } : {}) })).rejects.toMatchObject({ message: expect.stringContaining(message) });
});

test("open: a refusal carries the profile_refused code and no pattern list", { timeout: 30_000 }, async () => {
  const f = await setup();
  const error = await f.prepare({ action: open("https://a.example/"), restriction: restrict(profile("deny_list", ["a.example", "secret-pattern.example"])), implicitConsent: true }).catch(e => e);
  expect(error.code).toBe(AiErrorCode.InvalidInput);
  expect(error.message).toContain("profile_refused");
  expect(error.message).not.toContain("secret-pattern");
});

test("open: no restriction keeps today's behaviour; a listed origin opens with the implicit grant", { timeout: 30_000 }, async () => {
  const f = await setup();
  const restricted = await f.prepare({ action: open("https://b.example/"), implicitConsent: true, restriction: onlyB });
  expect(restricted.restriction).toEqual(onlyB);
});
test("open: without a restriction the action record carries none", { timeout: 30_000 }, async () => {
  const f = await setup();
  expect((await f.prepare({ action: open("https://a.example/"), implicitConsent: true })).restriction).toBeUndefined();
});

test("navigate to a denied origin on an existing page is refused", { timeout: 30_000 }, async () => {
  const f = await setup();
  await f.grant({ kind: "any_public" });
  const opened = await f.prepare({ action: open("https://b.example/"), restriction: restrict(profile("deny_list", ["a.example"], "Blocked")) });
  await f.host.withEnv(async env => { await claimBrowserAction(env, opened.id, scope.controller!, scope); await acceptBrowserReceipt(env, { kind: "opened", identity: opened.request.identity, actionId: opened.id, pageEpoch: 1, documentId: "d1", url: "https://b.example/", title: "" }, scope); });
  await expect(f.prepare({ requestId: "n", pageId: opened.pageId, action: { kind: "navigate", url: "https://a.example/", expectedPageEpoch: 1 }, restriction: denyA })).rejects.toMatchObject({ message: expect.stringContaining("profile_refused") });
});

test("an opened receipt at a deny-listed redirect target is not committed", { timeout: 30_000 }, async () => {
  const f = await setup();
  await f.grant({ kind: "any_public" });
  const action = await f.prepare({ action: open("https://b.example/"), restriction: denyA });
  await f.host.withEnv(async env => {
    await claimBrowserAction(env, action.id, scope.controller!, scope);
    const receipt = { kind: "opened", identity: action.request.identity, actionId: action.id, pageEpoch: 1, documentId: "d1", url: "https://a.example/landed", title: "" } as const;
    expect(await acceptBrowserReceipt(env, receipt, scope)).toBeNull();
    expect((await env.uow.browserAutomation.get(action.id))).toMatchObject({ state: { phase: "claimed" } });
    expect(await acceptBrowserReceipt(env, { ...receipt, url: "https://b.example/landed" }, scope)).toMatchObject({ state: { phase: "terminal" } });
  });
});

test("requestHash follows the profile revision; a same request id conflicts on a changed revision and is idempotent otherwise", { timeout: 30_000 }, async () => {
  const f = await setup();
  const v1 = restrict(profile("deny_list", ["a.example"], "P", "r1"));
  const first = await f.prepare({ action: open("https://b.example/"), implicitConsent: true, restriction: v1 });
  expect((await f.prepare({ action: open("https://b.example/"), implicitConsent: true, restriction: v1 })).id).toBe(first.id);
  await expect(f.prepare({ action: open("https://b.example/"), implicitConsent: true, restriction: restrict(profile("deny_list", ["a.example"], "P", "r2")) })).rejects.toMatchObject({ code: AiErrorCode.VersionConflict });
});

test.each([
  ["profile refusal", new Error("rule: profile_refused: https://a.example is in the deny list of profile Blocked"), "profile Blocked", "change or detach the profile in Settings"],
])("browserRefusalText: %s", (_name, error, rule, remedy) => {
  const text = browserRefusalText(error);
  expect(text).toContain(rule);
  expect(text).toContain(remedy);
  expect(text).not.toContain("Browser consent");
});
