import { useLocalization } from "@agent-harness/i18n/react";

/** The pill shows at most this many trailing characters of the open phrase (the end is the newest speech). */
export const INTERIM_PILL_MAX_CHARS = 80;

/** The END of the text, with a leading ellipsis when it was cut. */
export function interimTail(text: string, max: number = INTERIM_PILL_MAX_CHARS): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `\u2026${clean.slice(clean.length - max).trimStart()}`;
}

/** The pending text of the open phrase of a Live recording. It sits above the draft box, out of the layout flow (no shift), and is never written into it. Nothing renders when the text is empty. */
export function InterimPill({ text }: { text: string }) {
  const { engine } = useLocalization();
  const shown = interimTail(text);
  if (shown === "") return null;
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={engine.t("app.composer.dictationInterim")}
      data-testid="dictation-interim"
      data-slot="dictation-interim"
      className="pointer-events-none absolute inset-x-3 bottom-full z-10 mb-1 min-w-0 truncate rounded-full bg-muted px-3 text-xs italic leading-[var(--chrome-control-height)] text-muted-foreground"
    >
      {shown}
    </div>
  );
}
