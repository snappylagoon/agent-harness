import { LastGoodPhase, LastGoodSet, Service, watchFiles } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { type FSWatcher, mkdirSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { readFiles, refusalPaths } from "./Files";
import type { IModelFilesRefusal, LocatedModelFiles, ModelFiles } from "./Files";

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** The user layer's file (`models.user.yaml`) to write, the model files as they were read last, and a re-read that makes a write show at once. */
    modelsFiles: ModelsFiles;
  }
}

/** The files the catalogue plugin reads, the user layer's folder, and a re-read that makes a write show in `models` and `providers` at once (without a watcher). */
export class ModelsFiles extends Service {
  private readonly listeners = new Set<(files: ModelFiles) => void>();
  private readonly held: LastGoodSet<string, ModelFiles, IModelFilesRefusal>;

  constructor(
    ctx: Context,
    private readonly paths: LocatedModelFiles,
    private latest: ModelFiles,
  ) {
    super(ctx, "modelsFiles");
    this.held = new LastGoodSet<string, ModelFiles, IModelFilesRefusal>({
      announce: (refusal) => {
        console.warn(`model files refused: ${refusal.message}`);
        ctx.emit("models/refused", refusal);
      },
    });
    this.held.apply(new Map([["models", latest]]));
  }

  /** The user file's path, or `null` when none is named. */
  get userPath(): string | null {
    return this.paths.user;
  }

  /** The folder of the user file (written to by `write`), or `null` when none is named. */
  get directory(): string | null {
    return this.paths.user === null ? null : dirname(this.paths.user);
  }

  /** The model files as they were read last (the last good version while a hand edit is refused). */
  current(): ModelFiles {
    return this.latest;
  }

  /** Be told (with the files read) when a re-read gave new files; returns the way to stop. */
  onChange(listener: (files: ModelFiles) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Write the user file's text: the folder is made, the text goes to a temporary file that is renamed over the file, so a reader never sees half of it. */
  write(text: string): void {
    const path = this.paths.user;
    if (path === null) {
      throw new Error("no user file is set (AGENT_HARNESS_MODELS_USER): the catalogue cannot be written");
    }
    mkdirSync(dirname(path), { recursive: true });
    const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
    try {
      writeFileSync(temporary, text, "utf8");
      renameSync(temporary, path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  }

  /** Read the shipped files and the user layer again now. A bad set is announced (`models/refused`, once per message) and the last good one stays. */
  refresh(): void {
    try {
      const next = readFiles(this.paths);
      this.held.apply(new Map([["models", next]]));
      this.latest = next;
    } catch (error) {
      this.held.refuse(new Map([["models", { paths: refusalPaths(this.paths), message: error instanceof Error ? error.message : String(error) }]]));
    }
    if (this.held.state.phase !== LastGoodPhase.Refusing) {
      for (const listener of [...this.listeners]) {
        listener(this.latest);
      }
    }
  }

  /**
   * Call `refresh` when a file changes: while the kernel watches (`kernel.watch()`), or always with `always` (the desktop engine never
   * watches, and a hand edit of the user file should show). The user file's folder is watched, not the file: it may not exist yet.
   */
  follow(always: boolean): void {
    const ctx = this.ctx;
    const shipped = [this.paths.labs, this.paths.providers].filter((path): path is string => path !== null);
    const user = this.paths.user;
    if (!always) {
      watchFiles(ctx, [...shipped, ...(user === null ? [] : [user])], () => this.refresh());
      return;
    }
    const watchers: FSWatcher[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fire = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => this.refresh(), 150);
    };
    for (const path of shipped) {
      try {
        watchers.push(watch(path, fire));
      } catch {
        // a file that cannot be watched is not followed
      }
    }
    if (user !== null) {
      try {
        watchers.push(watch(dirname(user), (_event, name) => (name === null || name === basename(user) ? fire() : undefined)));
      } catch {
        // a folder that is not there is not followed
      }
    }
    ctx.effect(() => () => {
      clearTimeout(timer);
      for (const watcher of watchers.splice(0)) {
        watcher.close();
      }
    });
  }
}
