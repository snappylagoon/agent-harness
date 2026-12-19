import type { ReactNode } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCopied } from "../../lib/UseCopied";

/** Header stays outside the horizontal scroll container so it sticks to the transcript viewport. */
export function RichBlock({ type, copyText, transparent = false, children }: { type: string; copyText: () => string; transparent?: boolean; children: ReactNode }) {
  const { copied, copy } = useCopied();
  return <section data-slot="markdown-rich-block" data-type={type} className="relative mb-2! min-w-0">
    <div data-slot="markdown-block-header" className={`sticky top-0 z-10 flex items-center justify-between gap-2 rounded-t-md px-2 py-1 text-xs text-muted-foreground ${transparent ? "bg-transparent" : "bg-muted"}`}>
      <span className="truncate font-mono">{type}</span>
      <Button type="button" variant="ghost" size="icon-xs" aria-label={copied ? `Copied ${type}` : `Copy ${type}`} title={copied ? "Copied" : "Copy"} onClick={() => void copy(copyText())}>{copied ? <CheckIcon /> : <CopyIcon />}</Button>
    </div>
    {children}
  </section>;
}
