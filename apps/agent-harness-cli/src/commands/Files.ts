import { readFileSync, writeFileSync } from "node:fs";
import { basename, extname } from "node:path";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { bytesLabel, orNone, renderPairs, renderTable } from "../Format";
import { PAGE_FLAGS, paged } from "../Page";
import { confirm } from "./Mcp";
import { newSession } from "./Sessions";

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".csv": "text/csv",
  ".html": "text/html",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export const mediaTypeOf = (path: string): string => MEDIA_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";

/** Uploads one local file into a session and prints what the server made of it. */
export async function uploadFile(ctx: Context, sessionId: string, path: string, name?: string): Promise<string> {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new UsageError(`cannot read ${path}`);
  }
  const file = await ctx.client.files.attach({ sessionId, name: name ?? basename(path) }, bytes, { contentType: mediaTypeOf(path) });
  ctx.print(file, () => `attached ${file.name} (${bytesLabel(file.bytes)}) as ${file.id}, ${file.ingestState}`);
  return file.id;
}

const WAIT_SECONDS = 60;

/** Polls until the file is read by an extractor (or has failed), at most a minute. */
async function waitForIngest(ctx: Context, fileId: string): Promise<void> {
  const until = Date.now() + WAIT_SECONDS * 1000;
  for (;;) {
    const file = await ctx.client.files.get({ fileId });
    if (file.ingestState !== "pending" && file.ingestState !== "extracting") {
      ctx.note(`ingest ${file.ingestState}${file.ingestError === null ? "" : ` (${file.ingestError})`}, ${file.unitCount} units`);
      return;
    }
    if (Date.now() > until) {
      ctx.note(`still ${file.ingestState} after ${WAIT_SECONDS} s`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

const attach: Command = {
  path: ["attach"],
  summary: "Upload a file into a session (a new session when --session is not given)",
  usage: "<file>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("session", "string", "Attach to this session", { value: "<id>" }),
    flag("name", "string", "The name to store (default: the file's name)", { value: "<name>" }),
    flag("type", "string", "Session type of a new session", { value: "<type>" }),
    flag("wait", "boolean", `Wait (up to ${WAIT_SECONDS} s) until the file has been read`),
  ],
  examples: ["agha attach report.pdf --wait", "agha attach notes.md --session ses_123"],
  async run(ctx) {
    const sessionId = ctx.flags.string("session") ?? (await newSession(ctx, { title: basename(ctx.args[0]!) }));
    const fileId = await uploadFile(ctx, sessionId, ctx.args[0]!, ctx.flags.string("name"));
    ctx.note(`session ${sessionId}`);
    if (ctx.flags.bool("wait")) {
      await waitForIngest(ctx, fileId);
    }
  },
};

const filesLs: Command = {
  path: ["files", "ls"],
  summary: "List the files of a session with their ingest state",
  usage: "<session-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha files ls ses_123"],
  async run(ctx) {
    const page = await ctx.client.files.list({ sessionId: ctx.args[0]! });
    ctx.print(page, () =>
      orNone(renderTable(["id", "name", "type", "size", "state", "units"], page.items.map((f) => [f.id, f.name, f.mediaType, bytesLabel(f.bytes), f.ingestState, f.unitCount])), page.items.length, "files"),
    );
  },
};

const filesRead: Command = {
  path: ["files", "read"],
  summary: "Print a file's bytes (or save them with --out), or its extracted units with --units",
  usage: "<file-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [
    flag("out", "string", "Write the bytes to this file instead of standard output", { value: "<path>" }),
    flag("range", "string", "A byte range such as bytes=0-99", { value: "<range>" }),
    flag("units", "boolean", "The extracted pages, slides or sections instead of the bytes"),
    flag("from", "number", "--units: first unit index", { value: "<n>" }),
    flag("to", "number", "--units: last unit index", { value: "<n>" }),
    flag("max-chars", "number", "--units: character budget of one page (200 to 100000)", { value: "<n>" }),
    ...PAGE_FLAGS,
  ],
  examples: ["agha files read fil_1 --units --from 1 --to 3", "agha files read fil_1 --units --limit 5 --max-chars 4000", "agha files read fil_1 --units --all"],
  async run(ctx) {
    const fileId = ctx.args[0]!;
    if (ctx.flags.bool("units")) {
      const from = ctx.flags.number("from");
      const to = ctx.flags.number("to");
      const maxChars = ctx.flags.number("max-chars");
      let last: Awaited<ReturnType<typeof ctx.client.files.units.read>> | undefined;
      const merged = await paged(ctx, async (extra) => {
        last = await ctx.client.files.units.read({ fileId, ...(from === undefined ? {} : { from }), ...(to === undefined ? {} : { to }), ...(maxChars === undefined ? {} : { maxChars }), ...extra });
        return { items: last.units, nextCursor: last.nextCursor };
      });
      const read = ctx.flags.bool("all") ? { ...last!, units: [...merged.items], nextCursor: null } : last!;
      if (read.truncated && read.nextCursor === null && !ctx.json) {
        ctx.note("truncated: the character budget cut the text; raise --max-chars");
      }
      ctx.print(read, () => [read.notice ?? "", ...read.units.map((u) => `--- ${u.kind} ${u.unitIndex}: ${u.label}\n${u.text}`)].filter((s) => s !== "").join("\n"));
      return;
    }
    const range = ctx.flags.string("range");
    const download = await ctx.client.files.read({ fileId }, range === undefined ? {} : { range });
    const out = ctx.flags.string("out");
    if (out !== undefined) {
      const bytes = await download.bytes();
      writeFileSync(out, bytes);
      ctx.note(`wrote ${bytesLabel(bytes.byteLength)} to ${out}`);
      if (ctx.json) {
        ctx.print({ path: out, bytes: bytes.byteLength, contentType: download.contentType }, () => "");
      }
      return;
    }
    ctx.io.stdout(await download.text());
  },
};

const filesRm: Command = {
  path: ["files", "rm"],
  summary: "Delete a file",
  usage: "<file-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [flag("yes", "boolean", "Do not ask", { short: "y" })],
  examples: ["agha files rm fil_1 --yes"],
  async run(ctx) {
    await confirm(ctx, `delete file ${ctx.args[0]}?`, "not deleted");
    const result = await ctx.client.files.delete({ fileId: ctx.args[0]! });
    ctx.print(result, () => `deleted ${ctx.args[0]}`);
  },
};

const filesGet: Command = {
  path: ["files", "show"],
  summary: "One file's record: size, hash, ingest state and error",
  usage: "<file-id>",
  min: 1,
  max: 1,
  client: true,
  flags: [],
  examples: ["agha files show fil_1", "agha files show fil_1 --json"],
  async run(ctx) {
    const f = await ctx.client.files.get({ fileId: ctx.args[0]! });
    ctx.print(f, () =>
      renderPairs([
        ["id", f.id],
        ["session", f.sessionId],
        ["name", f.name],
        ["type", f.mediaType],
        ["size", bytesLabel(f.bytes)],
        ["sha256", f.sha256],
        ["ingest", f.ingestState],
        ["ingest error", f.ingestError],
        ["extractor", f.extractor],
        ["units", f.unitCount],
        ["attached", f.createdAt],
      ]),
    );
  },
};

export const FILE_COMMANDS: readonly Command[] = [attach, filesLs, filesGet, filesRead, filesRm];
