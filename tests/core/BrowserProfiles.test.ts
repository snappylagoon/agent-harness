import { expect, test } from "bun:test";

import { BrowserAccessProfileMode, browserProfileSlug } from "@agent-harness/core";
import { browserProfileRevision } from "@agent-harness/core/BrowserProfileRevision";

const base = { name: "News", description: "reading", mode: BrowserAccessProfileMode.AllowList, patterns: ["a.com"] };

test.each([
  ["News & Blogs!", "news-blogs"],
  ["  Ünï  ", "n"],
  ["!!!", ""],
])("the slug of %j is %j", (name, slug) => {
  expect(browserProfileSlug(name)).toBe(slug);
});

test("the revision is 12 hex characters and moves only with the content", () => {
  const revision = browserProfileRevision(base);
  expect(revision).toMatch(/^[0-9a-f]{12}$/);
  expect(browserProfileRevision({ ...base })).toBe(revision);
  for (const changed of [{ name: "Other" }, { description: "x" }, { mode: BrowserAccessProfileMode.DenyList }, { patterns: ["b.com"] }]) {
    expect(browserProfileRevision({ ...base, ...changed })).not.toBe(revision);
  }
});
