import { isAgentError } from "@agent-harness/client-sdk";

import { UsageError, parseArgs } from "./Args";
import { GLOBAL_FLAGS } from "./Command";
import type { Command, Context } from "./Command";
import { configPath, readConfig } from "./ConfigFile";
import { connect } from "./Connect";
import { EXIT, classOf, exitCodeOf } from "./Exit";
import { commandHelp, groupHelp, topHelp } from "./Help";
import { idsOfArgs, idsOfResult, lastPath, readLast, resolveLast, writeLast } from "./Last";
import type { Io } from "./Io";
import { redactor, resolveSettings } from "./Settings";
import type { ConfigFile } from "./Settings";
import { COMMANDS, findCommand, findGroup, resolveAliases, unknownCommand } from "./Table";
import { VERSION } from "./Version";

const VALUE_FLAGS = new Set(GLOBAL_FLAGS.filter((f) => f.kind !== "boolean").flatMap((f) => [`--${f.name}`, ...(f.short === undefined ? [] : [`-${f.short}`])]));

/** What a failure looks like to a person, and, with `--json`, to a script (on standard error: standard output stays the result). */
function report(error: unknown, io: Io, json: boolean): number {
  const code = exitCodeOf(error);
  const message = error instanceof Error ? error.message : String(error);
  if (json) {
    const body = isAgentError(error) ? { code: error.code, message, details: error.details, status: error.status, requestId: error.requestId } : { code: classOf(error), message };
    io.stderr(`${JSON.stringify({ error: { ...body, exit: code } })}\n`);
  } else {
    io.stderr(`error: ${message}${isAgentError(error) ? ` (${error.code})` : ""}\n`);
    if (error instanceof UsageError) {
      io.stderr("see: agha --help\n");
    }
  }
  return code;
}

function checkCount(command: Command, positionals: readonly string[]): void {
  const given = positionals.length - command.path.length;
  const name = command.path.join(" ");
  if (given < command.min) {
    throw new UsageError(`agha ${name} needs ${command.usage === "" ? "more arguments" : command.usage}`);
  }
  if (given > command.max) {
    throw new UsageError(`agha ${name} takes ${command.max === 0 ? "no arguments" : `at most ${command.max}`}, got ${given}`);
  }
}

/** Runs the command line and returns the exit code; it never exits the process and never throws. */
export async function main(argv: readonly string[], rawIo: Io, table: readonly Command[] = COMMANDS): Promise<number> {
  const json = argv.includes("--json");
  let io = rawIo;
  try {
    if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
      io.stdout(`${topHelp(table)}\n`);
      return EXIT.ok;
    }
    if (argv[0] === "--version" || argv[0] === "-V") {
      io.stdout(`${VERSION}\n`);
      return EXIT.ok;
    }
    argv = resolveAliases(argv, VALUE_FLAGS, table);
    const command = findCommand(argv, VALUE_FLAGS, table);
    if (command === null && (argv.includes("--version") || argv.includes("-V"))) {
      io.stdout(`${VERSION}\n`);
      return EXIT.ok;
    }
    const group = command === null ? findGroup(argv, VALUE_FLAGS, table) : null;
    if (group !== null) {
      io.stdout(`${groupHelp(group.name, group.commands)}\n`);
      return EXIT.ok;
    }
    if (command === null) {
      throw unknownCommand(argv, table);
    }
    if (command.raw === true) {
      const rest = argv.slice(argv.indexOf(command.path[command.path.length - 1]!) + 1);
      const none = parseArgs([], []).flags;
      return (await command.run(contextOf(io, rest, none, noClient(), noAi(), resolveSettings(none, io.env, {}), false, false))) ?? EXIT.ok;
    }
    const parsed = parseArgs(argv, [...command.flags, ...GLOBAL_FLAGS]);
    let { positionals, flags } = parsed;
    if (flags.bool("help")) {
      io.stdout(`${commandHelp(command)}\n`);
      return EXIT.ok;
    }
    checkCount(command, positionals);
    if (flags.bool("no-input")) {
      // every prompt of the program goes through readLine: refusing it here covers them all
      const asking = io;
      io = {
        ...asking,
        readLine: async (prompt) => {
          throw new UsageError(`${prompt === undefined ? "input is needed" : `asked "${prompt.trim()}"`} but --no-input is set: pass --yes or the missing value`);
        },
      };
    }
    const configFile = configPath(io.env, io.platform);
    const config: ConfigFile = readConfig(configFile);
    const stdinToken = flags.bool("token-stdin") ? ((await io.readLine())?.trim() ?? "") : undefined;
    if (stdinToken === "") {
      throw new UsageError("--token-stdin: standard input has no token on its first line");
    }
    const settings = resolveSettings(flags, io.env, config, stdinToken);
    const lastFile = lastPath(configFile, settings.profile);
    const resolved = resolveLast(positionals.slice(command.path.length), flags, readLast(lastFile));
    positionals = [...positionals.slice(0, command.path.length), ...resolved.args];
    flags = resolved.flags;
    const seen: { session?: string; turn?: string } = {};
    if (settings.token !== null) {
      // nothing the program writes may hold the token, whatever a server echoes back
      const hide = redactor([settings.token]);
      const shown = io;
      io = { ...shown, stdout: (text) => shown.stdout(hide(text)), stderr: (text) => shown.stderr(hide(text)) };
    }
    if (command.needsServer === true && settings.mode === "local") {
      throw new UsageError(`${command.path.join(" ")} needs a server: pass --url <url> (the model API has no in-process transport)`);
    }
    const connection = command.client ? await connect(settings, io) : null;
    try {
      const observe = (value: unknown): void => void Object.assign(seen, idsOfResult(command, value));
      const code = await command.run(contextOf(io, positionals.slice(command.path.length), flags, connection?.client ?? noClient(), connection?.ai ?? noAi(), settings, json, flags.bool("quiet"), observe));
      if (command.client && (code ?? EXIT.ok) === EXIT.ok) {
        // what the command named or made is what `@last` means next time
        writeLast(lastFile, { ...idsOfArgs(command, positionals.slice(command.path.length)), ...seen }, (io.env["AGENT_HARNESS_CONFIG"] ?? "") !== "");
      }
      return code ?? EXIT.ok;
    } finally {
      await connection?.close().catch(() => undefined);
    }
  } catch (error) {
    return report(error, io, json);
  }
}

function contextOf(io: Io, args: readonly string[], flags: Context["flags"], client: Context["client"], ai: Context["ai"], settings: Context["settings"], json: boolean, quiet: boolean, observe?: (value: unknown) => void): Context {
  return {
    client,
    ai,
    io,
    args,
    flags,
    settings,
    json,
    print: (value, human) => {
      observe?.(value);
      io.stdout(`${json ? JSON.stringify(value, null, 2) : human()}\n`);
    },
    note: (text) => {
      if (!quiet) {
        io.stderr(`${text}\n`);
      }
    },
  };
}

/** A connection without a model API client: any use is told to the person. */
function noAi(): Context["ai"] {
  return new Proxy({}, { get: () => { throw new UsageError("the model API needs a server: pass --url <url>"); } }) as Context["ai"];
}

/** For a command that does not talk to a server: any use of the client is a bug of the table. */
function noClient(): Context["client"] {
  return new Proxy({}, { get: () => { throw new Error("this command has no client (client: false in the table)"); } }) as Context["client"];
}
