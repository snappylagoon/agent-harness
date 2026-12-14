import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { browserAcceptanceArguments } from "../fixtures/browser-acceptance/Arguments";
const directory = resolve(".tmp/browser-acceptance-arguments"), data = resolve(".tmp/browser-acceptance-data");
test("fixed cleanup probe aliases are consumed while actual Serve arguments retain exact identity", () => {
  expect(browserAcceptanceArguments(["--data", data, "--browser-acceptance-mode", "cleanup_probe", "--browser-acceptance-dir", directory, "--port", "0"])).toEqual({ argv: ["--data", data, "--port", "0"], probeDirectory: directory, dataDirectory: data });
});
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
