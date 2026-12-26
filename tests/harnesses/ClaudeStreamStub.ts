/**
 * Synthetic scripted child standing in for `claude -p` stream-json in tests.
 * It is not a recording of the real CLI; its version string says synthetic.
 *
 * Modes (argv after this file):
 * - text: read one newline-delimited user frame, emit init, assistant text and a result, wait for stdin EOF, record and exit 0.
 * - tools: like text, plus an assistant tool_use Read, its tool_result, and a final text answer.
 * - error: like text, but the result is an error result; still waits for stdin EOF.
 * - die: read one newline-delimited frame, record, write stderr "stub: fatal" and exit 2 without a result.
 * - oneshot-text: read stdin to EOF as one string, record it, then emit init, text and result.
 *
 * The record file path is in CLAUDE_STREAM_STUB_RECORD.
 */
import { writeFileSync } from "node:fs";

type Row = Record<string, unknown>;

const args = process.argv.slice(2);
const mode = args[0] ?? "text";
const recordPath = process.env["CLAUDE_STREAM_STUB_RECORD"] ?? "";

let output = Promise.resolve();

function writeChunk(chunk: string): Promise<void> {
  return new Promise((resolve) => {
    process.stdout.write(chunk, () => resolve());
  });
}

function say(row: Row): Promise<void> {
  output = output.then(() => writeChunk(`${JSON.stringify(row)}\n`));
  return output;
}

function writeRecord(data: unknown): void {
  if (recordPath !== "") {
    writeFileSync(recordPath, JSON.stringify(data), "utf-8");
  }
}

function flagValue(argv: readonly string[], flag: string): string | null {
  const index = argv.indexOf(flag);
  return index >= 0 && index + 1 < argv.length ? (argv[index + 1] ?? null) : null;
}

function rowOfJson(line: string): Row {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Row) : {};
  } catch {
    return {};
  }
}

function initLine(sessionId: string, permissionMode: string): Row {
  return {
    type: "system",
    subtype: "init",
    session_id: sessionId,
    model: "stub",
    claude_code_version: "2.1.0-synthetic",
    permissionMode,
  };
}

function resultLine(sessionId: string, promptUuid: string, text: string, isError = false): Row {
  return {
    type: "result",
    subtype: isError ? "error_during_execution" : "success",
    is_error: isError,
    result: text,
    num_turns: 1,
    total_cost_usd: 0,
    session_id: sessionId,
    ...(promptUuid === "" ? {} : { user_message_uuid: promptUuid, user_message_uuids: [promptUuid] }),
  };
}

if (mode === "oneshot-text") {
  const stdin = await Bun.stdin.text();
  writeRecord({ argv: args, stdin, frames: [], eof: true });
  const permissionMode = flagValue(args, "--permission-mode") ?? "default";
  await say(initLine("stub-session", permissionMode));
  await say({
    type: "assistant",
    message: { id: "m1", model: "stub", content: [{ type: "text", text: "one-shot stream answer" }], usage: { input_tokens: 1, output_tokens: 1 } },
  });
  await say(resultLine("stub-session", "", "one-shot stream answer"));
} else {
  const frames: string[] = [];
  let buffer = "";
  let firstResolve: (frame: string) => void = () => undefined;
  const first = new Promise<string>((resolve) => {
    firstResolve = resolve;
  });
  let endResolve: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    endResolve = resolve;
  });

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string | Buffer) => {
    buffer += String(chunk);
    let newline = buffer.indexOf("\n");
    while (newline !== -1) {
      const line = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (line.length > 0) {
        frames.push(line);
        if (frames.length === 1) {
          firstResolve(line);
        }
      }
      newline = buffer.indexOf("\n");
    }
  });
  process.stdin.on("end", () => {
    if (buffer.length > 0) {
      const line = buffer.replace(/\r$/, "");
      frames.push(line);
      if (frames.length === 1) {
        firstResolve(line);
      }
      buffer = "";
    }
    endResolve();
  });
  process.stdin.on("error", () => undefined);

  const firstFrame = await first;
  const frame = rowOfJson(firstFrame);
  const frameSessionId = typeof frame["session_id"] === "string" ? frame["session_id"] : "";
  const promptUuid = typeof frame["uuid"] === "string" ? frame["uuid"] : "";
  const sessionId = frameSessionId === "" ? "stub-session" : frameSessionId;
  const permissionMode = flagValue(args, "--permission-mode") ?? "default";

  if (mode === "die") {
    writeRecord({ argv: args, frames, eof: false });
    process.stderr.write("stub: fatal\n");
    process.exit(2);
  }

  await say(initLine(sessionId, permissionMode));
  if (mode === "error") {
    await say(resultLine(sessionId, promptUuid, "synthetic failure", true));
  } else if (mode === "tools") {
    await say({
      type: "assistant",
      message: {
        id: "m0",
        model: "stub",
        content: [{ type: "tool_use", id: "toolu_1", name: "Read", input: { file_path: "notes.txt" } }],
        stop_reason: "tool_use",
        usage: { input_tokens: 3, output_tokens: 2 },
      },
    });
    await say({
      type: "user",
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "file says hi" }] },
    });
    await say({
      type: "assistant",
      message: { id: "m1", model: "stub", content: [{ type: "text", text: "stream says hi" }], usage: { input_tokens: 1, output_tokens: 1 } },
    });
    await say(resultLine(sessionId, promptUuid, "stream says hi"));
  } else {
    await say({
      type: "assistant",
      message: { id: "m1", model: "stub", content: [{ type: "text", text: "synthetic stream answer" }], usage: { input_tokens: 1, output_tokens: 1 } },
    });
    await say(resultLine(sessionId, promptUuid, "synthetic stream answer"));
  }
  await ended;
  writeRecord({ argv: args, frames, eof: true, echoedUuid: promptUuid, sessionId });
}

await output;
