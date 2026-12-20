import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { HarnessId } from "@agent-harness/core/Harnesses";

import { useHarnessStatus } from "../settings/UseHarnessStatus";
import { INHERIT_HARNESS, harnessChoices } from "./HarnessChoices";


export type HarnessFieldProps = {
  readonly value: string | null;
  readonly inherited: string | null;
  readonly onChange: (value: string | null) => void;
};

export function HarnessField({ value, inherited, onChange }: HarnessFieldProps) {
  const status = useHarnessStatus();
  const choices = harnessChoices(status.data?.harnesses ?? [], value);
  const shown = value ?? INHERIT_HARNESS;
  const chosen = choices.find((choice) => choice.value === shown);
  return (
    <Field>
      <FieldLabel htmlFor="session-harness">Harness</FieldLabel>
      <NativeSelect id="session-harness" value={shown} onChange={(event) => onChange(event.target.value === INHERIT_HARNESS ? null : event.target.value)}>
        {choices.map((choice) => (
          <NativeSelectOption key={choice.value} value={choice.value} disabled={choice.disabled}>
            {choice.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <FieldDescription data-slot="harness-note">
        {value === null ? `Inherited from the session type${inherited === null ? "" : `: ${inherited}`}. ` : ""}
        {chosen?.hint === null || chosen === undefined ? "" : `${chosen.hint}. `}
        {value === HarnessId.ClaudeCode ? "Runs the claude program you installed, with your own login. agha never handles your token." : ""}
      </FieldDescription>
    </Field>
  );
}
