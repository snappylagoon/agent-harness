import { describe, expect, test } from "bun:test";

import { forbidsFraming } from "@agent-harness/app/features/browser/Framing";
import type { FrameHeader } from "@agent-harness/app/features/browser/Framing";

// The rule behind the Browser pane's blocked notice: a page that refuses framing still fires the iframe's `load`, so the response headers decide.

const APP = "http://tauri.localhost";
const h = (name: string, value: string): FrameHeader => [name, value];

describe("forbidsFraming", () => {
  test.each([
    ["no headers", [], false],
    ["X-Frame-Options DENY", [h("x-frame-options", "DENY")], true],
    ["X-Frame-Options SAMEORIGIN (the app is another origin)", [h("X-Frame-Options", "sameorigin")], true],
    ["X-Frame-Options in a list", [h("x-frame-options", "ALLOW-FROM x, DENY")], true],
    ["X-Frame-Options ALLOW-FROM alone (obsolete, ignored)", [h("x-frame-options", "ALLOW-FROM http://tauri.localhost")], false],
    ["CSP frame-ancestors 'none'", [h("content-security-policy", "default-src 'self'; frame-ancestors 'none'")], true],
    ["CSP frame-ancestors 'self'", [h("content-security-policy", "frame-ancestors 'self'")], true],
    ["CSP frame-ancestors another origin", [h("content-security-policy", "frame-ancestors https://example.com")], true],
    ["CSP frame-ancestors *", [h("content-security-policy", "frame-ancestors *")], false],
    ["CSP frame-ancestors the app origin", [h("content-security-policy", "frame-ancestors http://tauri.localhost")], false],
    ["CSP frame-ancestors the http scheme", [h("content-security-policy", "frame-ancestors http:")], false],
    ["CSP without frame-ancestors", [h("content-security-policy", "default-src 'self'")], false],
    ["one refusing header among others", [h("content-type", "text/html"), h("x-frame-options", "DENY")], true],
  ] as const)("%s", (_name, headers, forbidden) => {
    expect(forbidsFraming(headers, APP)).toBe(forbidden);
  });
});
