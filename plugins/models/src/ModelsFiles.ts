import { LastGoodPhase, LastGoodSet, Service, watchFiles } from "@agent-harness/plugin-sdk";
import type { Context } from "@agent-harness/plugin-sdk";
import { type FSWatcher, mkdirSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { readFiles, refusalPaths } from "./Files";
import type { IModelFilesRefusal, LocatedModelFiles, ModelFiles } from "./Files";

declare module "@deepseek-ai/cordis" {
  interface Context {
    modelsFiles: ModelsFiles;
  }
}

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

  get userPath(): string | null {
    return this.paths.user;
  }

  get directory(): string | null {
    return this.paths.user === null ? null : dirname(this.paths.user);
  }

  current(): ModelFiles {
    return this.latest;
  }

  onChange(listener: (files: ModelFiles) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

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
      }
    }
    if (user !== null) {
      try {
        watchers.push(watch(dirname(user), (_event, name) => (name === null || name === basename(user) ? fire() : undefined)));
      } catch {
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
