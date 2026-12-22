import { cn } from "cn"

import { Button } from "@/components/ui/button"

export type PillTab<T extends string> = { readonly value: T; readonly label: string }

/** The one look of a row of tabs: a pill each, the open one filled. Use it for tabs that switch a page or a dialog into another part. */
function PillTabs<T extends string>({
  label,
  value,
  onValueChange,
  tabs,
  className,
}: {
  readonly label: string
  readonly value: T
  readonly onValueChange: (value: T) => void
  readonly tabs: readonly PillTab<T>[]
  readonly className?: string
}) {
  return (
    <div role="group" aria-label={label} data-slot="pill-tabs" className={cn("flex flex-wrap gap-1", className)}>
      {tabs.map((tab) => (
        <Button
          key={tab.value}
          type="button"
          variant={tab.value === value ? "default" : "outline"}
          aria-pressed={tab.value === value}
          aria-label={tab.label}
          onClick={() => {
            if (tab.value !== value) onValueChange(tab.value)
          }}
        >
          {tab.label}
        </Button>
      ))}
    </div>
  )
}

export { PillTabs }
