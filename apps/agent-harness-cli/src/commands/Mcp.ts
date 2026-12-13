import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { orNone, renderPairs, renderTable, shorten } from "../Format";

/** The words `mcp.servers.set_loading` takes (the wire spelling); `on-demand` is accepted as the same thing. */
const LOADING = ["always", "on_demand"] as const;
type Loading = (typeof LOADING)[number];

const YES = flag("yes", "boolean", "Do not ask", { short: "y" });

/** Asks `question` unless `--yes`; anything but y is a `UsageError` (exit 2) and nothing is sent. */
export async function confirm(ctx: Context, question: string, refusal: string): Promise<void> {
  if (ctx.flags.bool("yes")) {
    return;
  }
  const answer = await ctx.io.readLine(`${question} [y/N] `);
  if (answer === null || !/^y(es)?$/i.test(answer.trim())) {
    throw new UsageError(`${refusal}: pass --yes, or answer y`);
  }
}

const SECRET_NAME = /authorization|token|key|secret|cookie|password|credential/i;

/** `NAME=VALUE` pairs to the headers object; a header that looks like it carries a secret must be a reference (`secret:env:NAME`), never the value. */
export function parseHeaders(pairs: readonly string[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const pair of pairs) {
    const at = pair.indexOf("=");
    if (at < 1) {
      throw new UsageError(`--header takes NAME=VALUE, got "${pair.split("=")[0]}"`);
    }
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1);
    if (SECRET_NAME.test(name) && !value.startsWith("secret:")) {
      throw new UsageError(`header ${name} looks like a secret: give a reference such as ${name}=secret:env:MY_VARIABLE, not the value`);
    }
    headers[name] = value;
  }
  return headers;
}

function parseLoading(word: string): Loading {
  const wire = word.replace(/-/g, "_");
  if (!(LOADING as readonly string[]).includes(wire)) {
    throw new UsageError(`loading is one of: ${LOADING.join(", ")} (got "${word}")`);
  }
  return wire as Loading;
}

type ServerView = Awaited<ReturnType<Context["client"]["mcp"]["servers"]["connect"]>>;

function showServer(server: ServerView): string {
  const lines = renderPairs([
    ["id", server.id],
    ["transport", server.transport],
    ["target", server.target],
    ["origin", server.origin],
    ["status", server.status],
    ["enabled", server.enabled],
    ["loading", server.loading],
    ["error", server.error],
    ["connected", server.connectedAt],
    ["tools", server.tools.length],
  ]);
  return server.tools.length === 0 ? lines : `${lines}\n\n${renderTable(["tool", "access", "what"], server.tools.map((t) => [t.name, t.access, shorten(t.description, 60)]))}`;
}

const ls: Command = {
  path: ["mcp", "ls"],
  summary: "The MCP servers declared (plugins file, connected by a person, a bundle) with their state",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: [],
  examples: ["agha mcp ls", "agha mcp ls --json"],
  async run(ctx) {
    const page = await ctx.client.mcp.servers.list({});
    ctx.print(page, () =>
      orNone(
        renderTable(
          ["id", "status", "loading", "origin", "tools", "target"],
          page.items.map((s) => [s.id, s.status, s.loading, s.origin, s.tools.length, s.target]),
        ),
        page.items.length,
        "MCP servers",
      ),
    );
  },
};

const connect: Command = {
  path: ["mcp", "connect"],
  summary: "Connect an MCP server: a declared one by id, or a new http server with --server-url",
  usage: "<server-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("server-url", "string", "The http address of a server that is not declared yet", { value: "<url>" }),
    flag("header", "list", "A header NAME=VALUE, repeatable; a secret is a reference: Authorization=secret:env:NAME", { value: "<NAME=VALUE>" }),
    flag("trust-annotations", "boolean", "Let a tool the server marks read-only run unasked"),
  ],
  examples: ["agha mcp connect docs", "agha mcp connect docs --server-url https://mcp.example.com/mcp --header Authorization=secret:env:DOCS_TOKEN"],
  async run(ctx) {
    const url = ctx.flags.string("server-url");
    const headerPairs = ctx.flags.list("header");
    const server = await ctx.client.mcp.servers.connect({
      serverId: ctx.args[0]!,
      ...(url === undefined ? {} : { url }),
      ...(headerPairs.length === 0 ? {} : { headers: parseHeaders(headerPairs) }),
      trustAnnotations: ctx.flags.bool("trust-annotations"),
    });
    ctx.print(server, () => showServer(server));
  },
};

const disconnect: Command = {
  path: ["mcp", "disconnect"],
  summary: "Disconnect an MCP server: its tools leave the registry; it stays declared",
  usage: "<server-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [YES],
  examples: ["agha mcp disconnect docs --yes"],
  async run(ctx) {
    const serverId = ctx.args[0]!;
    await confirm(ctx, `disconnect MCP server ${serverId}?`, "not disconnected");
    const server = await ctx.client.mcp.servers.disconnect({ serverId });
    ctx.print(server, () => `disconnected ${server.id} (${server.status})`);
  },
};

const rm: Command = {
  path: ["mcp", "rm"],
  summary: "Forget an MCP server a person connected (a declared one is only disconnected)",
  usage: "<server-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [YES],
  examples: ["agha mcp rm docs --yes"],
  async run(ctx) {
    const serverId = ctx.args[0]!;
    await confirm(ctx, `forget MCP server ${serverId}?`, "not removed");
    const result = await ctx.client.mcp.servers.remove({ serverId });
    ctx.print(result, () => `removed ${serverId}`);
  },
};

const loading: Command = {
  path: ["mcp", "loading"],
  summary: "How a server's tools reach the model: always in every request, or on_demand (loaded with load_tools)",
  usage: "<server-id> <always|on_demand>",
  min: 2,
  max: 2,
  client: true,
  flags: [],
  examples: ["agha mcp loading docs always", "agha mcp loading docs on_demand"],
  async run(ctx) {
    const server = await ctx.client.mcp.servers.setLoading({ serverId: ctx.args[0]!, loading: parseLoading(ctx.args[1]!) });
    ctx.print(server, () => `${server.id} loads its tools ${server.loading}`);
  },
};

export const MCP_COMMANDS: readonly Command[] = [ls, connect, disconnect, rm, loading];
