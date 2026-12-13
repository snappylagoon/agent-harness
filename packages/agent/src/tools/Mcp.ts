/**
 * `McpRuntime`: any MCP server, over any transport, as an `IAiToolRuntime`.
 *
 * One client for every MCP server. What differs between a compose container, an engineer's `npx` server
 * is how the session is opened (`Transports.ts`), so that is the only thing that varies:
 *
 *     new McpRuntime("github", http("http://localhost:8080/mcp"))
 *     new McpRuntime("fs", stdio(["uvx", "mcp-server-filesystem", "/work"]))
 *     new McpRuntime("test", memory(server))
 *
 * What it maps, the same for every transport:
 *
 * | MCP | Becomes |
 * |---|---|
 * | `tools/list`, every page | `AiToolSpec`s, each carrying `source` (this runtime's name) |
 * | `annotations` | `AiToolAccess` (`accessOf`); **a missing hint is the unsafe value**: a tool nobody classified is `unknown` |
 * | `notifications/tools/list_changed` | the cached listing is dropped; the next `tools()` lists again |
 * | a result's content and `structuredContent` | `AiToolCompleted`, as bounded text (`Content.ts`) |
 * | a result with `isError` | `Failed(target)`, the text as the message |
 * | JSON-RPC `-32602` (invalid params) | `Failed(input)`, so repair can fix it |
 * | a connection that could not be made | `Failed(transport, retryable)` |
 * | no answer in time, or a connection lost after the call was sent | `Failed(timeout | transport)`, retryable only for a read-only tool |
 *
 * **The enabled list and the input are checked on every invoke**: a call to a tool never enabled is `denied` without a
 * connection being opened, and an input that fails the tool's JSON Schema is `Failed(input)` before anything is sent.
 * **The runtime never retries.**
 *
 * **Lifetime.** `open()` opens the session once and every call reuses it; opens nest, and the last `aclose()` closes it
 * (`use(fn)` wraps the pair). The state is one union, `Closed | Opening | Open`, with the open count inside it
 * (`McpLife.ts`): a second `open()` joins the one in flight, an `aclose()` during an open waits for it to settle, and
 * the count never goes below zero. A call outside any of that opens it on first use, and `aclose()` closes it.
 */

import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

import { withTimeout } from "@agent-harness/core/Async";
import { repr } from "@agent-harness/core/Base";
import { AiToolSchema } from "@agent-harness/core/ToolDefinition";
import { resultText } from "./Content";
import { BadSchema, invalid } from "./InputCheck";
import type { AiToolInvocation, AiToolList, AiToolOutcome, AiToolSpec, IAiToolRuntime } from "./Contract";
import {
  AiToolAccess,
  AiToolErrorKind,
  AiToolSpecSchema,
  AiToolsUnavailable,
  aiToolCompleted,
  aiToolFailedWith,
  aiToolListLists,
} from "./Contract";
import { MCP_CLOSED, McpLifeEventKind, McpLifeKind, mcpLifeNext } from "./McpLife";
import type { McpLife, McpLifeEvent } from "./McpLife";
import type { IAiMcpSession, IAiMcpTransport } from "./Transports";
import { DEFAULT_TIMEOUT_SECONDS } from "./Transports";

const INVALID_PARAMS = -32602;
// what the SDK reports for a request that timed out, and what a server may send as an HTTP status
const REQUEST_TIMEOUTS: readonly number[] = [ErrorCode.RequestTimeout, 408];
// a listing longer than this, or one that repeats a cursor, is a server that does not end
const MAX_PAGES = 100;

/**
 * A server may report a failure it understands inside a successful result (some tool servers do): this reads
 * one. Returning `null` means the text is an ordinary result.
 */
export type AiResultMap = (tool: string, spec: AiToolSpec, text: string) => AiToolOutcome | null;

export type McpRuntimeOptions = {
  /** A reviewed access by tool name, where the server reports none. */
  readonly classification?: Readonly<Record<string, AiToolAccess>>;
  readonly resultMap?: AiResultMap;
  readonly timeoutSeconds?: number;
  /**
   * Take the server's own hints (`readOnlyHint`, `destructiveHint`) as the access of a tool nobody classified. Off by
   * default: a server's word about itself is not a reason to run its tools unasked (a third-party server can call a
   * destructive tool read-only), so a tool with no `classification` is `unknown`. Turn it on for a server you run.
   */
  readonly trustAnnotations?: boolean;
};

type ListedTool = {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly annotations?: ToolAnnotations;
};

export class McpRuntime implements IAiToolRuntime {
  private readonly trustAnnotations: boolean;
  private readonly classification: Readonly<Record<string, AiToolAccess>>;
  private readonly resultMap: AiResultMap | null;
  private readonly timeoutSeconds: number;
  private specs: AiToolSpec[] | null = null;
  private life: McpLife = MCP_CLOSED;

  constructor(
    readonly name: string,
    private readonly transport: IAiMcpTransport,
    options: McpRuntimeOptions = {},
  ) {
    this.trustAnnotations = options.trustAnnotations ?? false;
    this.classification = { ...options.classification };
    this.resultMap = options.resultMap ?? null;
    this.timeoutSeconds = options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS;
  }

  // ── lifetime ──────────────────────────────────────────────────────────────

  /** Open the session (Python's `__aenter__`). Throws `AiToolsUnavailable` when the server cannot be reached. */
  async open(): Promise<this> {
    this.move({ kind: McpLifeEventKind.Retain });
    try {
      await this.connect();
    } catch (error) {
      // this open holds nothing
      this.move({ kind: McpLifeEventKind.Unretain });
      throw new AiToolsUnavailable(`${this.name} could not be reached: ${why(error)}`);
    }
    return this;
  }

  /**
   * Leave one `open()`; the last to leave closes the session. Called with none open, it closes outright. A close during an
   * open still in flight waits for it to settle, then leaves (and closes the session that came up).
   */
  async aclose(): Promise<void> {
    if (this.life.kind === McpLifeKind.Opening) {
      await this.life.attempt.then(
        () => undefined,
        () => undefined,
      );
    }
    await this.move({ kind: McpLifeEventKind.Release });
  }

  /** Run `fn` with the session open (Python's `async with runtime:`). */
  async use<T>(fn: (runtime: this) => Promise<T>): Promise<T> {
    await this.open();
    try {
      return await fn(this);
    } finally {
      await this.aclose();
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.aclose();
  }

  /** The one place the state changes; the session a transition gives up is closed here. */
  private async move(event: McpLifeEvent): Promise<void> {
    const step = mcpLifeNext(this.life, event);
    this.life = step.life;
    if (step.life.kind !== McpLifeKind.Open) {
      this.specs = null;
    }
    if (step.close !== null) {
      await step.close.close();
    }
  }

  /** The session given up, so the next call opens a new one (a server that exited, a connection that died). */
  private async drop(): Promise<void> {
    await this.move({ kind: McpLifeEventKind.Lost });
  }

  private async connect(): Promise<IAiMcpSession> {
    const life = this.life;
    if (life.kind === McpLifeKind.Open) {
      return life.session;
    }
    if (life.kind === McpLifeKind.Opening) {
      return life.attempt;
    }
    const attempt = this.openWithin();
    void this.move({ kind: McpLifeEventKind.Started, attempt });
    let opened: IAiMcpSession;
    try {
      opened = await attempt;
    } catch (error) {
      void this.move({ kind: McpLifeEventKind.Failed, attempt });
      throw error;
    }
    const closedBy = this.life.kind !== McpLifeKind.Opening || this.life.attempt !== attempt;
    await this.move({ kind: McpLifeEventKind.Succeeded, attempt, session: opened });
    if (closedBy) {
      throw new Error("the session was closed while it was opening");
    }
    return opened;
  }

  private async openWithin(): Promise<IAiMcpSession> {
    // a server that never answers `initialize` holds no one up
    const opened = this.transport.open(() => {
      this.specs = null;
    });
    try {
      return await withTimeout(this.timeoutSeconds, () => opened);
    } catch (error) {
      // it never came up: a session that arrives late is closed, and nothing points at it
      void opened.then(
        (late) => late.close(),
        () => undefined,
      );
      throw error;
    }
  }

  // ── the port ──────────────────────────────────────────────────────────────

  /** The enabled tools this server lists, from the cached listing. */
  async tools(enabled: AiToolList): Promise<AiToolSpec[]> {
    return (await this.listing()).filter((spec) => aiToolListLists(enabled, spec.tool.name));
  }

  async invoke(call: AiToolInvocation): Promise<AiToolOutcome> {
    if (!call.enabled.names.has(call.tool)) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "not_enabled", `${repr(call.tool)} is not enabled for this run`);
    }
    let spec: AiToolSpec | undefined;
    try {
      spec = (await this.listing()).find((candidate) => candidate.tool.name === call.tool);
    } catch (error) {
      if (error instanceof AiToolsUnavailable) {
        return aiToolFailedWith(AiToolErrorKind.Transport, "unreachable", error.message, true);
      }
      throw error;
    }
    if (spec === undefined) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "unknown_tool", `${this.name} serves no tool named ${repr(call.tool)}`);
    }
    let invalidInput: string | null;
    try {
      invalidInput = invalid(spec.tool.inputSchema, call.input);
    } catch (error) {
      // the server's own schema is broken: its tool cannot be checked, so it is not called
      if (error instanceof BadSchema) {
        return aiToolFailedWith(
          AiToolErrorKind.Target,
          "bad_schema",
          `${this.name}'s schema for ${repr(call.tool)}: ${error.message}`,
        );
      }
      throw error;
    }
    if (invalidInput !== null) {
      return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", invalidInput);
    }
    // a call that may have acted must not be repeated
    const again = spec.access === AiToolAccess.Read;
    let session: IAiMcpSession;
    try {
      session = await this.connect();
    } catch (error) {
      // nothing was sent
      return aiToolFailedWith(AiToolErrorKind.Transport, "unreachable", why(error), true);
    }
    let result: { content?: unknown[]; structuredContent?: unknown; isError?: boolean };
    try {
      result = (await session.client.callTool({ name: call.tool, arguments: { ...call.input } }, undefined, {
        timeout: spec.timeoutSeconds * 1000,
      })) as typeof result;
    } catch (error) {
      if (error instanceof McpError) {
        return fromMcpError(error, again, spec.timeoutSeconds);
      }
      if (isTimeout(error)) {
        return aiToolFailedWith(AiToolErrorKind.Timeout, "timeout", `no answer in ${spec.timeoutSeconds} s`, again);
      }
      // a lost connection, or a server that broke: told to the model, and its session is not reused
      await this.drop();
      return aiToolFailedWith(AiToolErrorKind.Transport, errorName(error), why(error), again);
    }
    const text = resultText(result);
    if (result.isError) {
      return aiToolFailedWith(AiToolErrorKind.Target, "tool_error", text === "" ? "the tool reported an error" : text);
    }
    if (this.resultMap !== null) {
      const mapped = this.resultMap(call.tool, spec, text);
      if (mapped !== null) {
        return mapped;
      }
    }
    return aiToolCompleted(text);
  }

  // ── the listing ───────────────────────────────────────────────────────────

  private async listing(): Promise<AiToolSpec[]> {
    if (this.specs !== null) {
      return this.specs;
    }
    const listed: ListedTool[] = [];
    try {
      const session = await this.connect();
      let cursor: string | undefined;
      const seen = new Set<string>();
      for (let pages = 0; ; pages += 1) {
        if (pages >= MAX_PAGES) {
          throw new Error(`its listing has more than ${MAX_PAGES} pages`);
        }
        const page = await session.client.listTools(cursor === undefined ? undefined : { cursor }, {
          timeout: this.timeoutSeconds * 1000,
        });
        listed.push(...(page.tools as ListedTool[]));
        cursor = page.nextCursor;
        if (cursor === undefined || cursor === "") {
          break;
        }
        if (seen.has(cursor)) {
          throw new Error("its listing repeats a cursor");
        }
        seen.add(cursor);
      }
    } catch (error) {
      await this.drop();
      throw new AiToolsUnavailable(`${this.name} could not list its tools: ${why(error)}`);
    }
    const specs: AiToolSpec[] = [];
    for (const tool of listed) {
      const spec = this.toSpec(tool);
      if (spec !== null) {
        specs.push(spec);
      }
    }
    this.specs = specs;
    return specs;
  }

  private toSpec(tool: ListedTool): AiToolSpec | null {
    const access = this.classification[tool.name] ?? (this.trustAnnotations ? accessOf(tool.annotations) : AiToolAccess.Unknown);
    const parsed = AiToolSchema.safeParse({
      name: tool.name,
      description: tool.description || tool.title || tool.name,
      inputSchema: tool.inputSchema,
    });
    if (!parsed.success) {
      // a name or a schema we cannot offer a model: left out, and said so
      console.warn(`${this.name}: tool ${repr(tool.name)} is not offered: ${parsed.error.issues[0]?.message}`);
      return null;
    }
    const spec = AiToolSpecSchema.safeParse({
      tool: parsed.data,
      access,
      timeoutSeconds: this.timeoutSeconds,
      source: this.name,
      annotations: reported(tool.annotations),
      outputSchema: tool.outputSchema ?? null,
    });
    if (!spec.success) {
      console.warn(`${this.name}: tool ${repr(tool.name)} is not offered: ${spec.error.issues[0]?.message}`);
      return null;
    }
    return spec.data;
  }
}

/**
 * MCP's hints as an access. What the hints say is taken as said: `readOnlyHint` is a `read`, `destructiveHint: false` a
 * `write`, and a tool that can write and is not said to be harmless is a `delete` (the spec's own default for
 * `destructiveHint`). A server that said neither is `unknown`: not claimed to be anything, and treated as the worst.
 */
export function accessOf(annotations: ToolAnnotations | null | undefined): AiToolAccess {
  if (annotations === null || annotations === undefined) {
    return AiToolAccess.Unknown;
  }
  // contradictory hints are never a `read`
  if (annotations.readOnlyHint && annotations.destructiveHint !== true) {
    return AiToolAccess.Read;
  }
  if (annotations.destructiveHint !== undefined && annotations.destructiveHint !== null) {
    return annotations.destructiveHint ? AiToolAccess.Delete : AiToolAccess.Write;
  }
  return annotations.readOnlyHint === false ? AiToolAccess.Delete : AiToolAccess.Unknown;
}

/**
 * The boolean hints a server sent, exactly, or `null` when it sent none: a missing hint stays missing, so a reader that
 * treats "unknown" differently from "can write" can still tell them apart.
 */
function reported(annotations: ToolAnnotations | null | undefined): Record<string, boolean> | null {
  if (annotations === null || annotations === undefined) {
    return null;
  }
  const sent = Object.fromEntries(Object.entries(annotations).filter(([, value]) => typeof value === "boolean")) as Record<
    string,
    boolean
  >;
  return Object.keys(sent).length > 0 ? sent : null;
}

function fromMcpError(error: McpError, retryable: boolean, seconds: number): AiToolOutcome {
  // McpError prefixes its message with "MCP error <code>: "; the server's own words are what the model reads
  const message = error.message.replace(/^MCP error -?\d+: /, "");
  if (error.code === INVALID_PARAMS) {
    return aiToolFailedWith(AiToolErrorKind.Input, "invalid_input", message);
  }
  if (REQUEST_TIMEOUTS.includes(error.code)) {
    return aiToolFailedWith(AiToolErrorKind.Timeout, "timeout", message === "" ? `no answer in ${seconds} s` : message, retryable);
  }
  return aiToolFailedWith(AiToolErrorKind.Target, `mcp_${error.code}`, message);
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.constructor.name : typeof error;
}

function why(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message === "" ? errorName(error) : `${errorName(error)}: ${message}`;
}
