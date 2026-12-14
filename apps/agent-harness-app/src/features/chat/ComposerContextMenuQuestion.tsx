import { FolderOpenIcon, MessageCircleQuestionIcon } from "lucide-react";
import { useReducer } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemFooter, ItemHeader, ItemMedia, ItemTitle } from "@/components/ui/item";
import { messageOf } from "../../lib/Errors";
import { native } from "../../native/Native";
import { AnswerEventType, AnswerPhase, PathKind, QuestionKind, START_ANSWER, choiceFor, readyToAnswer, reduceAnswer, repliesOf } from "./ComposerContextMenuAsk";
import type { AskQuestion, QuestionAsk, Reply } from "./ComposerContextMenuAsk";

// The questions of `ask_user_question` in the composer's context menu (slot `chat.composer.context_menu`): each question with its options (one,
// or several when it says so) and a box for the person's own words, which every question takes. One Send answers them all. A harness's own
// question tool reaches the same call, so this is the one form for every CLI. It is a protected surface: no plugin replaces it.

export type ComposerContextMenuQuestionProps = {
  readonly ask: QuestionAsk;
  /** Send the replies; a rejection is shown in the card and the choices stay. */
  readonly onAnswer: (replies: readonly Reply[]) => Promise<void>;
  /** A folder the person picked or typed for a `path` question: the composer gives it to the file tools (FolderPaths.ts) before the answer goes. */
  readonly onFolderChosen?: (path: string) => Promise<void>;
};

const scrollbar = "[scrollbar-width:thin]! [&::-webkit-scrollbar]:block! [&::-webkit-scrollbar]:w-2 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-border";

export function ComposerContextMenuQuestion({ ask, onAnswer, onFolderChosen }: ComposerContextMenuQuestionProps) {
  const [state, send] = useReducer(reduceAnswer, START_ANSWER);
  const busy = state.phase === AnswerPhase.Submitting;
  const ready = readyToAnswer(ask, state);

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
    // a cancelled dialog changes nothing: the person may type the path, or send with it empty (the model then reads "declined")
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
                void submit();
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
