import { describe, expect, test } from "bun:test";

import { AiAnswerInvalid, AiAnswerSchema, checkAnswer } from "@agent-harness/core/ask/Answers";
import { AiPathKind, AiQuestionAskSchema, AiQuestionKind } from "@agent-harness/core/ask/index";
import { AiAskInputInvalid, askUserQuestion, answerResult, askUserQuestionSpec } from "@agent-harness/agent/tools/Ask";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import type { AiToolCall } from "@agent-harness/agent/tools/Call";

// The `path` question kind of `ask_user_question`: a folder or a file the person picks, answered as the reply's own text.

const AT = new Date("2026-12-14T00:00:00Z");
const call = (questions: unknown[]): AiToolCall => ({ toolUseId: "u1", callId: "c1", name: "ask_user_question", input: { title: "Where?", questions }, state: AiToolCallState.Pending }) as unknown as AiToolCall;
const folder = { id: "images", title: "Which is the images folder?", kind: AiQuestionKind.Path, params: { kind: AiPathKind.Folder, title: "Choose the images folder", default_path: "C:\\Users\\me" } };

describe("the schema of a path question", () => {
  test.each<[string, Record<string, unknown>, string | null]>([
    ["a folder with a title and a default path", folder, null],
    ["a file with no title", { id: "f", title: "Which file?", kind: "path", params: { kind: "file" } }, null],
    ["a path question with no params", { id: "f", title: "Which?", kind: "path" }, "give params.kind"],
    ["a path question with options", { ...folder, options: [{ id: "a", title: "A" }] }, "no options"],
    ["params on a choice question", { id: "c", title: "Which?", params: { kind: "folder" } }, "params belong to a path question"],
    ["a path kind that is neither folder nor file", { ...folder, params: { kind: "drive" } }, "invalid"],
    ["an unknown param", { ...folder, params: { kind: "folder", start: "C:" } }, "invalid"],
  ])("%s", (_name, question, problem) => {
    if (problem === null) {
      expect(askUserQuestion(call([question])).questions[0]!.kind as string).toBe((question["kind"] as string | undefined) ?? AiQuestionKind.Choice);
    } else {
      expect(() => askUserQuestion(call([question]))).toThrow(AiAskInputInvalid);
    }
  });

  test("the model is shown snake_case params and the kinds", () => {
    const text = JSON.stringify(askUserQuestionSpec().tool.inputSchema);
    expect(text).toContain("default_path");
    expect(text).toContain(`"${AiQuestionKind.Path}"`);
  });
});

describe("answering a path question", () => {
  const ask = AiQuestionAskSchema.parse({ id: "ask:u1", title: "Where?", subject: { kind: "tool_call", id: "u1" }, questions: [folder] });
  const answered = (replies: { questionId: string; chosen: string[]; custom: string | null }[]) => AiAnswerSchema.parse({ askId: ask.id, by: "ana", at: AT, replies });

  test("the path is the person's own text and reaches the model as `path`", () => {
    const answer = checkAnswer(ask, answered([{ questionId: "images", chosen: [], custom: "C:\\Users\\me\\Pictures" }]));
    expect(JSON.parse(answerResult(ask, answer)).answers).toEqual([{ question_id: "images", question: folder.title, kind: "path", path: "C:\\Users\\me\\Pictures" }]);
  });

  test("a decline is allowed even for a required question, and the model reads `declined`", () => {
    const answer = checkAnswer(ask, answered([]));
    const [entry] = JSON.parse(answerResult(ask, answer)).answers;
    expect(entry).toMatchObject({ question_id: "images", kind: "path", declined: true });
    expect(entry.path).toBeUndefined();
  });

  test("a reply that chooses an option is refused: a path question has none", () => {
    expect(() => checkAnswer(ask, answered([{ questionId: "images", chosen: ["x"], custom: null }]))).toThrow(AiAnswerInvalid);
  });
});
