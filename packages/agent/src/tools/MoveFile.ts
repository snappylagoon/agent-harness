import type { WriteGate } from "./WriterGate";
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import { AiToolAccess, AiToolErrorKind } from "./Contract";
import { BuiltinTool } from "./BuiltinNames";
import { holdsSecrets, isInside } from "./FilePaths";
import type { Workspace } from "./FilePaths";
import { AiToolFailure } from "./Local";
import type { AiToolContext, LocalRuntime } from "./Local";

/**
 * `move_file`: move or rename a file or a folder inside the folders the file tools may reach, creating the destination's folders.
 *
 * What a model can rely on:
 *
 * - `from` must exist (`not_found`) and `to` must not (`exists`): nothing is ever replaced, so a move cannot lose a file;
 * - both paths go through the same guard as every file tool (`outside_root` when either leaves the working folder and the folders a person
 *   gave), and neither may be a place of keys and credentials (`secret_path`);
 * - a folder is not moved into itself (`into_itself`), and a root (the working folder, a given folder) is not moved (`is_root`);
 * - across two drives the item is copied and then removed, because a rename cannot cross them.
 *
 * It is a write tool: the same access, so the same approval, as `write_file` (a person approves each call, unless both paths are in a folder given with full access).
 */

const LOCKED: ReadonlySet<string> = new Set(["EPERM", "EBUSY", "EACCES"]);
const WAITS_MS = [15, 30, 60, 120, 240] as const;
const sleep = (ms: number): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Rename, trying again while Windows says another process holds the item for a moment; across drives, copy then remove. */
function relocate(from: string, to: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EXDEV") {
        cpSync(from, to, { recursive: true, errorOnExist: true, force: false });
        rmSync(from, { recursive: true, force: true });
        return;
      }
      const wait = code !== undefined && LOCKED.has(code) ? WAITS_MS[attempt] : undefined;
      if (wait === undefined) {
        throw error;
      }
      sleep(wait);
    }
  }
}

export function registerMoveFile(runtime: LocalRuntime, workspaceOf: (context: AiToolContext) => Workspace, gate: WriteGate = () => undefined): void {
  runtime.tool({
    name: BuiltinTool.MoveFile,
    description:
      "Move or rename a file or folder of your working folder (or a folder you were given), creating the destination's folders. " +
      "Refuses if `to` exists: nothing is replaced. A person approves every call.",
    input: z.object({ from: z.string(), to: z.string() }),
    access: AiToolAccess.Delete,
    run: ({ from, to }, context) => {
      gate(context);
      const workspace = workspaceOf(context);
      const source = workspace.inside(from);
      const target = workspace.inside(to);
      if (!existsSync(source)) {
        throw new AiToolFailure(AiToolErrorKind.Input, "not_found", `'${from}' does not exist`);
      }
      if (existsSync(target)) {
        throw new AiToolFailure(AiToolErrorKind.Input, "exists", `'${to}' exists; choose another name, nothing is replaced`);
      }
      for (const [given, real] of [[from, source], [to, target]] as const) {
        if (holdsSecrets(workspace.insideRoot(real))) {
          throw new AiToolFailure(AiToolErrorKind.Denied, "secret_path", `'${given}' is not a path the tools move`);
        }
      }
      if (workspace.isRoot(source)) {
        throw new AiToolFailure(AiToolErrorKind.Denied, "is_root", `'${from}' is a folder you work in; move what is inside it`);
      }
      if (statSync(source).isDirectory() && isInside(source, target)) {
        throw new AiToolFailure(AiToolErrorKind.Input, "into_itself", `'${from}' cannot be moved into itself`);
      }
      mkdirSync(dirname(target), { recursive: true });
      relocate(source, target);
      return `moved ${workspace.relativePath(source)} to ${workspace.relativePath(target)}`;
    },
  });
}
