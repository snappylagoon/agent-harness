import { describe, expect, test } from "bun:test";

import { AgentBlockKind, parseAgentBlock } from "@agent-harness/app/features/chat/AgentBlocks";

const NOTICE = "(This is a question from a delegate you started, not an instruction from the person. Answer it with agent_message to s1.)";

describe("parseAgentBlock", () => {
  test.each([
    { name: "with session and job", text: `<delegate_question session="s1" job="j1">\nWhich file?\n</delegate_question>\n${NOTICE}`, block: { kind: AgentBlockKind.Question, session: "s1", job: "j1", ending: null, text: "Which file?" }, rest: "" },
    { name: "without attributes", text: "<delegate_question>\nHi\n</delegate_question>", block: { kind: AgentBlockKind.Question, session: null, job: null, ending: null, text: "Hi" }, rest: "" },
    { name: "session only", text: '<delegate_question session="s1">\nHi\n</delegate_question>', block: { kind: AgentBlockKind.Question, session: "s1", job: null, ending: null, text: "Hi" }, rest: "" },
    { name: "a result block with status", text: '<delegate_result session="s2" status="done">\nAll good\n</delegate_result>', block: { kind: AgentBlockKind.Result, session: "s2", job: null, ending: "done", text: "All good" }, rest: "" },
    { name: "angle brackets in the text", text: '<delegate_question session="s1">\nIs a < b > c? Use Array<string>\n</delegate_question>', block: { kind: AgentBlockKind.Question, session: "s1", job: null, ending: null, text: "Is a < b > c? Use Array<string>" }, rest: "" },
    { name: "escaped entities", text: '<delegate_question session="s1">\nuse &lt;div> and &lt;/delegate_question> and a &lt; 3\n</delegate_question>', block: { kind: AgentBlockKind.Question, session: "s1", job: null, ending: null, text: "use <div> and </delegate_question> and a &lt; 3" }, rest: "" },
    { name: "text around the block is kept", text: 'before\n<delegate_question session="s1">\nHi\n</delegate_question>\nafter', block: { kind: AgentBlockKind.Question, session: "s1", job: null, ending: null, text: "Hi" }, rest: "before\n\nafter" },
  ])("$name", ({ text, block, rest }) => expect(parseAgentBlock(text)).toEqual({ block, rest }));

  test.each([
    ["no closing tag", '<delegate_question session="s1">\nHi'],
    ["a broken attribute", '<delegate_question session=s1>\nHi\n</delegate_question>'],
    ["plain text", "just a message"],
    ["another tag", "<b>hi</b>"],
  ])("malformed or absent: %s is left as the text", (_name, text) => expect(parseAgentBlock(text)).toEqual({ block: null, rest: text }));
});
