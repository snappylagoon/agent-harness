import { dump, load } from "js-yaml";
import { Suspense, lazy, useEffect, useState } from "react";

import { Field, FieldError } from "@/components/ui/field";


import { parseSettings } from "./Settings";
import type { SettingsForm } from "./SettingsSections";
import type { Dict } from "./TypeSettings";


const YamlCodeMirror = lazy(() => import("./YamlCodeMirror"));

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
  const invalid = form.advancedError !== null;
  const edit = (next: string): void => {
    setText(next);
    const parsed = parseYaml(next);
    if (parsed.ok) {
      form.setDraft(parsed.value);
      form.setAdvanced(JSON.stringify(parsed.value, null, 2));
      form.setAdvancedError(null);
    } else {
      form.setAdvancedError(parsed.error);
    }
  };
  return (
    <Field data-invalid={invalid} data-slot="yaml-editor">
      <div
        data-invalid={invalid}
        className="w-full overflow-hidden rounded-lg border border-input text-base transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 data-[invalid=true]:border-destructive data-[invalid=true]:ring-3 data-[invalid=true]:ring-destructive/20 md:text-sm dark:bg-input/30"
      >
        <Suspense fallback={<div className="min-h-[60vh]" aria-busy="true" />}>
          <YamlCodeMirror value={text} onChange={edit} invalid={invalid} />
        </Suspense>
      </div>
      {invalid ? <FieldError>{form.advancedError}</FieldError> : null}
    </Field>
  );
}
