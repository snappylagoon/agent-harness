import type { AgentClient } from "@agent-harness/client-sdk";

export function counting(client: AgentClient, counts: Map<string, number>, path: readonly string[] = []): AgentClient {
  return new Proxy(client as object, {
    get(target, key) {
      const value = Reflect.get(target, key) as unknown;
      if (typeof key !== "string") {
        return value;
      }
      const name = [...path, key].join(".");
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          counts.set(name, (counts.get(name) ?? 0) + 1);
          return (value as (...rest: unknown[]) => unknown).apply(target, args);
        };
      }
      return value !== null && typeof value === "object" ? counting(value as AgentClient, counts, [...path, key]) : value;
    },
  }) as AgentClient;
}

export const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export async function until(done: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await sleep(5);
  }
}
