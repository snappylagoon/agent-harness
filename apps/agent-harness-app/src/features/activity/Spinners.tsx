import { useLocalization } from "@agent-harness/i18n/react";
import { SessionActivity } from "@agent-harness/protocol";
import { cn } from "cn";

import { DotMatrix } from "@/components/ui/dot-matrix/dot-matrix";
import type { ScenePattern } from "@/components/ui/dot-matrix/dot-matrix-scene";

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

/** The dots of an activity spinner: a 3x3 grid that takes the text colour of the element around it. */
export const ACTIVITY_GRID = 3;

const SINGLE_DOT_ORBIT: ScenePattern = {
  duration: 1400,
  light: {
    op: "trail",
    length: 0.25,
    samples: 8,
    of: {
      op: "paint",
      form: {
        form: "dot",
        radius: 0.25,
        along: [[-1, -1], [1, -1], [1, 1], [-1, 1]],
        at: { fn: "ref", name: "t" },
        closed: true,
      },
    },
  },
};

/** The 3x3 dot grid itself, decorative and `size` px square; the tone class of the element around it colours the dots. */
function ActivityDots({ size, className }: { readonly size: number; readonly className?: string }) {
  return (
    <span aria-hidden="true" data-slot="activity-dots" className={cn("inline-flex shrink-0 items-center justify-center", className)}>
      <DotMatrix className="motion-reduce:hidden" pattern={SINGLE_DOT_ORBIT} lattice="square" look={{ grid: ACTIVITY_GRID }} size={size} />
      <span className="hidden items-center gap-px motion-reduce:inline-flex" aria-hidden="true">
        <span className="size-1 rounded-full bg-current" />
        <span className="size-1 rounded-full bg-current" />
        <span className="size-1 rounded-full bg-current" />
      </span>
    </span>
  );
}

/** A session's spinner: a 3x3 dot grid, blue for its own turn and gray for background work. Decorative: the element around it says which (`ACTIVITY_LABEL`). `size` is the square box in px. */
export function ActivitySpinner({ activity, className, size = 16 }: { readonly activity: SessionActivity; readonly className?: string; readonly size?: number }) {
  return (
    <span aria-hidden="true" data-slot="session-working" data-activity={activity} className={cn("inline-flex shrink-0 items-center justify-center", TONE[activity], className)}>
      {/* Canvas paint is resolved at mount. Recreate it when the session tone changes. */}
      <ActivityDots key={activity} size={size} />
    </span>
  );
}

/** A named activity spinner for session rows, headers and tabs. */
export function SessionActivityStatus({ activity, slot }: { readonly activity: SessionActivity | undefined; readonly slot?: string }) {
  if (activity === undefined) return null;
  const label = ACTIVITY_LABEL[activity];
  return (
    <span data-slot={slot} data-status={activity} role="img" aria-label={label} title={label} className="inline-flex size-4 shrink-0 items-center justify-center">
      <ActivitySpinner activity={activity} className="size-3.5" size={14} />
    </span>
  );
}

export function TabActivityStatus({ activity }: { readonly activity: SessionActivity | undefined }) {
  return <SessionActivityStatus activity={activity} slot="tab-session-status" />;
}

export const useProjectActivityLabel = (): string => useLocalization().engine.t("app.projects.working");

/** Gray: some session of the project is at work. Same 3x3 dot grid as a session's background-work spinner. */
export function ProjectSpinner({ className, size = 14 }: { readonly className?: string; readonly size?: number }) {
  const label = useProjectActivityLabel();
  return (
    <Tip label={label}>
      <span data-slot="project-working" role="img" aria-label={label} className={cn("inline-flex shrink-0 items-center justify-center", TONE[SessionActivity.Background], className)}>
        <ActivityDots size={size} />
      </span>
    </Tip>
  );
}
