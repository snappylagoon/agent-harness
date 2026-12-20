import type { ReactNode } from "react";

import type { ToolView } from "../../feed/Reducer";
import { asArray, asDict, asString } from "../../lib/Json";
import { QUESTION_TOOL } from "./ComposerContextMenuAsk";


const NOTE = "text-xs text-muted-foreground";

export function TurnPartToolApproval({ tool }: { readonly tool: ToolView }): ReactNode {
  if (tool.status === "awaiting_approval") {
    return <p className={NOTE} data-ask-summary="approval">Waiting for your approval in the composer.</p>;
  }
  if (tool.status === "denied") {
    return <p className={NOTE} data-ask-summary="approval">{tool.reason === null ? "Denied." : `Denied: ${tool.reason}`}</p>;
  }
  return tool.decidedBy === null ? null : <p className={NOTE} data-ask-summary="approval">{`Approved by ${tool.decidedBy}.`}</p>;
}

type Answered = { readonly question: string; readonly line: string };

export function answersOf(output: string | null): readonly Answered[] | null {
  if (output === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return null;
  }
  const result = asDict(parsed);
  if (asString(result["outcome"]) === "declined") {
    return [{ question: "Declined", line: asString(result["reason"], "the person chose not to answer") }];
  }
  return asArray(result["answers"]).map((raw) => {
    const answer = asDict(raw);
    const chosen = asArray(answer["chosen"]).map((one) => asString(asDict(one)["title"], asString(asDict(one)["id"])));
    const custom = asString(answer["custom"]);
    const parts = [...chosen, ...(custom === "" ? [] : [custom])];
    return { question: asString(answer["question"]), line: answer["skipped"] === true || parts.length === 0 ? "skipped" : parts.join(", ") };
  });
}

export function TurnPartToolQuestion({ tool }: { readonly tool: ToolView }): ReactNode {
  if (tool.name !== QUESTION_TOOL) {
    return null;
  }
  if (tool.status === "awaiting_approval") {
    return <p className={NOTE} data-ask-summary="question">Waiting for your answer in the composer.</p>;
  }
  const answers = answersOf(tool.output);
  if (answers === null) {
    return tool.output === null ? null : <p className={NOTE} data-ask-summary="question">{tool.output}</p>;
  }
  return (
    <dl className="flex flex-col gap-1 text-sm" data-ask-summary="question">
      {answers.map((answer, index) => (
        <div key={`${index}/${answer.question}`} className="flex flex-col">
          <dt className={NOTE}>{answer.question}</dt>
          <dd>{answer.line}</dd>
        </div>
      ))}
    </dl>
  );
}
