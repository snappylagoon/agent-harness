import { fail } from "@agent-harness/client-sdk/testing";
import type { MethodResult } from "@agent-harness/client-sdk";
import type { Script, StreamScript } from "@agent-harness/client-sdk/testing";

import { decodeBase64, encodeBase64 } from "../features/terminal/Base64";
import type { DemoContext } from "./Context";

// The terminals of the demo world: in memory, with a scripted fake shell, so the demo and the UI tests can open a terminal with no host and no pty. The shell
// prints a banner and a `$ ` prompt, echoes what is typed, answers `echo <text>` with the text and `pwd` with its folder, says "command not found" for
// anything else, and ends on `exit` (exit code 0). Output is kept whole (no ring), so an attach from any offset replays exactly the bytes after it.

type Terminal = MethodResult<"terminals.get">;
const PROMPT = "$ ";
const BANNER = "Demo shell (scripted). Type echo, pwd or exit.\r\n";

type Entry = {
  terminal: Terminal;
  bytes: Uint8Array[];
  length: number;
  line: string;
  waiters: (() => void)[];
};

const concat = (parts: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

export type DemoTerminals = { readonly script: Script; readonly streams: StreamScript };

export function createTerminals(context: DemoContext): DemoTerminals {
  const entries = new Map<string, Entry>();
  const find = (id: string): Entry => {
    const entry = entries.get(id);
    if (entry === undefined) {
      throw fail("terminal_not_found", `No terminal ${id}`);
    }
    return entry;
  };
  const wake = (entry: Entry): void => {
    for (const waiter of entry.waiters.splice(0)) {
      waiter();
    }
  };
  const print = (entry: Entry, text: string): void => {
    const chunk = new TextEncoder().encode(text);
    entry.bytes.push(chunk);
    entry.length += chunk.length;
    entry.terminal = { ...entry.terminal, head: entry.length };
    wake(entry);
  };
  const run = (entry: Entry, line: string): void => {
    const command = line.trim();
    if (command === "exit") {
      entry.terminal = { ...entry.terminal, status: "exited", exitCode: 0 };
      print(entry, "exit\r\n");
      return;
    }
    if (command.startsWith("echo ")) {
      print(entry, `${command.slice(5)}\r\n${PROMPT}`);
    } else if (command === "pwd") {
      print(entry, `${entry.terminal.cwd}\r\n${PROMPT}`);
    } else {
      print(entry, command === "" ? PROMPT : `${command}: command not found\r\n${PROMPT}`);
    }
  };
  const type = (entry: Entry, text: string): void => {
    for (const char of text) {
      if (entry.terminal.status === "exited") {
        return;
      }
      if (char === "\r") {
        const line = entry.line;
        entry.line = "";
        print(entry, "\r\n");
        run(entry, line);
      } else if (char === "\x7f") {
        if (entry.line.length > 0) {
          entry.line = entry.line.slice(0, -1);
          print(entry, "\b \b");
        }
      } else if (char >= " ") {
        entry.line += char;
        print(entry, char);
      }
    }
  };
  const after = (entry: Entry, from: number): Uint8Array => {
    const all = concat(entry.bytes);
    return all.slice(Math.min(from, all.length));
  };

  const script: Script = {
    "terminals.create": (params) => {
      if (typeof params.sessionId === "string" && !context.sessions.has(params.sessionId)) {
        throw fail("session_not_found", `No session ${params.sessionId}`);
      }
      const explicit = typeof params.cwd === "string" ? params.cwd : null;
      const cwd = explicit ?? (typeof params.sessionId === "string" ? `/demo/chats/${params.sessionId}` : "/demo");
      const id = context.nextId("term");
      const terminal: Terminal = {
        id,
        title: typeof params.title === "string" ? params.title : "demo shell",
        cwd,
        cwdSource: explicit !== null ? "explicit" : typeof params.sessionId === "string" ? "session" : "default",
        shell: "demo",
        pid: null,
        status: "running",
        exitCode: null,
        cols: Number(params.cols),
        rows: Number(params.rows),
        head: 0,
        opener: "user",
        shared: false,
        sessionId: typeof params.sessionId === "string" ? params.sessionId : null,
        projectId: typeof params.projectId === "string" ? params.projectId : null,
        createdAt: context.now(),
      };
      const entry: Entry = { terminal, bytes: [], length: 0, line: "", waiters: [] };
      entries.set(id, entry);
      print(entry, `${BANNER}${PROMPT}`);
      return entry.terminal;
    },
    "terminals.list": (params) => ({
      items: [...entries.values()]
        .map((entry) => entry.terminal)
        .filter((terminal) => (typeof params.sessionId !== "string" || terminal.sessionId === params.sessionId) && (typeof params.status !== "string" || terminal.status === params.status))
        .reverse(),
    }),
    "terminals.get": (params) => find(String(params.id)).terminal,
    "terminals.update": (params) => {
      const entry = find(String(params.id));
      entry.terminal = {
        ...entry.terminal,
        // an agent-opened terminal is the agent's own and ignores `shared`
        ...(typeof params.shared === "boolean" && entry.terminal.opener === "user" ? { shared: params.shared } : {}),
        ...(typeof params.title === "string" ? { title: params.title } : {}),
      };
      return entry.terminal;
    },
    "terminals.close": (params) => {
      const entry = find(String(params.id));
      entries.delete(entry.terminal.id);
      entry.terminal = { ...entry.terminal, status: "exited" };
      wake(entry);
      return {};
    },
    "terminals.resize": (params) => {
      const entry = find(String(params.id));
      entry.terminal = { ...entry.terminal, cols: Number(params.cols), rows: Number(params.rows) };
      return { cols: entry.terminal.cols, rows: entry.terminal.rows, owner: true };
    },
    "terminals.input": (params) => {
      const entry = find(String(params.id));
      const bytes = decodeBase64(String(params.dataB64));
      type(entry, new TextDecoder().decode(bytes));
      return { bytes: bytes.length };
    },
    "terminals.ack": (params) => {
      find(String(params.id));
      return {};
    },
    "terminals.shells": { items: [{ id: "demo", kind: "sh", label: "Demo shell", executable: "demo" }] },
  };

  const streams: StreamScript = {
    "terminals.attach": (params, request) => {
      const entry = find(String(params.id));
      const start = typeof params.after === "string" ? Number(params.after) : 0;
      return (async function* follow() {
        let at = Number.isFinite(start) ? start : 0;
        for (;;) {
          if (request.signal?.aborted === true) {
            return;
          }
          if (at < entry.length) {
            const chunk = after(entry, at);
            yield { cursor: String(at + chunk.length), event: { kind: "output", dataB64: encodeBase64(new TextDecoder().decode(chunk)), offset: at } };
            at += chunk.length;
            continue;
          }
          if (entry.terminal.status === "exited") {
            yield { cursor: String(at), event: { kind: "exit", exitCode: entry.terminal.exitCode ?? null, signal: null } };
            return;
          }
          await new Promise<void>((resolve) => {
            entry.waiters.push(resolve);
            request.signal?.addEventListener("abort", () => resolve(), { once: true });
          });
        }
      })();
    },
    "terminals.watch": (params, request) =>
      (async function* watch() {
        for (const entry of [...entries.values()].reverse()) {
          yield { cursor: "0", event: { change: "created", terminal: entry.terminal } };
        }
        await new Promise<void>((resolve) => request.signal?.addEventListener("abort", () => resolve(), { once: true }));
        void params;
      })(),
  };
  return { script, streams };
}
