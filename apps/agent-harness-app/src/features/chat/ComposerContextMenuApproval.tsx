import { ShieldQuestionIcon } from "lucide-react";
import { useReducer } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemHeader, ItemMedia, ItemTitle } from "@/components/ui/item";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { messageOf } from "../../lib/Errors";
import { show } from "../../lib/Json";
import type { AnswerDuration } from "../approvals/Approvals";
import { ClaimLabel } from "../approvals/ClaimLabel";
import { AnswerEventType, AnswerPhase, START_ANSWER, reduceAnswer } from "./ComposerContextMenuAsk";
import type { ApprovalAsk } from "./ComposerContextMenuAsk";

// The approval in the composer's context menu (slot `chat.composer.context_menu`): the tool, the exact input the person approves, how long the
// answer holds, and Approve and Deny. It is a protected surface: no plugin replaces it.

export type ComposerContextMenuApprovalProps = {
  readonly ask: Pick<ApprovalAsk, "askId" | "tool" | "input">;
  readonly title?: string;
  readonly description?: string;
  /** Send the answer; a rejection is shown in the card and the choices stay. */
  readonly onAnswer: (approved: boolean, duration: AnswerDuration) => Promise<void>;
};

const DURATIONS: readonly (readonly [AnswerDuration, string])[] = [
  ["once", "this call"],
  ["turn", "this turn"],
  ["session", "this session"],
];

export function ComposerContextMenuApproval({ ask, title, description, onAnswer }: ComposerContextMenuApprovalProps) {
  const [state, send] = useReducer(reduceAnswer, START_ANSWER);
  const busy = state.phase === AnswerPhase.Submitting;

  const decide = async (approved: boolean, duration: AnswerDuration): Promise<void> => {
    send({ type: AnswerEventType.Submit, ready: true });
    try {
      await onAnswer(approved, duration);
      send({ type: AnswerEventType.Settled });
    } catch (error) {
      send({ type: AnswerEventType.Rejected, message: messageOf(error) });
    }
  };

  return (
    <Item variant="outline" className="flex-col flex-nowrap items-stretch border-amber-500/50" data-ask="approval" render={<section aria-label={`Approval for ${ask.tool}`} />}>
      <ItemHeader className="justify-start">
        <ItemMedia variant="icon">
          <ShieldQuestionIcon />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{title === undefined || title === "" ? `Allow ${ask.tool}?` : title}</ItemTitle>
          {description === undefined || description === "" ? null : <ItemDescription>{description}</ItemDescription>}
        </ItemContent>
        <ClaimLabel askId={ask.askId} />
        <code className="text-xs text-muted-foreground">{ask.tool}</code>
      </ItemHeader>
      <CodeBlock size="sm">
        <CodeBlockContent wrap className="max-h-40">
          {show(ask.input)}
        </CodeBlockContent>
      </CodeBlock>
      {state.message === null ? null : <ProblemAlert message={state.message} />}
      <ItemFooter>
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span>Remember for</span>
          <ToggleGroup
            variant="outline"
            size="sm"
            aria-label="Remember for"
            value={[state.duration]}
            disabled={busy}
            onValueChange={(next) => {
              const [picked] = next;
              if (picked !== undefined) {
                send({ type: AnswerEventType.Remember, duration: picked as AnswerDuration });
              }
            }}
          >
            {DURATIONS.map(([value, label]) => (
              <ToggleGroupItem key={value} value={value}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
        <ItemActions>
          <Button type="button" disabled={busy} onClick={() => void decide(true, state.duration)}>
            Approve
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void decide(false, "once")}>
            Deny
          </Button>
        </ItemActions>
      </ItemFooter>
    </Item>
  );
}
