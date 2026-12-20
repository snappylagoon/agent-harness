export type AllowEntry = {
  readonly kind: string;
  readonly field?: string;
  readonly value?: unknown;
  readonly session: string;
  readonly turn?: number;
  readonly reason: string;
};

export type AllowFinding = {
  readonly kind: string;
  readonly session: string;
  readonly turn?: number;
  readonly data?: Readonly<Record<string, unknown>>;
};

export type AllowSlot = { readonly entry: AllowEntry; consumed: boolean };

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

export function unusedEntries(slots: readonly AllowSlot[]): AllowEntry[] {
  return slots.filter((slot) => !slot.consumed).map((slot) => slot.entry);
}
