
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export const SetupState = { None: "none", Approved: "approved", NeedsApproval: "needs_approval", Refused: "refused" } as const;
export type SetupState = (typeof SetupState)[keyof typeof SetupState];

export type WorkspaceSetup =
  | { readonly state: typeof SetupState.None; readonly command: null; readonly hash: null }
  | { readonly state: typeof SetupState.Refused; readonly command: string | null; readonly hash: null }
  | { readonly state: typeof SetupState.Approved | typeof SetupState.NeedsApproval; readonly command: string; readonly hash: string };

export function setupHash(command: string): string {
  return createHash("sha256").update(command.trim()).digest("hex");
}

export interface ISetupApprovalStore {
  has(projectId: string, repo: string, hash: string): boolean;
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

export function setupApprovalStore(file: string): FileSetupApprovalStore {
  const key = resolve(file);
  let store = stores.get(key);
  if (store === undefined) {
    store = new FileSetupApprovalStore(key);
    stores.set(key, store);
  }
  return store;
}
