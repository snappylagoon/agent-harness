import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startApiServer } from "@agent-harness/api";
import type { ApiServer, ApiServerOptions } from "@agent-harness/api";
import { AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import { WS_PATH, WS_SUBPROTOCOL } from "@agent-harness/protocol";
import type { HostOptions, IHost } from "@agent-harness/host";
import type { IAuth, IAuthCredential, IAuthRefusal, IAuthResult } from "@agent-harness/sessions/auth/Authenticator";

// A host with the fake provider, a libSQL file, a local file store and a trace folder, behind a real server on a free port. The tokens are
// an `IAuth` of the test (the seam takes one): what the server does with a token is the auth seam's business, tested in tests/host/Auth.test.ts.

export const ANN = AiCallerSchema.parse({ id: "ann" });
export const BOB = AiCallerSchema.parse({ id: "bob" });

type Row = { readonly caller: typeof ANN; readonly tenant: string; readonly scopes: readonly string[] };

/** The test tokens: `ann` holds every scope, `reader` only reads sessions and files, `bob` is another person with every scope. */
export const TOKENS: Readonly<Record<string, Row>> = {
  "agha_ann_secret": { caller: ANN, tenant: "default", scopes: ["*"] },
  "agha_reader_secret": { caller: ANN, tenant: "default", scopes: ["sessions:read", "files:read"] },
  "agha_notifier_secret": { caller: ANN, tenant: "default", scopes: ["notifications:write"] },
  "agha_bob_secret": { caller: BOB, tenant: "default", scopes: ["*"] },
  "agha_other_tenant_secret": { caller: ANN, tenant: "other", scopes: ["*"] },
  "agha_ops_secret": { caller: ANN, tenant: "default", scopes: ["admin:operator"] },
};

const auth: IAuth = {
  authenticators: () => ["test"],
  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    const row = TOKENS[credential.token];
    return row === undefined
      ? { ok: false, code: "auth_invalid", message: "unknown token" }
      : { ok: true, caller: row.caller, tenant: row.tenant, scopes: row.scopes, tokenId: credential.token.split("_")[1] ?? null, by: "test" };
  },
};

const dirs: string[] = [];
const open: { host: IHost; server?: ApiServer }[] = [];

export type Running = { readonly host: IHost; readonly server: ApiServer; readonly url: string; readonly dir: string };

/** `fake` is laid over the options of the scripted fake provider (replies, embedModel, ...). */
export async function startServer(host: Partial<HostOptions> = {}, server: Partial<ApiServerOptions> = {}, fake: Record<string, unknown> = {}): Promise<Running> {
  const dir = mkdtempSync(join(tmpdir(), "api-"));
  dirs.push(dir);
  const slash = dir.replaceAll("\\", "/");
  const made = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/api.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Inline" },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello from the fake"], cycle: true, ...fake } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
    files: { kind: "local", directory: `${slash}/files` },
    trace: { directory: `${slash}/trace`, flushSeconds: 0 },
    following: true,
    polling: { heartbeatSeconds: 0 },
    loops: { recovery: false, embedding: false, files: false },
    auth,
    ...host,
  });
  const entry: { host: IHost; server?: ApiServer } = { host: made };
  open.push(entry);
  entry.server = await startApiServer({ host: made, ...server });
  return { host: made, server: entry.server, url: entry.server.url, dir };
}

/** Stop every server and host started, and remove their folders. */
export async function cleanup(): Promise<void> {
  for (const entry of open.splice(0)) {
    await entry.server?.stop();
    await entry.host.dispose();
  }
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
}

export const bearer = (token: string): Record<string, string> => ({ Authorization: `Bearer ${token}` });

/** A request to the running server; the body of a JSON call is sent as JSON. */
export async function call(running: Running, verb: string, path: string, options: { token?: string | null; body?: unknown; headers?: Record<string, string> } = {}) {
  const token = options.token === undefined ? "agha_ann_secret" : options.token;
  const response = await fetch(`${running.url}${path}`, {
    method: verb,
    headers: { ...(token === null ? {} : bearer(token)), ...(options.body === undefined ? {} : { "Content-Type": "application/json" }), ...options.headers },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  return { response, status: response.status, json: (await response.clone().json().catch(() => null)) as any };
}

/** A turn that finished, in a session of `ann`, with its trace written. */
export async function finishedTurn(host: IHost): Promise<{ sessionId: string; turnId: string }> {
  const { session } = await host.createSession({ caller: ANN });
  const { turn } = await host.generate({ caller: ANN, sessionId: session.id, message: "Hello" });
  return { sessionId: session.id, turnId: turn.id };
}

/** A WebSocket with its frames queued in order. */
export class Frames {
  private readonly queue: any[] = [];
  private waiting: (() => void) | null = null;
  closed: { code: number } | null = null;

  private constructor(readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => {
      this.queue.push(JSON.parse(String(event.data)));
      this.waiting?.();
    });
    socket.addEventListener("close", (event) => {
      this.closed = { code: event.code };
      this.waiting?.();
    });
  }

  static async open(url: string): Promise<Frames> {
    const socket = new WebSocket(url.replace("http", "ws") + WS_PATH, WS_SUBPROTOCOL);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve());
      socket.addEventListener("error", () => reject(new Error("the socket did not open")));
    });
    return new Frames(socket);
  }

  send(frame: unknown): void {
    this.socket.send(JSON.stringify(frame));
  }

  /** The next frame; an error when none comes in `ms` (a test never waits for ever). */
  async next(ms = 5000): Promise<any> {
    const until = Date.now() + ms;
    while (this.queue.length === 0) {
      if (this.closed !== null) {
        throw new Error(`the socket closed (${this.closed.code})`);
      }
      if (Date.now() > until) {
        throw new Error("STALE: no frame arrived");
      }
      await new Promise<void>((resolve) => {
        this.waiting = resolve;
        setTimeout(resolve, 50);
      });
    }
    return this.queue.shift();
  }

  /** Frames up to and including the first that `done` accepts. */
  async until(done: (frame: any) => boolean, ms = 5000): Promise<any[]> {
    const seen: any[] = [];
    for (;;) {
      const frame = await this.next(ms);
      seen.push(frame);
      if (done(frame)) {
        return seen;
      }
    }
  }

  /** The frames received and not yet read. */
  queueSnapshot(): any[] {
    return [...this.queue];
  }

  async closedWith(ms = 5000): Promise<number> {
    const until = Date.now() + ms;
    while (this.closed === null) {
      if (Date.now() > until) {
        throw new Error("STALE: the socket stayed open");
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return this.closed.code;
  }

  /** Authenticate with a token and return the answer. */
  async hello(token: string, protocol = { min: 1, max: 1 }): Promise<any> {
    this.send({ ctl: "auth.hello", token, protocol });
    return await this.next();
  }
}
