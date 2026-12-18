import { expect, test } from "bun:test";
import { AiErrorCode } from "@agent-harness/core";
import type { BrowserActionRecord } from "@agent-harness/sessions";
import { SecretPlaceholders, SecretPlaceholderError } from "../../packages/host/src/browser/Secrets";
import { browserActionToolView } from "@agent-harness/plugin-browser-tools/Tools";

const value = 'p@ss"w/rd&1';
const store = () => { const s = new SecretPlaceholders(); s.register("pw", value); return s; };

test("register returns the placeholder and resolve substitutes it", () => {
  const s = new SecretPlaceholders();
  expect(s.register("pw", value)).toBe("{{secret:pw}}");
  const request = "type {{secret:pw}} now";
  expect(s.resolve(request)).toBe(`type ${value} now`);
  expect(request).toBe("type {{secret:pw}} now");
});

test("unknown placeholder is refused with an existing error code", () => {
  try { store().resolve("{{secret:nope}}"); throw new Error("not refused"); } catch (error) {
    expect(error).toBeInstanceOf(SecretPlaceholderError);
    expect((error as SecretPlaceholderError).code).toBe(AiErrorCode.InvalidInput);
  }
});

test.each([
  ["plain", `the password is ${value}.`],
  ["JSON-escaped", `{"p":${JSON.stringify(value)}}`],
  ["URL-encoded", `?p=${encodeURIComponent(value)}`],
  ["base64", `Basic ${Buffer.from(value).toString("base64")}`],
])("redact replaces the %s form", (_name, text) => {
  const out = store().redact(text);
  expect(out).toContain("{{secret:pw}}");
  expect(out).not.toContain(value);
  expect(out).not.toContain(Buffer.from(value).toString("base64"));
});

test("a partial match is not redacted", () => {
  expect(store().redact("p@ss only")).toBe("p@ss only");
});

test("redaction applies in result views", () => {
  const record = { id: "act_1", pageId: "p", state: { phase: "terminal", receipt: { kind: "opened", pageEpoch: 1, documentId: "d", url: `https://a.test/?p=${encodeURIComponent(value)}`, title: `Hi ${value}` } } } as unknown as BrowserActionRecord;
  const text = JSON.stringify(browserActionToolView(record, store()));
  expect(text).not.toContain(encodeURIComponent(value));
  expect(text).not.toContain(value);
  expect(text).toContain("{{secret:pw}}");
});

test("secrets are held in memory only and clear removes them", () => {
  const s = store(); s.clear();
  expect(s.redact(value)).toBe(value);
  expect(() => s.resolve("{{secret:pw}}")).toThrow(SecretPlaceholderError);
});
