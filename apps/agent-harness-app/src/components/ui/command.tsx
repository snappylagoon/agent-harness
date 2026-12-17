import * as React from "react"
import { Command as CommandPrimitive } from "cmdk"
import { cn } from "cn"

import { fadeMask, fadeMaskStyle } from "../../lib/ScrollEdges"
import { useScrollEdges } from "../../lib/useScrollEdges"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  InputGroup,
  InputGroupAddon,
} from "@/components/ui/input-group"
import { SearchIcon, CheckIcon } from "lucide-react"

function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "flex size-full flex-col overflow-hidden rounded-xl! bg-popover p-1 text-popover-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = false,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title?: string
  description?: string
  className?: string
  showCloseButton?: boolean
  children: React.ReactNode
}) {
  return (
    <Dialog {...props}>
      <DialogHeader className="sr-only">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogContent
        className={cn(
          "rounded-xl! p-0",
          className
        )}
        showCloseButton={showCloseButton}
      >
        {children}
      </DialogContent>
    </Dialog>
  )
}

function CommandInput({
  className,
  wrapperClassName,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
  wrapperClassName?: string
}) {
  return (
    <div data-slot="command-input-wrapper" className={cn("p-1 pb-0", wrapperClassName)}>
      <InputGroup className="h-8! rounded-lg! border-input/30 bg-input/30 shadow-none! *:data-[slot=input-group-addon]:pl-2!">
        <CommandPrimitive.Input
          data-slot="command-input"
          className={cn(
            "w-full text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
            className
          )}
          {...props}
        />
        <InputGroupAddon>
          <SearchIcon className="size-4 shrink-0 opacity-50" />
        </InputGroupAddon>
      </InputGroup>
    </div>
  )
}

/** The height of the group heading that is stuck at the top of `list` right now (0 when none is): the top feather must start below it. */
function stuckHeadingHeight(list: HTMLElement): number {
  const top = list.getBoundingClientRect().top
  for (const heading of list.querySelectorAll<HTMLElement>("[cmdk-group-heading]")) {
    const rect = heading.getBoundingClientRect()
    if (rect.height > 0 && rect.top <= top + 1 && rect.bottom > top) {
      return rect.height
    }
  }
  return 0
}

/** The list scrolls under the sticky group headings. Its edges feather like the chat history does (`fadeMask`): the bottom edge while more rows are below, and the rows right under a stuck heading (the heading itself stays clear). */
function CommandList({
  className,
  style,
  onScroll,
  ref: forwardedRef,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
  const { ref, edges, update } = useScrollEdges(true)
  // the caller may hold the list too (the picker scrolls the highlighted row into view): both get the node
  const setRef = React.useCallback((node: HTMLDivElement | null): void => {
    ref.current = node
    if (typeof forwardedRef === "function") {
      forwardedRef(node)
    } else if (forwardedRef) {
      forwardedRef.current = node
    }
  }, [ref, forwardedRef])
  const [inset, setInset] = React.useState(0)
  // the width of the scrollbar: the feather leaves that strip clear (a state set to the same value renders nothing)
  const [gutter, setGutter] = React.useState(0)
  const refresh = React.useCallback((): void => {
    update()
    if (ref.current !== null) {
      setInset(stuckHeadingHeight(ref.current))
      setGutter(ref.current.offsetWidth - ref.current.clientWidth)
    }
  }, [ref, update])
  // the stuck heading changes with the scroll position and with the rows that match: measure again after each render (a state set to the same value renders nothing)
  React.useEffect(refresh)
  const mask = fadeMaskStyle(fadeMask(edges, undefined, edges.top ? inset : 0), gutter)
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      ref={setRef}
      data-fade-top={edges.top ? "" : undefined}
      data-fade-bottom={edges.bottom ? "" : undefined}
      onScroll={(event) => {
        onScroll?.(event)
        refresh()
      }}
      style={mask === undefined ? style : { ...style, ...mask }}
      className={cn(
        "no-scrollbar max-h-72 scroll-py-1 scroll-pt-(--command-heading-height) scroll-pb-6 [--command-heading-height:calc(var(--spacing)*7)] overflow-x-hidden overflow-y-auto outline-none",
        className
      )}
      {...props}
    />
  )
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn("py-6 text-center text-sm", className)}
      {...props}
    />
  )
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "overflow-clip p-1 text-foreground **:[[cmdk-group-heading]]:sticky **:[[cmdk-group-heading]]:top-0 **:[[cmdk-group-heading]]:z-10 **:[[cmdk-group-heading]]:flex **:[[cmdk-group-heading]]:h-(--command-heading-height) **:[[cmdk-group-heading]]:items-center **:[[cmdk-group-heading]]:bg-popover **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn("-mx-1 h-px bg-border", className)}
      {...props}
    />
  )
}

function CommandItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "group/command-item relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none in-data-[slot=dialog-content]:rounded-lg! data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-muted data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-selected:*:[svg]:text-foreground",
        className
      )}
      {...props}
    >
      {children}
      <CheckIcon className="ml-auto opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100" />
    </CommandPrimitive.Item>
  )
}

function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-data-selected/command-item:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
}
