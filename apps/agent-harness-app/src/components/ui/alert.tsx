import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { XIcon } from "lucide-react"
import { cn } from "cn"

import { Button } from "@/components/ui/button"

const alertVariants = cva(
  "group/alert relative grid w-full gap-0.5 rounded-lg border px-2.5 py-2 text-left text-sm has-data-[slot=alert-action]:relative has-data-[slot=alert-action]:pr-18 has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-2 *:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current *:[svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground",
        destructive:
          "bg-card text-destructive *:data-[slot=alert-description]:text-destructive/90 *:[svg]:text-current",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

const INTERACTIVE = "a, button, input, select, textarea, summary, [role=button], [role=link]"

/**
 * With `onDismiss` the alert can be closed: by its close button, or by pressing the alert itself (a press on a link, button or field inside
 * it does not count). Without it the alert states a condition that is still true and stays.
 */
function Alert({
  className,
  variant,
  onDismiss,
  children,
  onClick,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants> & { onDismiss?: () => void }) {
  return (
    <div
      data-slot="alert"
      role="alert"
      data-dismissible={onDismiss === undefined ? undefined : ""}
      className={cn(alertVariants({ variant }), onDismiss !== undefined && "cursor-pointer pr-10", className)}
      onClick={(event) => {
        onClick?.(event)
        if (onDismiss === undefined || event.defaultPrevented) {
          return
        }
        const hit = (event.target as Element).closest(INTERACTIVE)
        if (hit === null || !event.currentTarget.contains(hit)) {
          onDismiss()
        }
      }}
      {...props}
    >
      {children}
      {onDismiss === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss alert"
          className="absolute top-1.5 right-1.5 text-current"
          onClick={onDismiss}
        >
          <XIcon />
        </Button>
      )}
    </div>
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "font-medium group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "text-sm text-balance text-muted-foreground md:text-pretty [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-4",
        className
      )}
      {...props}
    />
  )
}

function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-action"
      className={cn("absolute top-2 right-2", className)}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription, AlertAction }
