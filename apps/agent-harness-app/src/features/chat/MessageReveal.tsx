import { createContext, useContext } from "react";
import type { ComponentProps } from "react";

import { Message } from "@/components/ui/message";
import { useRowReveal } from "../sidebar/RowReveal";


export const REVEAL_FADE = "flex items-center gap-1 opacity-0 transition-opacity duration-150 ease-out data-[reveal=true]:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100 [@media(pointer:coarse)]:opacity-100";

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
