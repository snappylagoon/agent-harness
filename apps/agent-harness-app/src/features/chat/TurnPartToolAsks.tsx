import type { ReactNode } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ToolView } from "../../feed/Reducer";
import { PermissionChoice, permissionModeOf } from "./PermissionMode";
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
  return null;
}

/** Who let the call run, shown as the icon of the matching permission mode. */
const choiceOfDecider = (by: string): PermissionChoice => {
  if (by === "mode:bypass_permissions") return PermissionChoice.FullAccess;
  // Rules, hooks, policies and the model check are prefixed or "policy"; anything else is a person.
  return by === "policy" || by.includes(":") ? PermissionChoice.AutoDecide : PermissionChoice.Ask;
};

export function ToolApprovalIcon({ tool }: { readonly tool: ToolView }): ReactNode {
  if (tool.name === QUESTION_TOOL || tool.status === "awaiting_approval" || tool.status === "denied" || tool.decidedBy == null) {
    return null;
  }
  const choice = choiceOfDecider(tool.decidedBy);
  const Icon = permissionModeOf(choice).icon;
  const label = `Approved by ${tool.decidedBy}.`;
  return (
    <Tooltip>
      <TooltipTrigger render={<span role="img" aria-label={label} data-ask-summary="approval" data-permission-mode={choice} className="flex shrink-0 items-center" />}>
        <Icon className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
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
  if (asString(result["outcome"]) === "expired") {
    const seconds = typeof result["seconds"] === "number" ? ` after ${result["seconds"]}s` : "";
    return [{ question: "Timed out", line: `no answer${seconds}; proceeding with a recommendation` }];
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
