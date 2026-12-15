/**
 * Actionability: the checks an element passes before an action touches it (the Playwright model). The loop re-tries a transient failure until the
 * request deadline, then refuses with the code of the last failure, so the agent learns why ("occluded by button 'Accept'"), not just "timeout".
 *
 * Checks run in this order, filtered by what the kind needs (`checksFor`):
 *   attached -> visible -> scrolled_into_view -> stable (rect equal over 2 frames) -> enabled -> receives_events
 *
 * Phases (`nextActionability`, pure; terminal phases absorb stale events):
 *   checking(c) --passed--> checking(next) | passed
 *   checking(stable) --frame(rect equal)--> checking(stable, frames+1) | next; --frame(rect moved)--> checking(stable, frames 0)
 *   checking(c) --failed(retry)--> checking(c) (the failure is remembered)
 *   checking(c) --failed(final)--> refused(code)
 *   checking(c) --deadline--> timed_out(last failure, else `timeout`)
 *   checking(c) --cancel--> refused(cancelled)
 *
 * Result codes come from `BrowserDriverResultCode`; `detail` (a local, free-text addition such as the covering element) never crosses the wire contract.
 * `strictLegacy` re-creates the refusals of the Windows CDP path (`automation_dom.js`): custom elements, XHTML only, text/search/url/tel inputs,
 * `button` / http(s) `a` without download or target, centre inside the viewport interior, and a full revalidation after the act.
 *
 * Exports: `ActionabilityCheck`, `STABLE_FRAMES`, `checksFor`, `ActionabilityState`, `ActionabilityEvent`, `startActionability`, `nextActionability`,
 * `ActResult`, `failure`, `ActionEnv`, `ActionOptions`, `legacyRefusal`, `kindRefusal`, `runActionability`, `pointIn`, `describeElement`, `isTypeable`.
 */
import { BROWSER_CONTROLLER_LIMITS } from "@agent-harness/protocol/BrowserAutomation";
import { BROWSER_DRIVER_RESULT_CODE_MAP, BrowserDriverActionKind, BrowserDriverResultCode, BrowserDriverStatus, type BrowserDriverActRequest, type BrowserDriverPoint, type BrowserDriverResult } from "@agent-harness/protocol/BrowserDriverScript";
import { control, getAttribute, hasAttribute, isConnected, localName, namespaceURI, now } from "./Primordials";
import { accessibleName, roleOf } from "./Roles";
import { isDisabled, isReadOnly } from "./States";
import { elementRect, hitTarget, isInFlatSubtree, isVisible, viewportSize, type Rect } from "./Visibility";

export const ActionabilityCheck = { Attached: "attached", Visible: "visible", ScrolledIntoView: "scrolled_into_view", Stable: "stable", Enabled: "enabled", ReceivesEvents: "receives_events" } as const;
export type ActionabilityCheck = typeof ActionabilityCheck[keyof typeof ActionabilityCheck];
export const ActionabilityPhase = { Checking: "checking", Passed: "passed", Refused: "refused", TimedOut: "timed_out" } as const;

/** Equal consecutive rects needed before an element counts as stable. */
export const STABLE_FRAMES = 2;
const XHTML = "http://www.w3.org/1999/xhtml";
const FRAME_FALLBACK_MS = 100;

const A = ActionabilityCheck;
const K = BrowserDriverActionKind;
const POINTER_PLAN: readonly ActionabilityCheck[] = [A.Attached, A.Visible, A.ScrolledIntoView, A.Stable, A.Enabled, A.ReceivesEvents];
const PLANS: Readonly<Record<BrowserDriverActionKind, readonly ActionabilityCheck[]>> = {
  [K.Click]: POINTER_PLAN,
  [K.Check]: POINTER_PLAN,
  [K.Drag]: POINTER_PLAN,
  [K.Hover]: [A.Attached, A.Visible, A.ScrolledIntoView, A.Stable, A.ReceivesEvents],
  [K.Type]: [A.Attached, A.Visible, A.Enabled],
  [K.Fill]: [A.Attached, A.Visible, A.Enabled],
  [K.Select]: [A.Attached, A.Visible, A.Enabled],
  [K.Upload]: [A.Attached, A.Enabled],
  [K.Press]: [A.Attached],
  [K.Focus]: [A.Attached],
  [K.Scroll]: [A.Attached],
  [K.Wait]: [],
};
export const checksFor = (kind: BrowserDriverActionKind): readonly ActionabilityCheck[] => PLANS[kind];

type Failure = { readonly code: BrowserDriverResultCode; readonly detail?: string };
export type ActionabilityState =
  | { readonly phase: typeof ActionabilityPhase.Checking; readonly check: ActionabilityCheck; readonly queue: readonly ActionabilityCheck[]; readonly stableFrames: number; readonly last: Failure | null }
  | { readonly phase: typeof ActionabilityPhase.Passed }
  | ({ readonly phase: typeof ActionabilityPhase.Refused } & Failure)
  | ({ readonly phase: typeof ActionabilityPhase.TimedOut } & Failure);
export type ActionabilityEvent =
  | { readonly kind: "passed" }
  | { readonly kind: "frame"; readonly rectEqual: boolean }
  | { readonly kind: "failed"; readonly code: BrowserDriverResultCode; readonly detail?: string; readonly retry: boolean }
  | { readonly kind: "deadline" }
  | { readonly kind: "cancel" };

const enter = (plan: readonly ActionabilityCheck[], last: Failure | null = null): ActionabilityState => {
  const [check, ...queue] = plan;
  return check === undefined ? { phase: ActionabilityPhase.Passed } : { phase: ActionabilityPhase.Checking, check, queue, stableFrames: 0, last };
};
export const startActionability = (kind: BrowserDriverActionKind): ActionabilityState => enter(checksFor(kind));

export function nextActionability(state: ActionabilityState, event: ActionabilityEvent): ActionabilityState {
  if (state.phase !== ActionabilityPhase.Checking) return state;
  switch (event.kind) {
    case "passed":
      return enter(state.queue);
    case "frame": {
      if (state.check !== A.Stable) return state;
      const stableFrames = event.rectEqual ? state.stableFrames + 1 : 0;
      return stableFrames >= STABLE_FRAMES ? enter(state.queue) : { ...state, stableFrames };
    }
    case "failed": {
      const last: Failure = event.detail === undefined ? { code: event.code } : { code: event.code, detail: event.detail };
      return event.retry ? { ...state, stableFrames: 0, last } : { phase: ActionabilityPhase.Refused, ...last };
    }
    case "deadline":
      return { phase: ActionabilityPhase.TimedOut, ...(state.last ?? { code: BrowserDriverResultCode.Timeout }) };
    case "cancel":
      return { phase: ActionabilityPhase.Refused, code: BrowserDriverResultCode.Cancelled };
  }
}

/** A result plus an optional free-text `detail` (local to the script; the host decides whether to show it). */
export type ActResult = BrowserDriverResult & { readonly detail?: string };

export function failure(code: BrowserDriverResultCode, mutated = false, detail?: string): ActResult {
  const status = BROWSER_DRIVER_RESULT_CODE_MAP[code].kind;
  return { status, code, mutated, ...(detail === undefined ? {} : { detail }) } as ActResult;
}
export const success = (mutated: boolean): ActResult => ({ status: BrowserDriverStatus.Ok, mutated });

export interface ActionEnv {
  now(): number;
  /** Resolves on the next animation frame, or after a timer tick when no frame comes (a hidden tab, an engine without rAF). */
  nextFrame(): Promise<void>;
  cancelled?(): boolean;
}
export const REAL_ACTION_ENV: ActionEnv = {
  now,
  nextFrame: () => new Promise<void>((resolve) => {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(finish);
    setTimeout(finish, typeof requestAnimationFrame === "function" ? FRAME_FALLBACK_MS : 16);
  }),
};

export interface ActionOptions {
  /** Re-create the refusals of the Windows CDP path (see the header). Off for the new engine. */
  readonly strictLegacy?: boolean;
  /** Legacy: allowed link origins (null or absent = any). */
  readonly origins?: readonly string[] | null;
  /** Legacy: the viewport fractions [left, top, right, bottom] the click centre must fall in. */
  readonly nativeInterior?: readonly [number, number, number, number];
}

/** Where a pointer lands: `interior` is a fraction (0..1) of the element box; the centre by default. */
export function pointIn(rect: Rect, interior: BrowserDriverPoint | null): { x: number; y: number } {
  const fx = Math.min(1, Math.max(0, interior?.x ?? 0.5));
  const fy = Math.min(1, Math.max(0, interior?.y ?? 0.5));
  return { x: rect.x + rect.width * fx, y: rect.y + rect.height * fy };
}

export const describeElement = (element: Element): string => {
  const role = roleOf(element) ?? localName(element);
  const name = accessibleName(element).slice(0, 80);
  return name === "" ? role : `${role} '${name}'`;
};

const NON_TEXT_INPUTS = new Set(["password", "file", "checkbox", "radio", "button", "submit", "reset", "image", "hidden", "range", "color"]);
const LEGACY_TEXT_INPUTS = new Set(["text", "search", "url", "tel"]);
const isEditableHost = (element: Element): boolean => ["", "true", "plaintext-only"].includes((getAttribute(element, "contenteditable") ?? "false").toLowerCase());
export const inputType = (element: Element): string => (control<string>(element, "type") ?? "text").toLowerCase();

/** An element `type` / `fill` can put text into: a text-like input, a textarea or an editing host. */
export function isTypeable(element: Element): boolean {
  const tag = localName(element);
  if (tag === "textarea") return true;
  if (tag === "input") return !NON_TEXT_INPUTS.has(inputType(element));
  return isEditableHost(element);
}

/** Refusals that hold for every engine. */
export function kindRefusal(element: Element, request: BrowserDriverActRequest): BrowserDriverResultCode | null {
  const tag = localName(element);
  const kind = request.kind;
  if (request.text !== null && request.text.length > BROWSER_CONTROLLER_LIMITS.typeChars) return BrowserDriverResultCode.InvalidRequest;
  if (kind === K.Type || kind === K.Fill) {
    // Password fields are never written (as on the CDP path); neither are file or non-text inputs.
    if (!isTypeable(element)) return BrowserDriverResultCode.UnsupportedKind;
    if ((tag === "input" || tag === "textarea") && isReadOnly(element)) return BrowserDriverResultCode.NotEnabled;
  }
  if (kind === K.Upload && !(tag === "input" && inputType(element) === "file")) return BrowserDriverResultCode.UnsupportedKind;
  if (kind === K.Select && tag !== "select") return BrowserDriverResultCode.UnsupportedKind;
  if (kind === K.Click && tag === "a") {
    const href = (getAttribute(element, "href") ?? "").trim().toLowerCase();
    if (href.startsWith("javascript:") || href.startsWith("data:")) return BrowserDriverResultCode.UnsupportedKind;
  }
  return null;
}

/** The extra refusals of `automation_dom.js` (kind-specific part; the geometry part is in `runActionability`). */
export function legacyRefusal(element: Element, request: BrowserDriverActRequest, options: ActionOptions): BrowserDriverResultCode | null {
  const tag = localName(element);
  if (namespaceURI(element) !== XHTML || tag.includes("-") || hasAttribute(element, "is")) return BrowserDriverResultCode.UnsupportedKind;
  if (request.kind === K.Type) {
    if (tag === "input" ? !LEGACY_TEXT_INPUTS.has(inputType(element)) : tag !== "textarea") return BrowserDriverResultCode.UnsupportedKind;
  } else if (request.kind === K.Click) {
    if (tag !== "button" && tag !== "a") return BrowserDriverResultCode.UnsupportedKind;
    if (tag === "a") {
      let url: URL;
      try {
        url = new URL((element as HTMLAnchorElement).href);
      } catch {
        return BrowserDriverResultCode.UnsupportedKind;
      }
      const target = getAttribute(element, "target");
      if (!["http:", "https:"].includes(url.protocol) || (options.origins != null && !options.origins.includes(url.origin)) || hasAttribute(element, "download") || ![null, "", "_self"].includes(target)) return BrowserDriverResultCode.UnsupportedKind;
    }
  } else return BrowserDriverResultCode.UnsupportedKind;
  return null;
}

const same = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const centreInView = (element: Element, rect: Rect): boolean => {
  const view = viewportSize(element);
  const centre = pointIn(rect, null);
  return centre.x >= 0 && centre.y >= 0 && centre.x < view.width && centre.y < view.height;
};

type Step = ActionabilityEvent;

function evaluate(check: ActionabilityCheck, element: Element, request: BrowserDriverActRequest, options: ActionOptions, previous: Rect | null): { step: Step; rect: Rect | null } {
  const ok: Step = { kind: "passed" };
  const rect = isConnected(element) ? elementRect(element) : null;
  switch (check) {
    case A.Attached:
      return { step: isConnected(element) ? ok : { kind: "failed", code: BrowserDriverResultCode.Detached, retry: false }, rect };
    case A.Visible:
      return { step: isVisible(element) ? ok : { kind: "failed", code: BrowserDriverResultCode.NotVisible, retry: true }, rect };
    case A.ScrolledIntoView: {
      if (rect === null || centreInView(element, rect)) return { step: ok, rect };
      // The CDP path refuses an off-screen target; the new engine scrolls to it.
      if (options.strictLegacy === true) return { step: { kind: "failed", code: BrowserDriverResultCode.NotVisible, retry: false }, rect };
      (element as HTMLElement).scrollIntoView?.({ block: "center", inline: "center" });
      return { step: ok, rect: elementRect(element) };
    }
    case A.Stable:
      return { step: { kind: "frame", rectEqual: previous !== null && rect !== null && same(previous, rect) }, rect };
    case A.Enabled:
      return { step: isDisabled(element) ? { kind: "failed", code: BrowserDriverResultCode.NotEnabled, retry: true } : ok, rect };
    case A.ReceivesEvents: {
      if (rect === null) return { step: { kind: "failed", code: BrowserDriverResultCode.Detached, retry: false }, rect };
      const centre = pointIn(rect, request.interior);
      const nativeInterior = options.strictLegacy === true ? options.nativeInterior : undefined;
      if (nativeInterior !== undefined) {
        const view = viewportSize(element);
        const fx = centre.x / view.width;
        const fy = centre.y / view.height;
        if (fx < nativeInterior[0] || fy < nativeInterior[1] || fx >= nativeInterior[2] || fy >= nativeInterior[3]) return { step: { kind: "failed", code: BrowserDriverResultCode.NotVisible, retry: false }, rect };
      }
      const hit = hitTarget(element, centre.x, centre.y);
      if (hit !== null && isInFlatSubtree(element, hit)) return { step: ok, rect };
      return { step: { kind: "failed", code: BrowserDriverResultCode.Occluded, retry: true, ...(hit === null ? {} : { detail: `covered by ${describeElement(hit)}` }) }, rect };
    }
  }
}

/** Runs the plan for the request's kind against `element` until it passes, is refused or the deadline (`deadlineAt`, epoch ms) falls. Null when it passed. */
export async function runActionability(element: Element, request: BrowserDriverActRequest, deadlineAt: number, env: ActionEnv, options: ActionOptions = {}): Promise<ActResult | null> {
  const refusal = kindRefusal(element, request) ?? (options.strictLegacy === true ? legacyRefusal(element, request, options) : null);
  if (refusal !== null) return failure(refusal);
  let state = startActionability(request.kind);
  let previous: Rect | null = null;
  while (state.phase === ActionabilityPhase.Checking) {
    if (env.cancelled?.() === true) state = nextActionability(state, { kind: "cancel" });
    else if (env.now() >= deadlineAt) state = nextActionability(state, { kind: "deadline" });
    else {
      const { step, rect } = evaluate(state.check, element, request, options, previous);
      previous = rect;
      state = nextActionability(state, step);
      // A transient failure or a rect still moving waits one frame before the next look.
      if (state.phase === ActionabilityPhase.Checking && (step.kind === "failed" || step.kind === "frame")) await env.nextFrame();
    }
  }
  if (state.phase === ActionabilityPhase.Passed) return null;
  return failure(state.code, false, state.detail);
}
