import { afterAll, describe, expect, test } from "bun:test";
import { HARNESS_PREFIX } from "@agent-harness/protocol";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { cli } from "./Support";

// A token is never printed: not in output, not in an error, not with --verbose, not by the config commands.

const TOKEN = "agha_secret_token_9f8e7d6c5b4a";
const seen: { path: string; authorization: string | null }[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch(request) {
    const path = new URL(request.url).pathname;
    seen.push({ path, authorization: request.headers.get("authorization") });
    if (path === `${HARNESS_PREFIX}/whoami`) {
      return Response.json({ ok: true, data: { caller: { id: "ann", name: null, kind: "user" }, tenant: "default" } });
    }
    // a server that echoes what it was given back in its error
    return Response.json({ ok: false, error: { code: "unauthenticated", message: `the token ${request.headers.get("authorization")} was refused`, details: null } }, { status: 401 });
  },
});
afterAll(() => void server.stop(true));
const URL_ = `http://127.0.0.1:${server.port}`;

describe("tokens stay out of everything the program writes", () => {
  test("the token is sent to the server and printed nowhere, --verbose included", async () => {
    const { code, out, err } = await cli(["whoami", "--verbose", "--url", URL_, "--token", TOKEN], { real: true });
    expect(code).toBe(0);
    expect(seen.at(-1)).toEqual({ path: `${HARNESS_PREFIX}/whoami`, authorization: `Bearer ${TOKEN}` });
    expect(err).toContain("-> 200");
    expect(err).toContain("token set (from --token)");
    expect(out + err).not.toContain(TOKEN);
  });

  test("a server that echoes the token in its error does not get it printed", async () => {
    const { code, err } = await cli(["files", "ls", "ses_1", "--verbose", "--json", "--url", URL_, "--token", TOKEN], { real: true });
    expect(code).toBe(4);
    expect(err).toContain("Bearer ***");
    expect(err).not.toContain(TOKEN);
  });

  test("the token from the environment is hidden the same way", async () => {
    const { err } = await cli(["files", "ls", "ses_1", "--url", URL_], { real: true, env: { AGENT_HARNESS_TOKEN: TOKEN } });
    expect(err).toContain("***");
    expect(err).not.toContain(TOKEN);
  });

  test("a stored token is in the file (readable by its owner only) and in no output of the profile commands", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "agha-secret-")), "config.json");
    const env = { AGENT_HARNESS_CONFIG: path };
    const set = await cli(["profile", "set", "p", "--url", URL_, "--token", TOKEN], { env });
    expect(readFileSync(path, "utf8")).toContain(TOKEN);
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o077).toBe(0);
    }
    const outputs = [set, ...(await Promise.all([["profile", "ls"], ["profile", "show"], ["profile", "ls", "--json"], ["profile", "show", "--json"], ["--help"]].map((argv) => cli(argv, { env }))))];
    for (const ran of outputs) {
      expect(ran.out + ran.err).not.toContain(TOKEN);
    }
    expect((await cli(["profile", "show"], { env })).out).toContain("set (from profile p)");
  });
});
