import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentError } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";

import { EXIT, classOf } from "@agent-harness/cli";

import { SERVER, cli } from "./Support";

const TOKEN = SERVER[3];

describe("exit codes by error class", () => {
  test.each([
    ["session_not_found", EXIT.notFound],
    ["file_not_found", EXIT.notFound],
    ["unauthenticated", EXIT.auth],
    ["token_scope_forbidden", EXIT.auth],
    ["session_forbidden", EXIT.refused],
    ["turn_running", EXIT.refused],
    ["idempotency_conflict", EXIT.refused],
    ["invalid_input", EXIT.invalid],
    ["invalid_params", EXIT.invalid],
    ["not_implemented", EXIT.unsupported],
    ["method_not_found", EXIT.unsupported],
    ["protocol_version_unsupported", EXIT.unsupported],
    ["network_error", EXIT.network],
    ["heartbeat_timeout", EXIT.network],
    ["internal_error", EXIT.failure],
    ["something_unheard_of", EXIT.failure],
  ] as const)("%s exits %i", async (code, expected) => {
    const { code: exit, err } = await cli(["sessions", "show", "ses_1", ...SERVER], { script: { "sessions.get": fail(code, "it went wrong") } });
    expect(exit).toBe(expected);
    expect(err).toBe(`error: it went wrong (${code})\n`);
  });

  test("a status the server sent decides when the code is not in the table", () => {
    expect(classOf(new AgentError({ code: "weird", message: "m", status: 404 }))).toBe("notFound");
    expect(classOf(new AgentError({ code: "weird", message: "m", status: 403 }))).toBe("refused");
    expect(classOf(new Error("boom"))).toBe("failure");
  });

  test.each([[408, "network"], [503, "network"], [504, "network"], [429, "refused"]] as const)("HTTP %i is class %s", (status, expected) => {
    expect(classOf(new AgentError({ code: "weird", message: "m", status }))).toBe(expected);
  });

  test("--json puts the error on standard error as one document, and standard output stays empty", async () => {
    const { code, out, err } = await cli(["sessions", "show", "ses_1", "--json", ...SERVER], { script: { "sessions.get": fail("session_not_found", "No such session", { session_id: "ses_1" }) } });
    expect(code).toBe(5);
    expect(out).toBe("");
    expect(JSON.parse(err)).toEqual({ error: { code: "session_not_found", message: "No such session", details: { session_id: "ses_1" }, status: null, requestId: null, exit: 5 } });
  });

  test("a usage error exits 2 and no server is asked", async () => {
    const { code, err, fake } = await cli(["sessions", "ls", "--nope", ...SERVER]);
    expect(code).toBe(2);
    expect(err).toContain("unknown flag --nope");
    expect(fake.calls).toEqual([]);
  });

  test("a stream that fails after it began is an error with its class", async () => {
    const script = { "sessions.create": { session: { id: "s" }, timeline: {}, created: true }, "turns.start": { request: {}, turn: { id: "t" }, queued: false, waitingOn: null, created: true } };
    const { code } = await cli(["run", "x", ...SERVER], { script, streams: { "turns.follow": () => (async function* () { throw { code: "turn_not_found", message: "gone", details: null }; })() } });
    expect(code).toBe(EXIT.notFound);
  });
});

describe("profiles and settings", () => {
  const file = (): string => join(mkdtempSync(join(tmpdir(), "agha-cfg-")), "config.json");

  test("a profile gives the server and the token; a flag beats the environment, the environment beats the profile", async () => {
    const path = file();
    expect((await cli(["profile", "set", "work", "--url", "http://profile.test", "--token-env", "WORK_TOKEN"], { env: { AGENT_HARNESS_CONFIG: path } })).code).toBe(0);
    const show = async (argv: string[], env: Record<string, string> = {}) =>
      (await cli(["profile", "show", "--json", ...argv], { env: { AGENT_HARNESS_CONFIG: path, WORK_TOKEN: "t_from_profile_env", ...env } })).json() as { url: string; token: string; profile: string };
    expect(await show([])).toMatchObject({ profile: "work", url: "http://profile.test", token: "set (from WORK_TOKEN (profile work))" });
    expect(await show([], { AGENT_HARNESS_URL: "http://env.test" })).toMatchObject({ url: "http://env.test" });
    expect(await show(["--url", "http://flag.test"], { AGENT_HARNESS_URL: "http://env.test" })).toMatchObject({ url: "http://flag.test" });
    expect(await show([], { AGENT_HARNESS_TOKEN: "t_env_wins_over_profile_env" })).toMatchObject({ token: "set (from AGENT_HARNESS_TOKEN)" });
  });

  test("profile ls, use and rm", async () => {
    const env = { AGENT_HARNESS_CONFIG: file() };
    for (const name of ["a", "b"]) {
      await cli(["profile", "set", name, "--url", `http://${name}.test`], { env });
    }
    expect(((await cli(["profile", "ls", "--json"], { env })).json() as { name: string; default: boolean }[]).map((p) => [p.name, p.default])).toEqual([["a", true], ["b", false]]);
    await cli(["profile", "use", "b"], { env });
    await cli(["profile", "rm", "a", "--yes"], { env });
    expect(((await cli(["profile", "ls", "--json"], { env })).json() as { name: string; default: boolean }[]).map((p) => [p.name, p.default])).toEqual([["b", true]]);
    expect((await cli(["profile", "use", "zzz"], { env })).code).toBe(2);
  });

  test("with no server named anywhere the error says how to name one; an unreachable one is a network error", async () => {
    const none = await cli(["whoami"], { real: true });
    expect([none.code, none.err]).toEqual([2, expect.stringContaining("no server: pass --url")]);
    const down = await cli(["whoami", "--url", "http://127.0.0.1:1", "--token", TOKEN], { real: true });
    expect(down.code).toBe(EXIT.network);
    expect(down.err).not.toContain(TOKEN);
  });

  test("an unreadable config file is a usage error that names the file", async () => {
    const path = file();
    writeFileSync(path, "{ not json");
    const { code, err } = await cli(["whoami"], { env: { AGENT_HARNESS_CONFIG: path } });
    expect(code).toBe(2);
    expect(err).toContain(path);
    expect(readFileSync(path, "utf8")).toBe("{ not json");
  });

  test("the token is never part of an error line", async () => {
    const { err } = await cli(["whoami", ...SERVER], { script: { "meta.whoami": fail("unauthenticated", `bad token ${TOKEN}`) } });
    expect(err).not.toContain(TOKEN);
    expect(err).toContain("bad token ***");
  });
});
