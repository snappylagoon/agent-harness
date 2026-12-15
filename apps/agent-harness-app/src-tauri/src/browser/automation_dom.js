// Native-owned constant, executed only on the originally retained node in a
// no-universal-access isolated world. Arguments are data, never source text.
function(kind, text, origins, deadlineAt, nativeInterior) {
  "use strict";
  const node = this, doc = document;
  const apply = Reflect.apply;
  const descriptor = Object.getOwnPropertyDescriptor;
  const get = (prototype, key, receiver) => apply(descriptor(prototype, key).get, receiver, []);
  const invoke = (prototype, key, receiver, args) => apply(descriptor(prototype, key).value, receiver, args);
  const result = (status, code, mutated) => ({ status, code, mutated });
  let mutated = false;
  const connected = () => get(Node.prototype, "isConnected", node)
    && get(Node.prototype, "ownerDocument", node) === doc
    && invoke(Node.prototype, "getRootNode", node, []) === doc;
  const attribute = name => invoke(Element.prototype, "getAttribute", node, [name]);
  const validate = () => {
    if (!connected()) return "stale_element";
    if (Date.now() >= deadlineAt) return "expired";
    if (get(Element.prototype, "namespaceURI", node) !== "http://www.w3.org/1999/xhtml") return "unsupported_target";
    const tag = get(Element.prototype, "localName", node);
    if (tag.includes("-") || attribute("is") !== null) return "unsupported_target";
    if (invoke(Element.prototype, "matches", node, [":disabled"])) return "unsupported_target";
    if (kind === "type") {
      if (tag !== "input" && tag !== "textarea") return "unsupported_target";
      const prototype = tag === "input" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      if (get(prototype, "disabled", node) || get(prototype, "readOnly", node)) return "unsupported_target";
      if (tag === "input" && !["text", "search", "url", "tel"].includes(get(prototype, "type", node))) return "unsupported_target";
    } else if (kind === "click") {
      if (tag !== "button" && tag !== "a") return "unsupported_target";
      if (tag === "a") {
        const href = get(HTMLAnchorElement.prototype, "href", node);
        const url = new URL(href);
        if (!["http:", "https:"].includes(url.protocol) || (origins !== null && !origins.includes(url.origin))
            || attribute("download") !== null || ![null, "", "_self"].includes(attribute("target"))) return "unsupported_target";
      }
    } else return "unsupported_target";
    const bounds = invoke(Element.prototype, "getBoundingClientRect", node, []);
    const style = getComputedStyle(node);
    if (bounds.width <= 0 || bounds.height <= 0 || style.visibility !== "visible" || style.display === "none" || Number(style.opacity) === 0) return "unsupported_target";
    const x = (bounds.left + bounds.right) / 2, y = (bounds.top + bounds.bottom) / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return "unsupported_target";
    if (x/innerWidth < nativeInterior[0] || y/innerHeight < nativeInterior[1]
        || x/innerWidth >= nativeInterior[2] || y/innerHeight >= nativeInterior[3]) return "unsupported_target";
    const hit = invoke(Document.prototype, "elementFromPoint", doc, [x, y]);
    if (hit !== node && !(hit && invoke(Node.prototype, "contains", node, [hit]))) return "stale_element";
    return null;
  };
  try {
    let failure = validate();
    if (failure) return result("refused", failure, false);
    if (kind === "type") {
      // This is node-bound synthetic DOM insertion, not global keyboard input.
      // Existing/redirected focus cannot choose a different target. No focus or
      // hover event runs before the native setter on the validated original.
      mutated = true;
      const prototype = get(Element.prototype, "localName", node) === "input" ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      const before = get(prototype, "value", node);
      const start = get(prototype, "selectionStart", node), end = get(prototype, "selectionEnd", node);
      if (before.length > 4096 || start === null || end === null || typeof text !== "string" || text.length > 4096) return result("uncertain", "unsupported_target", true);
      invoke(prototype, "setRangeText", node, [text, start, end, "end"]);
      invoke(EventTarget.prototype, "dispatchEvent", node, [new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text })]);
    } else {
      // DOM click does not move a global pointer or promise isTrusted/user
      // activation. No hover/press/release gap can select another node.
      mutated = true;
      invoke(HTMLElement.prototype, "click", node, []);
    }
    failure = validate();
    return failure ? result("uncertain", failure, true) : result("acted", null, true);
  } catch (_) {
    return result(mutated ? "uncertain" : "refused", "unsupported_target", mutated);
  }
}
