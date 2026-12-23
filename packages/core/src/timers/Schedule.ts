import { z } from "zod";

import { nextCronMatch, parseCron, validZone } from "./Cron";

export const TimerScheduleKind = { At: "at", Every: "every", Cron: "cron" } as const;
export type TimerScheduleKind = (typeof TimerScheduleKind)[keyof typeof TimerScheduleKind];

export const MIN_EVERY_SECONDS = 60;

export const TimerScheduleSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal(TimerScheduleKind.At), at: z.string().datetime({ offset: true }) }),
  z.strictObject({ kind: z.literal(TimerScheduleKind.Every), every_seconds: z.number().int().min(MIN_EVERY_SECONDS), starts_at: z.string().datetime({ offset: true }).optional() }),
  z.strictObject({ kind: z.literal(TimerScheduleKind.Cron), expression: z.string().min(1), timezone: z.string().optional() }),
]);
export type TimerSchedule = z.infer<typeof TimerScheduleSchema>;

/** Why a schedule cannot be used, or null. The shape is checked by the schema; this checks what the schema cannot: the cron text and the zone. */
export function scheduleProblem(schedule: TimerSchedule): string | null {
  if (schedule.kind === TimerScheduleKind.Cron) {
    const parsed = parseCron(schedule.expression);
    if (!parsed.ok) return parsed.error;
    if (schedule.timezone !== undefined && !validZone(schedule.timezone)) return `'${schedule.timezone}' is not a time zone`;
  }
  return null;
}

/**
 * The first time after `after` that the schedule is due, or null when none is left (an `at` time that has passed). For a new timer, `after` is the
 * moment of creation, so an `at` in the past gives null and the caller refuses it.
 */
export function nextDue(schedule: TimerSchedule, after: Date): Date | null {
  switch (schedule.kind) {
    case TimerScheduleKind.At: {
      const at = new Date(schedule.at);
      return at.getTime() > after.getTime() ? at : null;
    }
    case TimerScheduleKind.Every: {
      const step = schedule.every_seconds * 1000;
      const start = schedule.starts_at === undefined ? after.getTime() : new Date(schedule.starts_at).getTime();
      if (after.getTime() < start) return new Date(start);
      return new Date(start + (Math.floor((after.getTime() - start) / step) + 1) * step);
    }
    case TimerScheduleKind.Cron: {
      const parsed = parseCron(schedule.expression);
      return parsed.ok ? nextCronMatch(parsed.spec, after, schedule.timezone ?? null) : null;
    }
  }
}
