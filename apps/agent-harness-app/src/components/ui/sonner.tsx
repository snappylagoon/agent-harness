"use client"

import { useEffect } from "react"

import { useTheme } from "@/features/theme/ThemeProvider"
import { Toaster as Sonner, type ToasterProps } from "sonner"
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon, XIcon } from "lucide-react"

const INTERACTIVE = "a, button, input, select, textarea, summary, [role=button], [role=link]"

/** Presses the close button of a toast: the one way a toast is dismissed (Sonner owns its exit animation and timers). */
const closeToast = (toast: Element | null): void => {
  toast?.querySelector<HTMLButtonElement>("[data-close-button]")?.click()
}

/**
 * Pressing anywhere on a toast dismisses it, except on a link, button or field inside it. Esc dismisses the toast that has the focus.
 * Listeners on the document, because Sonner renders its toasts itself and offers no per-toast press handler.
 */
function useToastDismissal(): void {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target as Element
      const toast = target.closest("[data-sonner-toast]")
      if (toast === null || toast.getAttribute("data-swiped") === "true") {
        return
      }
      const hit = target.closest(INTERACTIVE)
      if (hit === null || !toast.contains(hit)) {
        closeToast(toast)
      }
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeToast((event.target as Element).closest?.("[data-sonner-toast]") ?? null)
      }
    }
    document.addEventListener("click", onClick)
    document.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("click", onClick)
      document.removeEventListener("keydown", onKey)
    }
  }, [])
}

const Toaster = ({ ...props }: ToasterProps) => {
  const { choice: theme } = useTheme()
  useToastDismissal()

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      closeButton
      icons={{
        close: <XIcon className="size-3" />,
        success: (
          <CircleCheckIcon className="size-4" />
        ),
        info: (
          <InfoIcon className="size-4" />
        ),
        warning: (
          <TriangleAlertIcon className="size-4" />
        ),
        error: (
          <OctagonXIcon className="size-4" />
        ),
        loading: (
          <Loader2Icon className="size-4 animate-spin" />
        ),
      }}
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--border-radius": "var(--radius)",
        } as React.CSSProperties
      }
      toastOptions={{
        closeButtonAriaLabel: "Dismiss",
        classNames: {
          toast: "cn-toast cursor-pointer",
          closeButton: "cn-toast-close !border-border !bg-popover !text-popover-foreground hover:!bg-muted",
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
