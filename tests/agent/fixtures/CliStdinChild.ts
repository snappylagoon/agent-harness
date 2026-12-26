/**
 * Scripted child for the opt-in writable stdin transport tests.
 *
 * It reads newline-delimited frames from stdin and writes newline-delimited
 * JSON output that is split across stdout chunks. Modes:
 * - echo: echo every frame, wait for EOF, then report the count and exit 0.
 * - index: like echo, but report only each frame's index, length and ends.
 * - whole: read stdin to EOF as one string, report it, and exit 0.
 * - hang: echo frames, report EOF, but ignore EOF and never exit.
 * - exit: read the first frame and exit with code 3 without answering.
 * - cli: report a terminal result for the first frame, wait for EOF, report after-eof, exit 0.
 * - cli-whole: read stdin to EOF, report the exact text as a terminal result, exit 0.
 *
 * Arguments after the mode:
 *   splitMs  (default 0) delay between the two stdout chunks of each line
 *   option   index: delay before reading stdin (for backpressure)
 *   record   optional path to write received frames or whole stdin
 */
import { writeFileSync } from "node:fs";

const mode = process.argv[2] ?? "echo";
const splitMs = Number(process.argv[3] ?? "0");
const option = Number(process.argv[4] ?? "0");
const record = process.argv[5] ?? "";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let output = Promise.resolve();
let stdoutBroken = false;

function rawWrite(chunk: string): Promise<void> {
  return new Promise((resolve) => {
    if (stdoutBroken) {
      resolve();
      return;
    }
    try {
      process.stdout.write(chunk, () => resolve());
    } catch {
      stdoutBroken = true;
      resolve();
    }
  });
}

function say(line: string): Promise<void> {
  output = output.then(async () => {
    if (splitMs > 0) {
      const cut = Math.max(1, Math.floor(line.length / 2));
      await rawWrite(line.slice(0, cut));
      await sleep(splitMs);
      await rawWrite(`${line.slice(cut)}\n`);
    } else {
      await rawWrite(`${line}\n`);
    }
  });
  return output;
}

type FrameHandler = (frame: string, index: number) => void | Promise<void>;

function readFrames(onFrame: FrameHandler): Promise<{ count: number; frames: string[] }> {
  return new Promise((resolve, reject) => {
    process.stdin.setEncoding("utf8");
    const frames: string[] = [];
    let buffer = "";
    let chain: Promise<void> = Promise.resolve();
    const dispatch = (line: string): void => {
      const index = frames.length;
      frames.push(line);
      chain = chain.then(() => onFrame(line, index)).catch(reject);
    };
    process.stdin.on("data", (chunk: string | Buffer) => {
      buffer += String(chunk);
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        dispatch(line);
        newline = buffer.indexOf("\n");
      }
    });
    process.stdin.on("end", () => {
      if (buffer.length > 0) {
        dispatch(buffer.endsWith("\r") ? buffer.slice(0, -1) : buffer);
        buffer = "";
      }
      chain.then(() => resolve({ count: frames.length, frames }), reject);
    });
    process.stdin.on("error", reject);
  });
}

function readWhole(): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string | Buffer) => {
      text += String(chunk);
    });
    process.stdin.on("end", () => resolve(text));
    process.stdin.on("error", reject);
  });
}

function recordText(file: string, text: string): void {
  if (file !== "") {
    writeFileSync(file, text, "utf-8");
  }
}

function pidOf(): number {
  return process.pid;
}

if (mode === "whole" || mode === "cli-whole") {
  const text = await readWhole();
  recordText(record, text);
  if (mode === "cli-whole") {
    await say(JSON.stringify({ type: "result", text: "CLI_ANSWER", isError: false }));
  } else {
    await say(JSON.stringify({ type: "whole", pid: pidOf(), text }));
  }
} else if (mode === "exit") {
  await new Promise<void>((resolve) => {
    process.stdin.setEncoding("utf8");
    process.stdin.once("data", () => resolve());
    process.stdin.on("error", () => resolve());
  });
  process.exit(3);
} else if (mode === "hang") {
  setInterval(() => undefined, 1000);
  const { count, frames } = await readFrames(async (frame, index) => {
    await say(JSON.stringify({ type: "frame", pid: pidOf(), index, frame }));
  });
  recordText(record, frames.join("\n"));
  await say(JSON.stringify({ type: "eof", pid: pidOf(), count }));
  await new Promise<void>(() => undefined);
} else {
  if (mode === "index" && option > 0) {
    await say(JSON.stringify({ type: "ready", pid: pidOf() }));
    await sleep(option);
  }
  const { count, frames } = await readFrames(async (frame, index) => {
    if (mode === "index") {
      await say(
        JSON.stringify({ type: "frame", pid: pidOf(), index, length: frame.length, head: frame.slice(0, 4), tail: frame.slice(-4) }),
      );
    } else if (mode === "cli") {
      if (index === 0) {
        await say(JSON.stringify({ type: "result", pid: pidOf(), frame, text: "CLI_ANSWER", isError: false }));
      }
    } else {
      await say(JSON.stringify({ type: "frame", pid: pidOf(), index, frame }));
    }
  });
  recordText(record, frames.join("\n"));
  if (mode === "cli") {
    await say(JSON.stringify({ type: "after-eof", pid: pidOf(), count }));
  } else {
    await say(JSON.stringify({ type: "eof", pid: pidOf(), count }));
  }
}

await output;
