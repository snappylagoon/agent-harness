import { defaultClient, isAiCallError, aiMessageText } from "@agent-harness/core";

const model = process.argv[2] ?? "ollama:qwen3.5:9b";
const client = defaultClient();

console.log(`-- resolve ${model}`);
const resolved = await client.resolve(model);
console.log(isAiCallError(resolved) ? resolved : { output: resolved.capabilities.output, defaults: resolved.defaults });

console.log("-- text");
const result = await client.text(model, "Reply with exactly the word: pong", { maxOutputTokens: 200 });
console.log(isAiCallError(result) ? result : { stop: result.stopReason, text: aiMessageText(result.message), usage: result.usage });

console.log("-- stream");
const call = client.text(model, "Count from 1 to 5, comma separated.", { stream: true, maxOutputTokens: 200 });
let events = 0;
for await (const event of call) {
  events += 1;
  if (events <= 3) console.log(JSON.stringify(event).slice(0, 160));
}
const final = await call;
console.log({ events, final: isAiCallError(final) ? final : aiMessageText(final.message) });
