import { MessageCircleQuestionIcon } from "lucide-react";
import { useReducer } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemHeader, ItemMedia, ItemTitle } from "@/components/ui/item";
import { messageOf } from "../../lib/Errors";
import { AnswerEventType, AnswerPhase, START_ANSWER, choiceFor, readyToAnswer, reduceAnswer, repliesOf } from "./ComposerContextMenuAsk";
import type { AskQuestion, QuestionAsk, Reply } from "./ComposerContextMenuAsk";

// The questions of `ask_user_question` in the composer's context menu (slot `chat.composer.context_menu`): each question with its options (one,
// or several when it says so) and a box for the person's own words, which every question takes. One Send answers them all. A harness's own
// question tool reaches the same call, so this is the one form for every CLI. It is a protected surface: no plugin replaces it.

export type ComposerContextMenuQuestionProps = {
  readonly ask: QuestionAsk;
  /** Send the replies; a rejection is shown in the card and the choices stay. */
  readonly onAnswer: (replies: readonly Reply[]) => Promise<void>;
};

const scrollbar = "[scrollbar-width:thin]! [&::-webkit-scrollbar]:block! [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border";

export function ComposerContextMenuQuestion({ ask, onAnswer }: ComposerContextMenuQuestionProps) {
  const [state, send] = useReducer(reduceAnswer, START_ANSWER);
  const busy = state.phase === AnswerPhase.Submitting;
  const ready = readyToAnswer(ask, state);

  const submit = async (): Promise<void> => {
    if (!ready || busy) {
      return;
    }
    send({ type: AnswerEventType.Submit, ready });
    try {
      await onAnswer(repliesOf(ask, state));
      send({ type: AnswerEventType.Settled });
    } catch (error) {
      send({ type: AnswerEventType.Rejected, message: messageOf(error) });
    }
  };

  const field = (question: AskQuestion) => {
    const choice = choiceFor(state, question.id);
    return (
      <fieldset key={question.id} className="flex flex-col gap-1.5" disabled={busy} data-question={question.id}>
        <legend className="text-sm font-medium">
          {question.title}
          {question.required ? null : <span className="ml-1 text-xs font-normal text-muted-foreground">(optional)</span>}
        </legend>
        {question.description === "" ? null : <p className="text-xs text-muted-foreground">{question.description}</p>}
        {question.options.map((option) => (
          <label key={option.id} className="flex items-start gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted">
            <input
              type={question.multiple ? "checkbox" : "radio"}
              name={`${ask.askId}/${question.id}`}
              className="mt-1"
              checked={choice.chosen.includes(option.id)}
              // A radio that is already chosen gives no change event, so a click chooses or clears it.
              onChange={() => undefined}
              onClick={() => send({ type: AnswerEventType.Chose, question: question.id, option: option.id, multiple: question.multiple })}
            />
            <span className="flex flex-col">
              <span>{option.title}</span>
              {option.description === "" ? null : <span className="text-xs text-muted-foreground">{option.description}</span>}
            </span>
          </label>
        ))}
        <Input
          aria-label={`Your own answer to: ${question.title}`}
          placeholder={question.options.length === 0 ? "Your answer" : "Or answer in your own words"}
          value={choice.custom}
          className="h-8"
          onChange={(event) => send({ type: AnswerEventType.Typed, question: question.id, text: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </fieldset>
    );
  };

  return (
    <Item variant="outline" className="flex-col flex-nowrap items-stretch border-sky-500/50" data-ask="question" render={<section aria-label="Question from the agent" />}>
      <ItemHeader className="justify-start">
        <ItemMedia variant="icon">
          <MessageCircleQuestionIcon />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{ask.title === "" ? "The model has a question" : ask.title}</ItemTitle>
          {ask.description === "" ? null : <ItemDescription>{ask.description}</ItemDescription>}
        </ItemContent>
      </ItemHeader>
      <div className={`flex max-h-64 flex-col gap-3 overflow-y-auto pr-1 ${scrollbar}`}>{ask.questions.map(field)}</div>
      {state.message === null ? null : <ProblemAlert message={state.message} />}
      <ItemFooter>
        <span className="text-xs text-muted-foreground">{ready ? "" : "Answer the questions that are not marked optional."}</span>
        <ItemActions>
          <Button type="button" disabled={!ready || busy} onClick={() => void submit()}>
            Send answers
          </Button>
        </ItemActions>
      </ItemFooter>
    </Item>
  );
}
