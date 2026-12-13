import type { Row } from "./Row";
import { session } from "./Row";

// `run --detach` starts the turn and prints its id without following it, so these rows need no feed. The streamed flow, the approval
// policy, the timeout and the chat loop are in tests/cli/Run.test.ts.
const started = { request: {}, turn: { id: "trn_1", state: "pending" }, queued: false, waitingOn: null, created: true };
const BASE = { session_id: "ses_1", message: "x", expand_commands: true };

export const ROWS: readonly Row[] = [
  {
    name: "run --detach",
    argv: ["run", "x", "--session", "ses_1", "--detach"],
    script: { "turns.start": started },
    method: "turns.start",
    params: BASE,
    human: ["trn_1"],
    json: { turn: { id: "trn_1" }, queued: false },
  },
  {
    name: "run with every per-turn flag",
    argv: [
      "run",
      "x",
      "--session",
      "ses_1",
      "--detach",
      "--timeline",
      "tl_2",
      "--model",
      "anthropic:claude-sonnet",
      "--reasoning",
      "high",
      "--set",
      "generation.text.temperature=0.2",
      "--set",
      "approvals.autoApprove=true",
      "--set",
      "label=plain",
      "--instructions",
      "be brief",
      "--idempotency-key",
      "k1",
      "--metadata",
      "ticket=42",
      "--metadata",
      "source=ci",
    ],
    script: { "turns.start": started },
    method: "turns.start",
    params: {
      ...BASE,
      timeline_id: "tl_2",
      settings: { generation: { text: { temperature: 0.2, model: "anthropic:claude-sonnet", reasoning: "high" } }, approvals: { autoApprove: true }, label: "plain" },
      instructions: "be brief",
      metadata: { ticket: "42", source: "ci" },
      idempotency_key: "k1",
    },
    human: ["trn_1"],
    json: { turn: { id: "trn_1" } },
  },
  {
    name: "run --continue",
    argv: ["run", "x", "--continue", "--detach"],
    script: { "sessions.list": { items: [session], nextCursor: null }, "turns.start": started },
    method: "sessions.list",
    params: { state: "active", limit: 1 },
    human: ["trn_1"],
    json: { turn: { id: "trn_1" } },
  },
];
