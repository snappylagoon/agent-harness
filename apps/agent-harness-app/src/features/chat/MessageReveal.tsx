import { createContext, useContext } from "react";
import type { ComponentProps } from "react";

import { Message } from "@/components/ui/message";
import { useRowReveal } from "../sidebar/RowReveal";

// The actions under a message are shown only while its row is hovered, has keyboard focus, or one of its menus/popovers is open (the message
// options). This is the sidebar's reveal (`features/sidebar/RowReveal.ts`, state machine `ProjectRowState.ts`: rest, hover, focus, menu), not a
// second mechanism: `MessageRow` runs it for one message, `RevealActions` fades the actions from its `data-reveal`, and a popover tells the row it is
// open through `useMessageMenu`. The actions keep their space (opacity only), so the row never changes height; where there is no hover (touch)
// they are always visible.

/** The fade of the actions: hidden at rest, shown by `data-reveal`, always shown where there is no hover. */
export const REVEAL_FADE = "flex items-center gap-1 opacity-0 transition-opacity duration-150 ease-out data-[reveal=true]:opacity-100 motion-reduce:transition-none [@media(hover:none)]:opacity-100 [@media(pointer:coarse)]:opacity-100";

const MenuContext = createContext<(open: boolean) => void>(() => undefined);
const RevealContext = createContext(false);

/** For a menu or popover of the row's actions: call it with its open state so the actions stay while it is open. */
export function useMessageMenu(): (open: boolean) => void {
  return useContext(MenuContext);
}

/** One message with its reveal state; what it holds (`RevealActions`, the options popover) reads it from here. */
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

/** The actions of the message, faded in and out by its row. */
export function RevealActions({ children }: { children: ComponentProps<"div">["children"] }) {
  const revealed = useContext(RevealContext);
  return (
    <div data-slot="message-actions" data-reveal={revealed} className={REVEAL_FADE}>
      {children}
    </div>
  );
}
