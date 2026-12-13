import { describe, expect, test } from "bun:test";

import { EXIT } from "@agent-harness/cli";
import type { Script } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";

// `agha notifications`: the wire params each command sends and what it prints.

const row = { id: "ntf_1", kind: "approval_needed", title: "Approval needed", session_id: "ses_1", created_at: "2026-12-10T10:00:00.000Z", seen_at: null, dismissed_at: null };

type Seen = { method: string; params: unknown }[];

const scripted = (seen: Seen): Script =>
  Object.fromEntries(
    ["notifications.list", "notifications.mark_seen", "notifications.dismiss", "notifications.settings.get", "notifications.settings.set"].map((method) => [
      method,
      (_: unknown, request: { params: unknown }) => {
        seen.push({ method, params: request.params });
        return method === "notifications.list" ? { items: [row], unseen_count: 1 } : method === "notifications.mark_seen" ? { marked: 1 } : method === "notifications.dismiss" ? { dismissed: 1 } : { preferences: { turn_finished: { inbox: true, os: false } } };
      },
    ]),
  ) as unknown as Script;

describe("notifications", () => {
  test.each([
    { argv: ["list"], method: "notifications.list", params: { include_seen: false }, out: "Approval needed" },
    { argv: ["list", "--all", "--limit", "5"], method: "notifications.list", params: { include_seen: true, limit: 5 }, out: "unseen 1" },
    { argv: ["seen", "ntf_1"], method: "notifications.mark_seen", params: { ids: ["ntf_1"] }, out: "marked 1" },
    { argv: ["seen", "--all"], method: "notifications.mark_seen", params: { all: true }, out: "marked 1" },
    { argv: ["dismiss", "ntf_1"], method: "notifications.dismiss", params: { ids: ["ntf_1"] }, out: "dismissed 1" },
    { argv: ["settings"], method: "notifications.settings.get", params: {}, out: "turn_finished" },
    { argv: ["settings", "--set", "turn_finished.os=off"], method: "notifications.settings.set", params: { preferences: { turn_finished: { os: false } } }, out: "off" },
  ])("$argv sends $method", async ({ argv, method, params, out }) => {
    const seen: Seen = [];
    const ran = await cli(["notifications", ...argv, ...SERVER], { script: scripted(seen) });
    expect(ran.code).toBe(EXIT.ok);
    expect(seen).toEqual([{ method, params: expect.objectContaining(params) }]);
    expect(ran.out).toContain(out);
  });

  test.each([[["seen"]], [["seen", "ntf_1", "--all"]], [["settings", "--set", "bad"]], [["list", "--limit", "0"]]])("%p is a usage error", async (argv) => {
    expect((await cli(["notifications", ...argv, ...SERVER], { script: scripted([]) })).code).toBe(EXIT.usage);
  });
});
