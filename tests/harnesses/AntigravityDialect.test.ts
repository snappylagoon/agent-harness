/** The Antigravity dialect: argv, env rules, version gate, and a scripted `agy acp` peer. */
import { describe, expect, test } from "bun:test";
import { createScriptedAcpPeer, step, type PeerStep } from "../../packages/acp/src/testing";
import {
  ANTIGRAVITY_DIALECT,
  AcpClient,
  AcpEnvName,
  antigravityArgv,
  antigravityDialect,
  antigravityVersionGate,
  type AcpClientOptions,
} from "@agent-harness/harnesses";

const ambient = {
  PATH: "/bin",
  HOME: "/home/p",
  ANTHROPIC_API_KEY: "a",
  OPENAI_API_KEY: "o",
  GEMINI_API_KEY: "g",
  GOOGLE_API_KEY: "k",
  XAI_API_KEY: "x",
  DATABASE_URL: "postgres://secret",
};

describe("Antigravity dialect", () => {
  test.each([
    ["no directory", undefined, ["acp"]],
    ["null", null, ["acp"]],
    ["empty", "", ["acp"]],
    ["a directory", "/g", ["acp", "--gemini-dir", "/g"]],
  ])("argv with %s", (_n, dir, expected) => {
    expect(antigravityArgv(dir)).toEqual(expected);
    expect(antigravityDialect(dir).argv).toEqual(expected);
  });

  test("the constant dialect: agy, no key route, no authenticate, no fs or terminal", () => {
    expect(ANTIGRAVITY_DIALECT.executable).toBe("agy");
    expect(ANTIGRAVITY_DIALECT.argv).toEqual(["acp"]);
    expect(ANTIGRAVITY_DIALECT.apiKeyEnv).toBeNull();
    expect(ANTIGRAVITY_DIALECT.authenticateMethodId).toBeNull();
    const caps = ANTIGRAVITY_DIALECT.initializeParams().clientCapabilities;
    expect(caps?.terminal).toBe(false);
    expect(caps?.fs).toEqual({ readTextFile: false, writeTextFile: false });
  });

  test("no ambient key reaches the child, even when a value is passed", () => {
    for (const env of [ANTIGRAVITY_DIALECT.env(ambient), ANTIGRAVITY_DIALECT.env(ambient, "secret")]) {
      expect(env.PATH).toBe("/bin");
      for (const name of [AcpEnvName.AnthropicApiKey, AcpEnvName.OpenAiApiKey, "GEMINI_API_KEY", "GOOGLE_API_KEY", AcpEnvName.XaiApiKey, "DATABASE_URL"]) {
        expect(env[name]).toBeUndefined();
      }
      expect(Object.values(env)).not.toContain("secret");
    }
  });

  test.each([
    ["below the minimum", "0.0.9", true],
    ["equal", "0.1.0", false],
    ["newer", "0.2.0", false],
    ["absent", undefined, false],
    ["unparsable", "dev", false],
  ])("version gate: %s", (_n, version, refused) => {
    const gate = ANTIGRAVITY_DIALECT.versionGate({ protocolVersion: 1, agentInfo: version === undefined ? undefined : { name: "agy", version } });
    expect(gate !== null).toBe(refused);
    expect(antigravityVersionGate(version) !== null).toBe(refused);
  });
});

describe("AcpClient over a scripted agy", () => {
  const INIT = { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: "agy", version: "0.1.0" } };
  const handlers = (answer: "ao" | "ro") => ({
    onUpdate: () => undefined,
    onPermission: async () => ({ outcome: { outcome: "selected" as const, optionId: answer } }),
    onTurnLost: () => undefined,
  });
  const open = (script: PeerStep[], answer: "ao" | "ro" = "ao") => {
    const { peer, duplex } = createScriptedAcpPeer({ role: "agent", script });
    const options: AcpClientOptions = { dialect: ANTIGRAVITY_DIALECT, cwd: "/work", handlers: handlers(answer) };
    return { peer, client: AcpClient.over(duplex, options) };
  };
  const base = (init: unknown = INIT): PeerStep[] => [
    step.expect("initialize", { protocolVersion: 1, clientCapabilities: { terminal: false } }, { reply: init }),
    step.expect("session/new", { cwd: "/work", mcpServers: [] }, { reply: { sessionId: "s1" } }),
  ];
  const ask = step.request(
    "session/request_permission",
    {
      sessionId: "s1",
      toolCall: { toolCallId: "c1", title: "Write", kind: "edit" },
      options: [
        { optionId: "ao", name: "Allow", kind: "allow_once" },
        { optionId: "ro", name: "Reject", kind: "reject_once" },
      ],
    },
    { result: { outcome: { outcome: "selected", optionId: "ao" } } },
  );
  const askReject = { ...ask, result: { outcome: { outcome: "selected", optionId: "ro" } } } as PeerStep;
  const PROMPT = step.expect("session/prompt", { sessionId: "s1" }, { label: "p" });
  const END = step.reply({ stopReason: "end_turn" }, "p");
  const chunk = step.notify("session/update", { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } } });

  test.each([
    ["allowed", ask, "ao"],
    ["denied", askReject, "ro"],
  ] as const)("permission %s, no authenticate call", async (_n, request, answer) => {
    const { peer, client } = open([...base(), PROMPT, chunk, request, END], answer);
    await client.open();
    expect(await client.prompt("t1", "go")).toEqual({ kind: "stopped", stopReason: "end_turn" });
    await peer.done();
    await client.close();
  });

  test("cancel is a notification", async () => {
    const { peer, client } = open([...base(), PROMPT, step.expect("session/cancel", { sessionId: "s1" }), step.reply({ stopReason: "cancelled" }, "p")]);
    await client.open();
    const turn = client.prompt("t1", "go");
    await Bun.sleep(20);
    client.cancel("t1");
    expect(await turn).toEqual({ kind: "stopped", stopReason: "cancelled" });
    await peer.done();
    await client.close();
  });

  test("an old version is refused before any session", async () => {
    const { client } = open([step.expect("initialize", {}, { reply: { ...INIT, agentInfo: { name: "agy", version: "0.0.1" } } })]);
    await expect(client.open()).rejects.toThrow(/older than/);
  });
});
