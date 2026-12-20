import type { AiClient, ChatRequest } from "@agent-harness/core";
import { aiMessageText, isAiCallError } from "@agent-harness/core";
import { z } from "zod";
import { GateRule, confirm, type GateInput } from "./Gate";


export const DeciderRisk = { Low: "low", Medium: "medium", High: "high" } as const;
export type DeciderRisk = (typeof DeciderRisk)[keyof typeof DeciderRisk];

export const DeciderAnswerSchema = z.strictObject({
  risk: z.enum([DeciderRisk.Low, DeciderRisk.Medium, DeciderRisk.High]),
  step_done: z.boolean(),
});
export type DeciderAnswer = z.infer<typeof DeciderAnswerSchema>;

export type DeciderVerdict = { readonly verdict: "allow" } | { readonly verdict: "ask"; readonly rule: typeof GateRule.ConfirmDecider; readonly text: string };

export interface ComputerDeciderConfig {
  readonly model?: string;
  readonly timeoutMs?: number;
}

export const DECIDER_DEFAULT_TIMEOUT_MS = 2000;
export const DECIDER_MAX_TIMEOUT_MS = 5000;

export const DECIDER_PROMPT =
  "You judge one action of a desktop automation agent before it runs. You get the action kind, the window title, and the role and name of the target element. " +
  "Answer with one JSON object and nothing else: {\"risk\":\"low\"|\"medium\"|\"high\",\"step_done\":true|false}. " +
  "risk is low only when the action is clearly reversible and harmless. step_done is true only when the action is a plain step of the task and does not send, buy, delete or submit anything. When in doubt, answer medium.";

export interface DeciderDeps {
  readonly client?: Pick<AiClient, "generate">;
  readonly config?: ComputerDeciderConfig;
}

export const deciderAsk = (what: string): DeciderVerdict => {
  const gate = confirm(GateRule.ConfirmDecider, `this action (${what})`);
  return { verdict: "ask", rule: GateRule.ConfirmDecider, text: gate.verdict === "allow" ? "" : gate.text };
};

export function deciderMessage(input: GateInput): string {
  const lines = [`action: ${input.kind}`];
  if (input.window?.title !== undefined) lines.push(`window title: ${input.window.title}`);
  if (input.element?.role !== undefined) lines.push(`element role: ${input.element.role}`);
  if (input.element?.name !== undefined) lines.push(`element name: ${input.element.name}`);
  if (input.text !== undefined) lines.push(`typed text: ${input.text.length} characters, line break: ${/[\r\n]/.test(input.text) ? "yes" : "no"}`);
  if (input.key !== undefined) lines.push(`key: ${input.key}`);
  return lines.join("\n");
}

function parseAnswer(text: string): unknown {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(text.trim());
  return JSON.parse(fenced === null ? text.trim() : fenced[1]!);
}

export async function decideAction(input: GateInput, deps: DeciderDeps, signal?: AbortSignal): Promise<DeciderVerdict> {
  const model = deps.config?.model;
  if (deps.client === undefined || model === undefined || model.length === 0) return deciderAsk("no decider model is configured");
  const timeoutMs = Math.min(Math.max(deps.config?.timeoutMs ?? DECIDER_DEFAULT_TIMEOUT_MS, 1), DECIDER_MAX_TIMEOUT_MS);
  const timeout = AbortSignal.timeout(timeoutMs);
  const stop = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  try {
    const request = { model, temperature: 0, max_completion_tokens: 40, messages: [{ role: "system", content: DECIDER_PROMPT }, { role: "user", content: deciderMessage(input) }] } as unknown as ChatRequest;
    const call = deps.client.generate(request);
    let onStop = () => {};
    const stopped = new Promise<"stopped">(resolve => { onStop = () => resolve("stopped"); if (stop.aborted) onStop(); else stop.addEventListener("abort", onStop, { once: true }); });
    const result = await Promise.race([Promise.resolve(call).then(value => value as unknown, () => "failed" as const), stopped]);
    stop.removeEventListener("abort", onStop);
    if (result === "stopped") { try { call.cancel("decider timeout"); } catch {  } return deciderAsk("the decider did not answer in time"); }
    if (result === "failed" || isAiCallError(result)) return deciderAsk("the decider call failed");
    const text = aiMessageText((result as { message: Parameters<typeof aiMessageText>[0] }).message).trim();
    if (text.length === 0) return deciderAsk("the decider gave no answer");
    const answer = DeciderAnswerSchema.safeParse(parseAnswer(text));
    if (!answer.success) return deciderAsk("the decider answer was not valid");
    return answer.data.risk === DeciderRisk.Low && answer.data.step_done ? { verdict: "allow" } : deciderAsk("the decider did not judge it low risk and done");
  } catch {
    return deciderAsk("the decider failed");
  }
}

