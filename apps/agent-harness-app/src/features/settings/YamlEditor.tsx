import { dump, load } from "js-yaml";
import { useEffect, useState } from "react";

import { Field, FieldError } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";

import { parseSettings } from "./Settings";
import type { SettingsForm } from "./SettingsSections";
import type { Dict } from "./TypeSettings";


export const toYaml = (value: Dict): string => dump(value, { indent: 2, lineWidth: -1, noRefs: true });

/** The text as settings: a YAML mapping, checked by the rules the JSON box uses. */
export function parseYaml(text: string): { readonly ok: true; readonly value: Dict } | { readonly ok: false; readonly error: string } {
  let value: unknown;
  try {
    value = load(text);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Not YAML" };
  }
  const parsed = parseSettings(JSON.stringify(value ?? {}));
  return parsed.ok ? parsed : { ok: false, error: "Settings must be a YAML mapping" };
}

/** The whole document the type stores, as YAML. It is the same draft the sections edit; a text that does not parse keeps the last good draft and stops Save. */
export function YamlEditor({ form }: { form: SettingsForm }) {
  const [text, setText] = useState(() => toYaml(form.draft));
  const { setAdvancedError } = form;
  useEffect(() => () => setAdvancedError(null), [setAdvancedError]);
  return (
    <Field data-invalid={form.advancedError !== null} data-slot="yaml-editor">
      <Textarea
        aria-label="Settings (YAML)"
        className="min-h-[60vh] font-mono"
        spellCheck={false}
        aria-invalid={form.advancedError !== null}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          const parsed = parseYaml(event.target.value);
          if (parsed.ok) {
            form.setDraft(parsed.value);
            form.setAdvanced(JSON.stringify(parsed.value, null, 2));
            form.setAdvancedError(null);
          } else {
            form.setAdvancedError(parsed.error);
          }
        }}
      />
      {form.advancedError === null ? null : <FieldError>{form.advancedError}</FieldError>}
    </Field>
  );
}
