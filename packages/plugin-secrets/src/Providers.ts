import { readFile, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";

import { AiErrorCode } from "@agent-harness/core";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";
import type { ISecretProvider, ISecretRef, ISecretScope } from "@agent-harness/sessions/secrets/SecretStore";

export const MAX_SECRET_FILE_BYTES = 64 * 1024;

export class EnvSecretProvider implements ISecretProvider {
  readonly scheme = "env";

  constructor(private readonly env: Readonly<Record<string, string | undefined>> = process.env) {}

  async resolve(ref: ISecretRef, _scope: ISecretScope): Promise<string | null> {
    const value = this.env[ref.path];
    return value === undefined || value === "" ? null : value;
  }
}

function errno(error: unknown): string {
  return (error as { code?: string }).code ?? "error";
}

export class FileSecretProvider implements ISecretProvider {
  readonly scheme = "file";

  async resolve(ref: ISecretRef, _scope: ISecretScope): Promise<string | null> {
    const path = ref.path;
    if (!isAbsolute(path)) {
      throw new SecretError(AiErrorCode.BadSecretReference, `${ref.raw}: a file reference takes an absolute path`);
    }
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(path);
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes(errno(error))) {
        return null;
      }
      throw new SecretError(AiErrorCode.SecretStoreUnavailable, `${ref.raw}: the file cannot be read (${errno(error)})`);
    }
    if (info.isDirectory()) {
      throw new SecretError(AiErrorCode.BadSecretReference, `${ref.raw}: the path is a directory`);
    }
    if (info.size > MAX_SECRET_FILE_BYTES) {
      throw new SecretError(AiErrorCode.BadSecretReference, `${ref.raw}: the file is over ${MAX_SECRET_FILE_BYTES} bytes`);
    }
    try {
      const text = (await readFile(path, "utf8")).trim();
      return text === "" ? null : text;
    } catch (error) {
      throw new SecretError(AiErrorCode.SecretStoreUnavailable, `${ref.raw}: the file cannot be read (${errno(error)})`);
    }
  }
}
