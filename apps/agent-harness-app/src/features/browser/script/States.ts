/**
 * States: the state flags a snapshot line shows, read from native properties and ARIA attributes. A password value is never returned.
 *
 * Exports: `REDACTED_VALUE`, `ElementStates`, `isDisabled`, `checkedState`, `expandedState`, `selectedState`, `isReadOnly`, `isRequired`,
 * `valueOf`, `isInvalid`, `pressedState`, `readStates(el)`.
 */
import { control, getAttribute, hasAttribute, localName, NodeKind, nodeType } from "./Primordials";
import { flatChildren, flatParent } from "./Visibility";
import { roleOf } from "./Roles";

export const REDACTED_VALUE = "[redacted]";
export type Tristate = boolean | "mixed";

export interface ElementStates {
  readonly disabled: boolean;
  readonly checked: Tristate | null;
  readonly expanded: boolean | null;
  readonly selected: boolean | null;
  readonly readonly: boolean;
  readonly required: boolean;
  readonly value: string | null;
  readonly invalid: boolean;
  readonly pressed: Tristate | null;
}

const DISABLEABLE = new Set(["button", "input", "select", "textarea", "optgroup", "option", "fieldset"]);
const CHECKABLE_ROLES = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
const VALUE_TAGS = new Set(["input", "textarea", "select"]);
const VALIDATED_TAGS = new Set(["input", "textarea", "select"]);

const aria = (element: Element, name: string): string | null => getAttribute(element, name)?.trim().toLowerCase() ?? null;
const ariaBoolean = (element: Element, name: string): boolean | null => {
  const value = aria(element, name);
  return value === "true" ? true : value === "false" ? false : null;
};
const ariaTristate = (element: Element, name: string): Tristate | null => (aria(element, name) === "mixed" ? "mixed" : ariaBoolean(element, name));
const elementOf = (node: Node | null): Element | null => (node !== null && nodeType(node) === NodeKind.Element ? (node as Element) : null);

/** Disabled by its own attribute, by an ancestor fieldset (outside that fieldset's first legend), by a disabled optgroup, or by `aria-disabled` on it or an ancestor. */
export function isDisabled(element: Element): boolean {
  if (DISABLEABLE.has(localName(element)) && hasAttribute(element, "disabled")) return true;
  let previous: Element = element;
  for (let parent = elementOf(flatParent(element)); parent !== null; previous = parent, parent = elementOf(flatParent(parent))) {
    if (aria(parent, "aria-disabled") === "true") return true;
    const tag = localName(parent);
    if (tag === "optgroup" && hasAttribute(parent, "disabled")) return true;
    if (tag === "fieldset" && hasAttribute(parent, "disabled")) {
      const legend = flatChildren(parent).find((child) => nodeType(child) === NodeKind.Element && localName(child) === "legend");
      if (legend === undefined || !isInFirstLegend(legend as Element, element, previous)) return true;
    }
  }
  return aria(element, "aria-disabled") === "true";
}

function isInFirstLegend(legend: Element, element: Element, childOfFieldset: Element): boolean {
  return childOfFieldset === legend || element === legend;
}

/** true / false / "mixed" for a checkbox, radio or checkable ARIA role; null for anything else. */
export function checkedState(element: Element): Tristate | null {
  if (localName(element) === "input") {
    const type = (control<string>(element, "type") ?? "").toLowerCase();
    if (type === "checkbox") return control<boolean>(element, "indeterminate") === true ? "mixed" : control<boolean>(element, "checked") === true;
    if (type === "radio") return control<boolean>(element, "checked") === true;
  }
  const role = roleOf(element);
  return role !== null && CHECKABLE_ROLES.has(role) ? ariaTristate(element, "aria-checked") ?? false : null;
}

export function expandedState(element: Element): boolean | null {
  if (localName(element) === "details") return control<boolean>(element, "open") === true || hasAttribute(element, "open");
  return ariaBoolean(element, "aria-expanded");
}

export function selectedState(element: Element): boolean | null {
  if (localName(element) === "option") return control<boolean>(element, "selected") === true;
  return ariaBoolean(element, "aria-selected");
}

export function isReadOnly(element: Element): boolean {
  const tag = localName(element);
  if (tag === "input" || tag === "textarea") return control<boolean>(element, "readOnly") === true || hasAttribute(element, "readonly");
  return ariaBoolean(element, "aria-readonly") === true;
}

export function isRequired(element: Element): boolean {
  if (VALIDATED_TAGS.has(localName(element)) && hasAttribute(element, "required")) return true;
  return ariaBoolean(element, "aria-required") === true;
}

/** The value of an input, textarea or select; a password field answers `REDACTED_VALUE`; null for other elements. */
export function valueOf(element: Element): string | null {
  const tag = localName(element);
  if (!VALUE_TAGS.has(tag)) return null;
  if (tag === "input" && (control<string>(element, "type") ?? "").toLowerCase() === "password") return REDACTED_VALUE;
  return control<string>(element, "value") ?? null;
}

/** `aria-invalid` other than false, or a form control whose constraint validation fails. */
export function isInvalid(element: Element): boolean {
  const flag = aria(element, "aria-invalid");
  if (flag !== null) return flag !== "false";
  if (!VALIDATED_TAGS.has(localName(element))) return false;
  return control<{ valid?: boolean }>(element, "validity")?.valid === false;
}

export function pressedState(element: Element): Tristate | null {
  return ariaTristate(element, "aria-pressed");
}

export function readStates(element: Element): ElementStates {
  return {
    disabled: isDisabled(element), checked: checkedState(element), expanded: expandedState(element), selected: selectedState(element), readonly: isReadOnly(element),
    required: isRequired(element), value: valueOf(element), invalid: isInvalid(element), pressed: pressedState(element),
  };
}
