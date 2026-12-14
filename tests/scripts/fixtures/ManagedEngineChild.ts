/** Trusted-runtime native-control fixture, intentionally unpacked; it is not packaged-artifact acceptance. */
import { Database } from "bun:sqlite";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
const root = process.argv[2]!;
if (!isAbsolute(root) || resolve(process.cwd()) !== resolve(root)) throw new Error("fixture_cwd_refused");
if (process.argv.includes("--grandchild")) { writeFileSync(join(root, "grandchild.ready"), "ready"); setInterval(() => undefined, 1000); }
else {
  if (!existsSync(join(root, "born.json")) && !readdirSync(root).some((file) => file.startsWith("engine-") && file.endsWith(".birth"))) throw new Error("birth_not_durable_before_execution");
  const db = new Database(join(root, "managed.sqlite")); db.exec("CREATE TABLE IF NOT EXISTS fixture_ack(value TEXT); INSERT INTO fixture_ack VALUES('acknowledged')");
  const token = process.env["AGENT_HARNESS_LAUNCH_TOKEN"];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => {
    if (request.headers.get("authorization") !== `Bearer ${token}`) return Response.json({ refused: true }, { status: 401 });
    return Response.json({ databaseReady: db.query("SELECT value FROM fixture_ack").get() !== null, cwdValid: resolve(process.cwd()) === resolve(root), inheritedCanaryAbsent: process.env["SELF_EDIT_UNRELATED_CANARY"] === undefined, dotenvCanaryAbsent: process.env["SELF_EDIT_DOTENV_CANARY"] === undefined });
  } });
  console.log(JSON.stringify({ event: "listening", port: server.port }));
  let pending = "";
  process.stdin.on("data", (bytes: Buffer) => {
    pending += bytes.toString("utf8");
    while (pending.includes("\n")) {
      const end = pending.indexOf("\n"); const line = pending.slice(0, end); pending = pending.slice(end + 1);
      const request = JSON.parse(line) as { request_id: string; kind: string };
      if (request.kind === "spawn_descendant") {
        const child = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, root, "--grandchild"], { cwd: root, env: {}, stdin: "ignore", stdout: "ignore", stderr: "ignore" }); child.unref();
      }
      console.log(JSON.stringify({ event: "deployment_control", request_id: request.request_id, ok: true, kind: request.kind }));
    }
  });
  let closing: Promise<void> | null = null;
  const stop = () => closing ??= (async () => { await server.stop(true); db.close(); writeFileSync(join(root, "clean-stop.json"), "{}"); process.exit(0); })();
  process.stdin.on("end", () => void stop()); process.stdin.on("close", () => void stop()); process.stdin.resume();
}
