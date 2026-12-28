/**
 * The offline model: it follows the instructions of the scenarios ("read records 1, 2", "access code for project X")
 * and writes summaries that keep every access code it was shown. So a lost fact is the pipeline's loss, not a guess.
 * It reports 1 token per 4 characters of the request.
 */
import type { IAiGenerator } from "@agent-harness/core/Execution";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { AiResolvedTextSettingsSchema } from "@agent-harness/core/generation/Settings";
import { AiStopReason, AiTurnSchema, AiUsageSchema } from "@agent-harness/core/generation/index";
import type { AiTurn } from "@agent-harness/core/generation/index";
import type { AiStreamEvent } from "@agent-harness/core/generation/Streaming";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";

import { Operation, operationOf } from "./Integration";
import { AGENT_MARKER, textOfContent } from "./Meter";

const FACT = /access code for project ([A-Z]+) is ([A-Z]{2}-\d{4})/g;

export class ScriptedCompactionModel implements IAiGenerator {
  private readonly read = new Map<string, number>();
  private ids = 0;

  async capabilities() {
    return textInTextOut({ contextTokens: 200_000, outputTokens: 8000, cachePoints: false });
  }

  async textSettings(address: string, values: Readonly<Record<string, unknown>> = {}) {
    return AiResolvedTextSettingsSchema.parse({ modelId: address, maxOutputTokens: 2000, ...values });
  }

  async resolve() {
    return { code: "unknown_model" } as never;
  }

  async generate(request: ChatRequest): Promise<AiTurn> {
    return this.turn(request);
  }

  async *stream(request: ChatRequest): AsyncGenerator<AiStreamEvent> {
    yield this.turn(request);
  }

  private turn(request: ChatRequest): AiTurn {
    const all = request.messages.map((message) => textOfContent(message.content)).join("\n");
    const system = request.messages.filter((message) => message.role === "system").map((message) => textOfContent(message.content)).join("\n");
    const facts = [...new Set([...all.matchAll(FACT)].map((match) => `The access code for project ${match[1]} is ${match[2]}.`))].join(" ");
    const usage = AiUsageSchema.parse({ inputTokens: Math.ceil(JSON.stringify([request.messages, request.tools ?? []]).length / 4), outputTokens: 20 });
    const reply = (content: object[], stopReason: string): AiTurn => AiTurnSchema.parse({ message: { id: null, role: "assistant", content }, stopReason, usage });
    const say = (text: string): AiTurn => reply([{ kind: "text", text }], AiStopReason.EndTurn);
    const call = (name: string, input: object): AiTurn => reply([{ kind: "tool_use", toolUseId: `tu-${++this.ids}`, name, input }], AiStopReason.ToolUse);

    const operation = operationOf(system, AGENT_MARKER);
    if (operation === Operation.Compaction) {
      return say(JSON.stringify({ summary: `## Facts\n${facts || "none"}`, left_out: "", keep_messages: [] }));
    }
    if (operation === Operation.TurnSummary) {
      return say(JSON.stringify({ summary: `The turn read records. ${facts}`, memories: [] }));
    }
    if (operation !== Operation.Generate) {
      return say(JSON.stringify({ facts: [], title: "Records" }));
    }

    const users = request.messages.filter((message) => message.role === "user").map((message) => textOfContent(message.content));
    const current = users.reverse().find((text) => /\[task:[\w-]+\]/.test(text)) ?? "";
    const task = /\[task:([\w-]+)\]/.exec(current)?.[1] ?? current.slice(-80);
    const asked = /access code for project ([A-Z]+)\?/.exec(current)?.[1];
    if (asked !== undefined) {
      return say(new RegExp(`access code for project ${asked} is ([A-Z]{2}-\\d{4})`).exec(all)?.[1] ?? "UNKNOWN");
    }
    const ids = (/records? ((?:\d+(?:, )?)+)/.exec(current)?.[1] ?? "").split(", ").filter(Boolean).map(Number);
    const offered = (request.tools ?? []).map((tool) => (tool as { function: { name: string } }).function.name);
    const done = this.read.get(task) ?? 0;
    if (current.includes("researcher") && offered.includes("researcher")) {
      if (done === 0) {
        this.read.set(task, 1);
        return call("researcher", { task: `Read records ${ids.join(", ")} one at a time, then report every access code. [task:child-${task}]` });
      }
      return say(`DONE. ${facts}`);
    }
    const next = ids[done];
    if (next !== undefined && offered.includes("read_record")) {
      this.read.set(task, done + 1);
      return call("read_record", { id: next });
    }
    return say(`DONE. ${facts}`);
  }
}
