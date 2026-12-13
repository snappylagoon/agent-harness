import { defaultClient, isAiCallError, aiMessageText } from "@agent-harness/core";

// Credentials come from the ambient AWS chain: AWS_PROFILE=apex-dev (after `aws sso login --profile apex-dev`).
const model = process.argv[2] ?? "bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0";
const client = defaultClient();

const resolved = await client.resolve(model);
console.log("-- resolve", isAiCallError(resolved) ? resolved : resolved.capabilities.output);

const result = await client.text(model, "Reply with exactly the word: pong", { maxOutputTokens: 50 });
console.log("-- text", isAiCallError(result) ? result : { stop: result.stopReason, text: aiMessageText(result.message), usage: result.usage });

const call = client.text(model, "Count 1 to 5, comma separated.", { stream: true, maxOutputTokens: 100 });
let events = 0;
for await (const _event of call) events += 1;
const final = await call;
console.log("-- stream", { events, final: isAiCallError(final) ? final : aiMessageText(final.message) });
