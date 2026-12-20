import { createHash, timingSafeEqual } from "node:crypto";

export interface IEvent {
  readonly seq: number;
  readonly at: number;
  readonly data: unknown;
}

export interface IServeOptions {
  readonly token: string;
  readonly page?: string;
  readonly routes?: Record<string, (req: Request) => Response | Promise<Response>>;
  readonly onShutdown?: () => Promise<void>;
}

export function sameToken(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

const bearer = (req: Request): string => (req.headers.get("authorization") ?? "").replace(/^Bearer /i, "");
const protocolToken = (req: Request): string | undefined =>
  (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((s) => s.trim()).find((s) => s.startsWith("bearer."));

export function startServer(options: IServeOptions) {
  const feed: IEvent[] = [];
  const sockets = new Set<import("bun").ServerWebSocket<{ cursor: number }>>();
  const emit = (data: unknown): IEvent => {
    const event = { seq: feed.length + 1, at: Date.now(), data };
    feed.push(event);
    for (const ws of sockets) ws.send(JSON.stringify(event));
    return event;
  };
  let stopping = false;
  const shutdown = async (why: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    console.log(JSON.stringify({ event: "shutdown", why }));
    for (const ws of sockets) ws.close(1001, "going away");
    await server.stop(true);
    await options.onShutdown?.();
    process.exit(0);
  };

  const server = Bun.serve<{ cursor: number }>({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (req.method === "GET" && url.pathname === "/healthz") return Response.json({ ok: true });
      if (req.method === "GET" && url.pathname === "/" && options.page !== undefined) return new Response(options.page, { headers: { "content-type": "text/html" } });
      const proto = protocolToken(req);
      const given = url.pathname === "/api/v1/harness/ws" ? (proto?.slice(7) ?? bearer(req)) : bearer(req);
      if (!sameToken(given, options.token)) return new Response("unauthorized", { status: 401 });
      if (url.pathname === "/api/v1/harness/ws") {
        const cursor = Number(url.searchParams.get("cursor") ?? 0);
        const ok = srv.upgrade(req, { data: { cursor }, ...(proto === undefined ? {} : { headers: { "Sec-WebSocket-Protocol": proto } }) });
        return ok ? undefined : new Response("upgrade failed", { status: 400 });
      }
      if (req.method === "GET" && url.pathname === "/api/v1/harness/info") return Response.json({ pid: process.pid, events: feed.length });
      if (req.method === "POST" && url.pathname === "/api/v1/harness/emit") return Response.json(emit(await req.json()));
      if (req.method === "POST" && url.pathname === "/api/v1/harness/shutdown") {
        setTimeout(() => void shutdown("rest"), 10);
        return Response.json({ stopping: true });
      }
      const route = options.routes?.[`${req.method} ${url.pathname}`];
      if (route !== undefined) return route(req);
      return new Response("not found", { status: 404 });
    },
    websocket: {
      open(ws) {
        for (const event of feed) if (event.seq > ws.data.cursor) ws.send(JSON.stringify(event));
        sockets.add(ws);
      },
      message(ws, message) {
        if (message === "ping") ws.send("pong");
      },
      close(ws) {
        sockets.delete(ws);
      },
    },
  });

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGBREAK", () => void shutdown("SIGBREAK"));
  process.stdin.on("end", () => void shutdown("stdin"));
  process.stdin.on("close", () => void shutdown("stdin"));
  process.stdin.resume();

  const limit = Number(process.env.SPIKE_MAX_SECONDS ?? 120);
  const stale = setTimeout(() => {
    console.log(`STALE: server ran ${limit}s without shutdown`);
    process.exit(3);
  }, limit * 1000);
  stale.unref?.();

  console.log(JSON.stringify({ event: "listening", port: server.port, url: `http://127.0.0.1:${server.port}` }));
  return { server, emit, shutdown, feed };
}
