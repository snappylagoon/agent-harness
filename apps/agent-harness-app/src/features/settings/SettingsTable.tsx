import { CircleCheckIcon, CircleMinusIcon, TriangleAlertIcon } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { cn } from "cn";

import { Button } from "@/components/ui/button";
import { Table } from "@/components/ui/table";

import "./settings-table.css";

export function SettingsTable({ columns, actions = false, minWidth = 42, children, className, style, ...props }: ComponentProps<typeof Table> & {
  readonly columns: readonly string[];
  readonly actions?: boolean;
  readonly minWidth?: number;
}) {
  return (
    <Table {...props} className={cn("settings-table table-fixed", className)} data-settings-actions={actions ? "" : undefined} style={{ minWidth: `${minWidth}rem`, ...style }}>
      <colgroup>{columns.map((width, index) => <col key={index} style={{ width }} />)}</colgroup>
      {children}
    </Table>
  );
}

export function SettingsAction({ icon: Icon, label, title, "aria-label": accessibleName = label, ...props }: Omit<ComponentProps<typeof Button>, "children" | "size"> & {
  readonly icon: LucideIcon;
  readonly label: string;
}) {
  return (
    <Button type="button" size="sm" {...props} data-settings-action="" title={title ?? accessibleName} aria-label={accessibleName}>
      <Icon aria-hidden="true" />
      <span data-settings-action-label="">{label}</span>
    </Button>
  );
}

const STATE_ICONS = {
  ok: CircleCheckIcon,
  idle: CircleMinusIcon,
  bad: TriangleAlertIcon,
} as const;

export function SettingsStatus({ label, tone, title, icon: provided }: {
  readonly label: string;
  readonly tone: keyof typeof STATE_ICONS;
  readonly title?: string | undefined;
  readonly icon?: LucideIcon;
}) {
  const Icon = provided ?? STATE_ICONS[tone];
  return (
    <span className="inline-flex max-w-full items-start gap-1.5 text-xs" title={title}>
      <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", tone === "ok" ? "text-emerald-600 dark:text-emerald-400" : tone === "bad" ? "text-destructive" : "text-muted-foreground")} />
      <span>{label}</span>
    </span>
  );
}
