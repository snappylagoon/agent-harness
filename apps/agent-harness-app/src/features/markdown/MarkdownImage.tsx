import { useState } from "react";
import { VisualModal } from "./VisualModal";

export function MarkdownImage({ alt, src }: { alt?: string; src?: string }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const name = alt === undefined || alt === "" ? "no description" : alt;
  const usable = src !== undefined && /^(https?:|blob:)/i.test(src);
  if (!usable) return <span className="text-muted-foreground italic">[image: {name}]</span>;
  return <>
    <button type="button" className="text-muted-foreground underline decoration-dotted underline-offset-4" title={src} aria-label={`View image: ${name}`} onClick={() => { setFailed(false); setOpen(true); }}>[image: {name}]</button>
    <VisualModal type={name} open={open} onOpenChange={setOpen}>{failed ? <p role="alert" className="p-4">This image could not be loaded.</p> : <img src={src} alt={name} referrerPolicy="no-referrer" className="mx-auto max-h-full max-w-full object-contain" onError={() => setFailed(true)} />}</VisualModal>
  </>;
}
