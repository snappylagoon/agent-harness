import { ChevronLeftIcon, ChevronRightIcon, FolderOpenIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useReducer, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemHeader, ItemMedia, ItemTitle } from "@/components/ui/item";
import { messageOf } from "../../lib/Errors";
import { native } from "../../native/Native";
import { AnswerEventType, AnswerPhase, PathKind, QuestionKind, START_ANSWER, choiceFor, questionAnswered, readyToAnswer, reduceAnswer, repliesOf } from "./ComposerContextMenuAsk";
import type { AskQuestion, QuestionAsk, Reply } from "./ComposerContextMenuAsk";


export type ComposerContextMenuQuestionProps = {
  readonly ask: QuestionAsk;
  readonly onAnswer: (replies: readonly Reply[]) => Promise<void>;
  readonly onFolderChosen?: (path: string) => Promise<void>;
};

const scrollbar = "[scrollbar-width:auto]! [&::-webkit-scrollbar]:block! [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border";

export function ComposerContextMenuQuestion({ ask, onAnswer, onFolderChosen }: ComposerContextMenuQuestionProps) {
  const [state, send] = useReducer(reduceAnswer, START_ANSWER);
  const busy = state.phase === AnswerPhase.Submitting;
  const ready = readyToAnswer(ask, state);
  const [page, setPage] = useState(0);
  const last = Math.max(0, ask.questions.length - 1);
  const at = Math.min(page, last);
  const current = ask.questions[at];
  const hasNext = at < last;
  const canNext = current === undefined || questionAnswered(current, state);
  const go = (to: number): void => setPage(Math.max(0, Math.min(last, to)));
  const enter = (): void => {
    if (hasNext) {
      if (canNext) {
        go(at + 1);
      }
    } else {
      void submit();
    }
  };

  const submit = async (): Promise<void> => {
    if (!ready || busy) {
      return;
    }
    send({ type: AnswerEventType.Submit, ready });
    try {
      for (const reply of repliesOf(ask, state)) {
        const question = ask.questions.find((one) => one.id === reply.questionId);
        if (question?.path?.kind === PathKind.Folder && reply.custom !== undefined) {
          await onFolderChosen?.(reply.custom);
        }
      }
      await onAnswer(repliesOf(ask, state));
      send({ type: AnswerEventType.Settled });
    } catch (error) {
      send({ type: AnswerEventType.Rejected, message: messageOf(error) });
    }
  };

  const browse = async (question: AskQuestion): Promise<void> => {
    const params = question.path;
    if (params === null) {
      return;
    }
    const chosen = await native.pickPath({ kind: params.kind, ...(params.title === "" ? {} : { title: params.title }), ...(params.defaultPath === "" ? {} : { defaultPath: params.defaultPath }) });
    if (chosen !== null) {
      send({ type: AnswerEventType.Typed, question: question.id, text: chosen });
      if (params.kind === PathKind.Folder) {
        void onFolderChosen?.(chosen);
      }
    }
  };

  const pathField = (question: AskQuestion) => {
    const choice = choiceFor(state, question.id);
    const params = question.path;
    const what = params?.kind === PathKind.File ? "file" : "folder";
    return (
      <fieldset key={question.id} className="flex flex-col gap-1.5" disabled={busy} data-question={question.id} data-question-kind={QuestionKind.Path}>
        <legend className="text-sm font-medium">{question.title}</legend>
        {question.description === "" ? null : <p className="text-xs text-muted-foreground">{question.description}</p>}
        <div className="flex gap-2">
          <Input
            aria-label={`Path of the ${what}: ${question.title}`}
            placeholder={`Type or paste the path of the ${what}`}
            value={choice.custom}
            className="h-8"
            autoComplete="off"
            onChange={(event) => send({ type: AnswerEventType.Typed, question: question.id, text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                enter();
              }
            }}
          />
          {native.canPickPath() ? (
            <Button type="button" variant="outline" className="h-8" onClick={() => void browse(question)}>
              <FolderOpenIcon aria-hidden="true" data-icon="inline-start" />
              {`Choose ${what}…`}
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">Leave it empty to decline: the model is told you did not give one.</p>
      </fieldset>
    );
  };

  const field = (question: AskQuestion) => {
    if (question.kind === QuestionKind.Path) {
      return pathField(question);
    }
    const choice = choiceFor(state, question.id);
    return (
      <fieldset key={question.id} className="flex flex-col gap-1.5" disabled={busy} data-question={question.id}>
        <legend className="text-sm font-medium">
          {question.title}
          {question.required ? null : <span className="ml-1 text-xs font-normal text-muted-foreground">(optional)</span>}
        </legend>
        {question.description === "" ? null : <p className="text-xs text-muted-foreground">{question.description}</p>}
        {question.options.length === 0 ? null : (
          <div data-slot="question-options" className={`flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-1 ${scrollbar}`}>
          {question.options.map((option) => (
            <label key={option.id} className="flex items-start gap-2 rounded-md px-2 py-1 text-sm hover:bg-muted">
              {question.multiple ? (
                <Checkbox
                  className="mt-1"
                  disabled={busy}
                  checked={choice.chosen.includes(option.id)}
                  onCheckedChange={() => send({ type: AnswerEventType.Chose, question: question.id, option: option.id, multiple: true })}
                />
              ) : (
                <input
                  type="radio"
                  name={`${ask.askId}/${question.id}`}
                  className="mt-1"
                  checked={choice.chosen.includes(option.id)}
                  onChange={() => undefined}
                  onClick={() => send({ type: AnswerEventType.Chose, question: question.id, option: option.id, multiple: false })}
                />
              )}
              <span className="flex flex-col">
                <span>{option.title}</span>
                {option.description === "" ? null : <span className="text-xs text-muted-foreground">{option.description}</span>}
              </span>
            </label>
          ))}
          </div>
        )}
        <Input
          aria-label={`Your own answer to: ${question.title}`}
          placeholder={question.options.length === 0 ? "Your answer" : "Or answer in your own words"}
          value={choice.custom}
          className="h-8"
          onChange={(event) => send({ type: AnswerEventType.Typed, question: question.id, text: event.target.value, multiple: question.multiple })}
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
        {ask.questions.length > 1 ? (
          <ItemActions className="ml-auto">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Previous question" disabled={at === 0 || busy} onClick={() => go(at - 1)}>
              <ChevronLeftIcon />
            </Button>
            <span className="text-xs text-muted-foreground" aria-live="polite">{`${at + 1} / ${ask.questions.length}`}</span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Next question" disabled={!hasNext || !canNext || busy} onClick={() => go(at + 1)}>
              <ChevronRightIcon />
            </Button>
          </ItemActions>
        ) : null}
      </ItemHeader>
      {current === undefined ? null : field(current)}
      {state.message === null ? null : <ProblemAlert message={state.message} />}
      <ItemFooter>
        <span className="text-xs text-muted-foreground">{hasNext ? (canNext ? "" : "Answer this question to continue.") : ready ? "" : "Answer the questions that are not marked optional."}</span>
        <ItemActions>
          {at > 0 ? (
            <Button type="button" variant="outline" disabled={busy} onClick={() => go(at - 1)}>
              Previous
            </Button>
          ) : null}
          {hasNext ? (
            <Button type="button" disabled={!canNext || busy} onClick={() => go(at + 1)}>
              Next
            </Button>
          ) : (
            <Button type="button" disabled={!ready || busy} onClick={() => void submit()}>
              Send answers
            </Button>
          )}
        </ItemActions>
      </ItemFooter>
    </Item>
  );
}
