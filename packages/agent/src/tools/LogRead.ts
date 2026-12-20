import { closeSync, openSync, readSync, statSync } from "node:fs";
import { resolve } from "node:path";

import { z } from "zod";

import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { BuiltinTool } from "./BuiltinNames";
import { holdsSecrets, resolveReal } from "./FilePaths";
import type { Workspace } from "./FilePaths";
import { AiToolFailure } from "./Local";
import type { AiToolContext, LocalRuntime } from "./Local";


const DEFAULT_TAIL = 200;
const MAX_LINES = 2_000;
const CHUNK_BYTES = 256 * 1024;
const SCAN_BYTES = 8 * 1024 * 1024;
const MAX_LINE_CHARS = 4_000;

export const LogLevel = { Debug: "debug", Info: "info", Warn: "warn", Error: "error" } as const;
export type LogLevel = (typeof LogLevel)[keyof typeof LogLevel];
const RANK: Readonly<Record<LogLevel, number>> = { debug: 0, info: 1, warn: 2, error: 3 };

const WORDS: Readonly<Record<string, LogLevel>> = {
  trace: LogLevel.Debug,
  debug: LogLevel.Debug,
  info: LogLevel.Info,
  warn: LogLevel.Warn,
  warning: LogLevel.Warn,
  error: LogLevel.Error,
  fatal: LogLevel.Error,
};
const NUMBERS: Readonly<Record<number, LogLevel>> = { 10: LogLevel.Debug, 20: LogLevel.Debug, 30: LogLevel.Info, 40: LogLevel.Warn, 50: LogLevel.Error, 60: LogLevel.Error };

const JSON_LEVEL = /"level"\s*:\s*(?:"([A-Za-z]+)"|(\d+))/;
const BRACKET_LEVEL = /\[(trace|debug|info|warn|warning|error|fatal)\]/i;
const WORD_LEVEL = /(?:^|[\s:])(TRACE|DEBUG|INFO|WARN|WARNING|ERROR|FATAL)(?=[\s:\]]|$)/;
const LINE_TIME = /^\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?)/;
const JSON_TIME = /"(?:time|ts)"\s*:\s*(?:"([^"]+)"|(\d+(?:\.\d+)?))/;

export function lineLevel(line: string): LogLevel | null {
  const json = JSON_LEVEL.exec(line);
  if (json !== null) {
    return json[1] !== undefined ? (WORDS[json[1].toLowerCase()] ?? null) : (NUMBERS[Number(json[2])] ?? null);
  }
  const bracket = BRACKET_LEVEL.exec(line);
  if (bracket !== null) {
    return WORDS[(bracket[1] as string).toLowerCase()] ?? null;
  }
  const word = WORD_LEVEL.exec(line.slice(0, 120));
  return word === null ? null : (WORDS[(word[1] as string).toLowerCase()] ?? null);
}

export function lineTime(line: string): number | null {
  const start = LINE_TIME.exec(line);
  const raw = start !== null ? (start[1] as string).replace(",", ".") : null;
  if (raw !== null) {
    const time = Date.parse(raw.replace(" ", "T"));
    return Number.isNaN(time) ? null : time;
  }
  const json = JSON_TIME.exec(line);
  if (json === null) {
    return null;
  }
  if (json[1] !== undefined) {
    const time = Date.parse(json[1]);
    return Number.isNaN(time) ? null : time;
  }
  const number = Number(json[2]);
  return number > 1e11 ? number : number * 1000;
}

export type LogFilter = { readonly level?: LogLevel; readonly since?: number; readonly until?: number };

export function filterLines(lines: readonly string[], filter: LogFilter, carry: { level: LogLevel; time: number | null } = { level: LogLevel.Info, time: null }): string[] {
  const kept: string[] = [];
  let level = carry.level;
  let time = carry.time;
  for (const line of lines) {
    level = lineLevel(line) ?? level;
    time = lineTime(line) ?? time;
    if (filter.level !== undefined && RANK[level] < RANK[filter.level]) {
      continue;
    }
    if (time !== null && ((filter.since !== undefined && time < filter.since) || (filter.until !== undefined && time > filter.until))) {
      continue;
    }
    kept.push(line);
  }
  return kept;
}

function readRange(file: string, start: number, end: number): Buffer {
  const handle = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(Math.max(0, end - start));
    const read = readSync(handle, buffer, 0, buffer.length, start);
    return buffer.subarray(0, read);
  } finally {
    closeSync(handle);
  }
}

function splitLines(buffer: Buffer): string[] {
  const text = buffer.toString("utf8");
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

export function tailLines(file: string, count: number, filter: LogFilter = {}): { readonly lines: string[]; readonly size: number } {
  const size = statSync(file).size;
  let start = size;
  let lines: string[] = [];
  while (start > 0 && size - start < SCAN_BYTES) {
    start = Math.max(0, start - CHUNK_BYTES);
    let chunk = readRange(file, start, size);
    if (start > 0) {
      const cut = chunk.indexOf(0x0a);
      if (cut < 0) {
        continue;
      }
      chunk = chunk.subarray(cut + 1);
    }
    lines = filterLines(splitLines(chunk), filter);
    if (lines.length >= count) {
      break;
    }
  }
  return { lines: lines.slice(-count), size };
}

export function pageLines(file: string, offset: number, limit: number, filter: LogFilter = {}): { readonly lines: string[]; readonly next: number } {
  const size = statSync(file).size;
  const lines: string[] = [];
  const carry: { level: LogLevel; time: number | null } = { level: LogLevel.Info, time: null };
  let position = Math.min(Math.max(0, offset), size);
  const scanEnd = position + SCAN_BYTES;
  while (position < size && position < scanEnd && lines.length < limit) {
    let chunk = readRange(file, position, Math.min(size, position + CHUNK_BYTES));
    const last = chunk.lastIndexOf(0x0a);
    if (position + chunk.length < size) {
      if (last < 0) {
        chunk = readRange(file, position, Math.min(size, position + CHUNK_BYTES * 4));
      } else {
        chunk = chunk.subarray(0, last + 1);
      }
    }
    let used = 0;
    const parts = chunk.toString("utf8").split("\n");
    if (chunk[chunk.length - 1] === 0x0a) {
      parts.pop();
    }
    for (const raw of parts) {
      if (lines.length >= limit) {
        break;
      }
      used += Buffer.byteLength(raw) + 1;
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
      carry.level = lineLevel(line) ?? carry.level;
      carry.time = lineTime(line) ?? carry.time;
      lines.push(...filterLines([line], filter, { level: carry.level, time: carry.time }));
    }
    position += Math.min(used, chunk.length);
    if (used === 0) {
      break;
    }
  }
  return { lines, next: Math.min(position, size) };
}

function instantOf(name: string, value: string | undefined): number | undefined {
  if (value === undefined || value === "") {
    return undefined;
  }
  const time = Date.parse(value);
  if (Number.isNaN(time)) {
    throw new AiToolFailure(AiToolErrorKind.Input, "bad_time", `${name} '${value}' is not an ISO time`);
  }
  return time;
}

export type LogQuery = {
  readonly tail: number;
  readonly limit: number;
  readonly level?: LogLevel;
  readonly since?: string;
  readonly until?: string;
  readonly offset?: number;
};

export function readLogText(file: string, query: LogQuery): string {
  const from = instantOf("since", query.since);
  const to = instantOf("until", query.until);
  const filter: LogFilter = { ...(query.level === undefined ? {} : { level: query.level }), ...(from === undefined ? {} : { since: from }), ...(to === undefined ? {} : { until: to }) };
  const shown = (lines: readonly string[]): string => lines.map((line) => (line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)} ... [line cut]` : line)).join("\n");
  if (query.offset !== undefined) {
    const page = pageLines(file, query.offset, query.limit, filter);
    return `${page.lines.length === 0 ? "(no lines)" : shown(page.lines)}\n[next_offset: ${page.next}]`;
  }
  const last = tailLines(file, query.tail, filter);
  return `${last.lines.length === 0 ? "(no lines)" : shown(last.lines)}\n[next_offset: ${last.size}]`;
}

export const LOG_DEFAULT_TAIL = DEFAULT_TAIL;
export const LOG_MAX_LINES = MAX_LINES;

export type LogRegistry = { ownsLog(path: string): boolean };

export function registerLogRead(runtime: LocalRuntime, workspaceOf: (context: AiToolContext) => Workspace, logs: LogRegistry): void {
  runtime.tool({
    name: BuiltinTool.LogRead,
    description:
      "Read a log file: the last `tail` lines (default 200), or, with `offset` (the `next_offset` of an earlier answer), up to `limit` lines from there. " +
      "`level` (debug, info, warn, error) keeps that level and above; `since` and `until` (ISO times) keep a time window. " +
      "Reads the logs of processes you started and files in your working folder or the folders you were given. The answer ends with `[next_offset: N]`.",
    input: z.object({
      path: z.string().min(1),
      tail: z.number().int().min(1).max(MAX_LINES).default(DEFAULT_TAIL),
      level: z.enum([LogLevel.Debug, LogLevel.Info, LogLevel.Warn, LogLevel.Error]).optional(),
      since: z.string().optional(),
      until: z.string().optional(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(MAX_LINES).default(DEFAULT_TAIL),
    }),
    access: AiToolAccess.Read,
    run: ({ path, tail, level, since, until, offset, limit }, context) => {
      const workspace = workspaceOf(context);
      const asked = resolveReal(resolve(workspace.root, path));
      let file = asked;
      if (!logs.ownsLog(asked)) {
        file = workspace.inside(path);
        if (holdsSecrets(workspace.insideRoot(file))) {
          throw new AiToolFailure(AiToolErrorKind.Denied, "secret_path", `'${path}' is not readable`);
        }
      }
      let isFile = false;
      try {
        isFile = statSync(file).isFile();
      } catch {
        isFile = false;
      }
      if (!isFile) {
        throw new AiToolFailure(AiToolErrorKind.Input, "not_a_file", `'${path}' is not a file`);
      }
      return readLogText(file, { tail, limit, ...(level === undefined ? {} : { level }), ...(since === undefined ? {} : { since }), ...(until === undefined ? {} : { until }), ...(offset === undefined ? {} : { offset }) });
    },
  });
}
