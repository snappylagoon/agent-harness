import { AUTOMATION_SOURCE_MAX_BYTES } from "@agent-harness/client-sdk";
import type { AutomationScriptDocument, AutomationScriptSummary } from "@agent-harness/client-sdk";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { EventType } from "@agent-harness/event-bus";
import { ComputerStatusReason } from "@agent-harness/protocol/ComputerAutomation";
import { fail, type Script } from "@agent-harness/client-sdk/testing";
import type { DemoContext } from "./Context";
import type { DemoBus } from "./Bus";

type Entry = { state: "active" | "deleted"; head: number; revisions: AutomationScriptDocument[] };
type Source = { name: string; source: string; manifest: AutomationScriptDocument["manifest"] };
const hash = async (source: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source))), (byte) => byte.toString(16).padStart(2, "0")).join("");
const summary = ({ source: _source, ...document }: AutomationScriptDocument): AutomationScriptSummary => structuredClone(document);

/** In-memory authoring only; exact bytes, optimistic revisions and private facts mirror the catalogue API. */
export function createAutomation(context: DemoContext, publish: DemoBus["publish"]): Script {
  const entries = new Map<string, Entry>();
  const current = (entry: Entry): AutomationScriptDocument => entry.revisions.at(-1)!;
  const find = (id: string): Entry => {
    const entry = entries.get(id);
    if (!entry || !context.sessions.has(current(entry).sessionId)) throw fail(AiErrorCode.AutomationScriptNotFound, "No automation script");
    return entry;
  };
  const validate = (input: Source): void => {
    if (!input.source.isWellFormed() || new TextEncoder().encode(input.source).byteLength > AUTOMATION_SOURCE_MAX_BYTES || !input.name.trim() || input.name.length > 200 || input.name.includes("\0") || !input.name.isWellFormed()) throw fail(AiErrorCode.InvalidInput, "Invalid name or UTF-8 source; maximum 256 KiB");
  };
  const changed = (entry: Entry): void => {
    const document = current(entry);
    publish(EventType.AutomationScriptChanged, document.id, { session_id: document.sessionId, script_id: document.id, revision: entry.head, state: entry.state });
  };
  return {
    "browser.actions.pending": params => { context.sessionOf(String(params.sessionId)); return { items: [] }; },
    "browser.grants.list": params => { context.sessionOf(String(params.sessionId)); return { available: false, items: [] }; },
    "browser.grants.create": () => { throw fail(AiErrorCode.InvalidInput, "Native browser control is unavailable in this demo"); },
    "browser.grants.revoke": () => { throw fail(AiErrorCode.BrowserResourceNotFound, "No browser consent in this demo"); },
    "computer.status": params => { if (params.sessionId !== undefined) context.sessionOf(String(params.sessionId)); return { available: false, reason: ComputerStatusReason.Os, grant: null, target: null }; },
    "computer.grants.revoke": () => { throw fail(AiErrorCode.AutomationResourceNotFound, "No computer consent in this demo"); },
    "computer.resume": () => { throw fail(AiErrorCode.AutomationResourceNotFound, "No computer target in this demo"); },
    "computer.takeover.report": () => { throw fail(AiErrorCode.AutomationResourceNotFound, "No computer target in this demo"); },
    "browser.captures.list": params => { context.sessionOf(String(params.sessionId)); return { items: [] }; },
    "browser.captures.get": () => { throw fail(AiErrorCode.BrowserResourceNotFound, "No browser capture in this demo"); },
    "browser.captures.read": () => { throw fail(AiErrorCode.BrowserResourceNotFound, "No browser capture in this demo"); },
    "browser.captures.promote": () => { throw fail(AiErrorCode.BrowserResourceNotFound, "No browser capture in this demo"); },
    "automation.runs.list": params => { context.sessionOf(String(params.sessionId)); return { items: [], nextCursor: null }; },
    "automation.grants.list": params => { context.sessionOf(String(params.sessionId)); return { items: [] }; },
    "automation.scripts.create": async (params) => {
      context.sessionOf(String(params.sessionId));
      const input = params as unknown as Source;
      validate(input);
      const document: AutomationScriptDocument = { id: context.nextId("script"), sessionId: String(params.sessionId), name: input.name, source: input.source, manifest: { ...input.manifest }, revision: 1, sourceSha256: await hash(input.source), createdAt: context.now(), updatedAt: context.now() };
      const entry: Entry = { state: "active", head: 1, revisions: [document] };
      entries.set(document.id, entry);
      changed(entry);
      return structuredClone(document);
    },
    "automation.scripts.update": async (params) => {
      const entry = find(String(params.scriptId));
      if (entry.state === "deleted") throw fail(AiErrorCode.AutomationScriptNotFound, "No automation script");
      if (entry.head !== params.expectedRevision) throw fail(AiErrorCode.VersionConflict, "Script changed elsewhere");
      const input = params as unknown as Source;
      validate(input);
      const previous = current(entry);
      if (previous.name === input.name && previous.source === input.source && previous.manifest.language === input.manifest.language) return structuredClone(previous);
      const digest = await hash(input.source);
      if (entry.state !== "active" || entry.head !== params.expectedRevision) throw fail(AiErrorCode.VersionConflict, "Script changed elsewhere");
      const document: AutomationScriptDocument = { ...previous, name: input.name, source: input.source, manifest: { ...input.manifest }, revision: ++entry.head, sourceSha256: digest, updatedAt: context.now() };
      entry.revisions.push(document);
      changed(entry);
      return structuredClone(document);
    },
    "automation.scripts.get": (params) => {
      const entry = find(String(params.scriptId));
      const document = params.revision === undefined ? entry.state === "active" ? current(entry) : undefined : entry.revisions.find((row) => row.revision === params.revision);
      if (!document) throw fail(AiErrorCode.AutomationScriptNotFound, "No automation revision");
      return structuredClone(document);
    },
    "automation.scripts.list": (params) => {
      context.sessionOf(String(params.sessionId));
      const limit = Number(params.limit ?? 50);
      const rows = [...entries.values()].filter((entry) => entry.state === "active" && current(entry).sessionId === params.sessionId).map(current).sort((a, b) => a.id.localeCompare(b.id)).filter((row) => params.cursor === undefined || row.id > String(params.cursor));
      return { items: rows.slice(0, limit).map(summary), nextCursor: rows.length > limit ? rows[limit - 1]!.id : null };
    },
    "automation.scripts.delete": (params) => {
      const entry = find(String(params.scriptId));
      if (entry.state === "deleted" && entry.head === Number(params.expectedRevision) + 1) return { deleted: true };
      if (entry.state !== "active" || entry.head !== params.expectedRevision) throw fail(AiErrorCode.VersionConflict, "Script changed elsewhere");
      entry.state = "deleted";
      entry.head += 1;
      changed(entry);
      return { deleted: true };
    },
  };
}
