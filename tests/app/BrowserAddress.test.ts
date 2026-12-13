import { describe, expect, test } from "bun:test";

import { AddressReason, HISTORY_MAX, canBack, canForward, currentOf, emptyHistory, goBack, goForward, historyOf, normalizeAddress, pushAddress } from "@agent-harness/app/features/browser/Address";
import { COMMON_DEV_PORTS, detectLocalPorts } from "@agent-harness/app/features/browser/Ports";

// The Browser pane's pure parts: what an address becomes (only through the shared `localUrl` rule), its own history, and the dev-port scan.

describe("normalizeAddress", () => {
  test.each([
    ["a bare port", "3000", "http://localhost:3000/"],
    ["a port with a colon", ":3000", "http://localhost:3000/"],
    ["host and port", "localhost:5173", "http://localhost:5173/"],
    ["a loopback ip with a path", " 127.0.0.1:5173/x ", "http://127.0.0.1:5173/x"],
    ["a full url", "http://127.0.0.1:8080/a?b=1", "http://127.0.0.1:8080/a?b=1"],
    ["a port with a path", "3000/docs", "http://localhost:3000/docs"],
  ])("accepts %s", (_name, typed, url) => {
    expect(normalizeAddress(typed)).toEqual({ ok: true, url });
  });

  test("a host the person added is accepted", () => {
    expect(normalizeAddress("devbox:3000", ["devbox"])).toEqual({ ok: true, url: "http://devbox:3000/" });
  });

  test.each([
    ["empty text", "  ", AddressReason.Empty, null],
    ["a file url", "file:///etc/passwd", AddressReason.SchemeNotHttp, null],
    ["a script url", "javascript:alert(1)", AddressReason.NotAUrl, null],
    ["https on loopback", "https://localhost:3000", AddressReason.SchemeNotHttp, "https://localhost:3000/"],
    ["an external https page", "https://example.com/a", AddressReason.SchemeNotHttp, "https://example.com/a"],
    ["a scheme-less external host", "example.com", AddressReason.HostNotLocal, "http://example.com/"],
    ["a lookalike host", "http://localhost.evil.com:3000", AddressReason.HostNotLocal, "http://localhost.evil.com:3000/"],
    ["credentials", "http://user:pw@localhost:3000", AddressReason.HasCredentials, null],
  ])("rejects %s", (_name, typed, reason, external) => {
    expect(normalizeAddress(typed)).toEqual({ ok: false, reason, external });
  });
});

describe("the pane's own history", () => {
  const visited = ["http://localhost:1/", "http://localhost:2/", "http://localhost:3/"].reduce(pushAddress, emptyHistory());

  test("push, back and forward move one step; the ends do not", () => {
    expect([canBack(emptyHistory()), canForward(emptyHistory()), currentOf(emptyHistory())]).toEqual([false, false, null]);
    expect([currentOf(visited), canBack(visited), canForward(visited)]).toEqual(["http://localhost:3/", true, false]);
    const back = goBack(goBack(visited));
    expect([currentOf(back), canBack(back), canForward(back)]).toEqual(["http://localhost:1/", false, true]);
    expect(goBack(back)).toBe(back);
    expect(currentOf(goForward(back))).toBe("http://localhost:2/");
  });

  test("a new address drops the forward part; the same address twice is one entry", () => {
    const back = goBack(visited);
    expect(pushAddress(back, "http://localhost:2/")).toBe(back);
    const branched = pushAddress(back, "http://localhost:9/");
    expect([branched.entries.length, currentOf(branched), canForward(branched)]).toEqual([3, "http://localhost:9/", false]);
  });

  test("it keeps at most HISTORY_MAX entries, newest last; a saved url seeds it", () => {
    const long = Array.from({ length: HISTORY_MAX + 5 }, (_, at) => `http://localhost:${at + 1}/`).reduce(pushAddress, emptyHistory());
    expect([long.entries.length, long.entries[0], currentOf(long)]).toEqual([HISTORY_MAX, "http://localhost:6/", `http://localhost:${HISTORY_MAX + 5}/`]);
    expect([currentOf(historyOf("http://localhost:3000/")), currentOf(historyOf(undefined))]).toEqual(["http://localhost:3000/", null]);
  });
});

describe("detectLocalPorts", () => {
  test("returns the ports that answer, in order, and never probes an excluded port", async () => {
    const probed: number[] = [];
    const open = await detectLocalPorts(async (port) => {
      probed.push(port);
      return port === 5173 || port === 3000 || port === 8080;
    }, COMMON_DEV_PORTS, [8080]);
    expect(open).toEqual([3000, 5173]);
    expect(probed).not.toContain(8080);
  });

  test("a probe that throws is a closed port", async () => {
    expect(await detectLocalPorts(async () => Promise.reject(new Error("x")), [3000])).toEqual([]);
  });
});
