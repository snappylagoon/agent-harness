const argv = process.argv.slice(2);

if (argv.includes("--version")) {
  console.log("codex-cli 0.178.0");
  process.exit(0);
}

const text = argv[0] ?? "stub";
const delay = Number(argv[1] ?? 0);
const mode = argv[2] ?? "";

type Row = Record<string, unknown>;
const send = (message: Row): void => void process.stdout.write(`${JSON.stringify(message)}\n`);
const notify = (method: string, params: Row): void => send({ method, params });
const turn = (status: string, error?: Row): Row => ({ id: "turn_1", status, ...(error ? { error } : {}) });
const at = (extra: Row): Row => ({ threadId: thread, turnId: "turn_1", ...extra });

let thread = "stub-codex-thread";
let resumed = false;
let buffer = "";
let askedBack: ((reply: Row) => void) | null = null;

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  for (let nl = buffer.indexOf("\n"); nl !== -1; nl = buffer.indexOf("\n")) {
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    if (line.trim() !== "") void handle(JSON.parse(line) as Row);
  }
});

async function handle(message: Row): Promise<void> {
  const id = message.id;
  if (typeof message.method !== "string") {
    askedBack?.(message);
    return;
  }
  switch (message.method) {
    case "initialize":
      return send({ id, result: { userAgent: "stub" } });
    case "thread/start":
      return send({ id, result: { thread: { id: thread } } });
    case "thread/resume":
      thread = String((message.params as Row).threadId);
      resumed = true;
      return send({ id, result: { thread: { id: thread } } });
    case "turn/start":
      send({ id, result: { turn: turn("inProgress") } });
      return await runTurn();
    case "turn/interrupt":
      send({ id, result: {} });
      return notify("turn/completed", { threadId: thread, turn: turn("interrupted") });
    default:
      return;
  }
}

async function runTurn(): Promise<void> {
  notify("turn/started", { threadId: thread, turn: turn("inProgress") });
  if (delay > 0) await new Promise((done) => setTimeout(done, delay));
  if (mode === "crash") {
    process.stderr.write("stub codex: fatal: out of cheese\n");
    process.exit(3);
  }
  if (mode === "fail") {
    notify("error", { error: { message: "the model is gone" }, willRetry: false, threadId: thread, turnId: "turn_1" });
    return notify("turn/completed", { threadId: thread, turn: turn("failed", { message: "the model is gone" }) });
  }
  if (mode === "patch" || mode === "patch-fail") {
    const change = { path: "notes.txt", kind: { type: "update" }, diff: "--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n-old\n+new" };
    const patch = { id: "patch_1", type: "fileChange", status: "inProgress", changes: [change] };
    notify("item/started", at({ item: patch }));
    if (mode === "patch-fail") {
      notify("item/completed", at({ item: { ...patch, status: "failed", error: { message: "Failed to find expected lines in notes.txt" } } }));
    } else {
      notify("item/fileChange/outputDelta", at({ itemId: "patch_1", delta: "applied notes.txt" }));
      notify("item/completed", at({ item: { ...patch, status: "completed" } }));
    }
  }
  let said = text;
  if (mode === "tools" || mode === "approve") {
    notify("item/reasoning/summaryTextDelta", at({ itemId: "rs_1", delta: "I will read the notes", summaryIndex: 0 }));
    notify("item/completed", at({ item: { id: "rs_1", type: "reasoning", summary: ["I will read the notes"], content: [] } }));
    const command = { id: "cmd_1", type: "commandExecution", command: "cat notes.txt", cwd: ".", status: "inProgress" };
    notify("item/started", at({ item: command }));
    let status = "completed";
    if (mode === "approve") {
      const reply = new Promise<Row>((resolve) => (askedBack = resolve));
      send({ id: 100, method: "item/commandExecution/requestApproval", params: at({ itemId: "cmd_1", command: command.command, cwd: "." }) });
      const decision = String(((await reply).result as Row | undefined)?.decision ?? "none");
      said = `${text} decision=${decision}`;
      status = decision === "accept" ? "completed" : "declined";
    }
    const done = status === "completed";
    notify("item/completed", at({ item: { ...command, status, aggregatedOutput: done ? "file says hi" : "", exitCode: done ? 0 : null } }));
  }
  if (resumed) said = `${said} on ${thread}`;
  const middle = Math.ceil(said.length / 2);
  notify("item/agentMessage/delta", at({ itemId: "msg_1", delta: said.slice(0, middle) }));
  notify("item/agentMessage/delta", at({ itemId: "msg_1", delta: said.slice(middle) }));
  notify("item/completed", at({ item: { id: "msg_1", type: "agentMessage", text: said } }));
  // Three requests of one turn: each reports its own 80k prompt as `last`, while `total` grows to 240k.
  for (let request = 1; request <= 3; request += 1) {
    const prompt = request * 80_000;
    const response = request * 1_000;
    const last = { totalTokens: 81_000, inputTokens: 80_000, cachedInputTokens: 20_000, cacheWriteInputTokens: 0, outputTokens: 1_000, reasoningOutputTokens: 0 };
    const total = { totalTokens: prompt + response, inputTokens: prompt, cachedInputTokens: request * 20_000, cacheWriteInputTokens: 0, outputTokens: response, reasoningOutputTokens: 0 };
    notify("thread/tokenUsage/updated", at({ tokenUsage: { last, total, modelContextWindow: 200_000 } }));
  }
  notify("turn/completed", { threadId: thread, turn: turn("completed") });
}
