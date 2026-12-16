/**
 * Approvals of setup commands (docs/PROJECTS.md, "Setup command"). An approval is the sha256 of the trimmed command text for one
 * project and one repo name. A changed text has another hash, so it needs a new approval. The backend never runs the command.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** The state of a setup command in the result of a create. */
export const SetupState = { None: "none", Approved: "approved", NeedsApproval: "needs_approval", Refused: "refused" } as const;
export type SetupState = (typeof SetupState)[keyof typeof SetupState];

/** The setup of one repo of a new task folder. `none` has no command, `refused` has no hash, the other states have both. */
export type WorkspaceSetup =
  | { readonly state: typeof SetupState.None; readonly command: null; readonly hash: null }
  | { readonly state: typeof SetupState.Refused; readonly command: string | null; readonly hash: null }
  | { readonly state: typeof SetupState.Approved | typeof SetupState.NeedsApproval; readonly command: string; readonly hash: string };

/** The sha256 hex of the trimmed command text. */
export function setupHash(command: string): string {
  return createHash("sha256").update(command.trim()).digest("hex");
}

export interface ISetupApprovalStore {
  has(projectId: string, repo: string, hash: string): boolean;
  /** Idempotent. */
  add(projectId: string, repo: string, hash: string): void;
}

const rowKey = (projectId: string, repo: string, hash: string): string => JSON.stringify([projectId, repo, hash]);

export class MemorySetupApprovalStore implements ISetupApprovalStore {
  private readonly rows = new Set<string>();

  has(projectId: string, repo: string, hash: string): boolean {
    return this.rows.has(rowKey(projectId, repo, hash));
  }

  add(projectId: string, repo: string, hash: string): void {
    this.rows.add(rowKey(projectId, repo, hash));
  }
}

type Row = { readonly project_id: string; readonly repo: string; readonly hash: string };

/** A JSON file of rows. The file is read on each call; a missing or corrupt file means no approvals. */
export class FileSetupApprovalStore implements ISetupApprovalStore {
  constructor(private readonly file: string) {}

  has(projectId: string, repo: string, hash: string): boolean {
    return this.read().some((row) => row.project_id === projectId && row.repo === repo && row.hash === hash);
  }

  add(projectId: string, repo: string, hash: string): void {
    if (this.has(projectId, repo, hash)) return;
    const rows = [...this.read(), { project_id: projectId, repo, hash }];
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(rows, null, 2));
    renameSync(temp, this.file);
  }

  private read(): Row[] {
    if (!existsSync(this.file)) return [];
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(
        (row): row is Row => typeof row === "object" && row !== null && typeof row.project_id === "string" && typeof row.repo === "string" && typeof row.hash === "string",
      );
    } catch {
      return [];
    }
  }
}

const stores = new Map<string, FileSetupApprovalStore>();

/** One store per resolved file path. */
export function setupApprovalStore(file: string): FileSetupApprovalStore {
  const key = resolve(file);
  let store = stores.get(key);
  if (store === undefined) {
    store = new FileSetupApprovalStore(key);
    stores.set(key, store);
  }
  return store;
}
