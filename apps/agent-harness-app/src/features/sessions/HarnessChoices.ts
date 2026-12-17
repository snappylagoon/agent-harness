// The pure part of the harness field in Session settings (docs/APP.md): the wire rows of `harnesses.status` and the stored choice become the options of the select.
// A harness that is not `ready` is not selectable (the session could not start), except the one already stored: a stored value is never dropped silently.
import { HarnessAvailability } from "@agent-harness/core/Harnesses";

import { harnessRows } from "../settings/HarnessesModel";
import type { HarnessWire } from "../settings/HarnessesModel";

/** The value of the option that leaves the key out of the layer (the session type's own harness runs). */
export const INHERIT_HARNESS = "";

export type HarnessChoice = {
  readonly value: string;
  readonly label: string;
  readonly disabled: boolean;
  /** Why the option is not usable now, or null. */
  readonly hint: string | null;
};

export const HARNESS_HINT = "Sign in under Settings > Harnesses";

/** What a not ready state asks the person to do. */
const hintOf = (state: string): string => (state === HarnessAvailability.SignedOut ? HARNESS_HINT : "Install or update it under Settings > Harnesses");

/** The options: the default first, then each harness of the host with its state, then the stored value when the host does not list it. */
export function harnessChoices(wires: readonly HarnessWire[], stored: string | null): readonly HarnessChoice[] {
  const rows = harnessRows(wires).map((row): HarnessChoice => {
    const usable = row.state === HarnessAvailability.Ready;
    return { value: row.harnessId, label: `${row.name} (${row.label})`, disabled: !usable && row.harnessId !== stored, hint: usable ? null : hintOf(row.state) };
  });
  const unlisted = stored !== null && stored !== INHERIT_HARNESS && !rows.some((row) => row.value === stored);
  return [
    { value: INHERIT_HARNESS, label: "Session type default", disabled: false, hint: null },
    ...rows,
    ...(unlisted ? [{ value: stored, label: stored, disabled: false, hint: null }] : []),
  ];
}
