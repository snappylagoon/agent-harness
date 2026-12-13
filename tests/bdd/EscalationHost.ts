import { spawnSync } from "node:child_process";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const HOST = join(ROOT, "examples", "LiveEscalation.ts");

export type HostResult = {
  readonly sessionId: string;
  readonly turnId?: string;
  readonly state?: string;
  readonly status?: string;
  readonly answer?: string;
  readonly error?: string;
};

/** The host process, in the background: what it printed, and what it said on stderr. */
export class Host {
  readonly lines: string[] = [];

  stderr = "";

  readonly root = Promise.withResolvers<string>();

  readonly result = Promise.withResolvers<HostResult>();

  readonly exited: Promise<number>;

  private readonly child: ReturnType<typeof Bun.spawn>;

  constructor(env: Record<string, string>) {
    this.child = Bun.spawn(["bun", HOST], { cwd: ROOT, env: { ...process.env, ...env }, stdout: "pipe", stderr: "pipe" });
    void this.readLines();
    void this.readStderr();
    this.exited = this.child.exited.then((code) => {
      // a host that died before it printed these must not leave the test waiting for them
      this.root.reject(new Error(`the host process ended (exit ${code}) before printing ROOT_SESSION\n${this.diagnostics()}`));
      this.result.reject(new Error(`the host process ended (exit ${code}) before printing RESULT\n${this.diagnostics()}`));
      return code;
    });
    // the two promises may be rejected with nobody waiting
    this.root.promise.catch(() => undefined);
    this.result.promise.catch(() => undefined);
  }

  diagnostics(): string {
    return `stdout:\n${this.lines.join("\n")}\nstderr:\n${this.stderr}`;
  }

  get alive(): boolean {
    return this.child.exitCode === null;
  }

  kill(): void {
    if (this.alive && this.child.pid !== undefined) {
      // the whole tree: a coding CLI may have children of its own
      spawnSync("taskkill", ["/PID", String(this.child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      this.child.kill();
    }
  }

  private async readLines(): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of this.child.stdout as ReadableStream<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let at = buffer.indexOf("\n");
      while (at >= 0) {
        this.take(buffer.slice(0, at).trim());
        buffer = buffer.slice(at + 1);
        at = buffer.indexOf("\n");
      }
    }
    if (buffer.trim() !== "") {
      this.take(buffer.trim());
    }
  }

  private take(line: string): void {
    this.lines.push(line);
    if (line.startsWith("ROOT_SESSION=")) {
      this.root.resolve(line.slice("ROOT_SESSION=".length));
    } else if (line.startsWith("RESULT=")) {
      this.result.resolve(JSON.parse(line.slice("RESULT=".length)) as HostResult);
    }
  }

  private async readStderr(): Promise<void> {
    const decoder = new TextDecoder();
    for await (const chunk of this.child.stderr as ReadableStream<Uint8Array>) {
      this.stderr += decoder.decode(chunk, { stream: true });
    }
  }
}

