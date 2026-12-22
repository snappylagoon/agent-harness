import { describe, expect, test } from "bun:test";

import { AiMessageSchema, AiRole } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core";
import { toChatMessages } from "@agent-harness/core/converters/Chat";
import { isAiCallError } from "@agent-harness/core/generation/index";
import { aiAgentContextEstimatedTokens, aiAgentContextToContext } from "@agent-harness/agent/records/Context";
import { expandPromptMessage, expandSkillMessage } from "@agent-harness/sessions/Commands";
import type { ICommandGate } from "@agent-harness/sessions/Commands";
import type { Session } from "@agent-harness/sessions/records/Session";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import { contextOf } from "./support";


const TEMPLATES: Readonly<Record<string, string>> = { review: "Review the changes. ", summarize: "Summarize the file." };
const gate: ICommandGate = {
  promptBody: ({ name, arguments: rest }) => {
    const template = TEMPLATES[name];
    return template === undefined ? null : { body: `${template}${rest}`.trimEnd(), argumentKeys: [] };
  },
  skillBody: (name) => (name === "alpha" ? "Do alpha first." : null),
};
const env = { commands: gate } as unknown as SessionEnv;
const session = {} as Session;

const note = { kind: "text", text: '<note name="env">linux</note>' };
const file = { kind: "file", mediaType: "text/plain", name: "notes", source: { kind: "uri", uri: "file:///a.txt" } };
const promptPart = (name: string, body: string) => ({ kind: "text", text: `\n\n[Prompt: ${name}]\n${body}\n[/Prompt]`, source: { kind: "prompt", name } });
const skillPart = { kind: "text", text: "\n\n[Skill: alpha]\nDo alpha first.\n[/Skill]", source: { kind: "skill", name: "alpha" } };

const userMessage = (content: object[]): AiMessage => AiMessageSchema.parse({ id: "u1", role: AiRole.USER, content, caller: null });

async function stored(content: object[]): Promise<AiMessage> {
  const message = userMessage(content);
  const typedText = (message.content.find((part) => part.kind === "text") as { text: string }).text;
  const expanded = await expandPromptMessage(env, session, message, typedText);
  return expandSkillMessage(env, expanded.message, typedText, "s1").message;
}

function sent(message: AiMessage): { readonly chat: unknown; readonly tokens: number } {
  const context = contextOf([message], 1);
  const built = aiAgentContextToContext(context);
  if (isAiCallError(built)) {
    throw new Error("the context was refused");
  }
  const chat = toChatMessages(built.messages);
  if (!chat.ok) {
    throw new Error("the conversion was refused");
  }
  return { chat: chat.value, tokens: aiAgentContextEstimatedTokens(context) };
}

const withNote = (message: AiMessage): AiMessage => AiMessageSchema.parse({ ...message, content: [note, ...message.content] });

describe("a prompt pill expands into its own sourced part alongside skills and files", () => {
  test.each<[name: string, typed: object[], expectedParts: object[], kinds: (string | undefined)[], notes: boolean]>([
    ["a prompt with arguments", [{ kind: "text", text: "!review src/a.ts" }], [{ kind: "text", text: "!review src/a.ts" }, promptPart("review", "Review the changes. src/a.ts")], [undefined, "prompt"], false],
    ["a prompt with no arguments", [{ kind: "text", text: "!summarize" }], [{ kind: "text", text: "!summarize" }, promptPart("summarize", "Summarize the file.")], [undefined, "prompt"], false],
    ["a prompt and a $skill mention", [{ kind: "text", text: "!review use $alpha" }], [{ kind: "text", text: "!review use $alpha" }, promptPart("review", "Review the changes. use $alpha"), skillPart], [undefined, "prompt", "skill"], false],
    ["a prompt with an attachment", [{ kind: "text", text: "!review src/a.ts" }, file], [{ kind: "text", text: "!review src/a.ts" }, promptPart("review", "Review the changes. src/a.ts"), file], [undefined, "prompt", undefined], false],
    ["notes first, then user text, then prompt, then skill", [{ kind: "text", text: "!review $alpha" }], [{ kind: "text", text: "!review $alpha" }, promptPart("review", "Review the changes. $alpha"), skillPart], [undefined, "prompt", "skill"], true],
    ["an unknown !name stays plain text", [{ kind: "text", text: "!nothing here" }], [{ kind: "text", text: "!nothing here" }], [undefined], false],
    ["a /slash line is never expanded as a prompt", [{ kind: "text", text: "/review src/a.ts" }], [{ kind: "text", text: "/review src/a.ts" }], [undefined], false],
  ])("%s", async (_name, typed, expectedParts, kinds, notes) => {
    const now = await stored(typed);
    expect(now.content.map((part) => (part.kind === "text" ? (part.source?.kind as string | undefined) : undefined))).toEqual(kinds);
    const expected = sent(notes ? withNote(userMessage(expectedParts)) : userMessage(expectedParts));
    const after = sent(notes ? withNote(now) : now);
    expect(after.chat).toEqual(expected.chat);
    expect(after.tokens).toBe(expected.tokens);
  });
});
