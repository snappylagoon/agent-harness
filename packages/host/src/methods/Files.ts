/**
 * The host methods of files that are not one-line re-exports (docs/specs/PROTOCOL_CATALOGUE.md 4.5): `getFile`, and `readFile` with a
 * checked range and the facts a download answers with. Functions over the host; `Host.ts` delegates in one line each.
 */

import { SessionRefused, getSessionFile, readSessionFile } from "@agent-harness/sessions/services";
import type { ReadSessionFileInput, ReadSessionFileOutput, SessionFileInput } from "@agent-harness/sessions/services";
import type { SessionFile } from "@agent-harness/sessions";
import type { IHost } from "../Host";

/** A file and its bytes, with the byte window the stream holds (`start` inclusive, `end` exclusive) and its length: what a `206` needs. */
export type HostReadFileOutput = ReadSessionFileOutput & {
  readonly range: { readonly start: number; readonly end: number };
  readonly length: number;
};

/** A file the caller may view (the ingest state is on it); `file_not_found` otherwise. */
export async function getFile(host: IHost, input: SessionFileInput): Promise<SessionFile> {
  return await host.withEnv((env) => getSessionFile(env, input));
}

/**
 * The file's bytes (or a range, `end` exclusive) as a stream. A range that is inverted, negative, not whole numbers, or starts at or
 * past the end of a file with bytes is `range_not_satisfiable` (never a plain `RangeError`); a missing file or blob is `file_not_found`.
 */
export async function readFileRanged(host: IHost, input: ReadSessionFileInput): Promise<HostReadFileOutput> {
  return await host.withEnv(async (env) => {
    // the file first (view check, size), so the range is judged against what is there
    const file = await getSessionFile(env, input);
    const start = input.range?.start ?? 0;
    const end = input.range?.end ?? Number.MAX_SAFE_INTEGER;
    const whole = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end >= start;
    if (!whole || (input.range !== undefined && start >= file.bytes && (file.bytes > 0 || start > 0))) {
      throw new SessionRefused("range_not_satisfiable", `the range ${start}..${end} cannot be served from a file of ${file.bytes} bytes`, { bytes: file.bytes });
    }
    const read = await readSessionFile(env, input);
    const window = { start, end: Math.min(end, file.bytes) };
    return { ...read, range: window, length: window.end - window.start };
  });
}
