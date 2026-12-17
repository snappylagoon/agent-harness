// `bun run test:plugin-data-live`: the plugin data proof (docs/PLUGIN_DATA.md, "Live proof"). Opt-in: no golden tier, no default gate, no test run starts it (only `--fake` has one small test).
//
//   bun scripts/PluginDataLive.ts [--fake] [--shots <dir>] [--model <provider:offering>] [--ui-path <route of a page that lists notes>]
//   --shots: default work/plugin-data-live/shots (one screenshot per step, live mode). --model: default bedrock-eu:eu.anthropic.claude-haiku-5-5 (profile pc-aws-sso, AWS profile root-dev).
//
// Live (default): checks `aws sts get-caller-identity --profile root-dev` first and stops with exit 2 when the login is not valid (you run `aws sso login --profile root-dev`
// yourself: this script never does, and never uses another profile). Then it builds the standalone host (scripts/BuildSidecar.ts, recipe in docs/DICTATION.md), starts it on a
// temp data folder, a free port and a launch token (plugins file config/plugins.desktop.yaml: notes-data active; models from config/profiles/pc-aws-sso), starts the dev server of the
// app on a free port, and opens the UI in Microsoft Edge through playwright-core (a new browser of its own: never the desktop app). At most about 6 agent turns (the woken agent
// makes one or two). It stops only what it started (host, dev server, browser, by pid) and removes the temp folder, in every case.
// --fake: no AWS, no browser, no cost. A real server on a free port with the scripted fake provider, a temp libSQL file, the fake embedding model `fake:hash` and a script-owned
// tool `note_add`; the scripted agent calls it once. It runs steps 1 to 5 and exits 0 when every fact held (`runFake()`; tests/e2e/PluginDataLive.test.ts runs it).
//
// Scenario (each fact is read from the REST, SSE and WebSocket wire or from the database, opened read only with bun:sqlite; never from the agent's words):
//   1 the notes-data collection is served.            2 REST: create, GET (ETag), PATCH ok, PATCH stale is 409 (body version and If-Match).
//   3 SSE through the generic adaptor (ticket) and WebSocket `plugin_data.subscribe` see create and update; an SSE reconnect with Last-Event-ID replays the missed events.
//   4 a file on a note and a vector search that finds it (fake embeddings, printed).   5 an `agent_wake` reaction: the woken agent writes only a derived note, and no approval ask exists.
//   6 (live only) the UI in Edge: a browser EventSource with a ticket sees the change made through REST; with --ui-path the text of the note must appear in that page.
//
// What the tree serves decides how a step runs. The routes come from the protocol catalogue (METHOD_LIST) at run time, never from a guess:
//   - ETag / If-Match: the GET answers an ETag header equal to the record version; a stale PATCH with If-Match is 409.
//   - Files and vector search use the REST routes of the catalogue (`plugin_data.files.put|get|delete`, `plugin_data.vector_search`) in both modes: a raw PUT, a GET, a Range GET (206), a DELETE,
//     and a text search that must find the fox note first. The vector part needs an embedding seam: --fake has one (`fake:hash`, backfilled in process, no network); the live host has none
//     (the desktop plugins file), so there the vector part is a SKIP that says so. No model is called for it, ever.
//   - Reactions: the REST route `plugin_data.reactions.create` (live mode; the answer echoes the bound tools, access and asks_permission false); --fake calls the host method `createPluginReaction`.
//   - The woken agent: no agent tool writes a note (and none is added: the evidence gate). --fake registers a script-owned tool `note_add`. Live binds `bash` and the template gives one
//     `bun -e` fetch that creates the derived note over REST with the launch token.
//   - The UI at that tip has no page that lists notes: step 6 proves the browser path (CORS, ticket, EventSource) and prints the gap unless --ui-path names a page.
// Every step prints START and END with elapsed seconds; a step that runs over its limit prints `STALE: <step>` and fails. Exit 0: every fact held (SKIP is not a failure, it is printed).
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { METHOD_LIST, PLUGIN_DATA_SUBSCRIBE_INCLUDES, PLUGIN_DATA_SUBSCRIBE_OPS, WS_PATH, WS_SUBPROTOCOL } from "@agent-harness/protocol";
import type { MethodDef } from "@agent-harness/protocol";
import { AiErrorCode, PluginReactionAccess, PluginReactionActionKind } from "@agent-harness/core";
import { NOTES_COLLECTION, NOTES_PLUGIN, notesManifest } from "@agent-harness/plugin-notes-data";

import { killTree } from "../tests/e2e/support/Process";
import { freePort } from "../tests/e2e/support/Ports";

const ROOT = resolve(import.meta.dir, "..");
const PROFILE = "root-dev";
const DEFAULT_MODEL = "bedrock-eu:eu.anthropic.claude-haiku-5-5";
const TRIGGER_TITLE = "trigger-note";
const DERIVED_TITLE = "derived-note";
const started = Date.now();
const secondsNow = (): number => Math.round((Date.now() - started) / 1000);
export const log = (line: string): void => console.log(`[${secondsNow()}s] ${line}`);
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** What a step found: `ok` true, false, or "skip" (a capability the tree does not serve yet; the detail names the gap). */
export type Fact = { readonly step: string; readonly name: string; readonly ok: boolean | "skip"; readonly detail: string };

/** One step with a limit: START and END lines with seconds, `STALE: <step>` when the limit passes (the step then fails). */
export async function step<T>(name: string, limitMs: number, fn: () => Promise<T>): Promise<T> {
  log(`START ${name}`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          console.error(`STALE: ${name}`);
          reject(new Error(`STALE: ${name}`));
        }, limitMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    log(`END ${name}`);
  }
}

/** A command with a limit; over it prints `STALE: ...` and kills its tree. */
async function exec(command: string[], limitMs: number, env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(command, { cwd: ROOT, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => {
    console.error(`STALE: ${command.slice(0, 3).join(" ")}`);
    killTree(proc.pid);
  }, limitMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  return { code, out: out + err };
}

// ---- the catalogue: real routes, found at run time ----

type Params = Readonly<Record<string, string>>;
const methodDef = (name: string): MethodDef | undefined => METHOD_LIST.find((method) => method.method === name);
const fill = (route: string, params: Params): string => route.replace(/\{([a-z_]+)\}/g, (_, key: string) => encodeURIComponent(params[key] ?? ""));
/** The REST verb and path of a catalogue method, or null when the tree has no such REST method. */
export function restOf(name: string, params: Params = {}): { verb: string; path: string } | null {
  const rest = methodDef(name)?.rest;
  return rest === undefined ? null : { verb: rest.verb, path: fill(rest.route, params) };
}
/** The SSE route of a stream method (its ticket route is `<route>/ticket`). */
export function sseOf(name: string, params: Params): string | null {
  const route = methodDef(name)?.stream?.sse.route;
  return route === undefined ? null : fill(route, params);
}
const collectionParams: Params = { plugin: NOTES_PLUGIN, collection: NOTES_COLLECTION };
const METHOD = {
  create: "plugin_data.create", get: "plugin_data.get", update: "plugin_data.update", collections: "plugin_data.collections", subscribe: "plugin_data.subscribe",
  filesPut: "plugin_data.files.put", filesGet: "plugin_data.files.get", filesDelete: "plugin_data.files.delete", vector: "plugin_data.vector_search", reactionCreate: "plugin_data.reactions.create", sessionCreate: "sessions.create",
} as const;

// ---- the wire ----

export type Wire = { readonly base: string; readonly token: string };
export type Reply = { readonly status: number; readonly headers: Headers; readonly json: any };
export async function call(wire: Wire, verb: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const response = await fetch(`${wire.base}${path}`, {
    method: verb,
    headers: { Authorization: `Bearer ${wire.token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, headers: response.headers, json: await response.json().catch(() => null) };
}
const rest = async (wire: Wire, name: string, params: Params, body?: unknown, headers?: Record<string, string>, suffix = ""): Promise<Reply> => {
  const route = restOf(name, params);
  if (route === null) throw new Error(`the catalogue has no REST method ${name}`);
  return await call(wire, route.verb, route.path + suffix, body, headers);
};

export type SseItem = { readonly id: string; readonly event: string; readonly data: any };
export type Feed<T> = { readonly items: T[]; waitFor(match: (item: T) => boolean, ms: number): Promise<T | null>; close(): void };

/** Parse the frames of an SSE text (`id:`, `event:`, `data:` lines, a blank line ends a frame). Comments and `retry:` are dropped. */
export function parseSse(text: string): SseItem[] {
  const out: SseItem[] = [];
  for (const block of text.split("\n\n")) {
    const fields: Record<string, string> = {};
    for (const line of block.split("\n")) {
      const colon = line.indexOf(":");
      if (colon > 0) fields[line.slice(0, colon)] = line.slice(colon + 1).trim();
    }
    if (fields["data"] === undefined) continue;
    out.push({ id: fields["id"] ?? "", event: fields["event"] ?? "message", data: JSON.parse(fields["data"]) });
  }
  return out;
}

function feed<T>(): { feed: Feed<T>; push(item: T): void; abort: AbortController } {
  const items: T[] = [];
  const abort = new AbortController();
  return {
    abort,
    push: (item) => void items.push(item),
    feed: {
      items,
      async waitFor(match, ms) {
        const until = Date.now() + ms;
        for (;;) {
          const found = items.find(match);
          if (found !== undefined) return found;
          if (Date.now() > until) return null;
          await sleep(50);
        }
      },
      close: () => abort.abort(),
    },
  };
}

/** An SSE stream of a collection through the generic adaptor: `POST <route>/ticket` with the bearer, then `GET <route>?ticket=` with no Authorization header. */
export async function openSse(wire: Wire, params: Record<string, string>, lastEventId?: string): Promise<Feed<SseItem>> {
  const route = sseOf(METHOD.subscribe, collectionParams);
  if (route === null) throw new Error("the catalogue has no SSE route for plugin_data.subscribe");
  const query = new URLSearchParams(params).toString();
  const ticketReply = await call(wire, "POST", `${route}/ticket${query === "" ? "" : `?${query}`}`);
  const ticket = ticketReply.json?.data?.ticket as string | undefined;
  if (ticket === undefined) throw new Error(`no stream ticket (status ${ticketReply.status})`);
  const out = feed<SseItem>();
  const response = await fetch(`${wire.base}${route}?ticket=${encodeURIComponent(ticket)}`, { signal: out.abort.signal, headers: lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId } });
  if (response.status !== 200 || response.body === null) throw new Error(`the SSE stream answered ${response.status}`);
  void (async () => {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        pending += decoder.decode(value, { stream: true });
        const cut = pending.lastIndexOf("\n\n");
        if (cut < 0) continue;
        for (const item of parseSse(pending.slice(0, cut + 2))) out.push(item);
        pending = pending.slice(cut + 2);
      }
    } catch {
      // the stream was closed by us
    }
  })();
  return out.feed;
}

/** The change event inside a frame, wherever the envelope puts it: the first object with `record_id` and `op`. */
export function changeOf(value: unknown): { record_id: string; op: string; seq?: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (typeof record["record_id"] === "string" && typeof record["op"] === "string") return record as never;
  for (const inner of Object.values(record)) {
    const found = changeOf(inner);
    if (found !== null) return found;
  }
  return null;
}

/** A WebSocket subscription to `plugin_data.subscribe`: every frame is kept. */
export async function openWs(wire: Wire, params: Record<string, unknown>): Promise<Feed<any>> {
  const socket = new WebSocket(wire.base.replace("http", "ws") + WS_PATH, WS_SUBPROTOCOL);
  const out = feed<any>();
  socket.addEventListener("message", (event) => out.push(JSON.parse(String(event.data))));
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve());
    socket.addEventListener("error", () => reject(new Error("the socket did not open")));
  });
  out.abort.signal.addEventListener("abort", () => socket.close());
  socket.send(JSON.stringify({ ctl: "auth.hello", token: wire.token, protocol: { min: 1, max: 1 } }));
  await out.feed.waitFor((frame) => frame.ctl !== undefined || frame.ok !== undefined || frame.error !== undefined, 5000);
  socket.send(JSON.stringify({ id: 1, method: METHOD.subscribe, params: { plugin: NOTES_PLUGIN, collection: NOTES_COLLECTION, ...params } }));
  const answer = await out.feed.waitFor((frame) => frame.id === 1, 5000);
  if (answer?.error !== undefined) throw new Error(`plugin_data.subscribe refused: ${answer.error.code}`);
  return out.feed;
}

// ---- the database, read only ----

export type Rows = { notes(): { id: string; data: Record<string, unknown> }[]; files(recordId: string): { name: string; media_type: string; bytes: number }[]; asks(sessionId: string): number; toolCalls(sessionId: string): number };
export function readOnly(file: string): Rows {
  const query = <T>(sql: string, ...args: (string | number)[]): T[] => {
    const db = new Database(file, { readonly: true });
    try {
      return db.query(sql).all(...args) as T[];
    } finally {
      db.close();
    }
  };
  return {
    notes: () => query<{ id: string; data: string }>("select id, data from plugin_records where plugin = ? and collection = ? and deleted_at is null", NOTES_PLUGIN, NOTES_COLLECTION).map((row) => ({ id: row.id, data: JSON.parse(row.data) })),
    files: (recordId) => query("select name, media_type, bytes from plugin_files where plugin = ? and collection = ? and record_id = ?", NOTES_PLUGIN, NOTES_COLLECTION, recordId),
    asks: (sessionId) => query<{ n: number }>("select count(*) as n from session_approval_asks where raised_session_id = ? or root_session_id = ?", sessionId, sessionId)[0]!.n,
    toolCalls: (sessionId) => query<{ n: number }>("select count(*) as n from session_tool_calls c join session_turns t on t.id = c.turn_id where t.session_id = ?", sessionId)[0]!.n,
  };
}

// ---- the steps ----

/** What a mode gives the steps. The optional hooks exist only where the tree has no REST route for the capability (--fake: in process). */
export type Env = {
  readonly wire: Wire;
  readonly label: string;
  readonly rows: () => Rows;
  readonly embedding: string;
  readonly waitMs: number;
  /** The tool the woken agent may use, and the template that tells it what to do. */
  readonly wake: { readonly tools: readonly string[]; readonly template: string };
  readonly hooks: {
    /** Embeds the notes made so far (--fake only: the host has the fake embedding seam). Without it the vector part is a SKIP. */
    backfill?(): Promise<void>;
    createSession?(): Promise<string>;
    createReaction?(binding: Record<string, unknown>): Promise<void>;
    sweep?(): Promise<void>;
  };
  readonly after?: (name: string) => Promise<void>;
};

export class Facts {
  readonly all: Fact[] = [];
  constructor(private readonly current: () => string) {}
  check(name: string, ok: boolean, detail = ""): boolean {
    this.all.push({ step: this.current(), name, ok, detail });
    log(`${ok ? "ok" : "FAIL"} ${name}${detail === "" ? "" : ` (${detail})`}`);
    return ok;
  }
  skip(name: string, detail: string): void {
    this.all.push({ step: this.current(), name, ok: "skip", detail });
    log(`SKIP ${name} (${detail})`);
  }
  get failed(): Fact[] {
    return this.all.filter((fact) => fact.ok === false);
  }
}

export type Context = { env: Env; facts: Facts; noteId: string; seq: { create: string; update: string }; sse: Feed<SseItem> | null; ws: Feed<any> | null; sessionId: string };

const isOp = (op: string): boolean => (PLUGIN_DATA_SUBSCRIBE_OPS as readonly string[]).includes(op);

/** 1: the collection is served. */
export async function stepActive(c: Context): Promise<void> {
  const list = await rest(c.env.wire, METHOD.collections, {});
  const items = (list.json?.data?.items ?? []) as { plugin: string; name: string; api: string }[];
  const found = items.find((one) => one.plugin === NOTES_PLUGIN && one.name === NOTES_COLLECTION);
  c.facts.check("notes-data/notes is in the served collections", found?.api === "read_write", JSON.stringify(found ?? list.json?.error ?? list.status));
}

/** 2: REST create, GET (ETag), PATCH, a stale PATCH is a conflict. */
export async function stepRest(c: Context): Promise<void> {
  const { wire } = c.env;
  const made = await rest(wire, METHOD.create, collectionParams, { data: { title: "first", body: "the quick brown fox" } });
  c.noteId = made.json?.data?.id ?? "";
  c.facts.check("create answers 201 with an id", made.status === 201 && c.noteId !== "", `status ${made.status}`);
  const one = { ...collectionParams, id: c.noteId };
  const read = await rest(wire, METHOD.get, one);
  const etag = read.headers.get("etag");
  const version = read.json?.data?.version as number;
  const how: { header: Record<string, string>; body: Record<string, unknown> } = etag === null ? { header: {}, body: { version } } : { header: { "If-Match": etag }, body: {} };
  c.facts.check("GET reads the record", read.status === 200 && read.json?.data?.data?.title === "first", etag === null ? "no ETag header: the version of the body is used (gap)" : `ETag ${etag}`);
  const ok = await rest(wire, METHOD.update, one, { data: { title: "second" }, ...how.body }, how.header);
  c.facts.check("PATCH with the version read succeeds", ok.status === 200 && ok.json?.data?.data?.title === "second", `status ${ok.status}`);
  const stale = await rest(wire, METHOD.update, one, { data: { title: "third" }, ...how.body }, how.header);
  c.facts.check("PATCH with the stale version is 409", stale.status === 409 && stale.json?.error?.code === AiErrorCode.VersionConflict, `status ${stale.status} ${stale.json?.error?.code ?? ""}`);
  c.facts.check("GET answers an ETag equal to the record version", etag !== null && etag.replace(/^W\//, "").replaceAll('"', "") === String(version), `ETag ${etag ?? "none"}, version ${version}`);
  const staleHeader = await rest(wire, METHOD.update, one, { data: { title: "fourth" } }, { "If-Match": etag ?? `"${version}"` });
  c.facts.check("PATCH with a stale If-Match is 409", staleHeader.status === 409 && staleHeader.json?.error?.code === AiErrorCode.VersionConflict, `status ${staleHeader.status} ${staleHeader.json?.error?.code ?? ""}`);
}

/** 3: SSE through the ticket, WebSocket, create and update seen; an SSE reconnect replays what was missed. */
export async function stepEvents(c: Context): Promise<void> {
  const { wire } = c.env;
  const include = PLUGIN_DATA_SUBSCRIBE_INCLUDES[0];
  c.sse = await openSse(wire, { include });
  c.ws = await openWs(wire, { include });
  const made = await rest(wire, METHOD.create, collectionParams, { data: { title: "streamed", body: "streamed note" } });
  const id = made.json?.data?.id as string;
  const version = made.json?.data?.version as number;
  const updated = await rest(wire, METHOD.update, { ...collectionParams, id }, { data: { title: "streamed too" }, version });
  const [create, update] = PLUGIN_DATA_SUBSCRIBE_OPS.slice(0, 2);
  const seen = async (feedOf: Feed<any>, op: string) => await feedOf.waitFor((item) => { const change = changeOf(item); return change?.record_id === id && change.op === op; }, 5000);
  const sseCreate = await seen(c.sse, create!);
  const sseUpdate = await seen(c.sse, update!);
  c.facts.check("SSE (ticket, generic adaptor) sees the create and the update", sseCreate !== null && sseUpdate !== null && updated.status === 200);
  c.facts.check("WebSocket plugin_data.subscribe sees the create and the update", (await seen(c.ws, create!)) !== null && (await seen(c.ws, update!)) !== null);
  c.seq = { create: (sseCreate as SseItem | null)?.id ?? "", update: (sseUpdate as SseItem | null)?.id ?? "" };
  // reconnect from the cursor of the create: the update is replayed, the create is not
  const again = await openSse(wire, { include }, c.seq.create);
  const replayed = await again.waitFor((item) => changeOf(item)?.op === update && changeOf(item)?.record_id === id, 5000);
  c.facts.check("SSE reconnect with Last-Event-ID replays the update", replayed !== null && replayed.id === c.seq.update, replayed?.id ?? "nothing");
  c.facts.check("the replay does not repeat the create", !again.items.some((item) => changeOf(item)?.op === create && changeOf(item)?.record_id === id));
  again.close();
}

const FILE_BYTES = new TextEncoder().encode("a plain text attachment");
const FILE_FIELD = "attachment";
const FILE_NAME = "note.txt";
const FILE_TYPE = "text/plain";
/** 4: a file on a note over REST (put, get, Range, delete) and searches that find the note. */
export async function stepFileAndVector(c: Context): Promise<void> {
  const { env, facts } = c;
  const { wire } = env;
  const fox = await rest(wire, METHOD.create, collectionParams, { data: { title: "fox", body: "the quick brown fox jumps over the lazy dog" } });
  const car = await rest(wire, METHOD.create, collectionParams, { data: { title: "car", body: "engine wheels petrol garage" } });
  const foxId = fox.json?.data?.id as string;
  const target = { ...collectionParams, id: foxId, field: FILE_FIELD };
  const put = restOf(METHOD.filesPut, target)!;
  const get = restOf(METHOD.filesGet, target)!;
  const sent = await fetch(`${wire.base}${put.path}?name=${FILE_NAME}`, { method: put.verb, headers: { Authorization: `Bearer ${wire.token}`, "Content-Type": FILE_TYPE }, body: FILE_BYTES });
  facts.check("PUT stores the file (201)", sent.status === 201, `status ${sent.status}`);
  const row = env.rows().files(foxId)[0];
  facts.check("the file metadata row exists (database)", row?.name === FILE_NAME && row.bytes === FILE_BYTES.length, JSON.stringify(row ?? null));
  const whole = await fetch(`${wire.base}${get.path}`, { headers: { Authorization: `Bearer ${wire.token}` } });
  facts.check("GET returns the same bytes (200)", whole.status === 200 && Buffer.from(await whole.arrayBuffer()).equals(Buffer.from(FILE_BYTES)), `status ${whole.status}`);
  const part = await fetch(`${wire.base}${get.path}`, { headers: { Authorization: `Bearer ${wire.token}`, Range: "bytes=0-4" } });
  facts.check("GET with a Range answers 206 with those bytes", part.status === 206 && (await part.text()) === new TextDecoder().decode(FILE_BYTES.slice(0, 5)), `status ${part.status}`);
  const gone = await rest(wire, METHOD.filesDelete, target);
  facts.check("DELETE removes the file", gone.status === 200 && gone.json?.data?.deleted === true, `status ${gone.status}`);

  const found = async (mode: string, text: string) => await rest(wire, METHOD.vector, collectionParams, { mode, text, limit: 3 });
  const noVector = (reply: Reply): boolean => reply.json?.error?.code === AiErrorCode.InvalidInput;
  const words = await found("text", "quick brown fox");
  if (noVector(words)) {
    facts.skip("a text search finds the note", "the collection has no vector field in this host");
  } else {
    facts.check("the text search finds the fox note first", words.json?.data?.items?.[0]?.id === foxId && car.status === 201, `status ${words.status}`);
  }
  if (env.hooks.backfill === undefined) {
    facts.skip("a vector search finds the note", "no embedding seam in this host (the desktop plugins file has none); the fake embedding model is used by --fake only");
  } else {
    log(`embedding model used: ${env.embedding}`);
    await env.hooks.backfill();
    const hits = await found("vector", "quick brown fox");
    facts.check("the vector search finds the fox note first", hits.json?.data?.items?.[0]?.id === foxId, `status ${hits.status}`);
  }
}

const wakeBinding = (sessionId: string, wake: Env["wake"]): Record<string, unknown> => ({
  plugin: NOTES_PLUGIN,
  collection: NOTES_COLLECTION,
  ops: [PLUGIN_DATA_SUBSCRIBE_OPS[0]],
  filter: { field: "title", op: "eq", value: TRIGGER_TITLE },
  action: { kind: PluginReactionActionKind.AgentWake, session_id: sessionId, template: wake.template, tools: [...wake.tools], access: PluginReactionAccess.Write },
});

/** 5: an agent_wake reaction. The woken agent writes only a derived note; nothing asks for a permission. */
export async function stepWake(c: Context): Promise<void> {
  const { env, facts } = c;
  const session = env.hooks.createSession !== undefined ? await env.hooks.createSession() : ((await rest(env.wire, METHOD.sessionCreate, {}, {})).json?.data?.session?.id as string);
  c.sessionId = session;
  const binding = wakeBinding(session, env.wake);
  if (env.hooks.createReaction !== undefined) await env.hooks.createReaction(binding);
  else {
    const made = await rest(env.wire, METHOD.reactionCreate, collectionParams, binding);
    if (!facts.check("the reaction is created (REST) with status 201", made.status === 201, `status ${made.status} ${made.json?.error?.code ?? ""}`)) return;
    const approval = made.json?.data?.approval;
    facts.check(
      "the answer binds the tools and access and asks no permission",
      JSON.stringify(approval?.tools) === JSON.stringify(env.wake.tools) && approval?.access === PluginReactionAccess.Write && approval?.asks_permission === false,
      JSON.stringify(approval ?? null),
    );
  }
  const before = new Set(env.rows().notes().map((row) => row.id));
  await rest(env.wire, METHOD.create, collectionParams, { data: { title: TRIGGER_TITLE, body: "wake the agent" } });
  const until = Date.now() + env.waitMs;
  let derived: { id: string; data: Record<string, unknown> } | undefined;
  while (derived === undefined && Date.now() < until) {
    await env.hooks.sweep?.();
    derived = env.rows().notes().find((row) => !before.has(row.id) && row.data["title"] === DERIVED_TITLE);
    if (derived === undefined) await sleep(500);
  }
  if (!facts.check("a derived note exists in the database", derived !== undefined, derived === undefined ? `none after ${env.waitMs} ms` : derived.id)) return;
  const notes = env.rows().notes();
  facts.check("the agent wrote only the derived note (one new note besides the trigger)", notes.filter((row) => !before.has(row.id)).length === 2, `new titles ${JSON.stringify(notes.filter((row) => !before.has(row.id)).map((row) => row.data["title"]))}`);
  facts.check("no approval ask exists for the session (database)", env.rows().asks(session) === 0, `asks ${env.rows().asks(session)}`);
  facts.check("the woken turn used its tool (database)", env.rows().toolCalls(session) >= 1, `tool calls ${env.rows().toolCalls(session)}`);
  const event = await c.sse?.waitFor((item) => changeOf(item)?.record_id === derived!.id && changeOf(item)?.op === PLUGIN_DATA_SUBSCRIBE_OPS[0], 5000);
  facts.check("the create event of the derived note arrived on the stream", event !== null && event !== undefined);
}

/** Steps 1 to 5, each with a limit and one screenshot hook. Returns every fact. */
export async function runSteps(env: Env): Promise<Facts> {
  let name = "";
  const facts = new Facts(() => name);
  const c: Context = { env, facts, noteId: "", seq: { create: "", update: "" }, sse: null, ws: null, sessionId: "" };
  const steps: [string, number, (c: Context) => Promise<void>][] = [
    ["1 collection is active", 30_000, stepActive],
    ["2 REST create, ETag, stale PATCH", 60_000, stepRest],
    ["3 SSE and WebSocket events, replay", 60_000, stepEvents],
    ["4 file and vector search", 90_000, stepFileAndVector],
    ["5 agent_wake reaction", env.waitMs + 60_000, stepWake],
  ];
  try {
    for (const [title, limit, run] of steps) {
      name = title;
      try {
        await step(`${env.label} ${title}`, limit, async () => await run(c));
      } catch (error) {
        facts.check(`${title} finished`, false, error instanceof Error ? error.message : String(error));
      }
      await env.after?.(title);
    }
  } finally {
    c.sse?.close();
    c.ws?.close();
  }
  return facts;
}

// ---- --fake: an in-process host ----

export async function runFake(): Promise<{ ok: boolean; facts: Fact[] }> {
  const { startServer, cleanup, ANN } = await import("../tests/api/Support");
  const { definePlugin } = await import("@agent-harness/kernel");
  const { dataOf } = await import("@agent-harness/plugin-data");
  const temp = mkdtempSync(join(tmpdir(), "pd-live-fake-"));
  const slash = temp.replaceAll("\\", "/");
  const MODEL = "fake:hash";
  const DIMENSION = 1024;
  const scope = { kind: "user", id: ANN.id };
  // the script-owned tool of the woken agent: it writes one derived note (no agent tool for notes exists; none is added)
  const noteTool = definePlugin({
    name: "note-tool",
    inject: ["tools", "data"],
    apply(ctx: any) {
      ctx.tools.register(
        "note_add",
        {
          description: "Add a derived note",
          access: "write",
          inputSchema: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } }, required: ["title"] },
          async handler(input: Record<string, unknown>) {
            const notes = await dataOf(ctx).collection(NOTES_PLUGIN, notesManifest({ model: MODEL, dimension: DIMENSION }));
            const made = await notes.create({ title: String(input["title"]), body: String(input["body"] ?? "") }, { scope });
            return { id: made.id };
          },
        },
        ctx,
      );
    },
  });
  try {
    const running = await startServer(
      {
        plugins: [
          { id: "clock", module: "@agent-harness/plugin-clock/System" },
          { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/fake.db` } },
          { id: "models", module: "@agent-harness/plugin-models/Inline" },
          // the first scripted reply goes to the session title operation, the next two to the woken turn (call the tool, then stop)
          { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["a title", { tools: [{ name: "note_add", input: { title: DERIVED_TITLE, body: "derived from the trigger" } }] }, "done"], cycle: true, embedModel: "hash" } },
          { id: "embedding", module: "@agent-harness/plugin-seams/Embedding", options: { model: MODEL, dimensions: DIMENSION } },
          { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
          { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
          { id: "data", module: "@agent-harness/plugin-data/Data", options: { apiAllow: [`${NOTES_PLUGIN}/${NOTES_COLLECTION}`], gcIntervalSeconds: 0 } },
          { id: "notes-data", module: "@agent-harness/plugin-notes-data/Notes", options: { model: MODEL, dimension: DIMENSION } },
          { id: "note-tool", module: "script/note-tool" },
        ] as never,
        modules: { "script/note-tool": { default: noteTool } },
        agent: { model: "fake:scripted" } as never,
      },
      {},
    );
    const host = running.host as any;
    const notes = await dataOf(host.kernel.root).collection(NOTES_PLUGIN, notesManifest({ model: MODEL, dimension: DIMENSION }));
    const env: Env = {
      wire: { base: running.url, token: "agha_ann_secret" },
      label: "fake",
      rows: () => readOnly(`${temp}/fake.db`),
      embedding: `${MODEL} (the fake provider's deterministic hash embedding, ${DIMENSION} dimensions; no network)`,
      waitMs: 30_000,
      wake: { tools: ["note_add"], template: "A note was created. Add one derived note with note_add." },
      hooks: {
        async backfill() {
          await notes.backfill();
        },
        createSession: async () => (await host.createSession({ caller: ANN })).session.id,
        async createReaction(binding) {
          await host.createPluginReaction(binding, { caller: ANN });
        },
        sweep: async () => void (await host.sweepPluginReactions()),
      },
    };
    const facts = await runSteps(env);
    return { ok: facts.failed.length === 0, facts: facts.all };
  } finally {
    await cleanup();
    try {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
}

// ---- live ----

async function awsLoginValid(): Promise<boolean> {
  return (await exec(["aws", "sts", "get-caller-identity", "--profile", PROFILE], 30_000)).code === 0;
}

async function waitUntil(what: string, ms: number, ready: () => Promise<boolean>): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await ready().catch(() => false)) return;
    await sleep(500);
  }
  console.error(`STALE: ${what}`);
  throw new Error(`STALE: ${what}`);
}

async function runLive(argv: { shots: string; model: string; uiPath: string | null }): Promise<number> {
  if (!(await awsLoginValid())) {
    console.error(`The AWS login of the profile ${PROFILE} is not valid. Run: aws sso login --profile ${PROFILE}  (this script never does, and never uses another profile).`);
    return 2;
  }
  const temp = mkdtempSync(join(tmpdir(), "pd-live-"));
  const data = join(temp, "data");
  mkdirSync(data, { recursive: true });
  mkdirSync(argv.shots, { recursive: true });
  const token = `agha_launch_${crypto.randomUUID().replaceAll("-", "")}`;
  const pids: number[] = [];
  let browser: { close(): Promise<void> } | null = null;
  try {
    const host = join(temp, process.platform === "win32" ? "host.exe" : "host");
    const built = await step("build the host", 300_000, async () => await exec(["bun", "scripts/BuildSidecar.ts", "apps/agent-harness-api/src/Sidecar.ts", host, "--minify", "--worker", "packages/plugin-extractors/src/Worker.ts"], 290_000, { AGENT_HARNESS_DEV_AWS_PROFILE: PROFILE }));
    if (built.code !== 0) throw new Error(`the host build failed: ${built.out.slice(-400)}`);
    const apiPort = await freePort();
    const appPort = await freePort();
    const appUrl = `http://localhost:${appPort}`;
    const base = `http://127.0.0.1:${apiPort}`;
    const profile = join(ROOT, "config/profiles/pc-aws-sso");
    const hostProc = Bun.spawn([host, "--port", String(apiPort)], {
      cwd: data,
      stdin: "pipe",
      stdout: Bun.file(join(temp, "host.log")),
      stderr: Bun.file(join(temp, "host.err.log")),
      env: {
        ...process.env,
        AGENT_HARNESS_DATA_DIR: data,
        AGENT_HARNESS_LAUNCH_TOKEN: token,
        AGENT_HARNESS_PLUGINS: join(ROOT, "config/plugins.desktop.yaml"),
        AGENT_HARNESS_MODEL_LABS: join(profile, "model_labs.yaml"),
        AGENT_HARNESS_MODEL_PROVIDERS: join(profile, "model_providers.yaml"),
        AGENT_HARNESS_AGENT_MODEL: argv.model,
        AGENT_HARNESS_CORS_ORIGINS: appUrl,
        AWS_PROFILE: PROFILE,
      },
    });
    pids.push(hostProc.pid);
    const wire: Wire = { base, token };
    await step("host is up", 90_000, async () => await waitUntil("host did not answer", 80_000, async () => (await rest(wire, METHOD.collections, {})).status === 200));
    const dev = Bun.spawn(["bun", "run", "dev"], { cwd: join(ROOT, "apps/agent-harness-app"), stdin: "ignore", stdout: Bun.file(join(temp, "dev.log")), stderr: Bun.file(join(temp, "dev.err.log")), env: { ...process.env, AGENT_HARNESS_DEV_PORT: String(appPort) } });
    pids.push(dev.pid);
    await step("app dev server is up", 120_000, async () => await waitUntil("app did not answer", 110_000, async () => (await fetch(appUrl)).status === 200));

    const { chromium } = await import("playwright-core");
    const edge = await chromium.launch({ channel: "msedge", headless: false });
    browser = edge;
    const page = await (await edge.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    await page.goto(`${appUrl}/?api=${encodeURIComponent(base)}&token=${encodeURIComponent(token)}`);
    let shotNumber = 0;
    const shot = async (name: string): Promise<void> => {
      shotNumber += 1;
      const file = join(argv.shots, `${String(shotNumber).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`);
      await page.screenshot({ path: file });
      log(`screenshot ${file}`);
    };
    await shot("app-loaded");

    const wake = {
      tools: ["bash"],
      template: `A note was created. Run exactly one bash command and then stop: bun -e "fetch('${base}/api/v1/harness/plugin-data/${NOTES_PLUGIN}/${NOTES_COLLECTION}/records',{method:'POST',headers:{Authorization:'Bearer ${token}','Content-Type':'application/json'},body:JSON.stringify({data:{title:'${DERIVED_TITLE}',body:'derived'}})}).then(r=>console.log(r.status))"`,
    };
    const env: Env = {
      wire,
      label: "live",
      rows: () => readOnly(join(data, "agent.db")),
      embedding: "none in live mode (no embedding seam in the desktop plugins file; the vector part is skipped, the text search runs)",
      waitMs: 240_000,
      wake,
      hooks: {},
      after: shot,
    };
    const facts = await runSteps(env);

    // 6: the UI in Edge. A browser EventSource with a ticket must see a change made through REST.
    const six = new Facts(() => "6 UI in Edge");
    try {
      await step("live 6 UI in Edge", 120_000, async () => {
        const route = sseOf(METHOD.subscribe, collectionParams)!;
        await page.evaluate(
          async ({ api, tok, route, ops, full }) => {
            const reply = await fetch(`${api}${route}/ticket`, { method: "POST", headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json" }, body: JSON.stringify({ include: full }) });
            const ticket = (await reply.json()).data.ticket as string;
            const seen: string[] = [];
            (window as unknown as { __pd: string[] }).__pd = seen;
            const source = new EventSource(`${api}${route}?ticket=${ticket}`);
            // a frame is named by the op of the change (`event: create`), so `onmessage` never sees it: listen on every op.
            // The default `include` is `ids` (no record data in the event), so the ticket asks for `full`: the page looks for the title in the data.
            for (const op of ops) source.addEventListener(op, (event) => seen.push((event as MessageEvent).data));
            await new Promise((resolve) => (source.onopen = resolve));
          },
          { api: base, tok: token, route, ops: [...PLUGIN_DATA_SUBSCRIBE_OPS], full: PLUGIN_DATA_SUBSCRIBE_INCLUDES[1] },
        );
        const title = `ui-note-${Date.now()}`;
        await rest(wire, METHOD.create, collectionParams, { data: { title, body: "seen in the browser" } });
        await page.waitForFunction((word) => ((window as unknown as { __pd: string[] }).__pd ?? []).some((line) => line.includes(word)), title, { timeout: 30_000 }).then(
          () => six.check("the browser EventSource (ticket) saw the change made through REST", true),
          () => six.check("the browser EventSource (ticket) saw the change made through REST", false, "no event within 30 s"),
        );
        if (argv.uiPath === null) six.skip("the page lists the new note", "no UI page lists plugin data notes at this tip; pass --ui-path <route> to check one");
        else {
          await page.goto(`${appUrl}${argv.uiPath}?api=${encodeURIComponent(base)}&token=${encodeURIComponent(token)}`);
          const found = await page.getByText(title).first().waitFor({ timeout: 30_000 }).then(() => true, () => false);
          six.check(`the page ${argv.uiPath} shows the note text`, found);
        }
        await shot("6 ui change");
      });
    } catch (error) {
      six.check("step 6 finished", false, error instanceof Error ? error.message : String(error));
    }
    return summary([...facts.all, ...six.all]);
  } finally {
    await browser?.close().catch(() => undefined);
    for (const pid of pids.reverse()) killTree(pid);
    await sleep(500);
    try {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
}

/** Print the facts; the exit code: 0 when none failed. */
export function summary(facts: readonly Fact[]): number {
  for (const fact of facts) console.log(`${fact.ok === true ? "ok  " : fact.ok === "skip" ? "SKIP" : "FAIL"} [${fact.step}] ${fact.name}${fact.detail === "" ? "" : ` (${fact.detail})`}`);
  const failed = facts.filter((fact) => fact.ok === false).length;
  log(`${facts.length} facts, ${failed} failed, ${facts.filter((fact) => fact.ok === "skip").length} skipped`);
  return failed === 0 ? 0 : 1;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const arg = (name: string, fallback: string | null): string | null => {
    const at = args.indexOf(`--${name}`);
    return at >= 0 ? (args[at + 1] ?? fallback) : fallback;
  };
  const code = args.includes("--fake")
    ? summary((await runFake()).facts)
    : await runLive({ shots: resolve(arg("shots", "work/plugin-data-live/shots")!), model: arg("model", DEFAULT_MODEL)!, uiPath: arg("ui-path", null) });
  process.exit(code);
}
