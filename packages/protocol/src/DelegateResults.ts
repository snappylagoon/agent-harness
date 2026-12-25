import type { DelegateResult } from "./wire/Views";
import { DELEGATE_RESULT_STATUSES } from "./wire/Views";

export const DELEGATE_SUMMARY_CHARS = 200;

const BLOCK = /<delegate_result((?:\s+[a-z_]+="[^"]*")*)\s*>\n([\s\S]*?)\n<\/delegate_result>/g;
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

export function parseDelegateResults(text: string): { readonly results: DelegateResult[]; readonly rest: string } {
  const results: DelegateResult[] = [];
  const outside = text.replace(BLOCK, (whole: string, rawAttributes: string, body: string) => {
    const attributes = attributesOf(rawAttributes);
    const jobId = attributes["job"];
    if (jobId === undefined || jobId === "" || !isStatus(attributes["status"])) {
      return whole;
    }
    const lineEnd = body.indexOf("\n");
    const header = (lineEnd === -1 ? body : body.slice(0, lineEnd)).trim();
    const space = header.lastIndexOf(" ");
    const tool = space > 0 ? header.slice(0, space) : null;
    const content = unescaped(lineEnd === -1 ? "" : body.slice(lineEnd + 1));
    const issue = attributes["issue"] === undefined ? Number.NaN : Number(attributes["issue"]);
    results.push({
      job_id: jobId,
      call_id: attributes["call"] ?? null,
      ...(tool === null ? {} : { tool }),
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

const HANDLE = /^(?:Started job (\S+) for (\S+?)\.(?: Its session is (\S+?)\.)? It runs in the background|Moved running (\S+?) call into background job (\S+))/;

export function isBackgroundJobHandle(output: string): boolean {
  return HANDLE.test(output);
}

export function parseJobHandle(output: string | null): { readonly job_id: string; readonly tool: string; readonly session_id: string } | null {
  const match = HANDLE.exec(output ?? "");
  return match?.[3] === undefined ? null : { job_id: match[1] as string, tool: match[2] as string, session_id: match[3] };
}
