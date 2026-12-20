import { describe, expect, test } from "bun:test";

import { AiMessageSchema, AiRole } from "@agent-harness/core";
import type { AiMessage } from "@agent-harness/core";
import { toChatMessages } from "@agent-harness/core/converters/Chat";
import { isAiCallError } from "@agent-harness/core/generation/index";
import { aiAgentContextEstimatedTokens, aiAgentContextToContext } from "@agent-harness/agent/records/Context";
import { CommandExpansionKind, expandCommandMessage, expandSkillMessage } from "@agent-harness/sessions/Commands";
import type { ICommandGate } from "@agent-harness/sessions/Commands";
import type { Session } from "@agent-harness/sessions/records/Session";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import { contextOf } from "./support";


const TEMPLATES: Readonly<Record<string, string>> = { review: "Review the changes. ", summarize: "Summarize the file." };
const gate: ICommandGate = {
  expand: async ({ text }) => {
    const [, name = "", rest = ""] = /^\/(\S+)\s*(.*)$/s.exec(text) ?? [];
    const template = TEMPLATES[name];
    return template === undefined ? { kind: CommandExpansionKind.NotACommand } : { kind: CommandExpansionKind.Expanded, text: `${template}${rest}`.trimEnd(), name, source: "commands", argumentKeys: [] };
  },
  skillBody: (name) => (name === "alpha" ? "Do alpha first." : null),
};
const env = { commands: gate } as unknown as SessionEnv;
const session = {} as Session;
const caller = { id: "ann" } as never;

const note = { kind: "text", text: '<note name="env">linux</note>' };
const file = { kind: "file", mediaType: "text/plain", name: "notes", source: { kind: "uri", uri: "file:///a.txt" } };
const block = "\n\n[Skill: alpha]\nDo alpha first.\n[/Skill]";
const skillPart = { kind: "text", text: block, source: { kind: "skill", name: "alpha" } };

const userMessage = (content: object[]): AiMessage => AiMessageSchema.parse({ id: "u1", role: AiRole.USER, content, caller: null });

async function stored(content: object[]): Promise<AiMessage> {
  const message = userMessage(content);
  const expanded = await expandCommandMessage(env, session, message, caller);
  const typedText = (message.content.find((part) => part.kind === "text") as { text: string }).text;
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

describe("the model reads the same after a prompt command is stored as two parts", () => {
  test.each<[name: string, typed: object[], old: object[], kinds: (string | undefined)[], notes: boolean]>([
    ["a command with arguments", [{ kind: "text", text: "/review src/a.ts" }], [{ kind: "text", text: "Review the changes. src/a.ts" }], ["command_line", "command"], false],
    ["a command with no arguments", [{ kind: "text", text: "/summarize" }], [{ kind: "text", text: "Summarize the file." }], ["command_line", "command"], false],
    ["a $skill mention in the typed line", [{ kind: "text", text: "/review use $alpha" }], [{ kind: "text", text: "Review the changes. use $alpha" }, skillPart], ["command_line", "command", "skill"], false],
    ["an attachment", [{ kind: "text", text: "/review src/a.ts" }, file], [{ kind: "text", text: "Review the changes. src/a.ts" }, file], ["command_line", "command", undefined], false],
    ["notes first, then the command, then the skill block", [{ kind: "text", text: "/review $alpha" }], [{ kind: "text", text: "Review the changes. $alpha" }, skillPart], ["command_line", "command", "skill"], true],
    ["an unknown /name that is not expanded: the message is unchanged", [{ kind: "text", text: "/nothing here" }], [{ kind: "text", text: "/nothing here" }], [undefined], false],
  ])("%s", async (_name, typed, old, kinds, notes) => {
    const now = await stored(typed);
    expect(now.content.map((part) => (part.kind === "text" ? (part.source?.kind as string | undefined) : undefined))).toEqual(kinds);
    const before = sent(notes ? withNote(userMessage(old)) : userMessage(old));
    const after = sent(notes ? withNote(now) : now);
    expect(after.chat).toEqual(before.chat);
    expect(after.tokens).toBe(before.tokens);
  });

  test("the typed line is stored, and is not in what the model is sent", async () => {
    const now = await stored([{ kind: "text", text: "/review src/a.ts" }]);
    expect(JSON.stringify(now.content)).toContain("/review src/a.ts");
    expect(JSON.stringify(sent(now).chat)).not.toContain("/review");
  });
});
