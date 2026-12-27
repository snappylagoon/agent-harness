import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import { aiMessageSentText, type AiMessage } from "./Messages";
import { MESSAGE_OVERHEAD, partTokens } from "./Tokens";

// Count literal special-token spellings as ordinary user data. The local encoding
// is a proxy for providers that don't publish their own tokenizer.
const options = { disallowedSpecial: new Set<string>() };
export function promptTokens(text: string): number {
  return countTokens(text, options);
}

export function messageInputTokens(message: AiMessage): number {
  let tokens = MESSAGE_OVERHEAD + promptTokens(aiMessageSentText(message));
  for (const part of message.content) {
    if (part.kind === "file") tokens += partTokens(part);
  }
  return tokens;
}
