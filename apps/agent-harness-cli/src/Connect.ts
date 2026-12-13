import { createAiClient, createClient, createLocalClient } from "@agent-harness/client-sdk";
import type { Dispatch, FetchLike, LocalSubscribe } from "@agent-harness/client-sdk";

import { UsageError } from "./Args";
import type { Connection, Io } from "./Io";
import type { Settings } from "./Settings";

const RANGE = /^bytes=(\d*)-(\d*)$/;

/** `bytes=0-99`, `bytes=5-`, `bytes=-10` as the dispatcher states a range. */
function byteRange(header: string | undefined): { start?: number; end?: number; suffix?: number } | undefined {
  const match = header === undefined ? null : RANGE.exec(header);
  if (match === null) {
    return undefined;
  }
  const [, from = "", to = ""] = match;
  return from === "" ? { suffix: Number(to) } : { start: Number(from), ...(to === "" ? {} : { end: Number(to) }) };
}

/**
 * The host in this process: the config files build a host, the API app's dispatcher answers for it, and the SDK's local client calls it.
 * The SDK has no server code; this is the one place the CLI joins them.
 */
async function connectLocal(settings: Settings): Promise<Connection> {
  const { plugins, agentModel, files, tenant } = settings.local;
  if (plugins === undefined) {
    throw new UsageError("--local needs a plugins file: --plugins <file> (or AGENT_HARNESS_PLUGINS, or a profile with `profile set <name> --plugins <file>`)");
  }
  const [{ createHost }, { createDispatcher, localCaller }, { AiCallerSchema }, { bundledOptions }] = await Promise.all([
    import("@agent-harness/host"),
    import("@agent-harness/api"),
    import("@agent-harness/core"),
    import("@agent-harness/api/Modules"), // the module map a compiled binary needs (docs/COMPILED_BUILD.md)
  ]);
  const host = await createHost({
    ...bundledOptions(),
    plugins,
    ...(tenant === undefined ? {} : { tenant }),
    ...(files === undefined ? {} : { files: { kind: "local", directory: files } }),
    ...(agentModel === undefined ? {} : { agent: { model: agentModel } }),
  });
  await host.start();
  const dispatcher = createDispatcher(host);
  const caller = localCaller(AiCallerSchema.parse({ id: "cli" }), tenant ?? "default");
  const dispatch: Dispatch = async (request) => {
    const range = byteRange(request.range);
    const out = await dispatcher({
      method: request.method,
      params: request.params,
      caller,
      ...(request.body === undefined ? {} : { body: request.body as Uint8Array }),
      ...(request.contentType === undefined ? {} : { contentType: request.contentType }),
      ...(range === undefined ? {} : { range }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    if (!out.ok) {
      return { ok: false, error: out.error };
    }
    if (out.download !== undefined) {
      const d = out.download;
      return {
        body: d.stream,
        status: d.range === null ? 200 : 206,
        contentType: d.mediaType,
        contentLength: d.range === null ? d.size : d.range.end - d.range.start + 1,
        ...(d.range === null ? {} : { contentRange: `bytes ${d.range.start}-${d.range.end}/${d.size}` }),
      };
    }
    return out.data;
  };
  const subscribe: LocalSubscribe = (request) =>
    (async function* notifications() {
      const subscription = await dispatcher.subscribe({ method: request.method, params: request.params, caller, ...(request.signal === undefined ? {} : { signal: request.signal }) });
      for await (const item of subscription.events) {
        yield { cursor: item.cursor, event: item.event as Record<string, unknown> };
      }
    })();
  return { client: createLocalClient(dispatch, { subscribe }), close: () => host.dispose() };
}

/** Every request on standard error, without a header or a body: a token cannot appear in it. */
function loggingFetch(io: Io): FetchLike {
  return async (input, init) => {
    const started = performance.now();
    try {
      const response = await fetch(input, init);
      io.stderr(`${init?.method ?? "GET"} ${input} -> ${response.status} (${Math.round(performance.now() - started)} ms)\n`);
      return response;
    } catch (error) {
      io.stderr(`${init?.method ?? "GET"} ${input} failed: ${error instanceof Error ? error.message : String(error)}\n`);
      throw error;
    }
  };
}

/** A client for the settings: over HTTP and the WebSocket, or in process. */
export async function connect(settings: Settings, io: Io): Promise<Connection> {
  if (io.connect !== undefined) {
    return io.connect(settings);
  }
  if (settings.mode === "local") {
    if (settings.verbose) {
      io.stderr(`in process, plugins ${settings.local.plugins ?? "(none)"}\n`);
    }
    return connectLocal(settings);
  }
  if (settings.url === null) {
    throw new UsageError("no server: pass --url <url> (or set AGENT_HARNESS_URL, or a profile), or use --local --plugins <file>");
  }
  if (settings.verbose) {
    io.stderr(`server ${settings.url}, token ${settings.token === null ? "not set" : `set (from ${settings.tokenSource})`}\n`);
  }
  const client = createClient({
    baseUrl: settings.url,
    token: settings.token ?? "",
    ...(settings.verbose ? { fetch: loggingFetch(io) } : {}),
  });
  const ai = createAiClient({ baseUrl: settings.url, token: settings.token ?? "", ...(settings.verbose ? { fetch: loggingFetch(io) } : {}) });
  return { client, ai, close: () => client.close() };
}
