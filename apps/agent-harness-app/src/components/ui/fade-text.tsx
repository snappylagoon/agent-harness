import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { ComponentPropsWithoutRef } from "react";
import { cn } from "cn";
import "./fade-text.css";

/** Fade only overflowing text; measure both the available space and the unconstrained label. */
export const FadeText = forwardRef<HTMLSpanElement, ComponentPropsWithoutRef<"span">>(function FadeText({ children, className, ...props }, ref) {
  const outer = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(false);
  useImperativeHandle(ref, () => outer.current!, []);
  useLayoutEffect(() => {
    const node = outer.current, text = inner.current;
    if (node === null || text === null) return;
    let live = true;
    const measure = () => { if (live) setOverflow(node.clientWidth > 0 && text.scrollWidth > node.clientWidth + 0.5); };
    const observer = new ResizeObserver(measure);
    observer.observe(node); observer.observe(text);
    measure();
    void document.fonts?.ready.then(measure);
    return () => { live = false; observer.disconnect(); };
  }, [children]);
  return <span ref={outer} data-slot="fade-text" {...props} data-overflow={overflow} className={cn("fade-text", className)}><span ref={inner} className="fade-text-content">{children}</span></span>;
});
