import type { ReactNode } from "react";
import { cn } from "cn";

// The grouped rows of the settings pages (docs/specs/SETTINGS_PAGE_PLAN.md, 3.2): a category title with a lighter description, then the settings of that category
// joined in one box, each row a label at the left and its inputs at the right. Only the tokens the app already has.
//
//   <SettingsCategory title="Limits" description="What one turn may spend.">
//     <SettingsGroup>
//       <SettingsRow label="Steps" description="…">…inputs…</SettingsRow>
//       <SettingsRow label="Time">…inputs…</SettingsRow>
//     </SettingsGroup>
//   </SettingsCategory>

/** A category: its title, what it is for in a lighter text, then its group (or groups). The region is named by the title. */
export function SettingsCategory({ title, description, children, className }: { title: string; description?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn("flex flex-col gap-2", className)} data-slot="settings-category">
      <div className="px-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {description === undefined ? null : <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  );
}

/** The joined box of a category's rows: one border, a line between rows. */
export function SettingsGroup({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("overflow-hidden rounded-xl border bg-card text-card-foreground divide-y", className)} data-slot="settings-group">
      {children}
    </div>
  );
}

/**
 * One row of a group. `label` (and `description`, and `source`: where the value comes from) at the left, the control at the right (`children`); `below` is what
 * needs the row's whole width (a list of choices, an error). Under a narrow width the control wraps beneath the label.
 */
export function SettingsRow({
  label,
  description,
  source,
  htmlFor,
  children,
  below,
  invalid = false,
  className,
}: {
  label: ReactNode;
  description?: ReactNode;
  source?: ReactNode;
  /** The id of the control the label names. */
  htmlFor?: string;
  children?: ReactNode;
  below?: ReactNode;
  invalid?: boolean;
  className?: string;
}) {
  return (
    <div data-slot="settings-row" data-invalid={invalid || undefined} className={cn("flex flex-col gap-2 px-4 py-3 data-[invalid=true]:bg-destructive/5", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-60 flex-col gap-0.5">
          {htmlFor === undefined ? <span className="text-sm font-medium">{label}</span> : <label htmlFor={htmlFor} className="text-sm font-medium">{label}</label>}
          {description === undefined ? null : <span className="text-xs text-muted-foreground">{description}</span>}
          {source}
        </div>
        {children === undefined ? null : <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">{children}</div>}
      </div>
      {below}
    </div>
  );
}

/** A row that only states a fact: the label at the left, the value at the right. */
export function SettingsFact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <SettingsRow label={label}>
      <span className="text-sm text-muted-foreground">{children}</span>
    </SettingsRow>
  );
}
