import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

import { parseCloneUrl, redactUrl } from "@agent-harness/plugin-projects";

const local = resolve("some", "dir", "repo.git");

describe("parseCloneUrl", () => {
  const accepted: readonly [string, string][] = [
    ["https://github.com/acme/tool.git", "tool"],
    ["https://github.com/acme/tool", "tool"],
    ["ssh://git@host.example:2222/acme/tool.git", "tool"],
    ["git@github.com:acme/tool.git", "tool"],
    [local, "repo"],
  ];
  for (const [url, repoName] of accepted) {
    test(`accepts ${url}`, () => {
      expect(parseCloneUrl(url)).toEqual({ url, repoName });
    });
  }

  const refused = ["", "http://github.com/a/b.git", "file:///tmp/x", "git://host/a/b.git", "ext::sh -c touch% /tmp/x", "ext::x", "--upload-pack=x", "-oProxy=x", "https://host/a b", "https://host/a\nb", "relative/path", "https://host/"];
  for (const url of refused) {
    test(`refuses ${JSON.stringify(url)}`, () => {
      expect(parseCloneUrl(url)).toBeNull();
    });
  }
});

describe("redactUrl", () => {
  const cases: readonly [string, string][] = [
    ["https://user:tok3n@github.com/a/b.git", "https://github.com/a/b.git"],
    ["fatal: unable to access 'https://x-token:abc@host/a/b.git/': refused", "fatal: unable to access 'https://host/a/b.git/': refused"],
    ["https://host/a/b.git?token=abc", "https://host/a/b.git"],
    ["git@github.com:a/b.git", "git@github.com:a/b.git"],
  ];
  for (const [text, out] of cases) {
    test(`${text}`, () => {
      expect(redactUrl(text)).toBe(out);
    });
  }
});
