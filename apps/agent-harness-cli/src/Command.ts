import type { AgentClient, AiClient } from "@agent-harness/client-sdk";

import type { FlagSpec, Flags } from "./Args";
import type { Io } from "./Io";
import type { Settings } from "./Settings";

export type Context = {
  readonly client: AgentClient;
  readonly ai: AiClient;
  readonly io: Io;
  readonly args: readonly string[];
  readonly flags: Flags;
  readonly settings: Settings;
  readonly json: boolean;
  print(value: unknown, human: () => string): void;
  note(text: string): void;
};

export type Command = {
  readonly path: readonly string[];
  readonly summary: string;
  readonly usage: string;
  readonly min: number;
  readonly max: number;
  readonly flags: readonly FlagSpec[];
  readonly client: boolean;
  readonly needsServer?: boolean;
  readonly raw?: boolean;
  readonly examples?: readonly string[];
  run(ctx: Context): Promise<number | void>;
};

export const flag = (name: string, kind: FlagSpec["kind"], description: string, extra: Partial<Pick<FlagSpec, "short" | "value">> = {}): FlagSpec => ({ name, kind, description, ...extra });

export const GLOBAL_FLAGS: readonly FlagSpec[] = [
  flag("json", "boolean", "Machine output: one JSON document (a stream command prints one JSON line per event)"),
  flag("url", "string", "Server address (or AGENT_HARNESS_URL)", { value: "<url>" }),
  flag("token", "string", "Bearer token (or AGENT_HARNESS_TOKEN; prefer the variable: a command line is visible to other processes)", { value: "<token>" }),
  flag("token-file", "string", "Read the bearer token from this file (first line, trimmed); after --token, before AGENT_HARNESS_TOKEN", { value: "<file>" }),
  flag("token-stdin", "boolean", "Read the bearer token from the first line of standard input"),
  flag("profile", "string", "Named profile of the config file (or AGENT_HARNESS_PROFILE)", { value: "<name>" }),
  flag("local", "boolean", "Run the host in this process instead of calling a server (needs --plugins)"),
  flag("plugins", "string", "--local: the plugins file (or AGENT_HARNESS_PLUGINS)", { value: "<file>" }),
  flag("agent-model", "string", "--local: the host's agent model (or AGENT_HARNESS_AGENT_MODEL)", { value: "<model>" }),
  flag("files", "string", "--local: the file store folder (or AGENT_HARNESS_FILES_DIR)", { value: "<dir>" }),
  flag("tenant", "string", "--local: the host's tenant (or AGENT_HARNESS_TENANT)", { value: "<name>" }),
  flag("verbose", "boolean", "Log each request on standard error (tokens are hidden)"),
  flag("quiet", "boolean", "Hide progress notes on standard error (errors still print)", { short: "q" }),
  flag("no-input", "boolean", "Never ask: a prompt fails with a usage error (exit 2) instead of reading standard input"),
  flag("help", "boolean", "Show help for the command", { short: "h" }),
];
