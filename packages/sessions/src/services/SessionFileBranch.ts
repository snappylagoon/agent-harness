/**
 * The files of a branch into a new session (`branchFromMessage`): a copied message keeps working in the new session, and
 * survives the deletion of the original. Each file the copied turns reference gets a row of its own in the new session (a new
 * id; the same blob, hash, name and type), and the references in the copy are rewritten to it. The source is not touched. The
 * blob is shared, so `countRefs` counts the new row and the collector keeps the blob while either session lives.
 *
 * A reference to a file that is gone (deleted, or not of the source) is left as it is: it resolves to `file_not_found`.
 */
import { type AiMessage, AiMessageSchema } from "@agent-harness/core";
import { FileIngestState, newSessionFile } from "../records";
import type { Session } from "../records";
import type { SessionEnv } from "./Support";

type Json = unknown;

export class FileCopies {
  private readonly copies = new Map<string, string | null>();

  constructor(
    private readonly env: SessionEnv,
    private readonly source: Session,
    private readonly branch: Session,
    private readonly createdBy: string,
  ) {}

  /**
   * What the copy's ingestion starts as: a file that was waiting or extracted is extracted again for the branch (its units belong to
   * the source's session) when an extractor is mounted; one that ended `failed`, `unsupported` or `skipped` keeps that, for the same bytes
   * would end the same way.
   */
  private ingestOf(row: { readonly mediaType: string; readonly ingestState: FileIngestState; readonly ingestError: string | null }): { ingestState: FileIngestState; ingestError?: string | null } {
    const waiting = row.ingestState === FileIngestState.Ready || row.ingestState === FileIngestState.Pending || row.ingestState === FileIngestState.Extracting;
    if (!waiting) {
      return { ingestState: row.ingestState, ingestError: row.ingestError };
    }
    return { ingestState: this.env.extractors?.find(row.mediaType) === undefined ? FileIngestState.Skipped : FileIngestState.Pending };
  }

  /** The id the source's file has in the branch: its copy, made at the first ask; null when there is no live file to copy. */
  private async idFor(fileId: string): Promise<string | null> {
    if (this.copies.has(fileId)) {
      return this.copies.get(fileId) ?? null;
    }
    const row = await this.env.uow.sessionFiles.get(fileId);
    let copy: string | null = null;
    if (row !== null && row.deletedAt === null && row.sessionId === this.source.id) {
      const made = newSessionFile({
        tenant: this.branch.tenant,
        sessionId: this.branch.id,
        name: row.name,
        mediaType: row.mediaType,
        bytes: row.bytes,
        sha256: row.sha256,
        storeKey: row.storeKey,
        createdBy: this.createdBy,
        ...this.ingestOf(row),
      });
      await this.env.uow.sessionFiles.add(made);
      copy = made.id;
    }
    this.copies.set(fileId, copy);
    return copy;
  }

  /** The message with its stored-file references pointing at the branch's rows; the same message when it has none. */
  async message(message: AiMessage): Promise<AiMessage> {
    if (!message.content.some((part) => part.kind === "file" && part.source.kind === "stored_file")) {
      return message;
    }
    const content = [];
    for (const part of message.content) {
      if (part.kind === "file" && part.source.kind === "stored_file") {
        const id = await this.idFor(part.source.fileId);
        content.push(id === null ? part : { ...part, source: { ...part.source, fileId: id } });
      } else {
        content.push(part);
      }
    }
    return AiMessageSchema.parse({ id: message.id, role: message.role, content, caller: message.caller });
  }

  /** A turn's stored request (JSON) with its references rewritten the same way. */
  async json<T extends Json>(value: T): Promise<T> {
    if (Array.isArray(value)) {
      const items: Json[] = [];
      for (const item of value) {
        items.push(await this.json(item));
      }
      return items as T;
    }
    if (typeof value !== "object" || value === null || value instanceof Date) {
      return value;
    }
    const record = value as Record<string, Json>;
    const out: Record<string, Json> = {};
    for (const [key, item] of Object.entries(record)) {
      out[key] = await this.json(item);
    }
    if (record["kind"] === "stored_file" && typeof record["fileId"] === "string") {
      out["fileId"] = (await this.idFor(record["fileId"])) ?? record["fileId"];
    }
    return out as T;
  }
}
