import type { DelegateResult } from "./wire/Views";
import { DELEGATE_RESULT_STATUSES } from "./wire/Views";

/** The longest `summary` of a result. */
export const DELEGATE_SUMMARY_CHARS = 200;

const BLOCK = /<delegate_result((?:\s+[a-z_]+="[^"]*")*)\s*>\n([\s\S]*?)\n<\/delegate_result>/g;
/** The sentence the result builder (`jobResultText`) adds after each block: it is for the agent, not for a card. */
const NOTICE = /^\(This is the data result of a background job[^\n]*\)[ \t]*$/gm;
const ATTRIBUTE = /([a-z_]+)="([^"]*)"/g;

type Status = DelegateResult["status"];

function attributesOf(raw: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of raw.matchAll(ATTRIBUTE)) {
    found[match[1] as string] = match[2] as string;
  }
  return found;
}

/** The builder escapes `<` before a letter or a slash (`&lt;`) so the text cannot close the block: undo exactly that. */
function unescaped(text: string): string {
  return text.replace(/&lt;(\/?[A-Za-z_!?])/g, "<$1");
}

function summaryOf(text: string): string {
  const line = text.split("\n").find((one) => one.trim() !== "") ?? "";
  const trimmed = line.trim();
  return trimmed.length <= DELEGATE_SUMMARY_CHARS ? trimmed : `${trimmed.slice(0, DELEGATE_SUMMARY_CHARS - 1)}…`;
}

function isStatus(value: string | undefined): value is Status {
  return (DELEGATE_RESULT_STATUSES as readonly string[]).includes(value ?? "");
}

/**
 * Every `<delegate_result>` block of a message (one per delegate; results that finish together are batched into one message),
 * as structured results, and `rest`: the text outside the blocks, without the notice that follows each. A text without a
 * block gives no results and `rest` is the text. One pure function: the app and any client read the same.
 */
export function parseDelegateResults(text: string): { readonly results: DelegateResult[]; readonly rest: string } {
  const results: DelegateResult[] = [];
  const outside = text.replace(BLOCK, (whole: string, rawAttributes: string, body: string) => {
    const attributes = attributesOf(rawAttributes);
    const jobId = attributes["job"];
    if (jobId === undefined || jobId === "" || !isStatus(attributes["status"])) {
      return whole;
    }
    const lineEnd = body.indexOf("\n");
    // the first line is `{tool} {state}`, the builder's own label
    const content = unescaped(lineEnd === -1 ? "" : body.slice(lineEnd + 1));
    const issue = attributes["issue"] === undefined ? Number.NaN : Number(attributes["issue"]);
    results.push({
      job_id: jobId,
      call_id: attributes["call"] ?? null,
      status: attributes["status"],
      session_id: attributes["session"] ?? null,
      issue: Number.isInteger(issue) ? issue : null,
      summary: summaryOf(content),
      text: content,
    });
    return "";
  });
  return { results, rest: outside.replace(NOTICE, "").replace(/\n{3,}/g, "\n\n").trim() };
}

const HANDLE = /^Started job (\S+) for (\S+?)\. Its session is (\S+?)\. It runs in the background/;

/**
 * What a delegating tool call answered (`jobHandleText` of the agent package): the job it started and the child session that runs it. Null for any
 * other output (a tool that is not a delegate, a delegate with no session). One pure function, so a client shows a delegation from the call itself.
 */
export function parseJobHandle(output: string | null): { readonly job_id: string; readonly tool: string; readonly session_id: string } | null {
  const match = HANDLE.exec(output ?? "");
  return match === null ? null : { job_id: match[1] as string, tool: match[2] as string, session_id: match[3] as string };
}
