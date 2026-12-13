import { afterEach, describe, expect, test } from "bun:test";

import { wsRoute, wsStep } from "@agent-harness/api";
import type { WsConn, WsConnEvent, WsRoute } from "@agent-harness/api";
import { AiCallerSchema } from "@agent-harness/core";
import type { IAuth, IAuthCredential, IAuthRefusal, IAuthResult } from "@agent-harness/sessions/auth/Authenticator";

import { Frames, cleanup, startServer } from "./Support";

// The connection of one socket is a state machine (Ws.ts): a second hello while authenticating is refused, a subscription slot is
// reserved before the await, a socket that closes mid-await never registers, and a token that stops being valid ends the subscriptions.

afterEach(cleanup);

const ANN = AiCallerSchema.parse({ id: "ann" });

/** An auth seam of the test: `delayMs` before it answers, and `revoked` tokens are refused. */
function controllable(delayMs = 0) {
  const state = { calls: 0, revoked: new Set<string>() };
  const auth: IAuth = {
    authenticators: () => ["test"],
    async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
      state.calls++;
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      return state.revoked.has(credential.token)
        ? { ok: false, code: "auth_invalid", message: "revoked" }
        : { ok: true, caller: ANN, tenant: "default", scopes: ["*"], tokenId: "ann", by: "test" };
    },
  };
  return { auth, state };
}

describe("auth.hello while authenticating", () => {
  test("a second frame during the await is refused (4400): one authentication, never two auth.ok", async () => {
    const { auth, state } = controllable(300);
    const running = await startServer({ auth });
    const frames = await Frames.open(running.url);
    const hello = { ctl: "auth.hello", token: "t1", protocol: { min: 1, max: 1 } };
    frames.send(hello);
    frames.send(hello);
    expect(await frames.closedWith()).toBe(4400);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(state.calls).toBe(1);
    expect(frames.queueSnapshot().filter((frame) => frame.ctl === "auth.ok")).toHaveLength(0);
  });
});

describe("subscription slots", () => {
  test("maxSubscriptions holds for concurrent subscribes: the slot is reserved before the await", async () => {
    const running = await startServer({}, { ws: { maxSubscriptions: 1 } });
    const frames = await Frames.open(running.url);
    await frames.hello("agha_ann_secret");
    frames.send({ id: 1, method: "host.events", params: {} });
    frames.send({ id: 2, method: "host.events", params: {} });
    const answers = [await frames.next(), await frames.next()];
    const codes = answers.map((answer) => (answer.error === undefined ? "ok" : answer.error.code)).sort();
    expect(codes).toEqual(["ok", "too_many_subscriptions"]);
    frames.socket.close();
  });

  test("a socket that closes during the subscribe await leaves no host listener behind", async () => {
    const running = await startServer({}, { ws: { maxSubscriptions: 4 } });
    let active = 0;
    const original = running.host.onEvent.bind(running.host);
    (running.host as { onEvent: typeof original }).onEvent = (listener) => {
      active++;
      const off = original(listener);
      let released = false;
      return () => {
        if (!released) {
          released = true;
          active--;
        }
        off();
      };
    };
    const frames = await Frames.open(running.url);
    await frames.hello("agha_ann_secret");
    frames.send({ id: 1, method: "host.events", params: {} });
    frames.socket.close();
    const until = Date.now() + 3000;
    while (Date.now() < until && active !== 0) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(active).toBe(0);
  });
});

describe("token revalidation", () => {
  test("a token that is no longer valid ends each subscription with closed{access_lost}, then the socket closes (4401)", async () => {
    const { auth, state } = controllable();
    const running = await startServer({ auth }, { ws: { revalidateSeconds: 0.2 } });
    const frames = await Frames.open(running.url);
    await frames.hello("t-live");
    frames.send({ id: 1, method: "host.events", params: {} });
    const answer = await frames.next();
    const sub = answer.result.sub as string;
    state.revoked.add("t-live");
    const lost = await frames.until((frame) => frame.ctl === "closed");
    expect(lost.at(-1)).toMatchObject({ ctl: "closed", sub, reason: "access_lost" });
    expect(await frames.closedWith()).toBe(4401);
  });

  test("a token that stays valid keeps its socket", async () => {
    const { auth, state } = controllable();
    const running = await startServer({ auth }, { ws: { revalidateSeconds: 0.2 } });
    const frames = await Frames.open(running.url);
    await frames.hello("t-live");
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(state.calls).toBeGreaterThan(1);
    expect(frames.closed).toBeNull();
    frames.socket.close();
  });
});

describe("wsStep and wsRoute: phase x event", () => {
  const caller = { caller: ANN, tenant: "default", scopes: ["*"] } as const;
  const authed = { kind: "authenticated", caller, token: "t" } as const;
  const none = { kind: "unauthenticated" } as const;
  const waiting = { kind: "authenticating" } as const;
  const closing = { kind: "closing" } as const;
  const closed = { kind: "closed" } as const;

  test.each([
    ["unauthenticated + hello", none, { kind: "hello" }, waiting],
    ["unauthenticated + authenticated", none, { kind: "authenticated", caller, token: "t" }, none],
    ["unauthenticated + auth_failed", none, { kind: "auth_failed" }, none],
    ["unauthenticated + close", none, { kind: "close" }, closing],
    ["unauthenticated + closed", none, { kind: "closed" }, closed],
    ["authenticating + hello", waiting, { kind: "hello" }, waiting],
    ["authenticating + authenticated", waiting, { kind: "authenticated", caller, token: "t" }, authed],
    ["authenticating + auth_failed", waiting, { kind: "auth_failed" }, closing],
    ["authenticating + close", waiting, { kind: "close" }, closing],
    ["authenticating + closed", waiting, { kind: "closed" }, closed],
    ["authenticated + hello", authed, { kind: "hello" }, authed],
    ["authenticated + authenticated", authed, { kind: "authenticated", caller, token: "u" }, authed],
    ["authenticated + auth_failed", authed, { kind: "auth_failed" }, authed],
    ["authenticated + close", authed, { kind: "close" }, closing],
    ["authenticated + closed", authed, { kind: "closed" }, closed],
    ["closing + hello", closing, { kind: "hello" }, closing],
    ["closing + authenticated", closing, { kind: "authenticated", caller, token: "t" }, closing],
    ["closing + close", closing, { kind: "close" }, closing],
    ["closing + closed", closing, { kind: "closed" }, closed],
    ["closed + hello", closed, { kind: "hello" }, closed],
    ["closed + authenticated", closed, { kind: "authenticated", caller, token: "t" }, closed],
    ["closed + closed", closed, { kind: "closed" }, closed],
  ] as [string, WsConn, WsConnEvent, WsConn][])("%s", (_name, from, event, to) => {
    expect(wsStep(from, event)).toEqual(to);
  });

  test.each([
    [none, "hello"],
    [waiting, "refuse"],
    [authed, "serve"],
    [closing, "drop"],
    [closed, "drop"],
  ] as [WsConn, WsRoute][])("a frame in %p is routed to %s", (conn, route) => {
    expect(wsRoute(conn)).toBe(route);
  });
});
