/**
 * The worker a pattern runs in (`search/Grep.ts`): a regular expression a model wrote can backtrack without end, and a running
 * match cannot be interrupted in the thread that runs it. Here it can: the caller terminates this worker when the time is up.
 */

declare const self: {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
};

type Start = { readonly source: string; readonly flags: string };
type Batch = { readonly id: number; readonly texts: readonly string[] };

let pattern: RegExp | null = null;

self.onmessage = (event): void => {
  const data = event.data as Start | Batch;
  if ("source" in data) {
    try {
      pattern = new RegExp(data.source, data.flags.replace(/[gy]/g, ""));
    } catch (error) {
      self.postMessage({ error: (error as Error).message });
    }
    return;
  }
  const found: ({ index: number; length: number } | null)[] = [];
  for (const text of data.texts) {
    const match = pattern === null ? null : pattern.exec(text);
    found.push(match === null ? null : { index: match.index, length: match[0].length });
  }
  self.postMessage({ id: data.id, found });
};
