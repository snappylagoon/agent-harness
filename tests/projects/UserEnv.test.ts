import { describe, expect, test } from "bun:test";

import { NO_PROMPT_ENV, parseRegistryQuery, userEnvironment } from "@agent-harness/plugin-projects";

describe("userEnvironment", () => {
  test.each(["AGENT_HARNESS_TOKEN", "AGENT_HARNESS_DATA", "OPENAI_API_KEY", "GITHUB_TOKEN", "MY_SECRET", "AWS_REGION", "DB_PASSWORD"])("strips %s", (name) => {
    const env = userEnvironment({ platform: "linux", source: { PATH: "/bin", [name]: "x" } });
    expect(env[name]).toBeUndefined();
    expect(env["PATH"]).toBe("/bin");
  });

  test("adds the no-prompt flags, even over a source value", () => {
    const env = userEnvironment({ platform: "linux", source: { GIT_TERMINAL_PROMPT: "1" } });
    expect(env).toMatchObject(NO_PROMPT_ENV);
    expect(NO_PROMPT_ENV).toEqual({ GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GH_PROMPT_DISABLED: "1" });
  });

  test("windows: rebuilds Path and profile folders from the registry for a wiped env", () => {
    const registry: Record<string, Record<string, string>> = {
      "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment": { Path: "C:\\Tools", TEMP: "%SystemRoot%\\Temp" },
      "HKCU\\Environment": { Path: "%USERPROFILE%\\bin", GITHUB_TOKEN: "secret" },
      "HKCU\\Volatile Environment": { APPDATA: "C:\\Users\\me\\AppData\\Roaming" },
    };
    const env = userEnvironment({ platform: "win32", source: { SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\me" }, readRegistry: (key) => registry[key] ?? {}, home: "C:\\Users\\me" });
    expect(env["Path"]).toContain("C:\\Tools");
    expect(env["Path"]).toContain("C:\\Users\\me\\bin");
    expect(env["APPDATA"]).toBe("C:\\Users\\me\\AppData\\Roaming");
    expect(env["LOCALAPPDATA"]).toBe("C:\\Users\\me\\AppData\\Local");
    expect(env["HOME"]).toBe("C:\\Users\\me");
    expect(env["GITHUB_TOKEN"]).toBeUndefined();
  });

  test("parses reg query output", () => {
    expect(parseRegistryQuery("HKCU\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin\r\n    TEMP    REG_SZ    C:\\t\r\n")).toEqual({ Path: "%USERPROFILE%\\bin", TEMP: "C:\\t" });
  });
});
