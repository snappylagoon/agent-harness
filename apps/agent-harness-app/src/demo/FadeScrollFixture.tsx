import { useState } from "react";
import { createRoot } from "react-dom/client";

import { MessageScrollerContent, MessageScrollerItem } from "@/components/ui/message-scroller";
import { TranscriptScroller } from "../features/chat/TranscriptScroller";
import "../index.css";

// DEMO ONLY (see fade-fixture.html): the real chat history scroller, fed with fixed messages. `?theme=dark` switches the theme; the button adds a line, like streamed text.
if (new URLSearchParams(window.location.search).get("theme") === "dark") {
  document.documentElement.classList.add("dark");
}

const MESSAGES = Array.from({ length: 60 }, (_, index) => ({ id: `m${index}`, text: `Message ${index + 1}. ${"The feather fades the edge only while there is more to read. ".repeat(1 + (index % 3))}` }));

function Fixture() {
  const [extra, setExtra] = useState(0);
  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col bg-background text-foreground">
      <button type="button" data-testid="grow" className="border p-1 text-xs" onClick={() => setExtra((count) => count + 1)}>Add a line ({extra})</button>
      <div className="min-h-0 flex-1">
        <TranscriptScroller>
          <MessageScrollerContent className="px-4 py-6">
            {[...MESSAGES, ...Array.from({ length: extra }, (_, index) => ({ id: `x${index}`, text: `Added line ${index + 1}` }))].map((message) => (
              <MessageScrollerItem key={message.id} messageId={message.id} className="rounded-md border bg-card p-3 text-sm">{message.text}</MessageScrollerItem>
            ))}
          </MessageScrollerContent>
        </TranscriptScroller>
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root !== null) {
  createRoot(root).render(<Fixture />);
}
