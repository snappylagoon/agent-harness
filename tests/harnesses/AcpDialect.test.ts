/** The Grok dialect: argv, authenticate id, initialize capabilities and the environment rules. */
import { describe, expect, test } from "bun:test";
import { AcpAuthMethodId, AcpEnvName, GROK_DIALECT } from "@agent-harness/harnesses";

const ambient = {
  PATH: "/bin",
  HOME: "/home/p",
  USERPROFILE: "C:/Users/p",
  ANTHROPIC_API_KEY: "ambient-anthropic",
  OPENAI_API_KEY: "ambient-openai",
  XAI_API_KEY: "ambient-xai",
  DATABASE_URL: "postgres://secret",
};

describe("Grok dialect", () => {
  test("starts `grok agent stdio` and signs in with the cached token", () => {
    expect(GROK_DIALECT.executable).toBe("grok");
    expect(GROK_DIALECT.argv).toEqual(["agent", "stdio"]);
    expect(GROK_DIALECT.authenticateMethodId).toBe(AcpAuthMethodId.CachedToken);
  });

  test("initialize advertises no file system and no terminal", () => {
    const caps = GROK_DIALECT.initializeParams().clientCapabilities;
    expect(caps?.terminal).toBe(false);
    expect(caps?.fs).toEqual({ readTextFile: false, writeTextFile: false });
  });

  test("the person's own login: no key of any kind reaches the child", () => {
    const env = GROK_DIALECT.env(ambient);
    expect(env.PATH).toBe("/bin");
    for (const name of [AcpEnvName.AnthropicApiKey, AcpEnvName.OpenAiApiKey, AcpEnvName.XaiApiKey, "DATABASE_URL"]) {
      expect(env[name]).toBeUndefined();
    }
  });

  test("an API-key route sets only the resolved XAI key, never the ambient one", () => {
    const env = GROK_DIALECT.env(ambient, "resolved-secret");
    expect(env[AcpEnvName.XaiApiKey]).toBe("resolved-secret");
    expect(env[AcpEnvName.AnthropicApiKey]).toBeUndefined();
    expect(env[AcpEnvName.OpenAiApiKey]).toBeUndefined();
  });

  test("the key is never in argv", () => {
    expect(JSON.stringify(GROK_DIALECT.argv)).not.toContain("secret");
    expect(GROK_DIALECT.argv.some((a) => a.includes("XAI"))).toBe(false);
  });
});
