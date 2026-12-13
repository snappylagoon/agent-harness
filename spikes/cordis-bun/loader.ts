import { Context } from "@deepseek-ai/cordis";
import Loader from "@deepseek-ai/cordis-plugin-loader";

const root = new Context();
await root.plugin(Loader, { baseUrl: import.meta.url });
const id = await (root as any).loader.create({ name: "./plugins/hello.ts", config: { greeting: "one" } });
await (root as any).loader.await();
console.log("after create:", JSON.stringify((globalThis as any).__seen));
(root as any).loader.update(id, { config: { greeting: "two" } });
await (root as any).loader.await();
console.log("after update:", JSON.stringify((globalThis as any).__seen));
(root as any).loader.remove(id);
await (root as any).loader.await();
console.log("after remove:", JSON.stringify((globalThis as any).__seen));
await root.fiber.dispose();
