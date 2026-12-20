import { HarnessAvailability } from "@agent-harness/core/Harnesses";

import { harnessRows } from "../settings/HarnessesModel";
import type { HarnessWire } from "../settings/HarnessesModel";

export const INHERIT_HARNESS = "";

export const DEFAULT_HARNESS_NAME = "agha";

export const DEFAULT_MARK_TITLE = "Default";

export type HarnessChoice = {
  readonly value: string;
  readonly label: string;
  readonly isDefault: boolean;
  readonly disabled: boolean;
  readonly hint: string | null;
};

export const HARNESS_HINT = "Sign in under Settings > Harnesses";

const hintOf = (state: string): string => (state === HarnessAvailability.SignedOut ? HARNESS_HINT : "Install or update it under Settings > Harnesses");

export function harnessChoices(wires: readonly HarnessWire[], stored: string | null): readonly HarnessChoice[] {
  const rows = harnessRows(wires).map((row): HarnessChoice => {
    const usable = row.state === HarnessAvailability.Ready;
    return { value: row.harnessId, label: `${row.name} (${row.label})`, isDefault: false, disabled: !usable && row.harnessId !== stored, hint: usable ? null : hintOf(row.state) };
  });
  const unlisted = stored !== null && stored !== INHERIT_HARNESS && !rows.some((row) => row.value === stored);
  return [
    { value: INHERIT_HARNESS, label: `${DEFAULT_HARNESS_NAME} (default)`, isDefault: true, disabled: false, hint: null },
    ...rows,
    ...(unlisted ? [{ value: stored, label: stored, isDefault: false, disabled: false, hint: null }] : []),
  ];
}
