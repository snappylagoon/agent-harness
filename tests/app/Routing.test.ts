import { describe, expect, test } from "bun:test";

import { planConnection, withoutCredentials } from "@agent-harness/app/connection/Plan";
import { matchRoute, pathFor, pathOfHash } from "@agent-harness/app/router/Router";
import { createRouteRegistry } from "@agent-harness/app/router/Routes";
import type { RouteDef } from "@agent-harness/app/router/Router";

const route = (id: string, path: string): RouteDef => ({ id, path, title: id, element: () => null });
const table = [route("sessions", "/sessions"), route("chat", "/sessions/:id"), route("approvals", "/approvals")];

describe("matchRoute", () => {
  test.each([
    ["/sessions", "sessions", {}],
    ["/sessions/abc", "chat", { id: "abc" }],
    ["/sessions/a%20b%2Fc", "chat", { id: "a b/c" }],
    ["/approvals/", "approvals", {}],
    ["/sessions?x=1", "sessions", {}],
  ])("%s", (path, id, params) => {
    const match = matchRoute(table, path);
    expect(match?.route.id).toBe(id);
    expect(match?.params).toEqual(params);
  });

  test.each(["/", "/nope", "/sessions/a/b"])("%s matches nothing", (path) => {
    expect(matchRoute(table, path)).toBeNull();
  });

  test("a path is built with its params encoded, and read back from a hash", () => {
    const path = pathFor("/sessions/:id", { id: "a b/c" });
    expect(path).toBe("/sessions/a%20b%2Fc");
    expect(matchRoute(table, pathOfHash(`#${path}`))?.params["id"]).toBe("a b/c");
    expect(pathOfHash("")).toBe("/");
  });
});

describe("the route registry", () => {
  test("a plugin route lives under /x/<owner>/ and cannot shadow a built-in path", () => {
    const registry = createRouteRegistry(table);
    const refused = registry.replaceOwner("acme", [route("shadow", "/sessions/:id"), route("elsewhere", "/x/other/page"), route("board", "/x/acme/board")]);
    expect(refused).toHaveLength(2);
    expect(registry.list().map((one) => one.id)).toEqual(["sessions", "chat", "approvals", "board"]);
    expect(matchRoute(registry.list(), "/sessions/abc")?.route.id).toBe("chat");
    const board = matchRoute(registry.list(), "/x/acme/board")?.route;
    expect(board?.owner).toBe("acme");
  });

  test("a plugin that goes takes its routes along, and the list grows a version", () => {
    const registry = createRouteRegistry(table);
    registry.replaceOwner("acme", [route("board", "/x/acme/board")]);
    const before = registry.version();
    registry.replaceOwner("acme", []);
    expect(registry.list()).toHaveLength(table.length);
    expect(registry.version()).toBeGreaterThan(before);
  });
});

describe("planConnection", () => {
  const plan = (search: string, env: Record<string, string> = {}, tauri = false) => planConnection({ search, env, tauri });

  test.each([
    ["the demo flag wins over everything", plan("?demo&api=http://x&token=t", {}, true), { mode: "demo", why: "requested" }],
    ["the demo env var", plan("", { VITE_AGENT_HARNESS_MODE: "demo" }), { mode: "demo", why: "requested" }],
    ["the Tauri runtime means the sidecar", plan("", {}, true), { mode: "tauri" }],
    ["a URL and a token in the query", plan("?api=http://127.0.0.1:8787&token=abc"), { mode: "browser", url: "http://127.0.0.1:8787", token: "abc" }],
    ["a URL and a token in the env", plan("", { VITE_AGENT_HARNESS_URL: "http://h", VITE_AGENT_HARNESS_TOKEN: "t" }), { mode: "browser", url: "http://h", token: "t" }],
    ["a URL without a token falls back to the demo", plan("?api=http://h"), { mode: "demo", why: "no_server" }],
    ["nothing at all falls back to the demo", plan(""), { mode: "demo", why: "no_server" }],
  ])("%s", (_name, actual, expected) => {
    expect(actual).toEqual(expected as ReturnType<typeof plan>);
  });

  test("the token is removed from the query string, the rest stays", () => {
    expect(withoutCredentials("?api=http://h&token=secret")).toBe("?api=http%3A%2F%2Fh");
    expect(withoutCredentials("?token=secret")).toBe("");
  });
});
