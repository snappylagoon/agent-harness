import type { IAiToolRuntime } from "./Contract";

export class AiLifetimes {
  private readonly held: IAiToolRuntime[] = [];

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
