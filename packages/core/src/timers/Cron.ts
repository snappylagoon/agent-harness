/** A 5-field cron expression: minute hour day-of-month month day-of-week. Lists (1,2), ranges (1-5), steps (every 5 minutes) and `*` are understood. */
export type CronSpec = {
  readonly minutes: ReadonlySet<number>;
  readonly hours: ReadonlySet<number>;
  readonly days: ReadonlySet<number>;
  readonly months: ReadonlySet<number>;
  readonly weekdays: ReadonlySet<number>;
  /** The day-of-month field was `*`: only the weekday decides. */
  readonly anyDay: boolean;
  /** The day-of-week field was `*`: only the day of the month decides. */
  readonly anyWeekday: boolean;
};

export type CronParse = { readonly ok: true; readonly spec: CronSpec } | { readonly ok: false; readonly error: string };

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of week", min: 0, max: 7 },
] as const;

function parseField(text: string, field: (typeof FIELDS)[number]): ReadonlySet<number> | string {
  const out = new Set<number>();
  for (const part of text.split(",")) {
    const [range = "", stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1 || (stepText !== undefined && !/^\d+$/.test(stepText))) {
      return `${field.name}: the step '${stepText}' is not a positive whole number`;
    }
    let from: number;
    let to: number;
    if (range === "*") {
      from = field.min;
      to = field.name === "day of week" ? 6 : field.max;
    } else {
      const [low = "", high] = range.split("-");
      if (!/^\d+$/.test(low) || (high !== undefined && !/^\d+$/.test(high))) {
        return `${field.name}: '${part}' is not a number, a range or a list`;
      }
      from = Number(low);
      to = high === undefined ? (stepText === undefined ? from : field.max) : Number(high);
    }
    if (from < field.min || to > field.max || from > to) {
      return `${field.name}: '${part}' is outside ${field.min}-${field.max}`;
    }
    for (let value = from; value <= to; value += step) {
      out.add(field.name === "day of week" && value === 7 ? 0 : value);
    }
  }
  return out;
}

export function parseCron(expression: string): CronParse {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== FIELDS.length) {
    return { ok: false, error: `a cron expression has 5 fields (minute hour day-of-month month day-of-week), this has ${parts.length}` };
  }
  const sets: ReadonlySet<number>[] = [];
  for (let index = 0; index < FIELDS.length; index += 1) {
    const parsed = parseField(parts[index] as string, FIELDS[index] as (typeof FIELDS)[number]);
    if (typeof parsed === "string") {
      return { ok: false, error: parsed };
    }
    sets.push(parsed);
  }
  const [minutes, hours, days, months, weekdays] = sets as [ReadonlySet<number>, ReadonlySet<number>, ReadonlySet<number>, ReadonlySet<number>, ReadonlySet<number>];
  return { ok: true, spec: { minutes, hours, days, months, weekdays, anyDay: parts[2] === "*", anyWeekday: parts[4] === "*" } };
}

type Local = { readonly month: number; readonly day: number; readonly weekday: number; readonly hour: number; readonly minute: number };

const formatters = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS: Readonly<Record<string, number>> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function localOf(at: number, zone: string | null): Local {
  const key = zone ?? "";
  let format = formatters.get(key);
  if (format === undefined) {
    format = new Intl.DateTimeFormat("en-US", { ...(zone === null ? {} : { timeZone: zone }), hourCycle: "h23", month: "numeric", day: "numeric", weekday: "short", hour: "numeric", minute: "numeric" });
    formatters.set(key, format);
  }
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(new Date(at))) {
    parts[part.type] = part.value;
  }
  return { month: Number(parts["month"]), day: Number(parts["day"]), weekday: WEEKDAYS[parts["weekday"] ?? ""] ?? 0, hour: Number(parts["hour"]) % 24, minute: Number(parts["minute"]) };
}

export function validZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function dayMatches(spec: CronSpec, local: Local): boolean {
  if (!spec.months.has(local.month)) {
    return false;
  }
  const byDay = spec.days.has(local.day);
  const byWeekday = spec.weekdays.has(local.weekday);
  if (spec.anyDay && spec.anyWeekday) return true;
  if (spec.anyDay) return byWeekday;
  if (spec.anyWeekday) return byDay;
  return byDay || byWeekday;
}

const MINUTE = 60_000;
const MAX_STEPS = 400_000;

/** The first minute after `after` that the expression matches, in `zone` (the host zone when null); null when none comes within about four years. */
export function nextCronMatch(spec: CronSpec, after: Date, zone: string | null): Date | null {
  let at = (Math.floor(after.getTime() / MINUTE) + 1) * MINUTE;
  const limit = at + 4 * 366 * 24 * 60 * MINUTE;
  for (let steps = 0; steps < MAX_STEPS && at <= limit; steps += 1) {
    const local = localOf(at, zone);
    if (!dayMatches(spec, local)) {
      at += (24 * 60 - (local.hour * 60 + local.minute)) * MINUTE;
    } else if (!spec.hours.has(local.hour)) {
      at += (60 - local.minute) * MINUTE;
    } else if (!spec.minutes.has(local.minute)) {
      at += MINUTE;
    } else {
      return new Date(at);
    }
  }
  return null;
}
