import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FlagIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Slider } from "@/components/ui/slider";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { notifyError } from "../../lib/Toast";


export const ReviewSentiment = {
  Bad: 1,
  Neutral: 2,
  Good: 3,
} as const;
export type ReviewSentiment = (typeof ReviewSentiment)[keyof typeof ReviewSentiment];

const SENTIMENTS: readonly { readonly value: string; readonly rating: ReviewSentiment; readonly label: string }[] = [
  { value: "3", rating: ReviewSentiment.Good, label: "Positive" },
  { value: "1", rating: ReviewSentiment.Bad, label: "Negative" },
  { value: "2", rating: ReviewSentiment.Neutral, label: "Neutral" },
];

type ReviewDraft = {
  readonly rating: ReviewSentiment | null;
  readonly preferredResponse: string;
  readonly comment: string;
  readonly score: number | null;
  readonly flagged: boolean;
};

const emptyDraft: ReviewDraft = {
  rating: null,
  preferredResponse: "",
  comment: "",
  score: null,
  flagged: false,
};

export function HumanReviewPanel({
  sessionId,
  turnId,
  messageId = null,
  flagOnly = false,
}: {
  readonly sessionId: string;
  readonly turnId: string | null;
  readonly messageId?: string | null;
  readonly flagOnly?: boolean;
}) {
  const client = useClient();
  const queries = useQueryClient();
  const targetMessageId = messageId ?? undefined;
  const key = ["feedback", sessionId, turnId ?? "", targetMessageId ?? ""] as const;

  const feedback = useQuery({
    queryKey: key,
    queryFn: () => client.turns.feedback.get({ sessionId, turnId: turnId!, ...(targetMessageId === undefined ? {} : { messageId: targetMessageId }) }),
    enabled: turnId !== null && turnId !== "",
    retry: false,
  });

  const mine = feedback.data?.mine ?? null;
  const [draft, setDraft] = useState<ReviewDraft>(emptyDraft);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    setDirty(false);
    if (mine === null) {
      setDraft(emptyDraft);
    } else {
      setDraft({
        rating: (mine.rating as ReviewSentiment) ?? null,
        preferredResponse: mine.preferredResponse ?? "",
        comment: mine.comment ?? "",
        score: mine.score ?? null,
        flagged: mine.flagged ?? false,
      });
    }
  }, [turnId, targetMessageId, mine?.rating, mine?.preferredResponse, mine?.comment, mine?.score, mine?.flagged]);

  const save = useMutation({
    mutationFn: async (next: ReviewDraft) => {
      if (turnId === null || turnId === "") return;
      const hasAny = next.rating !== null || next.preferredResponse.trim() !== "" || next.comment.trim() !== "" || next.score !== null || next.flagged;
      if (!hasAny) {
        if (mine !== null) {
          await client.turns.feedback.remove({
            sessionId,
            turnId,
            ...(targetMessageId === undefined ? {} : { messageId: targetMessageId }),
            surface: "web",
          });
        }
        return;
      }
      const rating = next.rating ?? ReviewSentiment.Neutral;
      await client.turns.feedback.rate({
        sessionId,
        turnId,
        ...(targetMessageId === undefined ? {} : { messageId: targetMessageId }),
        rating,
        comment: next.comment.trim() === "" ? null : next.comment,
        preferredResponse: next.preferredResponse.trim() === "" ? null : next.preferredResponse,
        score: next.score,
        flagged: next.flagged,
        surface: "web",
      });
    },
    onSuccess: async () => {
      setDirty(false);
      await queries.invalidateQueries({ queryKey: ["feedback", sessionId] });
    },
    onError: notifyError,
  });

  if (turnId === null || turnId === "") {
    return null;
  }

  if (flagOnly) {
    const flagged = draft.flagged;
    return (
      <Button
        type="button"
        variant={flagged ? "default" : "outline"}
        size="xs"
        aria-pressed={flagged}
        disabled={save.isPending || feedback.isPending}
        onClick={() => {
          const next = { ...draft, flagged: !flagged };
          setDraft(next);
          save.mutate(next);
        }}
      >
        <FlagIcon aria-hidden data-icon="inline-start" className="size-3.5" />
        {flagged ? "Flagged for review" : "Flag for review"}
      </Button>
    );
  }

  const applyImmediate = (patch: Partial<ReviewDraft>): void => {
    const next = { ...draft, ...patch };
    setDraft(next);
    save.mutate(next);
  };

  return (
    <Collapsible defaultOpen className="border-t pt-4">
      <div className="flex items-center justify-between gap-2">
        <CollapsibleTrigger className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground">
          <span>Human review</span>
          {targetMessageId === undefined ? <span className="text-[11px] opacity-75">(turn)</span> : <span className="text-[11px] opacity-75">(response)</span>}
        </CollapsibleTrigger>
        {dirty ? (
          <Button
            type="button"
            size="xs"
            disabled={save.isPending}
            onClick={() => save.mutate(draft)}
          >
            {save.isPending ? "Saving…" : "Save review"}
          </Button>
        ) : null}
      </div>
      <CollapsibleContent className="mt-3 flex flex-col gap-4">
        {feedback.isError ? <ProblemAlert message={messageOf(feedback.error)} /> : null}

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`preferred-response-${turnId}-${targetMessageId ?? "turn"}`} className="text-xs text-muted-foreground">
            Preferred Response
          </label>
          <Textarea
            id={`preferred-response-${turnId}-${targetMessageId ?? "turn"}`}
            placeholder="Enter value"
            value={draft.preferredResponse}
            rows={3}
            onChange={(event) => {
              setDraft((now) => ({ ...now, preferredResponse: event.target.value }));
              setDirty(true);
            }}
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-muted-foreground">Sentiment</span>
          <ToggleGroup
            variant="outline"
            aria-label="Sentiment"
            value={draft.rating === null ? [] : [String(draft.rating)]}
            onValueChange={(values) => {
              const chosen = values[values.length - 1];
              const rating = chosen === "1" ? ReviewSentiment.Bad : chosen === "2" ? ReviewSentiment.Neutral : chosen === "3" ? ReviewSentiment.Good : null;
              applyImmediate({ rating });
            }}
          >
            {SENTIMENTS.map((item) => (
              <ToggleGroupItem key={item.value} value={item.value} aria-label={item.label}>
                {item.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        <div className="flex flex-col gap-1.5">
          <label className="text-xs text-muted-foreground">Score</label>
          <div className="flex items-center gap-3">
            <Slider
              className="max-w-56 flex-1"
              min={0}
              max={100}
              thumbLabel="Quality score"
              value={[draft.score ?? 0]}
              onValueChange={(values) => {
                const val = Array.isArray(values) ? (values[0] ?? 0) : Number(values);
                setDraft((now) => ({ ...now, score: Math.round(val) }));
                setDirty(true);
              }}
            />
            <span className="w-12 text-right text-xs tabular-nums text-muted-foreground" data-testid="review-score-value">
              {draft.score === null ? "- %" : `${draft.score}%`}
            </span>
            {draft.score !== null ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Clear score"
                onClick={() => applyImmediate({ score: null })}
              >
                <XIcon aria-hidden className="size-3.5" />
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={`review-notes-${turnId}-${targetMessageId ?? "turn"}`} className="text-xs text-muted-foreground">
            Notes
          </label>
          <Textarea
            id={`review-notes-${turnId}-${targetMessageId ?? "turn"}`}
            placeholder="Add review notes…"
            value={draft.comment}
            rows={2}
            onChange={(event) => {
              setDraft((now) => ({ ...now, comment: event.target.value }));
              setDirty(true);
            }}
          />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
