import { describe, expect, test } from "bun:test";

import { pluginOfScript, pluginOfStack } from "@agent-harness/app/modules/Attribution";

// Which plugin an uncaught error belongs to, from the address of the script that threw.

describe("module attribution", () => {
  test.each([
    ["the Windows origin", "http://agh-ui.localhost/pomodoro/module.js", "pomodoro"],
    ["the scheme origin", "agh-ui://localhost/pomodoro/module.js", "pomodoro"],
    ["a file in a folder", "http://agh-ui.localhost/my-plugin_2/dist/module.js", "my-plugin_2"],
    ["a query string", "http://agh-ui.localhost/pomodoro/module.js?v=0123abcd", "pomodoro"],
    ["a foreign script", "https://example.com/pomodoro/module.js", null],
    ["a script of the app", "http://tauri.localhost/assets/index.js", null],
    ["no address", "", null],
    ["nothing", undefined, null],
  ])("a script address: %s", (_name, url, plugin) => {
    expect(pluginOfScript(url)).toBe(plugin);
  });

  test("a stack names the first plugin script in it", () => {
    const stack = "Error: boom\n    at tick (http://agh-ui.localhost/pomodoro/module.js:10:5)\n    at run (http://tauri.localhost/assets/index.js:1:1)";
    expect(pluginOfStack(stack)).toBe("pomodoro");
    expect(pluginOfStack(undefined)).toBeNull();
  });
});
