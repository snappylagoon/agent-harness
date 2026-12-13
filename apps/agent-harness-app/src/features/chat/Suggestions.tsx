import { Button } from "@/components/ui/button";

// The Suggestion pattern (Buttons): a few ways to start an empty session. A click sends the text as the first message.

export const SUGGESTIONS: readonly string[] = ["What can you help me with?", "Summarise what you know about this project", "Write a short plan for my next task"];

export function Suggestions({ disabled, onPick }: { disabled: boolean; onPick: (text: string) => void }) {
  return (
    <div className="flex flex-col items-center gap-3 py-8 text-center">
      <p className="text-sm text-muted-foreground">No messages yet. Say something below.</p>
      <div className="flex flex-wrap justify-center gap-2" role="group" aria-label="Suggestions">
        {SUGGESTIONS.map((text) => (
          <Button key={text} variant="outline" size="sm" disabled={disabled} onClick={() => onPick(text)}>
            {text}
          </Button>
        ))}
      </div>
    </div>
  );
}
