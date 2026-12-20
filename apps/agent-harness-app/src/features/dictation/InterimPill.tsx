import { useLocalization } from "@agent-harness/i18n/react";

export const INTERIM_PILL_MAX_CHARS = 80;

export function interimTail(text: string, max: number = INTERIM_PILL_MAX_CHARS): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= max ? clean : `\u2026${clean.slice(clean.length - max).trimStart()}`;
}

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
