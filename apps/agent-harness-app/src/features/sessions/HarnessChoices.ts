// The pure part of the harness field in Session settings (docs/APP.md): the wire rows of `harnesses.status` and the stored choice become the options of the select.
// A harness that is not `ready` is not selectable (the session could not start), except the one already stored: a stored value is never dropped silently.
import { HarnessAvailability } from "@agent-harness/core/Harnesses";

import { harnessRows } from "../settings/HarnessesModel";
import type { HarnessWire } from "../settings/HarnessesModel";

/** The value of the option that leaves the key out of the layer (the session type's own harness runs). */
export const INHERIT_HARNESS = "";

/** The name of the built-in harness (the agha loop): the harness a session runs on when its layer has no `harness` key. It is a normal option; the person never sees "Default" as the selection. */
export const DEFAULT_HARNESS_NAME = "agha";

/** The text of the soft marker beside the name of the default harness (a "D" badge in a tight place, this text in a list row). */
export const DEFAULT_MARK_TITLE = "Default";

export type HarnessChoice = {
  readonly value: string;
  readonly label: string;
  /** The option that leaves the key out of the layer: the built-in harness. */
  readonly isDefault: boolean;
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
    return { value: row.harnessId, label: `${row.name} (${row.label})`, isDefault: false, disabled: !usable && row.harnessId !== stored, hint: usable ? null : hintOf(row.state) };
  });
  const unlisted = stored !== null && stored !== INHERIT_HARNESS && !rows.some((row) => row.value === stored);
  return [
    { value: INHERIT_HARNESS, label: `${DEFAULT_HARNESS_NAME} (default)`, isDefault: true, disabled: false, hint: null },
    ...rows,
    ...(unlisted ? [{ value: stored, label: stored, isDefault: false, disabled: false, hint: null }] : []),
  ];
}
