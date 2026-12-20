
import { SessionRefused, getSessionFile, readSessionFile } from "@agent-harness/sessions/services";
import type { ReadSessionFileInput, ReadSessionFileOutput, SessionFileInput } from "@agent-harness/sessions/services";
import type { SessionFile } from "@agent-harness/sessions";
import type { IHost } from "../Host";

export type HostReadFileOutput = ReadSessionFileOutput & {
  readonly range: { readonly start: number; readonly end: number };
  readonly length: number;
};

export async function getFile(host: IHost, input: SessionFileInput): Promise<SessionFile> {
  return await host.withEnv((env) => getSessionFile(env, input));
}

export async function readFileRanged(host: IHost, input: ReadSessionFileInput): Promise<HostReadFileOutput> {
  return await host.withEnv(async (env) => {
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
