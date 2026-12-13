import { afterAll, beforeAll, expect, test } from "bun:test";
import http2 from "node:http2";

import { InvokeModelCommand } from "../../packages/core/node_modules/@aws-sdk/client-bedrock-runtime";
import { bedrockRuntimeClient } from "@agent-harness/core/bindings/bedrock/Binding";

// Live (docs/specs/reports/LIVE_BEDROCK_CHECK.md, defect 11): after about 60 embed calls Node warned `11 timeout listeners added to [ClientHttp2Session]`.
// A local HTTP/2 server stands in for Bedrock; the real SDK client and its handler make 200 calls.
const sessions: http2.ClientHttp2Session[] = [];
const connect = http2.connect;
const warnings: string[] = [];
const onWarning = (warning: Error): void => {
  warnings.push(warning.message);
};
let server: http2.Http2Server;
let port = 0;

beforeAll(async () => {
  server = http2.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  port = (server.address() as { port: number }).port;
  (http2 as { connect: unknown }).connect = (...args: Parameters<typeof http2.connect>): http2.ClientHttp2Session => {
    const session = connect(...args);
    sessions.push(session);
    return session;
  };
  process.on("warning", onWarning);
});

afterAll(() => {
  (http2 as { connect: unknown }).connect = connect;
  process.off("warning", onWarning);
  server.close();
});

test("200 embed-like calls leave the listener count flat on every session and raise no warning", async () => {
  const client = bedrockRuntimeClient("eu-west-1", {
    endpoint: `http://localhost:${port}`,
    credentials: { accessKeyId: "a", secretAccessKey: "b" },
  });
  for (let call = 0; call < 200; call += 1) {
    await client.send(
      new InvokeModelCommand({ modelId: "m", body: "{}", contentType: "application/json", accept: "application/json" }),
    );
  }
  expect(sessions.length).toBeGreaterThan(0);
  expect(Math.max(...sessions.map((session) => session.listenerCount("timeout")))).toBeLessThanOrEqual(3);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(warnings.filter((message) => message.includes("MaxListeners"))).toEqual([]);
});
