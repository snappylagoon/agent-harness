import { createServer } from "node:net";

/** A free TCP port on the loopback address: listen on 0, read the port, close. */
export async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => (port === 0 ? reject(new Error("no port was given")) : resolve(port)));
    });
  });
}
