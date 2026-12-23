import { createContext, useContext } from "react";
import type { ComponentProps } from "react";

import { Message } from "@/components/ui/message";
import { useRowReveal } from "../sidebar/RowReveal";


/** Hides a row's actions at rest where there is a mouse. The version cycle (`data-versions`) is never hidden. */
export const REVEAL_FADE = "flex items-center gap-1 [&>*]:transition-opacity [&>*]:duration-150 [&>*]:ease-out motion-reduce:[&>*]:transition-none [@media(hover:hover)_and_(pointer:fine)]:[&:not([data-reveal=true])>:not([data-versions])]:opacity-0";

const MenuContext = createContext<(open: boolean) => void>(() => undefined);
const RevealContext = createContext(false);

export function useMessageMenu(): (open: boolean) => void {
  return useContext(MenuContext);
}

export function MessageRow({ children, ...props }: ComponentProps<typeof Message>) {
  const reveal = useRowReveal();
  return (
    <MenuContext.Provider value={reveal.onMenuOpenChange}>
      <RevealContext.Provider value={reveal.revealed}>
        <Message {...props} {...reveal.rowProps}>
          {children}
        </Message>
      </RevealContext.Provider>
    </MenuContext.Provider>
  );
}

export function RevealActions({ children }: { children: ComponentProps<"div">["children"] }) {
  const revealed = useContext(RevealContext);
  return (
    <div data-slot="message-actions" data-reveal={revealed} className={REVEAL_FADE}>
      {children}
    </div>
  );
}
