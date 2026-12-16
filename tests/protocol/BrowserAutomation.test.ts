import { expect, test } from "bun:test";
import { BROWSER_CONTROLLER_LIMITS, BrowserControllerRequestWireSchema, BrowserActionReceiptWireSchema, BrowserControllerBootstrapWireSchema, browserControllerRequest, browserActionReceipt, browserControllerIdentityMatches, type BrowserControllerRequest } from "@agent-harness/protocol/BrowserAutomation";
import { toWire } from "@agent-harness/protocol";
const request = (): BrowserControllerRequest => ({ identity: { tenant: "default", sessionId: "s", paneId: "p", instanceId: "surface", controllerInstanceId: "controller", controllerEpoch: 1, leaseEpoch: 1, grantId: "g", expiresAt: 10000 }, actionId: "a", cleanupOperationId: "cleanup", deadlineAt: 9000, authority: { navigation: { kind: "approved_origins", origins: ["https://example.com"] }, screenshots: true }, action: { kind: "open", url: "https://example.com/" } });
test("canonical visible-browser request detaches and freezes trusted authority before IO", () => {
  const original = request(); const detached = browserControllerRequest(original);
  expect(detached).toEqual(original);
  expect(toWire(BrowserControllerRequestWireSchema, detached)).toMatchObject({ action_id: "a", identity: { controller_instance_id: "controller", controller_epoch: 1 } });
  expect(Object.isFrozen(detached.identity)).toBe(true);
  expect(Object.isFrozen(detached.authority.navigation)).toBe(true);
  expect(detached).not.toBe(original);
});
test.each(["script", "selector", "endpoint", "path", "coordinates", "profile"])("model-shaped %s cannot expand the native action contract", field => {
  const wire = toWire(BrowserControllerRequestWireSchema, request()) as { action: object };
  expect(BrowserControllerRequestWireSchema.safeParse({ ...wire, action: { ...wire.action, [field]: "forbidden" } }).success).toBe(false);
});
test.each(["javascript:alert(1)", "file:///tmp/x", "https://user:pass@example.com/", "not a URL", "https://other.example/", "http://127.0.0.1:8123/"])("unissued navigation %s is refused", url => {
  expect(() => browserControllerRequest({ ...request(), action: { kind: "open", url } })).toThrow();
});
test.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("epoch %s is never admitted", controllerEpoch => {
  expect(() => browserControllerRequest({ ...request(), identity: { ...request().identity, controllerEpoch } })).toThrow();
});
test.each(Object.keys(request().identity) as (keyof BrowserControllerRequest["identity"])[])("identity field %s participates in receipt fencing", field => {
  const original = request().identity;
  expect(browserControllerIdentityMatches(original, { ...original, [field]: typeof original[field] === "number" ? Number(original[field]) + 1 : `${original[field]}-changed` })).toBe(false);
});
test("owned fixture authority is distinct, exact, bounded by its lease and cannot grant arbitrary localhost", () => {
  const fixture = { ...request(), authority: { navigation: { kind: "owned_local_fixture", fixtureGrantId: "fixture", listenerIdentity: "retained-creation", listenerGeneration: 1, origin: "http://127.0.0.1:49152", expiresAt: 10000 }, screenshots: false }, action: { kind: "open", url: "http://127.0.0.1:49152/" } };
  expect(browserControllerRequest(fixture).authority.navigation.kind).toBe("owned_local_fixture");
  expect(() => browserControllerRequest({ ...fixture, action: { kind: "open", url: "http://127.0.0.1:49153/" } })).toThrow();
  expect(() => browserControllerRequest({ ...fixture, deadlineAt: 10001 })).toThrow();
  expect(() => browserControllerRequest({ ...fixture, action: { kind: "screenshot", expectedPageEpoch: 1, documentId: "d" } })).toThrow();
});
test("snapshot nodes never accept editable/file/password values and text is bounded", () => {
  const wire = { identity: toWire(BrowserControllerRequestWireSchema, request()) as object, action_id: "a" };
  const base = { identity: (wire.identity as { identity: object }).identity, action_id: "a", kind: "snapshot", page_epoch: 1, document_id: "d", snapshot_id: "snap", nodes: [{ element_ref: "node", role: "textbox", name: "Fixture" }], truncated: false };
  expect(BrowserActionReceiptWireSchema.safeParse(base).success).toBe(true);
  expect(BrowserActionReceiptWireSchema.safeParse({ ...base, nodes: [{ ...base.nodes[0], value: "private" }] }).success).toBe(false);
  expect(BrowserActionReceiptWireSchema.safeParse({ ...base, nodes: Array.from({ length: 11 }, (_, i) => ({ element_ref: `n${i}`, role: "text", name: "x".repeat(2000) })) }).success).toBe(false);
});
test("completed screenshot capture is distinct from an exited source executor and obeys byte/pixel ceilings", () => {
  const base = { identity: request().identity, actionId: "a", kind: "screenshot", pageEpoch: 1, documentId: "d", capture: { artifactId: "png", sha256: "a".repeat(64), bytes: 42, width: 100, height: 100, mediaType: "image/png" } };
  expect(browserActionReceipt(base).kind).toBe("screenshot");
  expect(() => browserActionReceipt({ ...base, cleanup: "exited" })).toThrow();
  expect(() => browserActionReceipt({ ...base, capture: { ...base.capture, bytes: BROWSER_CONTROLLER_LIMITS.captureBytes + 1 } })).toThrow();
  expect(() => browserActionReceipt({ ...base, capture: { ...base.capture, width: 8192, height: 8192 } })).toThrow();
});
test("native bootstrap credential is 32 bytes and cannot acquire generic call/signing scope", () => {
  const bootstrap = { controller_instance_id: "native", controller_epoch: 1, capability: "a".repeat(64) };
  expect(BrowserControllerBootstrapWireSchema.safeParse(bootstrap).success).toBe(true);
  expect(BrowserControllerBootstrapWireSchema.safeParse({ ...bootstrap, capability: "ordinary-user-token" }).success).toBe(false);
  expect(BrowserControllerBootstrapWireSchema.safeParse({ ...bootstrap, scope: "*" }).success).toBe(false);
});

test("only a stale-page refusal may refresh ready page identity without replaying its action", () => {
  const identity = request().identity;
  const receipt = browserActionReceipt({ kind: "refused", identity, actionId: "stale_click", code: "stale_page", currentPage: { pageEpoch: 2, documentId: "new_document" } });
  expect(receipt).toMatchObject({ kind: "refused", code: "stale_page", currentPage: { pageEpoch: 2, documentId: "new_document" } });
  expect(() => browserActionReceipt({ ...receipt, code: "lease_revoked" })).toThrow();
  expect(() => browserActionReceipt({ ...receipt, currentPage: { pageEpoch: 0, documentId: "new_document" } })).toThrow();
  expect(browserActionReceipt({ kind: "refused", identity, actionId: "loading", code: "stale_page" })).not.toHaveProperty("currentPage");
});
test("BrowserAutomation exact leaf bundles for browsers without launcher/native/storage authority", async () => {
  const inputs: string[] = [];
  const result = await Bun.build({ entrypoints: ["packages/protocol/src/BrowserAutomation.ts"], target: "browser", plugins: [{ name: "browser-control-closure", setup(build) { build.onLoad({ filter: /./ }, args => { inputs.push(args.path.replaceAll("\\", "/")); return undefined; }); } }] });
  expect(result.success).toBe(true);
  expect(inputs.filter(path => /packages\/(host|sessions|storage|playwright-runner)|apps\//.test(path))).toEqual([]);
});

// Browser access profiles (docs/BROWSER_PROFILES.md): the pattern parser and the matcher the host applies.
import { BROWSER_PROFILE_LIMITS, BrowserProfilePatternProblem, BrowserProfileVerdict, browserProfileVerdict, domainDenied, parseBrowserProfilePatterns } from "@agent-harness/protocol/BrowserAutomation";

test.each([
  [["Example.com", " *.Docs.Example.com "], ["example.com", "*.docs.example.com"]],
  [["a.com", "A.com", "a.com"], ["a.com"]],
  [[], []],
])("profile patterns %j are cleaned to %j", (input, expected) => {
  expect(parseBrowserProfilePatterns(input)).toEqual({ ok: true, patterns: expected });
});

test.each([
  ["", BrowserProfilePatternProblem.Empty],
  ["  ", BrowserProfilePatternProblem.Empty],
  ["*", BrowserProfilePatternProblem.Malformed],
  ["*.", BrowserProfilePatternProblem.Malformed],
  ["*.com", BrowserProfilePatternProblem.Malformed],
  ["localhost", BrowserProfilePatternProblem.Malformed],
  ["10.0.0.1", BrowserProfilePatternProblem.Malformed],
  ["example.com:8080", BrowserProfilePatternProblem.Malformed],
  ["example.com/path", BrowserProfilePatternProblem.Malformed],
  ["https://example.com", BrowserProfilePatternProblem.Malformed],
  ["user@example.com", BrowserProfilePatternProblem.Malformed],
  [`${"a".repeat(BROWSER_PROFILE_LIMITS.patternChars)}.com`, BrowserProfilePatternProblem.TooLong],
])("profile pattern %j is refused as %s", (pattern, problem) => {
  expect(parseBrowserProfilePatterns(["ok.com", pattern])).toEqual({ ok: false, problem, pattern });
});

test("a profile holds at most 200 patterns after repeats are dropped", () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => `h${index}.example.com`);
  expect(parseBrowserProfilePatterns(many(BROWSER_PROFILE_LIMITS.patterns))).toMatchObject({ ok: true });
  expect(parseBrowserProfilePatterns([...many(BROWSER_PROFILE_LIMITS.patterns), ...many(5)])).toMatchObject({ ok: true });
  expect(parseBrowserProfilePatterns(many(BROWSER_PROFILE_LIMITS.patterns + 1))).toEqual({ ok: false, problem: BrowserProfilePatternProblem.TooMany, pattern: "" });
});

test.each([
  [["example.com"], "example.com", true],
  [["example.com"], "EXAMPLE.com", true],
  [["example.com"], "www.example.com", false],
  [["*.example.com"], "www.example.com", true],
  [["*.example.com"], "a.b.example.com", true],
  [["*.example.com"], "example.com", false],
  [["*.example.com"], "badexample.com", false],
  [[], "example.com", false],
])("patterns %j name host %s: %s", (patterns, host, named) => {
  expect(domainDenied(patterns, host)).toBe(named);
});

test.each([
  ["deny_list", ["bad.com"], "bad.com", BrowserProfileVerdict.Denied],
  ["deny_list", ["bad.com"], "good.com", BrowserProfileVerdict.Allowed],
  ["deny_list", [], "good.com", BrowserProfileVerdict.Allowed],
  ["allow_list", ["good.com"], "good.com", BrowserProfileVerdict.Allowed],
  ["allow_list", ["good.com"], "other.com", BrowserProfileVerdict.NotInAllowList],
  ["allow_list", [], "good.com", BrowserProfileVerdict.NotInAllowList],
] as const)("a %s profile of %j for %s: %s", (mode, patterns, host, verdict) => {
  expect(browserProfileVerdict({ mode, patterns }, host)).toBe(verdict);
});
