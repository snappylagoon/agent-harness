// The client the host drives, as a port: the calls `agha acp` makes and the fields it reads, nothing more. A library package never
// imports an app, so the `AgentClient` of the client SDK is not named here: the CLI passes it in, and it fits this shape.

type Page = { readonly items: readonly unknown[]; readonly nextCursor?: string | null };
type McpServerView = { readonly id: string; readonly transport: string; readonly status: string; readonly error: string | null };
type McpServerSpec = { readonly [key: string]: unknown };

/** A followed feed: lines as they come, and the cursor of the last one. */
export interface AcpFeed extends AsyncIterable<unknown> {
  readonly cursor?: string | null;
}

export interface AcpHostClient {
  readonly meta: { info(): Promise<{ readonly serverVersion?: string }> };
  readonly projects: { add(input: { path: string }): Promise<{ readonly id: string }> };
  readonly sessions: {
    create(input: { sessionType: string; project?: string }): Promise<{ readonly session: { readonly id: string } }>;
    get(input: { sessionId: string }): Promise<unknown>;
    transcript(input: { sessionId: string; limit: number; cursor?: string }): Promise<Page>;
    readonly settings: {
      get(input: { sessionId: string }): Promise<unknown>;
      update(input: { sessionId: string; config?: Record<string, unknown> }): Promise<unknown>;
    };
  };
  readonly turns: {
    start(input: { sessionId: string; message: string }): Promise<{ readonly turn?: { readonly id: string } | null }>;
    cancel(input: { sessionId: string; turnId: string }): Promise<unknown>;
    follow(input: { sessionId: string; turnId: string; after?: string }, options: { signal: AbortSignal }): AcpFeed;
    get(input: { sessionId: string; turnId: string }): Promise<{ readonly turn: { readonly state: string } }>;
    answer(input: { sessionId: string; turnId: string; askId: string; approved: boolean; duration: "once" | "turn" | "session" }): Promise<unknown>;
  };
  readonly approvals: {
    watch(input: { sessionId: string }, options: { signal: AbortSignal }): AsyncIterable<unknown>;
    answer(input: { sessionId: string; askId: string; raisedSessionId?: string; approved: boolean; duration: "once" | "turn" | "session" }): Promise<unknown>;
  };
  readonly commands: { list(input: { sessionId: string }): Promise<Page> };
  readonly skills: { list(input: { sessionId: string }): Promise<Page> };
  readonly mcp: {
    readonly sessionServers: {
      attach(input: { sessionId: string; servers: readonly McpServerSpec[] }): Promise<{ readonly items: readonly McpServerView[] }>;
      detach(input: { sessionId: string }): Promise<unknown>;
    };
  };
}

/** An error of the client SDK: it keeps a stable `code` (a duck check, so this package does not import the SDK). */
export const isCodedError = (value: unknown): value is Error & { readonly code: string } =>
  value instanceof Error && typeof (value as { code?: unknown }).code === "string";
