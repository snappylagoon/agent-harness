import { expect, test } from "bun:test";
import { browserAllowedDomains, domainAllows } from "@agent-harness/core";

test.each<[string, string[] | undefined, string, boolean]>([
  ["absent list allows every origin", undefined, "https://any.example", true],
  ["exact host", ["example.com"], "https://example.com", true],
  ["exact host does not cover a subdomain", ["example.com"], "https://www.example.com", false],
  ["wildcard covers a subdomain", ["*.example.com"], "https://www.example.com", true],
  ["wildcard covers a deeper subdomain", ["*.example.com"], "https://a.b.example.com", true],
  ["wildcard does not cover the root", ["*.example.com"], "https://example.com", false],
  ["wildcard does not cover a lookalike suffix", ["*.example.com"], "https://badexample.com", false],
  ["other host", ["example.com"], "https://other.example", false],
  ["redirect out of the list", ["example.com", "*.example.org"], "https://tracker.evil.test", false],
  ["a port does not change the host", ["example.com"], "https://example.com:8443", true],
  ["an IP origin is outside any list", ["example.com"], "http://93.184.216.34", false],
  ["any listed entry may match", ["a.test", "b.test"], "https://b.test", true],
  ["unparseable origin", ["example.com"], "not an origin", false],
])("domainAllows: %s", (_name, list, origin, expected) => {
  expect(domainAllows(list, origin)).toBe(expected);
});

test("browserAllowedDomains keeps an absent list absent", () => {
  expect(browserAllowedDomains(undefined)).toBeUndefined();
});
test("browserAllowedDomains accepts hostnames and wildcards", () => {
  expect(browserAllowedDomains(["example.com", "*.example.org"])).toEqual(["example.com", "*.example.org"]);
});
test.each([
  ["empty list", []], ["uppercase", ["Example.com"]], ["IPv4", ["93.184.216.34"]], ["wildcard IP", ["*.93.184"]], ["port", ["example.com:8443"]],
  ["scheme", ["https://example.com"]], ["path", ["example.com/a"]], ["single label", ["localhost"]], ["bare wildcard", ["*.com"]], ["duplicate", ["a.test", "a.test"]],
  ["not an array", "example.com"], ["too many", Array.from({ length: 33 }, (_, n) => `h${n}.test`)],
])("browserAllowedDomains refuses %s", (_name, value) => {
  expect(() => browserAllowedDomains(value)).toThrow();
});
