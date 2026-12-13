import { createHash } from "node:crypto";
import { AiErrorCode, type AiCaller, AUTOMATION_DOCUMENT_KIND, AUTOMATION_SOURCE_MAX_BYTES, AutomationScriptState } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { newAutomationScript, type AutomationManifest, type AutomationScript, type AutomationScriptDocument, type AutomationScriptSummary } from "../records/AutomationScript";
import { newDocumentVersion } from "../records/Version";
import { defaultContentHash } from "./DocumentVersions";
import { loadSession, type SessionEnv } from "./Support";

export type AutomationSourceInput = { name: string; source: string; manifest: AutomationManifest };
export type CreateAutomationScriptInput = AutomationSourceInput & { caller: AiCaller; sessionId: string };
export type AutomationScriptInput = { caller: AiCaller; scriptId: string };
export type UpdateAutomationScriptInput = AutomationSourceInput & AutomationScriptInput & { expectedRevision: number };
export type GetAutomationScriptInput = AutomationScriptInput & { revision?: number };
export type DeleteAutomationScriptInput = AutomationScriptInput & { expectedRevision: number };
export type ListAutomationScriptsInput = { caller: AiCaller; sessionId: string; limit?: number; cursor?: string };

const sourceHash = (source: string): string => createHash("sha256").update(source, "utf8").digest("hex");
const missing = (): SessionNotFound => new SessionNotFound(AiErrorCode.AutomationScriptNotFound, "no automation script or revision");
const conflict = (): SessionConflict => new SessionConflict(AiErrorCode.VersionConflict, "the automation script revision changed");
function validate(input: AutomationSourceInput): void {
  if (typeof input.name !== "string" || input.name.trim().length === 0 || input.name.length > 200 || !input.name.isWellFormed() || input.name.includes("\0") || typeof input.source !== "string" || !input.source.isWellFormed() || Buffer.byteLength(input.source, "utf8") > AUTOMATION_SOURCE_MAX_BYTES || input.manifest?.apiVersion !== 1 || !["javascript", "typescript"].includes(input.manifest.language) || Object.keys(input.manifest).some((key) => key !== "apiVersion" && key !== "language")) {
    throw new SessionRefused(AiErrorCode.InvalidInput, "invalid automation name, UTF-8 source or manifest");
  }
}
function checkRevision(revision: number): void {
  if (!Number.isSafeInteger(revision) || revision < 1) throw new SessionRefused(AiErrorCode.InvalidInput, "revision must be a positive integer");
}
function summary(script: AutomationScript): AutomationScriptSummary {
  const { tenant: _tenant, state: _state, ...result } = script;
  return result;
}
async function owned(env: SessionEnv, input: AutomationScriptInput, action: SessionAction): Promise<AutomationScript> {
  const script = await env.uow.automationScripts.get(input.scriptId);
  if (script === null) throw missing();
  try {
    const session = await loadSession(env, script.sessionId, input.caller, { action });
    if (session.tenant !== script.tenant) throw missing();
  } catch (error) {
    throw error instanceof SessionNotFound ? missing() : error;
  }
  return script;
}
async function append(env: SessionEnv, script: AutomationScript, source: string | null, caller: AiCaller): Promise<void> {
  // Use the existing immutable document/blob repository directly: prose scrubbing must never alter executable bytes.
  // Base64 is a reversible storage encoding: SQL text literals cannot represent every executable UTF-8 byte (notably NUL).
  const encoded = source === null ? null : Buffer.from(source, "utf8").toString("base64");
  const blobHash = encoded === null ? null : sourceHash(encoded);
  const content = source === null ? null : { name: script.name, manifest: script.manifest, sourceSha256: script.sourceSha256, sourceEncoding: "utf8_base64", source: { $blob: blobHash } };
  const stored = await env.uow.documentVersions.append(newDocumentVersion({ kind: AUTOMATION_DOCUMENT_KIND, key: script.id, content, contentHash: defaultContentHash(content), source: "api", author: caller.id, createdAt: script.updatedAt }), encoded === null ? {} : { [blobHash!]: encoded });
  if (stored?.version !== script.revision) throw conflict();
}

/** absent -> active(1); saves append active(n+1); delete -> deleted(n+1). Deleted is terminal. CAS owns edit/delete races. */
export async function createAutomationScript(env: SessionEnv, input: CreateAutomationScriptInput): Promise<AutomationScriptDocument> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Run });
  validate(input);
  const script = newAutomationScript({ tenant: session.tenant, sessionId: session.id, name: input.name, sourceSha256: sourceHash(input.source), manifest: { ...input.manifest }, createdAt: env.clock.now(), updatedAt: env.clock.now() });
  await env.uow.automationScripts.add(script);
  await append(env, script, input.source, input.caller);
  return { ...summary(script), source: input.source };
}
export async function updateAutomationScript(env: SessionEnv, input: UpdateAutomationScriptInput): Promise<AutomationScriptDocument> {
  const current = await owned(env, input, SessionAction.Run);
  if (current.state !== AutomationScriptState.Active) throw missing();
  checkRevision(input.expectedRevision);
  if (current.revision !== input.expectedRevision) throw conflict();
  validate(input);
  const hash = sourceHash(input.source);
  // An exact save is a no-op, after the optimistic revision check.
  if (current.name === input.name && current.sourceSha256 === hash && current.manifest.apiVersion === input.manifest.apiVersion && current.manifest.language === input.manifest.language) return { ...summary(current), source: input.source };
  const next = { ...current, name: input.name, sourceSha256: hash, manifest: { ...input.manifest }, revision: current.revision + 1, updatedAt: env.clock.now() };
  if (!(await env.uow.automationScripts.replace(next, input.expectedRevision))) throw conflict();
  await append(env, next, input.source, input.caller);
  return { ...summary(next), source: input.source };
}
export async function getAutomationScript(env: SessionEnv, input: GetAutomationScriptInput): Promise<AutomationScriptDocument> {
  const script = await owned(env, input, SessionAction.View);
  if (input.revision === undefined && script.state !== AutomationScriptState.Active) throw missing();
  const revision = input.revision ?? script.revision;
  checkRevision(revision);
  const version = await env.uow.documentVersions.get(AUTOMATION_DOCUMENT_KIND, script.id, revision);
  const content = version?.content;
  if (version === null || content == null || version.purged) throw missing();
  const hash = content["sourceSha256"] as string;
  const blobHash = (content["source"] as { $blob: string }).$blob;
  const encoded = (await env.uow.documentVersions.getBlobs([blobHash]))[blobHash];
  if (encoded === undefined || content["sourceEncoding"] !== "utf8_base64") throw missing();
  const source = Buffer.from(encoded, "base64").toString("utf8");
  if (sourceHash(source) !== hash) throw missing();
  return { ...summary(script), revision, name: content["name"] as string, manifest: content["manifest"] as AutomationManifest, sourceSha256: hash, updatedAt: version.createdAt ?? script.createdAt, source };
}
export async function listAutomationScripts(env: SessionEnv, input: ListAutomationScriptsInput): Promise<{ items: AutomationScriptSummary[]; nextCursor: string | null }> {
  await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const limit = Math.min(200, Math.max(1, input.limit ?? 50));
  if (!Number.isInteger(limit)) throw new SessionRefused(AiErrorCode.InvalidInput, "limit must be an integer");
  const rows = await env.uow.automationScripts.list(input.sessionId, { limit: limit + 1, ...(input.cursor === undefined ? {} : { cursor: input.cursor }) });
  return { items: rows.slice(0, limit).map(summary), nextCursor: rows.length > limit ? rows[limit - 1]!.id : null };
}
export async function deleteAutomationScript(env: SessionEnv, input: DeleteAutomationScriptInput): Promise<{ deleted: boolean }> {
  const current = await owned(env, input, SessionAction.Admin);
  checkRevision(input.expectedRevision);
  if (current.state === AutomationScriptState.Deleted && current.revision === input.expectedRevision + 1) return { deleted: true };
  if (current.revision !== input.expectedRevision || current.state !== AutomationScriptState.Active) throw conflict();
  const next = { ...current, state: AutomationScriptState.Deleted, revision: current.revision + 1, updatedAt: env.clock.now() };
  if (!(await env.uow.automationScripts.replace(next, input.expectedRevision))) throw conflict();
  await append(env, next, null, input.caller);
  return { deleted: true };
}
