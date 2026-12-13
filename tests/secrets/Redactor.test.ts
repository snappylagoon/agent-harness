import { describe, expect, test } from "bun:test";

import { SecretRedactor } from "@agent-harness/plugin-secrets";

const KEY = "sk-live-abcdef123456";

describe("the redactor registers only values worth scrubbing", () => {
  test.each([
    ["7 characters", "abc1234", false],
    ["8 characters", "abcd1234", true],
    ["one repeated character", "aaaaaaaaaaaa", false],
    ["a placeholder", "changeme", false],
    ["a placeholder in capitals", "PASSWORD", false],
    ["11 digits", "12345678901", false],
    ["12 digits", "123456789012", true],
    ["a real key", KEY, true],
  ])("%s", (_name, value, accepted) => {
    expect(new SecretRedactor().register("n", value)).toBe(accepted);
  });
});

describe("scrub", () => {
  test("replaces a value with its name, and leaves other text alone", () => {
    const redactor = new SecretRedactor();
    redactor.register("env:K", KEY);
    expect(redactor.scrub(`the key is ${KEY}, twice ${KEY}`)).toBe("the key is [secret:env:K], twice [secret:env:K]");
    expect(redactor.scrub("nothing here")).toBe("nothing here");
    expect(new SecretRedactor().scrub(KEY)).toBe(KEY);
  });

  test.each([
    ["base64", Buffer.from(KEY).toString("base64")],
    ["base64 without padding", Buffer.from(KEY).toString("base64").replace(/=+$/, "")],
    ["base64url", Buffer.from(KEY).toString("base64url")],
    ["percent-encoded", encodeURIComponent("p@ss/w0rd+key=1")],
    ["JSON-escaped", JSON.stringify('q"uote\\slash-key1').slice(1, -1)],
  ])("catches the %s form", (_name, form) => {
    const redactor = new SecretRedactor();
    redactor.register("n", KEY);
    redactor.register("m", "p@ss/w0rd+key=1");
    redactor.register("j", 'q"uote\\slash-key1');
    expect(redactor.scrub(`x ${form} y`)).toMatch(/^x \[secret:[nmj]\] y$/);
  });

  test("a value that contains another is replaced whole, longest first", () => {
    const redactor = new SecretRedactor();
    redactor.register("short", "abcd-efgh");
    redactor.register("long", "abcd-efgh-ijkl");
    expect(redactor.scrub("a abcd-efgh-ijkl b abcd-efgh c")).toBe("a [secret:long] b [secret:short] c");
  });

  test("regex characters in a value are literal", () => {
    const redactor = new SecretRedactor();
    redactor.register("n", "a.b*c+d?e(f)[g]");
    expect(redactor.scrub("x a.b*c+d?e(f)[g] y axbbbcde")).toBe("x [secret:n] y axbbbcde");
  });

  test("a value registered later is scrubbed from then on", () => {
    const redactor = new SecretRedactor();
    redactor.register("a", "first-secret-1");
    expect(redactor.scrub("first-secret-1 second-secret-2")).toBe("[secret:a] second-secret-2");
    redactor.register("b", "second-secret-2");
    expect(redactor.scrub("first-secret-1 second-secret-2")).toBe("[secret:a] [secret:b]");
  });

  test("a 20 000 character text with 50 secrets is scrubbed well under 50 ms", () => {
    const redactor = new SecretRedactor();
    const values = Array.from({ length: 50 }, (_, index) => `secret-value-${String(index).padStart(4, "0")}-x`);
    values.forEach((value, index) => redactor.register(`n${index}`, value));
    const filler = "the quick brown fox jumps over the lazy dog. ";
    let text = "";
    for (let index = 0; text.length < 20_000; index += 1) {
      text += index % 40 === 0 ? `${values[index % 50]} ` : filler;
    }
    redactor.scrub(text);
    const started = performance.now();
    const out = redactor.scrub(text);
    expect(performance.now() - started).toBeLessThan(50);
    expect(values.some((value) => out.includes(value))).toBe(false);
  });
});
