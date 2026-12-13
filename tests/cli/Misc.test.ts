import { describe, expect, test } from "bun:test";

import { CLIENT_ERROR_CODES } from "@agent-harness/client-sdk";
import { fail } from "@agent-harness/client-sdk/testing";

import { VERSION } from "@agent-harness/cli";

import { SERVER, cli } from "./Support";

describe("small commands", () => {
  test("--version prints the version", async () => {
    expect(await cli(["--version"])).toMatchObject({ code: 0, out: `${VERSION}\n` });
  });

  test("config keys prints the keys", async () => {
    const { code, out, fake } = await cli(["config", "keys", ...SERVER], { script: { "config.keys": { keys: ["generation.text.model"], hostKeys: ["host.tenant"] } } });
    expect(code).toBe(0);
    expect(out).toBe("generation.text.model\nhost.tenant\n");
    expect(fake.calls.map((c) => c.method)).toEqual(["config.keys"]);
  });

  test("an aborted call exits 130", async () => {
    const { code } = await cli(["sessions", "ls", ...SERVER], { script: { "sessions.list": fail(CLIENT_ERROR_CODES.aborted, "aborted") } });
    expect(code).toBe(130);
  });
});
