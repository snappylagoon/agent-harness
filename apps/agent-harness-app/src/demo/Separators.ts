// The demo's separators: the same rules as the engine's (`packages/sessions/src/Separators.ts`), so the chat has what a real host sends. A
// day is a day of the local calendar (`timeZone`, else the machine's); `days` is the whole days between the two.

export type DemoSeparator =
  | { kind: "settings_changed"; model: { from: string | null; to: string | null } | null; reasoning: { from: string | null; to: string | null } | null }
  | { kind: "day_gap"; fromDay: string; toDay: string; days: number }
  | { kind: "branched"; sessionId: string; timelineId: string; messageId: string }
  | { kind: "folder_added"; path: string; branch: string | null }
  | { kind: "branch_changed"; path: string; from: string | null; to: string | null };

/** What the demo keeps of a turn to decide the next one's separators. */
export type DemoFacts = {
  readonly model: string;
  readonly reasoning: string | null;
  readonly arrivedAt: string;
  /** The git folders the session worked in, by path, with their branch (null: a detached head); left out when the session has none. */
  readonly folders?: Readonly<Record<string, string | null>>;
};

export type DemoBranch = { readonly sessionId: string; readonly timelineId: string; readonly messageId: string };

const day = (iso: string, timeZone: string | undefined): string => new Intl.DateTimeFormat("en-CA", { ...(timeZone === undefined ? {} : { timeZone }), year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function demoSeparators(previous: DemoFacts | null, now: DemoFacts, branchedFrom: DemoBranch | null, timeZone?: string): DemoSeparator[] {
  const out: DemoSeparator[] = branchedFrom === null ? [] : [{ kind: "branched", ...branchedFrom }];
  if (previous === null) {
    return out;
  }
  const fromDay = day(previous.arrivedAt, timeZone);
  const toDay = day(now.arrivedAt, timeZone);
  const days = daysBetween(fromDay, toDay);
  if (days >= 1) {
    out.push({ kind: "day_gap", fromDay, toDay, days });
  }
  const model = previous.model !== now.model;
  const reasoning = previous.reasoning !== now.reasoning;
  if (model || reasoning) {
    out.push({
      kind: "settings_changed",
      model: model ? { from: previous.model, to: now.model } : null,
      reasoning: reasoning ? { from: previous.reasoning, to: now.reasoning } : null,
    });
  }
  // a folder the session did not have before, and a branch that is not the one of the previous turn: one separator each, in path order
  const before = previous.folders ?? {};
  for (const [path, branch] of Object.entries(now.folders ?? {})) {
    if (!(path in before)) {
      out.push({ kind: "folder_added", path, branch });
    } else if (before[path] !== branch) {
      out.push({ kind: "branch_changed", path, from: before[path] ?? null, to: branch });
    }
  }
  return out;
}

/** A separator in words, for the demo's trace step. */
export function demoSeparatorTitle(separator: DemoSeparator): string {
  if (separator.kind === "branched") {
    return `branched from session ${separator.sessionId}, timeline ${separator.timelineId}, at message ${separator.messageId}`;
  }
  if (separator.kind === "folder_added") {
    return `folder added: ${separator.path}${separator.branch === null ? "" : ` (${separator.branch})`}`;
  }
  if (separator.kind === "branch_changed") {
    return `branch changed in ${separator.path}: ${separator.from ?? "detached"} to ${separator.to ?? "detached"}`;
  }
  if (separator.kind === "day_gap") {
    return `${separator.days === 1 ? "next day" : `${separator.days} days later`}: ${separator.fromDay} to ${separator.toDay}`;
  }
  return [separator.model === null ? null : `model changed from ${separator.model.from} to ${separator.model.to}`, separator.reasoning === null ? null : `reasoning changed from ${separator.reasoning.from ?? "default"} to ${separator.reasoning.to ?? "default"}`].filter((part) => part !== null).join(", ");
}

/** The model and reasoning of a call's `settings` (`generation.text`); the demo's default model when it names none. */
export function demoChoiceOf(settings: unknown): { model: string; reasoning: string | null } {
  const text = (settings as { generation?: { text?: { model?: unknown; reasoning?: unknown } } } | null | undefined)?.generation?.text;
  return { model: typeof text?.model === "string" && text.model !== "" ? text.model : "demo:fast", reasoning: typeof text?.reasoning === "string" && text.reasoning !== "" ? text.reasoning : null };
}
