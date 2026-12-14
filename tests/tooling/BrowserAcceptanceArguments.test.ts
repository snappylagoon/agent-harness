import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { browserAcceptanceArguments } from "../fixtures/browser-acceptance/Arguments";
const directory = resolve(".tmp/browser-acceptance-arguments"), data = resolve(".tmp/browser-acceptance-data");
test("fixed cleanup probe aliases are consumed while actual Serve arguments retain exact identity", () => {
  expect(browserAcceptanceArguments(["--data", data, "--browser-acceptance-mode", "cleanup_probe", "--browser-acceptance-dir", directory])).toEqual({ argv: ["--data", data], fixture: { mode: "cleanup_probe", directory }, dataDirectory: data });
});
const config = resolve(directory, "configuration.json"), modelArgs = ["--data", data, "--browser-acceptance-mode", "model", "--browser-acceptance-dir", directory, "--browser-acceptance-config", config];
test.each(["--plugins", "--host", "--port"])("cleanup fixture also refuses extra Serve configuration %s", flag => { expect(() => browserAcceptanceArguments(["--data", data, "--browser-acceptance-mode", "cleanup_probe", "--browser-acceptance-dir", directory, flag, "unapproved"])).toThrow(); });
test("fixed model aliases consume the exact captured configuration child without forwarding provider arguments", () => {
  expect(browserAcceptanceArguments(modelArgs)).toEqual({ argv: ["--data", data], fixture: { mode: "model", directory, configuration: config }, dataDirectory: data });
});
test.each([
  [...modelArgs, "--port", "0"], [...modelArgs, "--plugins", "other.yaml"], [...modelArgs, "--agent-model", "other:model"],
  [...modelArgs, "--browser-acceptance-config", config], modelArgs.map(value => value === config ? resolve(directory, "outside.json") : value),
  ["--browser-acceptance-mode", "cleanup_probe", "--browser-acceptance-dir", directory, "--browser-acceptance-config", config],
].map(args => ({ args })))("model activation refuses extra or mismatched authority-bearing arguments: %j", ({ args }) => { expect(() => browserAcceptanceArguments(args)).toThrow(); });
test.each([
  ["--browser-acceptance-mode", "model", "--browser-acceptance-dir", directory],
  ["--browser-acceptance-mode", "cleanup_probe"],
  ["--browser-acceptance-dir", directory],
  ["--browser-acceptance-mode", "cleanup_probe", "--browser-acceptance-dir", "relative"],
  ["--browser-acceptance-mode", "cleanup_probe", "--browser-acceptance-mode", "cleanup_probe", "--browser-acceptance-dir", directory],
  ["--browser-acceptance-mode=cleanup_probe", "--browser-acceptance-dir", directory],
  ["--browser-acceptance-env", "forged"],
  ["--browser-acceptance-dir", "--data", data],
  ["--data", data, "--data", resolve(".tmp/replacement")],
].map(args => ({ args })))("malformed or broadened fixture aliases refuse before Serve: %j", ({ args }) => { expect(() => browserAcceptanceArguments(args)).toThrow(); });
