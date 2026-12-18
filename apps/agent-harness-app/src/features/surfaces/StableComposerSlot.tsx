import { memo, useRef } from "react";

import type { ComposerProps } from "../chat/Composer";
import { probeRender } from "../../lib/RenderProbe";
import { ComposerSlot } from "./ComposerSlot";

// The composer of a chat re-rendered on every streamed delta because the chat built new closures for it on each render. This wrapper hands the
// composer FIXED functions (each calls the latest one the chat gave) and renders it again only when a value it shows changes, so a delta of
// the answer does not touch the composer and its chrome (pickers, meter, tooltips).

type Props = ComposerProps;
const sameValues = (before: Props, after: Props): boolean => {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof Props>;
  for (const key of keys) {
    const a = before[key];
    const b = after[key];
    if (typeof a === "function" && typeof b === "function") continue;
    // the ask the model waits on is rebuilt by the chat each render: compare what it says
    if (key === "ask" ? JSON.stringify(a) !== JSON.stringify(b) : !Object.is(a, b)) return false;
  }
  return true;
};

const Composer = memo(function SlotBody(props: Props) {
  probeRender("composer-slot");
  return <ComposerSlot {...props} />;
}, sameValues);

export function StableComposerSlot(props: Props) {
  const latest = useRef(props);
  latest.current = props;
  const fixed = useRef(new Map<string, (...args: unknown[]) => unknown>());
  const given: Record<string, unknown> = { ...props };
  for (const [key, value] of Object.entries(props)) {
    if (typeof value !== "function") continue;
    let proxy = fixed.current.get(key);
    if (proxy === undefined) {
      proxy = (...args: unknown[]) => (latest.current as unknown as Record<string, (...rest: unknown[]) => unknown>)[key]!(...args);
      fixed.current.set(key, proxy);
    }
    given[key] = proxy;
  }
  return <Composer {...(given as Props)} />;
}
