import { describe, expect, test } from "bun:test";

import { LOCAL_HOSTS, LocalUrlReason, localUrl } from "@agent-harness/protocol/LocalUrl";

describe("localUrl accepts", () => {
  test.each([
    ["http://127.0.0.1:5173", [], "http://127.0.0.1:5173/"],
    ["http://localhost:3000/a?b=1", [], "http://localhost:3000/a?b=1"],
    ["HTTP://LocalHost:8080/x", [], "http://localhost:8080/x"],
    ["http://127.0.0.1", [], "http://127.0.0.1/"],
    ["http://myhost.test:9000/", ["myhost.test"], "http://myhost.test:9000/"],
    ["http://myhost.test/", ["MyHost.Test"], "http://myhost.test/"],
    ["http://[::1]:3000/", ["[::1]"], "http://[::1]:3000/"],
  ])("%s with %j", (input, extra, href) => {
    const result = localUrl(input, extra);
    expect(result.ok && result.url.href).toBe(href);
  });
});

describe("localUrl rejects", () => {
  test.each([
    ["", LocalUrlReason.NotAUrl],
    ["not a url", LocalUrlReason.NotAUrl],
    ["//127.0.0.1:5173", LocalUrlReason.NotAUrl],
    ["file:///C:/x.html", LocalUrlReason.SchemeNotHttp],
    ["chrome://settings", LocalUrlReason.SchemeNotHttp],
    ["edge://settings", LocalUrlReason.SchemeNotHttp],
    ["tauri://localhost", LocalUrlReason.SchemeNotHttp],
    ["agh-ui://localhost/x.js", LocalUrlReason.SchemeNotHttp],
    ["ipc://localhost/x", LocalUrlReason.SchemeNotHttp],
    ["https://127.0.0.1:5173", LocalUrlReason.SchemeNotHttp],
    ["javascript:alert(1)", LocalUrlReason.SchemeNotHttp],
    ["data:text/html,<p>x</p>", LocalUrlReason.SchemeNotHttp],
    ["blob:http://127.0.0.1/abc", LocalUrlReason.SchemeNotHttp],
    ["http://127.0.0.1.evil.com/", LocalUrlReason.HostNotLocal],
    ["http://localhost.evil.com/", LocalUrlReason.HostNotLocal],
    ["http://evil.com/", LocalUrlReason.HostNotLocal],
    ["http://127.0.0.2/", LocalUrlReason.HostNotLocal],
    ["http://[::1]:3000/", LocalUrlReason.HostNotLocal],
    ["http://user:pw@127.0.0.1/", LocalUrlReason.HasCredentials],
    ["http://user@localhost/", LocalUrlReason.HasCredentials],
  ])("%s", (input, reason) => {
    expect(localUrl(input)).toEqual({ ok: false, reason });
  });

  test("an extra host does not widen to its lookalikes", () => {
    expect(localUrl("http://myhost.test.evil.com/", ["myhost.test"]).ok).toBe(false);
  });
});

test("the loopback hosts are exactly two", () => {
  expect([...LOCAL_HOSTS].sort()).toEqual(["127.0.0.1", "localhost"]);
});
