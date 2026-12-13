import { describe, expect, test } from "bun:test";

import { countFound, scrubPatterns } from "@agent-harness/plugin-secrets";

// Fake credentials are built in pieces so no scanner reads this file as a leak.
const alnum = (length: number): string => "aB3dE5gH7jK9mN1pQ2rS4tU6vW8xY0zC".repeat(4).slice(0, length);
const AWS = `AKIA${"IOSFODNN7EXAMPLE"}`;
const GITHUB = `ghp_${alnum(36)}`;
const JWT = `eyJ${alnum(12)}.eyJ${alnum(12)}.${alnum(20)}`;

describe("a known format is replaced whole", () => {
  test.each<[string, string, string]>([
    ["an AWS access key id", `id ${AWS} end`, "aws_access_key"],
    ["a GitHub token", `token ${GITHUB}`, "github_token"],
    ["a GitLab token", `glpat-${alnum(24)}`, "gitlab_token"],
    ["a Slack token", `xoxb-${"1234567890"}-${alnum(12)}`, "slack_token"],
    ["an Anthropic key", `sk-ant-${alnum(40)}`, "anthropic_key"],
    ["an OpenRouter key", `sk-or-v1-${alnum(40)}`, "openrouter_key"],
    ["an OpenAI key", `sk-proj-${alnum(40)}`, "openai_key"],
    ["a Stripe key", `sk_live_${alnum(24)}`, "stripe_key"],
    ["a Google API key", `AIza${alnum(35)}`, "google_api_key"],
    ["an npm token", `npm_${alnum(36)}`, "npm_token"],
    ["a JWT", `jwt ${JWT}`, "jwt"],
    ["a private key block", `-----BEGIN RSA PRIVATE KEY-----\n${alnum(60)}\n-----END RSA PRIVATE KEY-----`, "private_key"],
  ])("%s", (_name, text, kind) => {
    const scrubbed = scrubPatterns(text);
    expect(scrubbed.text).toContain(`[secret:detected:${kind}]`);
    expect(scrubbed.text).not.toContain(alnum(20));
    expect(scrubbed.found[kind as keyof typeof scrubbed.found]).toBe(1);
  });
});

describe("a name that says it is secret, with a value", () => {
  test.each<[string, string, string]>([
    ["an env line", `API_TOKEN=${alnum(24)}`, "API_TOKEN=[secret:detected:named_value]"],
    ["a prefixed name", `GITHUB_TOKEN: ${alnum(24)}`, "GITHUB_TOKEN: [secret:detected:named_value]"],
    ["a JSON field", `{"db_password": "${alnum(16)}"}`, `{"db_password": "[secret:detected:named_value]"}`],
    ["a camel-case name", `clientSecret = '${alnum(20)}'`, "clientSecret = '[secret:detected:named_value]'"],
    ["a bearer header", `Authorization: Bearer ${alnum(30)}`, "Authorization: Bearer [secret:detected:bearer]"],
    ["a URL password", `postgres://app:${alnum(14)}@db.test/x`, "postgres://app:[secret:detected:url_password]@db.test/x"],
  ])("%s", (_name, text, expected) => {
    expect(scrubPatterns(text).text).toBe(expected);
  });
});

describe("ordinary text is left alone", () => {
  test.each<[string, string]>([
    ["prose", "The token budget is large and the password policy is in the wiki."],
    ["a short value", "password: hunter2"],
    ["a placeholder", "API_KEY=changeme"],
    ["a count named like a token", "max_tokens: 4096"],
    ["an already scrubbed value", "TOKEN=[secret:env:TOKEN]"],
    ["a commit sha", "commit 54f3b4dc7a1b2c3d4e5f60718293a4b5c6d7e8f9"],
    ["a URL with no password", "https://user@example.test/path"],
  ])("%s", (_name, text) => {
    const scrubbed = scrubPatterns(text);
    expect(scrubbed.text).toBe(text);
    expect(countFound(scrubbed.found)).toBe(0);
  });

  test("a second pass changes nothing", () => {
    const once = scrubPatterns(`${AWS} and API_TOKEN=${alnum(24)}`).text;
    expect(scrubPatterns(once).text).toBe(once);
  });
});

test("counts every hit by kind", () => {
  const scrubbed = scrubPatterns(`${AWS}\n${GITHUB}\nAPI_TOKEN=${alnum(24)}\n${AWS}`);
  expect(scrubbed.found).toEqual({ aws_access_key: 2, github_token: 1, named_value: 1 });
  expect(countFound(scrubbed.found)).toBe(4);
});
