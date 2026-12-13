import type { IAiToolRuntime } from "./Contract";

/**
 * Python's `AsyncExitStack` for runtimes: `enter` opens each one that has a lifetime (`open()`), and `aclose` closes
 * those it opened, last first. A runtime with only `aclose()` is closed but not opened.
 */
export class AiLifetimes {
  private readonly held: IAiToolRuntime[] = [];

  /** Open `runtime` if it has a lifetime, and keep it to close. */
  async enter(runtime: IAiToolRuntime | null | undefined): Promise<void> {
    if (runtime === null || runtime === undefined) {
      return;
    }
    if (typeof runtime.open === "function") {
      await runtime.open();
    }
    if (typeof runtime.aclose === "function") {
      this.held.push(runtime);
    }
  }

  /** Close everything entered, in reverse; the first error is raised after every one has been tried. */
  async aclose(): Promise<void> {
    let failure: { error: unknown } | null = null;
    while (this.held.length > 0) {
      const runtime = this.held.pop();
      try {
        await runtime?.aclose?.();
      } catch (error) {
        failure ??= { error };
      }
    }
    if (failure !== null) {
      throw failure.error;
    }
  }
}

/** Open each of `runtimes` into a new stack; if one fails to open, those already open are closed. */
export async function enterAll(runtimes: Iterable<IAiToolRuntime | null | undefined>): Promise<AiLifetimes> {
  const stack = new AiLifetimes();
  try {
    for (const runtime of runtimes) {
      await stack.enter(runtime);
    }
  } catch (error) {
    await stack.aclose();
    throw error;
  }
  return stack;
}
