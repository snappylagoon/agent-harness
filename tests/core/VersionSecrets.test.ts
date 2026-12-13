import { describe, expect, test } from "bun:test";

import { REDACTED, scrubMcpEnvValue, scrubMcpHeaders, scrubText, scrubUrl } from "@agent-harness/core/versions/index";

describe("scrubText", () => {
  test.each([
    ["a key pair", "api_key: sk-live-123", "api_key: <redacted>"],
    ["a quoted json pair", '{"password": "hunter2"}', '{"password": "<redacted>"}'],
    ["a bearer value", "Authorization header is Bearer abc.def", "Authorization header is Bearer <redacted>"],
    ["a high-entropy token", "use Zx9Kq2mP7vLw4TnR8sBd3FgH6 here", "use <redacted> here"],
    ["a reference", "token: secret:env:GITHUB_TOKEN", "token: secret:env:GITHUB_TOKEN"],
    ["a plain slug", "long-readable-kebab-case-name-here", "long-readable-kebab-case-name-here"],
  ])("%s", (_name, text, expected) => {
    expect(scrubText(text).text).toBe(expected);
  });
});

describe("MCP helpers", () => {
  test.each([
    ["a literal env value", "abc123", REDACTED],
    ["an env reference", "secret:env:NAME", "secret:env:NAME"],
  ])("env: %s", (_name, value, expected) => {
    expect(scrubMcpEnvValue(value).text).toBe(expected);
  });

  test("headers keep the allowlist and references only", () => {
    const { headers, redacted } = scrubMcpHeaders({ Accept: "application/json", Authorization: "Bearer x", "X-Api-Key": "secret:env:K", "X-Other": "v" });
    expect(headers).toEqual({ Accept: "application/json", Authorization: REDACTED, "X-Api-Key": "secret:env:K", "X-Other": REDACTED });
    expect(redacted).toBe(true);
  });

  test("a url loses userinfo and query", () => {
    expect(scrubUrl("https://u:p@host.example/mcp?token=abc#x")).toEqual({ text: "https://host.example/mcp", redacted: true });
  });
});
