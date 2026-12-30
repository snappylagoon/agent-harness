import { type AiMessage, AiMessageSchema } from "@agent-harness/core";
import { FileIngestState, newSessionFile } from "../records";
import type { Session } from "../records";
import type { SessionEnv } from "./Support";
import { fenceBlobReference } from "./BlobOwnership";

type Json = unknown;

export class FileCopies {
  private readonly copies = new Map<string, string | null>();

  constructor(
    private readonly env: SessionEnv,
    private readonly source: Session,
    private readonly branch: Session,
    private readonly createdBy: string,
  ) {}

  private ingestOf(row: { readonly mediaType: string; readonly ingestState: FileIngestState; readonly ingestError: string | null }): { ingestState: FileIngestState; ingestError?: string | null } {
    const waiting = row.ingestState === FileIngestState.Ready || row.ingestState === FileIngestState.Pending || row.ingestState === FileIngestState.Extracting;
    if (!waiting) {
      return { ingestState: row.ingestState, ingestError: row.ingestError };
    }
    return { ingestState: this.env.extractors?.find(row.mediaType) === undefined ? FileIngestState.Skipped : FileIngestState.Pending };
  }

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
      await fenceBlobReference(this.env.uow, { tenant: made.tenant, sha256: made.sha256, storeKey: made.storeKey });
      await this.env.uow.sessionFiles.add(made);
      copy = made.id;
    }
    this.copies.set(fileId, copy);
    return copy;
  }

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
    const references =
      message.references === undefined
        ? undefined
        : await Promise.all(
            message.references.map(async (ref) => {
              if (ref.kind !== "attachment" && ref.kind !== "image") return ref;
              const copied = this.copies.get(ref.id) ?? (await this.idFor(ref.id));
              return copied === null ? ref : { ...ref, id: copied };
            }),
          );
    return AiMessageSchema.parse({
      id: message.id,
      role: message.role,
      content,
      caller: message.caller,
      ...(references === undefined ? {} : { references }),
    });
  }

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
