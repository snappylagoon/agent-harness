import { describe, expect, test } from "bun:test";
import { Context, Service } from "@deepseek-ai/cordis";

declare module "@deepseek-ai/cordis" {
  interface Context {
    storage: IStorage;
    models: { name: string };
  }
  interface Events {
    "app/ping"(message: string): void;
    "app/title"(title: string): string;
  }
}

interface IStorage {
  readonly kind: string;
}

/** A seam: the `storage` service key, and two interchangeable providers of it. */
class DrizzleStorage extends Service implements IStorage {
  readonly kind = "drizzle";
  constructor(ctx: Context) {
    super(ctx, "storage");
  }
}
class MikroStorage extends Service implements IStorage {
  readonly kind = "mikro";
  constructor(ctx: Context) {
    super(ctx, "storage");
  }
}

const log: string[] = [];

function consumer(name: string) {
  const plugin = (ctx: Context): void => {
    log.push(`${name}:apply:${ctx.storage.kind}`);
    ctx.effect(() => () => void log.push(`${name}:dispose`));
  };
  // a function's `name` is read-only, so it is set by defining the property
  Object.defineProperty(plugin, "name", { value: name });
  return Object.assign(plugin, { inject: ["storage"] });
}

describe("Cordis on Bun: services, seams and lifecycle", () => {
  test("a service is provided by key, injected by key, and a consumer waits for it", async () => {
    log.length = 0;
    const root = new Context();
    const waiting = root.plugin(consumer("a")); // no provider yet: it must not apply
    await Bun.sleep(20);
    expect(log).toEqual([]);
    await root.plugin(DrizzleStorage);
    await waiting;
    expect(log).toEqual(["a:apply:drizzle"]);
    await root.fiber.dispose();
  });

  test("replacing the provider re-applies every dependent on the new one, and disposes them on the old one first", async () => {
    log.length = 0;
    const root = new Context();
    await root.plugin(DrizzleStorage);
    await root.plugin(consumer("a"));
    await root.plugin(consumer("b"));
    expect(log.sort()).toEqual(["a:apply:drizzle", "b:apply:drizzle"]);
    log.length = 0;

    // replace the seam's provider: delete the old plugin, mount the other
    root.registry.delete(DrizzleStorage);
    await Bun.sleep(50);
    expect(log.filter((line) => line.endsWith(":dispose")).sort()).toEqual(["a:dispose", "b:dispose"]);
    await root.plugin(MikroStorage);
    await Bun.sleep(50);
    expect(log.filter((line) => line.includes(":apply:")).sort()).toEqual(["a:apply:mikro", "b:apply:mikro"]);
    await root.fiber.dispose();
  });

  test("a second provider of one key in the same scope is refused", async () => {
    const root = new Context();
    await root.plugin(DrizzleStorage);
    let refused = "";
    try {
      await root.plugin(MikroStorage);
    } catch (error) {
      refused = (error as Error).message;
    }
    expect(refused).toMatch(/storage/);
    await root.fiber.dispose();
  });

  test("everything a plugin registers is undone when it is disposed: listeners, services, timers via effect", async () => {
    const root = new Context();
    const seen: string[] = [];
    const plugin = (ctx: Context) => {
      ctx.on("app/ping", (message) => void seen.push(message));
      ctx.effect(() => {
        const timer = setInterval(() => void seen.push("tick"), 5);
        return () => clearInterval(timer);
      });
    };
    const fiber = root.plugin(plugin);
    await fiber;
    root.emit("app/ping", "one");
    await Bun.sleep(30);
    expect(seen).toContain("one");
    expect(seen).toContain("tick");
    root.registry.delete(plugin);
    await Bun.sleep(30);
    const after = seen.length;
    root.emit("app/ping", "two");
    await Bun.sleep(30);
    expect(seen.length).toBe(after); // no listener, no timer
    await root.fiber.dispose();
  });

  test("events: waterfall works as middleware that can wrap and replace the result", async () => {
    const root = new Context();
    // waterfall(name, ...args, inner): the last argument is the base action; each listener gets (...args, next)
    const cx = root as unknown as { on(name: string, listener: (...args: any[]) => unknown): unknown; waterfall(name: string, ...args: unknown[]): unknown };
    cx.on("app/title", (title: string, next: () => string) => `[${next()}]`);
    cx.on("app/title", (title: string, next: () => string) => `${next()}!`);
    expect(cx.waterfall("app/title", "hello", () => "base")).toBe("[base!]");
    await root.fiber.dispose();
  });

  test("a failing plugin rejects its own load and does not take the others down", async () => {
    const root = new Context();
    await root.plugin(DrizzleStorage);
    let failed = "";
    try {
      await root.plugin(() => {
        throw new Error("boom");
      });
    } catch (error) {
      failed = (error as Error).message;
    }
    expect(failed).toBe("boom");
    await root.plugin(consumer("c"));
    expect(root.storage.kind).toBe("drizzle");
    await root.fiber.dispose();
  });

  test("optional use of a service goes through ctx.get, which is undefined when absent", async () => {
    const root = new Context();
    expect((root as unknown as { get(name: string): unknown }).get("storage")).toBeUndefined();
    await root.plugin(DrizzleStorage);
    expect((root as unknown as { get(name: string): { kind: string } }).get("storage").kind).toBe("drizzle");
    await root.fiber.dispose();
  });
});
