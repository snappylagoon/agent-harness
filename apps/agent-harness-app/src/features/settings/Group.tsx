import { createContext, useContext } from "react";
import type { ReactNode } from "react";
import { cn } from "cn";


/** The text typed in the settings search box. Empty: every row shows. */
export const SettingsSearchContext = createContext<string>("");

export const SETTINGS_SEARCH_ACTIVE = "[&:not(:has([data-slot=settings-row]))]:hidden";

const textOf = (node: ReactNode): string => {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join(" ");
  if (typeof node === "object" && "props" in node) return textOf((node as { props: { children?: ReactNode } }).props.children);
  return "";
};

export function matchesSearch(query: string, ...parts: ReactNode[]): boolean {
  const needle = query.trim().toLowerCase();
  return needle === "" || parts.map(textOf).join(" ").toLowerCase().includes(needle);
}


export function SettingsCategory({ title, description, children, className }: { title: string; description?: ReactNode; children: ReactNode; className?: string }) {
  const query = useContext(SettingsSearchContext);
  const named = query.trim() !== "" && matchesSearch(query, title);
  return (
    <section aria-label={title} className={cn("flex flex-col gap-2", query.trim() !== "" && SETTINGS_SEARCH_ACTIVE, className)} data-slot="settings-category">
      <div className="px-1">
        <h3 className="text-sm font-semibold">{title}</h3>
        {description === undefined ? null : <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
      </div>
      {named ? <SettingsSearchContext.Provider value="">{children}</SettingsSearchContext.Provider> : children}
    </section>
  );
}

export function SettingsGroup({ children, className, label }: { children: ReactNode; className?: string; label?: string }) {
  return (
    <div role="group" aria-label={label} className={cn("overflow-hidden rounded-xl border bg-card text-card-foreground divide-y", className)} data-slot="settings-group">
      {children}
    </div>
  );
}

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
  htmlFor?: string;
  children?: ReactNode;
  below?: ReactNode;
  invalid?: boolean;
  className?: string;
}) {
  const query = useContext(SettingsSearchContext);
  if (!matchesSearch(query, label, description)) return null;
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

export function SettingsFact({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <SettingsRow label={label}>
      <span className="text-sm text-muted-foreground">{children}</span>
    </SettingsRow>
  );
}
