/**
 * A minimal Chrome DevTools Protocol client for the WebView2 remote-debugging port of the desktop check (G51).
 * It only listens: it never reloads, navigates or closes the page (a reload starts a second sidecar before the first exits).
 * The pure parts (`parseTargets`, `collectEvent`) are unit tested; `connectCdp` is the thin socket around them.
 */

export type CdpTarget = { readonly type: string; readonly url: string; readonly webSocketDebuggerUrl: string };
export type CdpFinding = { readonly source: "console" | "exception" | "log"; readonly level: string; readonly text: string };

const FINDING_CONSOLE_TYPES: readonly string[] = ["error", "warning", "assert"];
const FINDING_LOG_LEVELS: readonly string[] = ["error", "warning"];

/** The page targets of `GET /json` that can be attached to. */
export function parseTargets(json: unknown): CdpTarget[] {
  if (!Array.isArray(json)) return [];
  const targets: CdpTarget[] = [];
  for (const item of json as Record<string, unknown>[]) {
    if (item?.type === "page" && typeof item.webSocketDebuggerUrl === "string") {
      targets.push({ type: "page", url: typeof item.url === "string" ? item.url : "", webSocketDebuggerUrl: item.webSocketDebuggerUrl });
    }
  }
  return targets;
}

type RemoteObject = { value?: unknown; description?: string };

function argText(arg: RemoteObject): string {
  if (arg.value !== undefined) return String(arg.value);
  return arg.description ?? "";
}

/** A CDP message as a finding when it is a console error or warning or assert, an exception, or an error or warning log entry. */
export function collectEvent(message: unknown): CdpFinding | undefined {
  const { method, params } = (message ?? {}) as { method?: string; params?: Record<string, any> };
  if (params === undefined) return undefined;
  if (method === "Runtime.consoleAPICalled" && FINDING_CONSOLE_TYPES.includes(params.type)) {
    const args = (params.args ?? []) as RemoteObject[];
    return { source: "console", level: params.type, text: args.map(argText).join(" ") };
  }
  if (method === "Runtime.exceptionThrown") {
    const details = params.exceptionDetails ?? {};
    return { source: "exception", level: "error", text: details.exception?.description ?? details.text ?? "exception" };
  }
  if (method === "Log.entryAdded" && FINDING_LOG_LEVELS.includes(params.entry?.level)) {
    // a failed load is named by its url: the text alone ("404") does not say which resource
    const url = typeof params.entry.url === "string" && params.entry.url !== "" ? ` [${params.entry.url}]` : "";
    return { source: "log", level: params.entry.level, text: `${String(params.entry.text ?? "")}${url}` };
  }
  return undefined;
}

export type CdpSession = {
  readonly findings: CdpFinding[];
  /** Runtime.evaluate of an expression; the value it returns by value. */
  evaluate(expression: string): Promise<unknown>;
  close(): void;
};

/** The first page target of the debugging port, or undefined until the webview is up. */
export async function findPage(port: number): Promise<CdpTarget | undefined> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json`);
    return parseTargets(await response.json())[0];
  } catch {
    return undefined;
  }
}

/** Attaches to the page, enables Runtime and Log and collects findings until `close`. */
export async function connectCdp(target: CdpTarget, timeoutMs = 10_000): Promise<CdpSession> {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  const findings: CdpFinding[] = [];
  const pending = new Map<number, (value: unknown) => void>();
  let nextId = 1;
  socket.addEventListener("message", (event) => {
    let message: { id?: number; result?: unknown };
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message.id !== undefined) {
      pending.get(message.id)?.(message.result);
      pending.delete(message.id);
      return;
    }
    const finding = collectEvent(message);
    if (finding !== undefined) findings.push(finding);
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("STALE: the CDP socket did not open")), timeoutMs);
    socket.addEventListener("open", () => (clearTimeout(timer), resolve()));
    socket.addEventListener("error", () => (clearTimeout(timer), reject(new Error("the CDP socket failed"))));
  });
  const send = (method: string, params: Record<string, unknown> = {}): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => (pending.delete(id), reject(new Error(`STALE: CDP ${method} did not answer`))), timeoutMs);
      pending.set(id, (value) => (clearTimeout(timer), resolve(value)));
      socket.send(JSON.stringify({ id, method, params }));
    });
  await send("Runtime.enable");
  await send("Log.enable");
  return {
    findings,
    async evaluate(expression) {
      const result = (await send("Runtime.evaluate", { expression, returnByValue: true })) as { result?: { value?: unknown } } | undefined;
      return result?.result?.value;
    },
    close: () => socket.close(),
  };
}
