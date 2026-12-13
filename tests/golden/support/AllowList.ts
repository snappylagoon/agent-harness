/** An expected exception to the verifier's rules (plan section 3, item 8). Each entry must be used, or the verifier reports it. */
export type AllowEntry = {
  /** An event kind or an operation id. */
  readonly kind: string;
  /** With `value`: the entry matches only when this field of the finding equals `value`. */
  readonly field?: string;
  readonly value?: unknown;
  readonly session: string;
  readonly turn?: number;
  /** Why this is expected. Required. */
  readonly reason: string;
};

/** What the verifier found, in the terms an entry can match. */
export type AllowFinding = {
  readonly kind: string;
  readonly session: string;
  readonly turn?: number;
  readonly data?: Readonly<Record<string, unknown>>;
};

/** An entry plus whether a finding used it. */
export type AllowSlot = { readonly entry: AllowEntry; consumed: boolean };

/** The list as slots; throws on an entry without a reason or a session. */
export function allowList(entries: readonly AllowEntry[]): AllowSlot[] {
  return entries.map((entry) => {
    if (entry.reason.trim() === "") {
      throw new Error(`allow-list entry ${entry.kind}: a reason is required`);
    }
    if (entry.session.trim() === "") {
      throw new Error(`allow-list entry ${entry.kind}: a session is required`);
    }
    if ((entry.field === undefined) !== (entry.value === undefined)) {
      throw new Error(`allow-list entry ${entry.kind}: field and value go together`);
    }
    return { entry, consumed: false };
  });
}

function matches(entry: AllowEntry, finding: AllowFinding): boolean {
  if (entry.kind !== finding.kind || entry.session !== finding.session) {
    return false;
  }
  if (entry.turn !== undefined && entry.turn !== finding.turn) {
    return false;
  }
  return entry.field === undefined || finding.data?.[entry.field] === entry.value;
}

/** Whether an entry allows the finding; every entry that matches is marked consumed. */
export function matchAllow(slots: readonly AllowSlot[], finding: AllowFinding): boolean {
  let allowed = false;
  for (const slot of slots) {
    if (matches(slot.entry, finding)) {
      slot.consumed = true;
      allowed = true;
    }
  }
  return allowed;
}

/** The entries nothing used: the list cannot rot, so each is a finding. */
export function unusedEntries(slots: readonly AllowSlot[]): AllowEntry[] {
  return slots.filter((slot) => !slot.consumed).map((slot) => slot.entry);
}
