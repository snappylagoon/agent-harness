import { writeFile } from "node:fs/promises";

import { CLIENT_ERROR_CODES, isAgentError } from "@agent-harness/client-sdk";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { EXIT } from "../Exit";
import type { Io } from "../Io";
import { followTurn, runTurn, turnOptionsOf, turnSucceeded } from "../Turn";
import type { TurnOptions, TurnResult } from "../Turn";
import { uploadFile } from "./Files";
import { newSession } from "./Sessions";

/** Flags `run` and `chat` share: which session, how a turn is set up, and what happens when it asks. */
const TURN_FLAGS = [
  flag("session", "string", "Continue this session (default: a new one)", { value: "<id>" }),
  flag("continue", "boolean", "Continue your most recent active session (conflicts with --session)"),
  flag("type", "string", "Session type of a new session (default chat)", { value: "<type>" }),
  flag("agent", "string", "Agent binding (catalogue slug) of a new session", { value: "<slug>" }),
  flag("agent-ref", "string", "Legacy agent reference of a new session", { value: "<ref>" }),
  flag("title", "string", "Title of a new session", { value: "<title>" }),
  flag("project", "string", "Project (id or slug) a new session works in", { value: "<project>" }),
  flag("workspace", "string", "Task folder inside the project (needs --project)", { value: "<folder>" }),
  flag("timeline", "string", "Send the message on this timeline (branch) of the session", { value: "<id>" }),
  flag("model", "string", "Model of this turn (<provider>:<model>)", { value: "<model>" }),
  flag("reasoning", "string", "Reasoning effort of this turn", { value: "<level>" }),
  flag("set", "list", "A setting of this turn, key=value (a dotted key nests; repeatable)", { value: "<k=v>" }),
  flag("instructions", "string", "Extra instructions for this turn", { value: "<text>" }),
  flag("idempotency-key", "string", "Send the message once, however often the command is retried", { value: "<key>" }),
  flag("metadata", "list", "Metadata of the message, key=value (repeatable)", { value: "<k=v>" }),
  flag("yes", "boolean", "Approve every tool call without asking (same as --on-approval yes)", { short: "y" }),
  flag("on-approval", "string", "When a turn asks: ask (terminal), yes, no, fail (cancel the turn, exit 10) or wait (for another client); default ask at a terminal, else fail", { value: "<mode>" }),
  flag("timeout", "number", "Cancel the turn after this many seconds (exit 9)", { value: "<seconds>" }),
];

function exitOf(result: TurnResult): number {
  if (result.unanswered) {
    return EXIT.approvalUnanswered;
  }
  return turnSucceeded(result) ? EXIT.ok : EXIT.turnFailed;
}

/** The session a turn goes to: `--session`, the latest active one with `--continue`, else a new one. */
async function sessionOf(ctx: Context): Promise<string> {
  const given = ctx.flags.string("session");
  if (ctx.flags.bool("continue")) {
    if (given !== undefined) {
      throw new UsageError("--continue and --session each name a session: use one");
    }
    const latest = await ctx.client.sessions.list({ state: "active", limit: 1 });
    const found = latest.items[0];
    if (found === undefined) {
      throw new UsageError("--continue: you have no active session; start one with agha run");
    }
    ctx.note(`continuing session ${found.id}`);
    return found.id;
  }
  return given ?? (await newSession(ctx));
}

const run: Command = {
  path: ["run"],
  summary: "One turn: send a prompt, stream the answer, ask approvals in the terminal",
  usage: "[prompt | -]",
  min: 0,
  max: Infinity,
  client: true,
  flags: [
    ...TURN_FLAGS,
    flag("attach", "list", "Upload a file into the session first (repeatable)", { value: "<file>" }),
    flag("detach", "boolean", "Start the turn, print its id and return without following it"),
    flag("output", "string", "Also write the final answer text to this file", { value: "<file>" }),
  ],
  examples: [
    'agha run "summarise the attached report" --attach report.pdf',
    "echo 'hello' | agha run -",
    'agha run --session ses_123 "and the second chapter?"',
    'agha run --continue "and the third?"',
    'agha run --model anthropic:claude-sonnet --reasoning high --set generation.text.temperature=0.2 "plan the release"',
    'agha run --on-approval fail "clean the build folder"   # a script: a tool that asks cancels the turn, exit 10',
    'agha run --detach --idempotency-key nightly-1 "run the nightly checks"',
    'agha run --timeout 120 --output answer.md "write the changelog"',
  ],
  async run(ctx) {
    const given = ctx.args.join(" ");
    const prompt = given === "" || given === "-" ? ((await ctx.io.readAll()) ?? "").trim() : given;
    if (prompt === "") {
      throw new UsageError('no prompt: agha run "your prompt" (or pipe it in with -)');
    }
    const options = turnOptionsOf(ctx.flags, ctx.io);
    const sessionId = await sessionOf(ctx);
    for (const file of ctx.flags.list("attach")) {
      await uploadFile(ctx, sessionId, file);
    }
    const result = await runTurn(ctx, sessionId, prompt, options);
    const output = ctx.flags.string("output");
    if (output !== undefined && !result.detached && !result.queued) {
      await writeFile(output, result.text);
      ctx.note(`answer written to ${output}`);
    }
    return exitOf(result);
  },
};

/** Waits for a line; Ctrl+C at the prompt ends the wait (the pending read is left behind: the program is leaving). */
async function promptLine(io: Io, prompt: string): Promise<{ readonly line: string | null; readonly interrupted: boolean }> {
  const signal = io.signal;
  if (signal === undefined) {
    return { line: await io.readLine(prompt), interrupted: false };
  }
  const interrupt = new Promise<"interrupted">((resolve) => {
    if (signal.aborted) {
      resolve("interrupted");
    } else {
      signal.addEventListener("abort", () => resolve("interrupted"), { once: true });
    }
  });
  const got = await Promise.race([io.readLine(prompt), interrupt]);
  return got === "interrupted" ? { line: null, interrupted: true } : { line: got, interrupted: false };
}

/** A line that starts with `/` and is not one of the chat's own: the server resolves and runs the command (docs/COMMANDS.md). */
async function runSlashCommand(ctx: Context, sessionId: string, line: string, options: TurnOptions): Promise<TurnResult | null> {
  const space = line.search(/\s/);
  const name = space === -1 ? line : line.slice(0, space);
  const rest = space === -1 ? "" : line.slice(space).trim();
  const result = await ctx.client.commands.run({ sessionId, command: name, ...(rest === "" ? {} : { arguments: rest }) });
  switch (result.kind) {
    case "action":
      ctx.print(result, () => (result.ok ? result.message : `${name} failed: ${result.message}`));
      return null;
    case "client":
      ctx.note(`done by the app: ${result.command} has no effect in the CLI`);
      return null;
    default:
      // a prompt command: its expansion was sent as a message, so a turn started (or queued behind the one in flight)
      if (result.turn === null) {
        ctx.note(`queued behind the turn in flight (${result.waitingOn?.queueDepth ?? "?"} waiting)`);
        return null;
      }
      return followTurn(ctx, sessionId, result.turn.id, { onApproval: options.onApproval, ...(options.timeoutSeconds === undefined ? {} : { timeoutSeconds: options.timeoutSeconds }) });
  }
}

const chat: Command = {
  path: ["chat"],
  summary: "An interactive session: type a line, read the streamed answer; /exit or the end of input leaves",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  flags: TURN_FLAGS,
  examples: ["agha chat", "agha chat --continue", "agha chat --session ses_123 --model anthropic:claude-sonnet", "agha chat --on-approval yes   # then: /model gpt, /stop and any other /command run on the server"],
  async run(ctx: Context) {
    const options = turnOptionsOf(ctx.flags, ctx.io);
    let sessionId: string | undefined = ctx.flags.bool("continue") || ctx.flags.string("session") !== undefined ? await sessionOf(ctx) : undefined;
    let code: number = EXIT.ok;
    ctx.note('type a message; "/exit" leaves, "/session" shows the session id, any other /command runs on the server; Ctrl+C cancels the turn in flight');
    for (;;) {
      const { line, interrupted } = await promptLine(ctx.io, "> ");
      if (interrupted) {
        return EXIT.interrupted;
      }
      const text = line?.trim();
      if (line === null || text === "/exit" || text === "/quit") {
        break;
      }
      if (text === "") {
        continue;
      }
      if (text === "/session") {
        ctx.note(sessionId ?? "(no session yet)");
        continue;
      }
      try {
        sessionId ??= await newSession(ctx);
        const result = text!.startsWith("/") ? await runSlashCommand(ctx, sessionId, text!, options) : await runTurn(ctx, sessionId, line, options);
        if (result !== null) {
          code = exitOf(result);
        }
      } catch (error) {
        if (!isAgentError(error)) {
          throw error;
        }
        if (error.code === CLIENT_ERROR_CODES.aborted) {
          // Ctrl+C: followTurn canceled this turn and said so; the next one starts clean
          ctx.io.rearm?.();
          continue;
        }
        ctx.note(`error: ${error.message} (${error.code})`);
      }
    }
    return code;
  },
};

export const RUN_COMMANDS: readonly Command[] = [run, chat];
