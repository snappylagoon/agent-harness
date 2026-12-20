import { memo, useRef } from "react";

import type { ComposerProps } from "../chat/Composer";
import { probeRender } from "../../lib/RenderProbe";
import { ComposerSlot } from "./ComposerSlot";


type Props = ComposerProps;
const sameValues = (before: Props, after: Props): boolean => {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof Props>;
  for (const key of keys) {
    const a = before[key];
    const b = after[key];
    if (typeof a === "function" && typeof b === "function") continue;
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
