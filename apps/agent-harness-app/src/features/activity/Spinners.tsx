import { useLocalization } from "@agent-harness/i18n/react";
import { SessionActivity } from "@agent-harness/protocol";
import { cn } from "cn";

import { Spinner } from "@/components/ui/spinner";

import { ATTENTION_TEXT } from "../attention/Attention";
import { Tip } from "../sidebar/Tip";
import { WORKING_TONE } from "./Tone";

const TONE: Readonly<Record<SessionActivity, string>> = {
  [SessionActivity.Turn]: WORKING_TONE,
  [SessionActivity.Background]: "text-muted-foreground",
};

export const ACTIVITY_LABEL: Readonly<Record<SessionActivity, string>> = {
  [SessionActivity.Turn]: ATTENTION_TEXT.working,
  [SessionActivity.Background]: ATTENTION_TEXT.backgroundWork,
};

/** A session's spinner: blue for its own turn, gray for background work. Decorative: the element around it says which (`ACTIVITY_LABEL`). */
export function ActivitySpinner({ activity, className }: { readonly activity: SessionActivity; readonly className?: string }) {
  return <Spinner decorative data-slot="session-working" data-activity={activity} className={cn(TONE[activity], className)} />;
}

/** A session tab's named activity spinner: blue for its own turn, gray for background work. */
export function TabActivityStatus({ activity }: { readonly activity: SessionActivity | undefined }) {
  if (activity === undefined) return null;
  const label = ACTIVITY_LABEL[activity];
  return (
    <span data-slot="tab-session-status" data-status={activity} role="img" aria-label={label} title={label} className="inline-flex size-4 shrink-0 items-center justify-center">
      <ActivitySpinner activity={activity} className="size-3.5" />
    </span>
  );
}

export const useProjectActivityLabel = (): string => useLocalization().engine.t("app.projects.working");

/** Gray: some session of the project is at work. */
export function ProjectSpinner({ className }: { readonly className?: string }) {
  const label = useProjectActivityLabel();
  return (
    <Tip label={label}>
      <span data-slot="project-working" role="img" aria-label={label} className={cn("inline-flex shrink-0", className)}>
        <Spinner decorative className={cn("size-3.5", TONE[SessionActivity.Background])} />
      </span>
    </Tip>
  );
}
