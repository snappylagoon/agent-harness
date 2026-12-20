(() => {
  var BrowserDriverActionKind = { Click: "click", Hover: "hover", Type: "type", Fill: "fill", Select: "select", Check: "check", Press: "press", Scroll: "scroll", Drag: "drag", Upload: "upload", Focus: "focus", Wait: "wait" };
  var BrowserDriverStatus = { Ok: "ok", Refused: "refused", Uncertain: "uncertain" };
  var BrowserDriverResultCode = { StaleElement: "stale_element", NotFound: "not_found", Detached: "detached", NotVisible: "not_visible", NotEnabled: "not_enabled", Occluded: "occluded", NotStable: "not_stable", UnsupportedKind: "unsupported_kind", InvalidRequest: "invalid_request", Timeout: "timeout", OutcomeUnknown: "outcome_unknown", Cancelled: "cancelled" };
  var BROWSER_DRIVER_CODE_STATUS = {
    [BrowserDriverResultCode.StaleElement]: BrowserDriverStatus.Refused,
    [BrowserDriverResultCode.NotFound]: BrowserDriverStatus.Refused,
    [BrowserDriverResultCode.Detached]: BrowserDriverStatus.Refused,
    [BrowserDriverResultCode.NotVisible]: BrowserDriverStatus.Refused,
    [BrowserDriverResultCode.NotEnabled]: BrowserDriverStatus.Refused,
    [BrowserDriverResultCode.Occluded]: BrowserDriverStatus.Refused,
    [BrowserDriverResultCode.NotStable]: BrowserDriverStatus.Refused,
    [BrowserDriverResultCode.UnsupportedKind]: BrowserDriverStatus.Refused,
    [BrowserDriverResultCode.InvalidRequest]: BrowserDriverStatus.Refused,
    [BrowserDriverResultCode.Timeout]: BrowserDriverStatus.Uncertain,
    [BrowserDriverResultCode.OutcomeUnknown]: BrowserDriverStatus.Uncertain,
    [BrowserDriverResultCode.Cancelled]: BrowserDriverStatus.Uncertain
  };
  var BROWSER_DRIVER_TEXT_MAX_CHARS = 4096;
  var BROWSER_DRIVER_TEXT_KINDS = [BrowserDriverActionKind.Type, BrowserDriverActionKind.Fill, BrowserDriverActionKind.Select, BrowserDriverActionKind.Press];
  var BROWSER_DRIVER_LIMITS = { snapshotNodes: 500, snapshotTextChars: 20000, actionDurationMs: 30000 };
  var BrowserDriverCommand = { Hello: "hello", Snapshot: "snapshot", Act: "act", Read: "read", Grep: "grep", Settle: "settle", FrameHello: "frame_hello" };
  var BROWSER_DRIVER_BRIDGE_VERSION = 1;
  var BROWSER_DRIVER_GLOBAL_KEY = "agent-harness.driver";
  var BROWSER_DRIVER_INIT_GLOBAL = "__driverInit";
  var EngineCapability = { TrustedInput: "trusted_input", AxTree: "ax_tree", CrossOriginFrames: "cross_origin_frames", NetworkObserve: "network_observe", Dialogs: "dialogs", Downloads: "downloads", FileUpload: "file_upload", Screenshot: "screenshot" };
  var BrowserOwnerPlatform = { Windows: "windows", Macos: "macos", Linux: "linux" };
  var inPageCapabilities = (hooks) => ({
    [EngineCapability.TrustedInput]: false,
    [EngineCapability.AxTree]: false,
    [EngineCapability.CrossOriginFrames]: false,
    [EngineCapability.NetworkObserve]: false,
    [EngineCapability.Dialogs]: hooks.dialogs,
    [EngineCapability.Downloads]: hooks.downloads,
    [EngineCapability.FileUpload]: false,
    [EngineCapability.Screenshot]: true
  });
  var ENGINE_CAPABILITIES_BY_PLATFORM = {
    [BrowserOwnerPlatform.Windows]: inPageCapabilities({ dialogs: true, downloads: true }),
    [BrowserOwnerPlatform.Macos]: inPageCapabilities({ dialogs: true, downloads: true }),
    [BrowserOwnerPlatform.Linux]: inPageCapabilities({ dialogs: true, downloads: true })
  };

  var apply = Reflect.apply;
  var descriptor = Object.getOwnPropertyDescriptor;
  var proto = (name) => globalThis[name]?.prototype;
  function read(owner, key) {
    const getter = owner === undefined ? undefined : descriptor(owner, key)?.get;
    return getter === undefined ? (target) => target[key] : (target) => apply(getter, target, []);
  }
  function call(owner, key) {
    const method = owner === undefined ? undefined : descriptor(owner, key)?.value;
    if (typeof method === "function")
      return (target, ...args) => apply(method, target, args);
    return (target, ...args) => {
      const fallback = target[key];
      return typeof fallback === "function" ? apply(fallback, target, args) : undefined;
    };
  }
  var NodeKind = { Element: 1, Text: 3, Document: 9, Fragment: 11 };
  var NODE = proto("Node");
  var ELEMENT = proto("Element");
  var nodeType = read(NODE, "nodeType");
  var ownerDocument = read(NODE, "ownerDocument");
  var isConnected = read(NODE, "isConnected");
  var parentNode = read(NODE, "parentNode");
  var childNodes = read(NODE, "childNodes");
  var nodeValue = read(NODE, "nodeValue");
  var textData = read(proto("CharacterData"), "data");
  var getRootNode = call(NODE, "getRootNode");
  var localName = read(ELEMENT, "localName");
  var namespaceURI = read(ELEMENT, "namespaceURI");
  var shadowRoot = read(ELEMENT, "shadowRoot");
  var children = read(proto("ParentNode") ?? ELEMENT, "children");
  var parentElement = read(NODE, "parentElement");
  var getAttribute = call(ELEMENT, "getAttribute");
  var hasAttribute = call(ELEMENT, "hasAttribute");
  var matches = call(ELEMENT, "matches");
  var getBoundingClientRect = call(ELEMENT, "getBoundingClientRect");
  var assignedNodes = call(proto("HTMLSlotElement"), "assignedNodes");
  var defaultView = read(proto("Document"), "defaultView");
  function rootCall(key) {
    const documentFn = call(proto("Document"), key);
    const fragmentOwner = descriptor(proto("ShadowRoot") ?? {}, key) === undefined ? proto("DocumentFragment") : proto("ShadowRoot");
    const fragmentFn = call(fragmentOwner, key);
    return (root, ...args) => (nodeType(root) === NodeKind.Document ? documentFn : fragmentFn)(root, ...args);
  }
  var CONTROL_PROTOS = { input: "HTMLInputElement", textarea: "HTMLTextAreaElement", select: "HTMLSelectElement", option: "HTMLOptionElement", details: "HTMLDetailsElement", fieldset: "HTMLFieldSetElement", button: "HTMLButtonElement" };
  var controlReaders = new Map;
  function control(element, key) {
    const tag = localName(element);
    const protoName = CONTROL_PROTOS[tag];
    if (protoName === undefined)
      return;
    const id = `${protoName}.${key}`;
    let reader = controlReaders.get(id);
    if (reader === undefined) {
      reader = read(proto(protoName), key);
      controlReaders.set(id, reader);
    }
    return reader(element);
  }
  var computedStyle = globalThis.getComputedStyle;
  var getPropertyValue = call(proto("CSSStyleDeclaration"), "getPropertyValue");
  function computedValue(element, property) {
    const view = defaultView(ownerDocument(element) ?? document);
    if (view === null || view === undefined)
      return "";
    const declaration = typeof computedStyle === "function" ? apply(computedStyle, view, [element]) : view.getComputedStyle(element);
    return getPropertyValue(declaration, property) ?? "";
  }
  var dateNow = Date.now;
  var now = () => apply(dateNow, Date, []);
  function randomHex(bytes) {
    const values = new Uint8Array(bytes);
    globalThis.crypto.getRandomValues(values);
    let text = "";
    for (const value of values)
      text += value.toString(16).padStart(2, "0");
    return text;
  }

  function flatChildren(node) {
    if (nodeType(node) === NodeKind.Element) {
      const root = shadowRoot(node);
      if (root)
        return Array.from(childNodes(root));
      if (localName(node) === "slot") {
        const assigned = assignedNodes(node, { flatten: true });
        if (assigned && assigned.length > 0)
          return assigned;
      }
    }
    return Array.from(childNodes(node));
  }
  function flatParent(node) {
    const parent = parentNode(node);
    if (parent !== null && nodeType(parent) === NodeKind.Fragment)
      return parent.host ?? null;
    return parent;
  }
  function isInFlatSubtree(ancestor, node) {
    for (let current = node;current !== null; current = flatParent(current)) {
      if (current === ancestor)
        return true;
    }
    return false;
  }
  function elementRect(element) {
    const rect = getBoundingClientRect(element);
    return { x: rect.x ?? rect.left, y: rect.y ?? rect.top, width: rect.width, height: rect.height };
  }
  function viewportSize(element) {
    const view = defaultView(ownerDocument(element) ?? document);
    return { width: view?.innerWidth ?? 0, height: view?.innerHeight ?? 0 };
  }
  function isRenderedNone(element) {
    return computedValue(element, "display") === "none" || ["hidden", "collapse"].includes(computedValue(element, "visibility"));
  }
  function isVisible(element) {
    if (!isConnected(element))
      return false;
    if (isRenderedNone(element) || computedValue(element, "opacity") === "0")
      return false;
    const check = element.checkVisibility;
    if (typeof check === "function" && !Reflect.apply(check, element, [{ checkVisibilityCSS: true }]))
      return false;
    if (computedValue(element, "display") === "contents")
      return true;
    const rect = elementRect(element);
    return rect.width > 0 && rect.height > 0;
  }
  function hitTarget(element, x, y) {
    const root = getRootNode(element);
    const owner = nodeType(root) === NodeKind.Document || nodeType(root) === NodeKind.Fragment ? root : ownerDocument(element);
    const stack = rootCall("elementsFromPoint")(owner, x, y);
    let top = stack?.[0] ?? rootCall("elementFromPoint")(owner, x, y);
    while (top) {
      const inner = shadowRoot(top);
      const deeper = inner ? rootCall("elementsFromPoint")(inner, x, y)?.[0] ?? rootCall("elementFromPoint")(inner, x, y) : null;
      if (!deeper || deeper === top)
        break;
      top = deeper;
    }
    return top ?? null;
  }
  var NATIVE_CLICKABLE = new Set(["button", "select", "textarea", "summary", "input"]);
  var CLICKABLE_ROLES = new Set(["button", "link", "checkbox", "radio", "tab", "menuitem", "switch", "option"]);
  function looksClickable(element) {
    const tag = localName(element);
    if (NATIVE_CLICKABLE.has(tag) || tag === "a" && hasAttribute(element, "href"))
      return true;
    if (hasAttribute(element, "onclick") || typeof element.onclick === "function")
      return true;
    if (CLICKABLE_ROLES.has((getAttribute(element, "role") ?? "").trim().split(/\s+/)[0] ?? ""))
      return true;
    const tabindex = getAttribute(element, "tabindex");
    if (tabindex !== null && Number.parseInt(tabindex, 10) >= 0)
      return true;
    if (computedValue(element, "cursor") !== "pointer")
      return false;
    const parent = flatParent(element);
    return parent === null || nodeType(parent) !== NodeKind.Element || computedValue(parent, "cursor") !== "pointer";
  }

  var TAG_ROLES = {
    article: "article",
    aside: "complementary",
    button: "button",
    datalist: "listbox",
    dd: "definition",
    dfn: "term",
    details: "group",
    dialog: "dialog",
    dt: "term",
    fieldset: "group",
    figure: "figure",
    footer: "contentinfo",
    form: "form",
    h1: "heading",
    h2: "heading",
    h3: "heading",
    h4: "heading",
    h5: "heading",
    h6: "heading",
    header: "banner",
    hr: "separator",
    li: "listitem",
    main: "main",
    math: "math",
    menu: "list",
    meter: "meter",
    nav: "navigation",
    ol: "list",
    ul: "list",
    optgroup: "group",
    option: "option",
    output: "status",
    p: "paragraph",
    progress: "progressbar",
    section: "region",
    table: "table",
    tbody: "rowgroup",
    thead: "rowgroup",
    tfoot: "rowgroup",
    td: "cell",
    th: "columnheader",
    tr: "row",
    textarea: "textbox",
    caption: "caption",
    blockquote: "blockquote",
    code: "code",
    em: "emphasis",
    strong: "strong",
    sub: "subscript",
    sup: "superscript",
    del: "deletion",
    ins: "insertion",
    dl: "list"
  };
  var INPUT_ROLES = {
    button: "button",
    image: "button",
    reset: "button",
    submit: "button",
    file: "button",
    checkbox: "checkbox",
    radio: "radio",
    range: "slider",
    number: "spinbutton",
    search: "searchbox",
    hidden: null
  };
  var NAME_FROM_CONTENT_ROLES = new Set([
    "button",
    "cell",
    "checkbox",
    "columnheader",
    "gridcell",
    "heading",
    "link",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "radio",
    "row",
    "rowheader",
    "switch",
    "tab",
    "tooltip",
    "treeitem",
    "caption",
    "term",
    "definition"
  ]);
  var INLINE_TAGS = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "i", "kbd", "label", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var"]);
  var LABELABLE = new Set(["input", "select", "textarea", "button", "meter", "progress", "output"]);
  var attr = (element, name) => getAttribute(element, name);
  var normalize = (text) => text.replace(/\s+/g, " ").trim();
  function implicitRole(element) {
    const tag = localName(element);
    if (tag === "a" || tag === "area")
      return hasAttribute(element, "href") ? "link" : null;
    if (tag === "img")
      return attr(element, "alt") === "" ? "presentation" : "img";
    if (tag === "input") {
      const type = (control(element, "type") ?? attr(element, "type") ?? "text").toLowerCase();
      if (type in INPUT_ROLES)
        return INPUT_ROLES[type] ?? null;
      return hasAttribute(element, "list") ? "combobox" : "textbox";
    }
    if (tag === "select") {
      const multiple = control(element, "multiple") === true || hasAttribute(element, "multiple");
      const size = Number.parseInt(attr(element, "size") ?? "1", 10);
      return multiple || size > 1 ? "listbox" : "combobox";
    }
    return TAG_ROLES[tag] ?? null;
  }
  function roleOf(element) {
    const explicit = (attr(element, "role") ?? "").trim().toLowerCase().split(/\s+/)[0];
    return explicit ? explicit : implicitRole(element);
  }
  function byId(element, id) {
    const root = getRootNode(element);
    const found = rootCall("getElementById")(root, id);
    return found ?? null;
  }
  function referenced(element, attribute) {
    return (attr(element, attribute) ?? "").split(/\s+/).filter(Boolean).map((id) => byId(element, id)).filter((found) => found !== null);
  }
  function labelsOf(element) {
    const labels = [];
    const id = attr(element, "id");
    const root = getRootNode(element);
    if (id) {
      for (const label of Array.from(rootCall("querySelectorAll")(root, "label[for]") ?? []))
        if (attr(label, "for") === id)
          labels.push(label);
    }
    for (let parent = flatParent(element);parent !== null; parent = flatParent(parent)) {
      if (nodeType(parent) === NodeKind.Element && localName(parent) === "label" && !labels.includes(parent) && !hasAttribute(parent, "for"))
        labels.push(parent);
    }
    return labels;
  }
  function firstChild(element, tag) {
    for (const child of flatChildren(element))
      if (nodeType(child) === NodeKind.Element && localName(child) === tag)
        return child;
    return null;
  }
  function nativeName(element, walk) {
    const tag = localName(element);
    if (tag === "img" || tag === "area")
      return attr(element, "alt");
    if (tag === "input") {
      const type = (control(element, "type") ?? "text").toLowerCase();
      if (type === "image")
        return attr(element, "alt") || (attr(element, "value") ?? null);
      if (["button", "submit", "reset"].includes(type)) {
        const value = control(element, "value") ?? attr(element, "value");
        if (value)
          return value;
        if (type !== "button")
          return type === "submit" ? "Submit" : "Reset";
      }
    }
    if (LABELABLE.has(tag)) {
      const text = labelsOf(element).map((label) => contentText(label, { visited: walk.visited, skip: element })).filter(Boolean).join(" ");
      if (text)
        return text;
    }
    if (tag === "fieldset") {
      const legend = firstChild(element, "legend");
      return legend ? contentText(legend, walk) : null;
    }
    if (tag === "figure") {
      const caption = firstChild(element, "figcaption");
      return caption ? contentText(caption, walk) : null;
    }
    if (tag === "table") {
      const caption = firstChild(element, "caption");
      return caption ? contentText(caption, walk) : null;
    }
    return null;
  }
  function contentText(element, walk) {
    const parts = [];
    const pieces = (nodes) => {
      for (const node of nodes) {
        if (nodeType(node) === NodeKind.Text)
          parts.push(textData(node) ?? "");
        else if (nodeType(node) === NodeKind.Element) {
          const child = node;
          if (child === walk.skip || hiddenForName(child))
            continue;
          const block = !INLINE_TAGS.has(localName(child));
          const text = computeName(child, { visited: walk.visited, skip: walk.skip }, true);
          parts.push(block ? ` ${text} ` : text);
        }
      }
    };
    pieces(flatChildren(element));
    return normalize(parts.join(""));
  }
  function hiddenForName(element) {
    return attr(element, "aria-hidden") === "true" || hasAttribute(element, "hidden") || isRenderedNone(element);
  }
  function computeName(element, walk, embedded) {
    if (walk.visited.has(element))
      return "";
    walk.visited.add(element);
    try {
      const labelledby = embedded ? [] : referenced(element, "aria-labelledby");
      if (labelledby.length > 0) {
        const text = labelledby.map((target) => target === element ? computeName(target, { visited: new Set, skip: null }, true) : computeName(target, walk, true)).filter(Boolean).join(" ");
        if (text)
          return normalize(text);
      }
      const label = normalize(attr(element, "aria-label") ?? "");
      if (label)
        return label;
      const native = nativeName(element, walk);
      if (native !== null && normalize(native) !== "")
        return normalize(native);
      const role = roleOf(element);
      if (embedded || role !== null && NAME_FROM_CONTENT_ROLES.has(role)) {
        const text = contentText(element, walk);
        if (text)
          return text;
      }
      const title = normalize(attr(element, "title") ?? "");
      if (title)
        return title;
      const tag = localName(element);
      if (tag === "input" || tag === "textarea")
        return normalize(attr(element, "placeholder") ?? "");
      return "";
    } finally {
      walk.visited.delete(element);
    }
  }
  function accessibleName(element) {
    return computeName(element, { visited: new Set, skip: null }, false);
  }

  var REDACTED_VALUE = "[redacted]";
  var DISABLEABLE = new Set(["button", "input", "select", "textarea", "optgroup", "option", "fieldset"]);
  var CHECKABLE_ROLES = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
  var VALUE_TAGS = new Set(["input", "textarea", "select"]);
  var VALIDATED_TAGS = new Set(["input", "textarea", "select"]);
  var aria = (element, name) => getAttribute(element, name)?.trim().toLowerCase() ?? null;
  var ariaBoolean = (element, name) => {
    const value = aria(element, name);
    return value === "true" ? true : value === "false" ? false : null;
  };
  var ariaTristate = (element, name) => aria(element, name) === "mixed" ? "mixed" : ariaBoolean(element, name);
  var elementOf = (node) => node !== null && nodeType(node) === NodeKind.Element ? node : null;
  function isDisabled(element) {
    if (DISABLEABLE.has(localName(element)) && hasAttribute(element, "disabled"))
      return true;
    let previous = element;
    for (let parent = elementOf(flatParent(element));parent !== null; previous = parent, parent = elementOf(flatParent(parent))) {
      if (aria(parent, "aria-disabled") === "true")
        return true;
      const tag = localName(parent);
      if (tag === "optgroup" && hasAttribute(parent, "disabled"))
        return true;
      if (tag === "fieldset" && hasAttribute(parent, "disabled")) {
        const legend = flatChildren(parent).find((child) => nodeType(child) === NodeKind.Element && localName(child) === "legend");
        if (legend === undefined || !isInFirstLegend(legend, element, previous))
          return true;
      }
    }
    return aria(element, "aria-disabled") === "true";
  }
  function isInFirstLegend(legend, element, childOfFieldset) {
    return childOfFieldset === legend || element === legend;
  }
  function checkedState(element) {
    if (localName(element) === "input") {
      const type = (control(element, "type") ?? "").toLowerCase();
      if (type === "checkbox")
        return control(element, "indeterminate") === true ? "mixed" : control(element, "checked") === true;
      if (type === "radio")
        return control(element, "checked") === true;
    }
    const role = roleOf(element);
    return role !== null && CHECKABLE_ROLES.has(role) ? ariaTristate(element, "aria-checked") ?? false : null;
  }
  function expandedState(element) {
    if (localName(element) === "details")
      return control(element, "open") === true || hasAttribute(element, "open");
    return ariaBoolean(element, "aria-expanded");
  }
  function selectedState(element) {
    if (localName(element) === "option")
      return control(element, "selected") === true;
    return ariaBoolean(element, "aria-selected");
  }
  function isReadOnly(element) {
    const tag = localName(element);
    if (tag === "input" || tag === "textarea")
      return control(element, "readOnly") === true || hasAttribute(element, "readonly");
    return ariaBoolean(element, "aria-readonly") === true;
  }
  function isRequired(element) {
    if (VALIDATED_TAGS.has(localName(element)) && hasAttribute(element, "required"))
      return true;
    return ariaBoolean(element, "aria-required") === true;
  }
  function valueOf(element) {
    const tag = localName(element);
    if (!VALUE_TAGS.has(tag))
      return null;
    if (tag === "input" && (control(element, "type") ?? "").toLowerCase() === "password")
      return REDACTED_VALUE;
    return control(element, "value") ?? null;
  }
  function isInvalid(element) {
    const flag = aria(element, "aria-invalid");
    if (flag !== null)
      return flag !== "false";
    if (!VALIDATED_TAGS.has(localName(element)))
      return false;
    return control(element, "validity")?.valid === false;
  }
  function pressedState(element) {
    return ariaTristate(element, "aria-pressed");
  }
  function readStates(element) {
    return {
      disabled: isDisabled(element),
      checked: checkedState(element),
      expanded: expandedState(element),
      selected: selectedState(element),
      readonly: isReadOnly(element),
      required: isRequired(element),
      value: valueOf(element),
      invalid: isInvalid(element),
      pressed: pressedState(element)
    };
  }

  var ActionabilityCheck = { Attached: "attached", Visible: "visible", ScrolledIntoView: "scrolled_into_view", Stable: "stable", Enabled: "enabled", ReceivesEvents: "receives_events" };
  var ActionabilityPhase = { Checking: "checking", Passed: "passed", Refused: "refused", TimedOut: "timed_out" };
  var STABLE_FRAMES = 2;
  var XHTML = "http://www.w3.org/1999/xhtml";
  var FRAME_FALLBACK_MS = 100;
  var A = ActionabilityCheck;
  var K = BrowserDriverActionKind;
  var POINTER_PLAN = [A.Attached, A.Visible, A.ScrolledIntoView, A.Stable, A.Enabled, A.ReceivesEvents];
  var PLANS = {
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
    [K.Wait]: []
  };
  var checksFor = (kind) => PLANS[kind];
  var enter = (plan, last = null) => {
    const [check, ...queue] = plan;
    return check === undefined ? { phase: ActionabilityPhase.Passed } : { phase: ActionabilityPhase.Checking, check, queue, stableFrames: 0, last };
  };
  var startActionability = (kind) => enter(checksFor(kind));
  function nextActionability(state, event) {
    if (state.phase !== ActionabilityPhase.Checking)
      return state;
    switch (event.kind) {
      case "passed":
        return enter(state.queue);
      case "frame": {
        if (state.check !== A.Stable)
          return state;
        const stableFrames = event.rectEqual ? state.stableFrames + 1 : 0;
        return stableFrames >= STABLE_FRAMES ? enter(state.queue) : { ...state, stableFrames };
      }
      case "failed": {
        const last = event.detail === undefined ? { code: event.code } : { code: event.code, detail: event.detail };
        return event.retry ? { ...state, stableFrames: 0, last } : { phase: ActionabilityPhase.Refused, ...last };
      }
      case "deadline":
        return { phase: ActionabilityPhase.TimedOut, ...state.last ?? { code: BrowserDriverResultCode.Timeout } };
      case "cancel":
        return { phase: ActionabilityPhase.Refused, code: BrowserDriverResultCode.Cancelled };
    }
  }
  function failure(code, mutated = false, detail) {
    const status = BROWSER_DRIVER_CODE_STATUS[code];
    return { status, code, mutated, ...detail === undefined ? {} : { detail } };
  }
  var success = (mutated) => ({ status: BrowserDriverStatus.Ok, mutated });
  var REAL_ACTION_ENV = {
    now,
    nextFrame: () => new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done)
          return;
        done = true;
        resolve();
      };
      if (typeof requestAnimationFrame === "function")
        requestAnimationFrame(finish);
      setTimeout(finish, typeof requestAnimationFrame === "function" ? FRAME_FALLBACK_MS : 16);
    })
  };
  function pointIn(rect, interior) {
    const fx = Math.min(1, Math.max(0, interior?.x ?? 0.5));
    const fy = Math.min(1, Math.max(0, interior?.y ?? 0.5));
    return { x: rect.x + rect.width * fx, y: rect.y + rect.height * fy };
  }
  var describeElement = (element) => {
    const role = roleOf(element) ?? localName(element);
    const name = accessibleName(element).slice(0, 80);
    return name === "" ? role : `${role} '${name}'`;
  };
  var NON_TEXT_INPUTS = new Set(["password", "file", "checkbox", "radio", "button", "submit", "reset", "image", "hidden", "range", "color"]);
  var LEGACY_TEXT_INPUTS = new Set(["text", "search", "url", "tel"]);
  var isEditableHost = (element) => ["", "true", "plaintext-only"].includes((getAttribute(element, "contenteditable") ?? "false").toLowerCase());
  var inputType = (element) => (control(element, "type") ?? "text").toLowerCase();
  function isTypeable(element) {
    const tag = localName(element);
    if (tag === "textarea")
      return true;
    if (tag === "input")
      return !NON_TEXT_INPUTS.has(inputType(element));
    return isEditableHost(element);
  }
  function kindRefusal(element, request) {
    const tag = localName(element);
    const kind = request.kind;
    if (request.text !== null && request.text.length > BROWSER_DRIVER_TEXT_MAX_CHARS)
      return BrowserDriverResultCode.InvalidRequest;
    if (kind === K.Type || kind === K.Fill) {
      if (!isTypeable(element))
        return BrowserDriverResultCode.UnsupportedKind;
      if ((tag === "input" || tag === "textarea") && isReadOnly(element))
        return BrowserDriverResultCode.NotEnabled;
    }
    if (kind === K.Upload && !(tag === "input" && inputType(element) === "file"))
      return BrowserDriverResultCode.UnsupportedKind;
    if (kind === K.Select && tag !== "select")
      return BrowserDriverResultCode.UnsupportedKind;
    if (kind === K.Click && tag === "a") {
      const href = (getAttribute(element, "href") ?? "").trim().toLowerCase();
      if (href.startsWith("javascript:") || href.startsWith("data:"))
        return BrowserDriverResultCode.UnsupportedKind;
    }
    return null;
  }
  function legacyRefusal(element, request, options) {
    const tag = localName(element);
    if (namespaceURI(element) !== XHTML || tag.includes("-") || hasAttribute(element, "is"))
      return BrowserDriverResultCode.UnsupportedKind;
    if (request.kind === K.Type) {
      if (tag === "input" ? !LEGACY_TEXT_INPUTS.has(inputType(element)) : tag !== "textarea")
        return BrowserDriverResultCode.UnsupportedKind;
    } else if (request.kind === K.Click) {
      if (tag !== "button" && tag !== "a")
        return BrowserDriverResultCode.UnsupportedKind;
      if (tag === "a") {
        let url;
        try {
          url = new URL(element.href);
        } catch {
          return BrowserDriverResultCode.UnsupportedKind;
        }
        const target = getAttribute(element, "target");
        if (!["http:", "https:"].includes(url.protocol) || options.origins != null && !options.origins.includes(url.origin) || hasAttribute(element, "download") || ![null, "", "_self"].includes(target))
          return BrowserDriverResultCode.UnsupportedKind;
      }
    } else
      return BrowserDriverResultCode.UnsupportedKind;
    return null;
  }
  var same = (a, b) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  var centreInView = (element, rect) => {
    const view = viewportSize(element);
    const centre = pointIn(rect, null);
    return centre.x >= 0 && centre.y >= 0 && centre.x < view.width && centre.y < view.height;
  };
  function evaluate(check, element, request, options, previous) {
    const ok = { kind: "passed" };
    const rect = isConnected(element) ? elementRect(element) : null;
    switch (check) {
      case A.Attached:
        return { step: isConnected(element) ? ok : { kind: "failed", code: BrowserDriverResultCode.Detached, retry: false }, rect };
      case A.Visible:
        return { step: isVisible(element) ? ok : { kind: "failed", code: BrowserDriverResultCode.NotVisible, retry: true }, rect };
      case A.ScrolledIntoView: {
        if (rect === null || centreInView(element, rect))
          return { step: ok, rect };
        if (options.strictLegacy === true)
          return { step: { kind: "failed", code: BrowserDriverResultCode.NotVisible, retry: false }, rect };
        element.scrollIntoView?.({ block: "center", inline: "center" });
        return { step: ok, rect: elementRect(element) };
      }
      case A.Stable:
        return { step: { kind: "frame", rectEqual: previous !== null && rect !== null && same(previous, rect) }, rect };
      case A.Enabled:
        return { step: isDisabled(element) ? { kind: "failed", code: BrowserDriverResultCode.NotEnabled, retry: true } : ok, rect };
      case A.ReceivesEvents: {
        if (rect === null)
          return { step: { kind: "failed", code: BrowserDriverResultCode.Detached, retry: false }, rect };
        const centre = pointIn(rect, request.interior);
        const nativeInterior = options.strictLegacy === true ? options.nativeInterior : undefined;
        if (nativeInterior !== undefined) {
          const view = viewportSize(element);
          const fx = centre.x / view.width;
          const fy = centre.y / view.height;
          if (fx < nativeInterior[0] || fy < nativeInterior[1] || fx >= nativeInterior[2] || fy >= nativeInterior[3])
            return { step: { kind: "failed", code: BrowserDriverResultCode.NotVisible, retry: false }, rect };
        }
        const hit = hitTarget(element, centre.x, centre.y);
        if (hit !== null && isInFlatSubtree(element, hit))
          return { step: ok, rect };
        return { step: { kind: "failed", code: BrowserDriverResultCode.Occluded, retry: true, ...hit === null ? {} : { detail: `covered by ${describeElement(hit)}` } }, rect };
      }
    }
  }
  async function runActionability(element, request, deadlineAt, env, options = {}) {
    const refusal = kindRefusal(element, request) ?? (options.strictLegacy === true ? legacyRefusal(element, request, options) : null);
    if (refusal !== null)
      return failure(refusal);
    let state = startActionability(request.kind);
    let previous = null;
    while (state.phase === ActionabilityPhase.Checking) {
      if (env.cancelled?.() === true)
        state = nextActionability(state, { kind: "cancel" });
      else if (env.now() >= deadlineAt)
        state = nextActionability(state, { kind: "deadline" });
      else {
        const { step, rect } = evaluate(state.check, element, request, options, previous);
        previous = rect;
        state = nextActionability(state, step);
        if (state.phase === ActionabilityPhase.Checking && (step.kind === "failed" || step.kind === "frame"))
          await env.nextFrame();
      }
    }
    if (state.phase === ActionabilityPhase.Passed)
      return null;
    return failure(state.code, false, state.detail);
  }

  var RefPhase = { Live: "live", Stale: "stale" };
  var RefEvent = { Navigated: "navigated", Disconnected: "disconnected", Collected: "collected", Rebound: "rebound" };
  var LIVE = { phase: RefPhase.Live };
  var STALE_CODE = {
    [RefEvent.Navigated]: BrowserDriverResultCode.StaleElement,
    [RefEvent.Disconnected]: BrowserDriverResultCode.Detached,
    [RefEvent.Collected]: BrowserDriverResultCode.NotFound
  };
  function nextRefState(state, event) {
    if (event === RefEvent.Rebound)
      return state.phase === RefPhase.Stale && state.code === BrowserDriverResultCode.StaleElement ? state : LIVE;
    return state.phase === RefPhase.Stale ? state : { phase: RefPhase.Stale, code: STALE_CODE[event] };
  }
  var NAME_LIMIT = 200;
  function sameTagSiblings(element) {
    const parent = parentElement(element);
    if (parent === null)
      return [element];
    return Array.from(children(parent)).filter((sibling) => localName(sibling) === localName(element));
  }
  function fingerprintOf(element) {
    return { role: roleOf(element), name: accessibleName(element).slice(0, NAME_LIMIT), tag: localName(element), index: Math.max(0, sameTagSiblings(element).indexOf(element)) };
  }
  var matchesFingerprint = (element, print) => localName(element) === print.tag && roleOf(element) === print.role && accessibleName(element).slice(0, NAME_LIMIT) === print.name;
  function createRefTable(frameNumber) {
    const entries = new Map;
    const ids = new WeakMap;
    let counter = 0;
    const registry = typeof FinalizationRegistry === "function" ? new FinalizationRegistry((id) => entries.delete(id)) : null;
    const connected = (element) => isConnected(element) && ownerDocument(element) === globalThis.document;
    function rebind(id, entry, old) {
      const document2 = ownerDocument(old) ?? globalThis.document;
      const candidates = Array.from(rootCall("querySelectorAll")(document2, entry.print.tag) ?? []).filter((candidate) => matchesFingerprint(candidate, entry.print));
      const parent = entry.parent?.deref();
      const siblings = parent && connected(parent) ? Array.from(children(parent)).filter((sibling) => localName(sibling) === entry.print.tag) : [];
      const found = siblings[entry.print.index] && matchesFingerprint(siblings[entry.print.index], entry.print) ? siblings[entry.print.index] : candidates.length === 1 ? candidates[0] : null;
      if (found === null || ids.has(found))
        return null;
      ids.set(found, id);
      entry.target = new WeakRef(found);
      entry.parent = parentElement(found) === null ? null : new WeakRef(parentElement(found));
      registry?.register(found, id);
      return found;
    }
    return {
      frameNumber,
      get size() {
        return entries.size;
      },
      refFor(element, print) {
        const known = ids.get(element);
        if (known !== undefined)
          return known;
        counter += 1;
        const id = `f${frameNumber}e${counter}`;
        const parent = parentElement(element);
        ids.set(element, id);
        entries.set(id, { target: new WeakRef(element), state: LIVE, print: print ?? fingerprintOf(element), parent: parent === null ? null : new WeakRef(parent) });
        registry?.register(element, id);
        return id;
      },
      resolveRef(ref) {
        const entry = entries.get(ref);
        if (entry === undefined)
          return { kind: RefPhase.Stale, code: BrowserDriverResultCode.NotFound };
        if (entry.state.phase === RefPhase.Stale && entry.state.code === BrowserDriverResultCode.StaleElement)
          return { kind: RefPhase.Stale, code: entry.state.code };
        const element = entry.target.deref();
        if (element === undefined) {
          entry.state = nextRefState(entry.state, RefEvent.Collected);
          return { kind: RefPhase.Stale, code: entry.state.code };
        }
        if (connected(element)) {
          entry.state = nextRefState(entry.state, RefEvent.Rebound);
          return { kind: RefPhase.Live, element };
        }
        entry.state = nextRefState(entry.state, RefEvent.Disconnected);
        const found = rebind(ref, entry, element);
        if (found === null)
          return { kind: RefPhase.Stale, code: entry.state.code };
        entry.state = nextRefState(entry.state, RefEvent.Rebound);
        return { kind: RefPhase.Live, element: found };
      },
      invalidateAll() {
        for (const entry of entries.values())
          entry.state = nextRefState(entry.state, RefEvent.Navigated);
      },
      stateOf: (ref) => entries.get(ref)?.state ?? null
    };
  }

  var SETTLE_LIMITS = { quietMs: 300, networkQuietMs: 500, capMs: 3000, pollMs: 50 };
  var SettlePhase = { Watching: "watching", Quiet: "quiet", Capped: "capped" };
  function startSettle(at) {
    return { phase: SettlePhase.Watching, startedAt: at, lastMutationAt: at, lastBusyAt: at };
  }
  function nextSettle(state, event, options = {}) {
    if (state.phase !== SettlePhase.Watching)
      return state;
    const quietMs = options.quietMs ?? SETTLE_LIMITS.quietMs;
    const networkQuietMs = options.networkQuietMs ?? SETTLE_LIMITS.networkQuietMs;
    const capMs = options.capMs ?? SETTLE_LIMITS.capMs;
    if (event.kind === "cancelled")
      return { phase: SettlePhase.Capped, startedAt: state.startedAt, endedAt: event.at };
    const lastMutationAt = event.mutated ? event.at : state.lastMutationAt;
    const lastBusyAt = event.inflight > 0 || event.animations > 0 ? event.at : state.lastBusyAt;
    if (event.at - lastMutationAt >= quietMs && event.at - lastBusyAt >= networkQuietMs)
      return { phase: SettlePhase.Quiet, startedAt: state.startedAt, endedAt: event.at };
    if (event.at - state.startedAt >= capMs)
      return { phase: SettlePhase.Capped, startedAt: state.startedAt, endedAt: event.at };
    return { phase: SettlePhase.Watching, startedAt: state.startedAt, lastMutationAt, lastBusyAt };
  }
  var COUNTER_KEY = Symbol.for("agent-harness.browser-driver.inflight");
  function trackNetwork(win = window) {
    const holder = win;
    const known = holder[COUNTER_KEY];
    if (known !== undefined)
      return known;
    const counter = { count: 0 };
    Object.defineProperty(win, COUNTER_KEY, { value: counter, enumerable: false, configurable: false, writable: false });
    const apply = Reflect.apply;
    const scope = win;
    const originalFetch = scope.fetch;
    if (typeof originalFetch === "function") {
      const done = () => {
        counter.count = Math.max(0, counter.count - 1);
      };
      scope.fetch = function(...args) {
        counter.count += 1;
        let pending;
        try {
          pending = apply(originalFetch, this ?? win, args);
        } catch (error) {
          done();
          throw error;
        }
        pending.then(done, done);
        return pending;
      };
    }
    const xhr = scope.XMLHttpRequest?.prototype;
    const originalSend = xhr?.send;
    const originalListen = xhr?.addEventListener;
    if (xhr !== undefined && typeof originalSend === "function" && typeof originalListen === "function") {
      xhr.send = function(...args) {
        counter.count += 1;
        let finished = false;
        const done = () => {
          if (finished)
            return;
          finished = true;
          counter.count = Math.max(0, counter.count - 1);
        };
        apply(originalListen, this, ["loadend", done]);
        try {
          return apply(originalSend, this, args);
        } catch (error) {
          done();
          throw error;
        }
      };
    }
    return counter;
  }
  function createSources(win = window) {
    const counter = trackNetwork(win);
    let dirty = false;
    const observer = new win.MutationObserver(() => {
      dirty = true;
    });
    observer.observe(win.document, { subtree: true, childList: true, attributes: true, characterData: true });
    return {
      mutated() {
        const was = dirty;
        dirty = false;
        return was;
      },
      inflight: () => counter.count,
      animations() {
        const list = win.document.getAnimations?.() ?? [];
        return list.filter((animation) => animation.playState === "running").length;
      },
      dispose: () => observer.disconnect()
    };
  }
  var realSleep = ((setTimer) => (ms) => new Promise((resolve) => setTimer(resolve, ms)))(globalThis.setTimeout);
  var REAL_ENV = { now, sleep: realSleep };
  async function settle(options = {}, env = REAL_ENV, sources) {
    const own = sources ?? createSources();
    let state = startSettle(env.now());
    try {
      while (state.phase === SettlePhase.Watching) {
        await env.sleep(SETTLE_LIMITS.pollMs);
        const at = env.now();
        state = nextSettle(state, env.cancelled?.() === true ? { kind: "cancelled", at } : { kind: "tick", at, mutated: own.mutated(), inflight: own.inflight(), animations: own.animations() }, options);
      }
    } finally {
      if (sources === undefined)
        own.dispose();
    }
    return { settled: state.phase === SettlePhase.Quiet, waitedMs: state.endedAt - state.startedAt };
  }

  var UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
  var apply2 = Reflect.apply;
  var focusFn = typeof HTMLElement === "undefined" ? undefined : HTMLElement.prototype.focus;
  var K2 = BrowserDriverActionKind;
  var fire = (target, event) => target.dispatchEvent(event);
  var focusElement = (element) => {
    if (focusFn !== undefined)
      apply2(focusFn, element, []);
  };
  var BUBBLE_FREE = new Set(["pointerenter", "mouseenter"]);
  function pointerEvent(type, point, extra = {}) {
    const Ctor = type.startsWith("pointer") && typeof PointerEvent === "function" ? PointerEvent : MouseEvent;
    return new Ctor(type, { bubbles: !BUBBLE_FREE.has(type), cancelable: !BUBBLE_FREE.has(type), composed: true, clientX: point.x, clientY: point.y, button: 0, detail: type === "click" ? 1 : 0, ...extra });
  }
  var fireMouse = (target, type, point, extra) => fire(target, pointerEvent(type, point, extra));
  var HOVER_EVENTS = ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointermove", "mousemove"];
  function hover(element, point) {
    for (const type of HOVER_EVENTS)
      fireMouse(element, type, point);
  }
  function clickSequence(element, point) {
    for (const type of ["pointerover", "pointerenter", "mouseover", "mouseenter"])
      fireMouse(element, type, point);
    fireMouse(element, "pointerdown", point, { buttons: 1 });
    fireMouse(element, "mousedown", point, { buttons: 1 });
    focusElement(element);
    fireMouse(element, "pointerup", point);
    fireMouse(element, "mouseup", point);
    fireMouse(element, "click", point);
  }
  var KEY_CODES = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, " ": 32 };
  var MODIFIERS = ["Control", "Shift", "Alt", "Meta"];
  function parseKey(text) {
    const parts = text === "+" ? ["+"] : text.split("+");
    const name = parts.pop() ?? "";
    const mods = parts.filter((part) => MODIFIERS.includes(part));
    const key = name === "Space" ? " " : name;
    if (mods.length !== parts.length || key.length !== 1 && !(key in KEY_CODES))
      return null;
    const code = KEY_CODES[key];
    return { key, init: { key, code: key.length === 1 && key !== " " ? `Key${key.toUpperCase()}` : key === " " ? "Space" : key, ...code === undefined ? {} : { keyCode: code, which: code }, ctrlKey: mods.includes("Control"), shiftKey: mods.includes("Shift"), altKey: mods.includes("Alt"), metaKey: mods.includes("Meta"), bubbles: true, cancelable: true, composed: true } };
  }
  var keyEvent = (type, init) => new KeyboardEvent(type, init);
  var nativeProto = (element) => localName(element) === "textarea" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  function setValue(element, value) {
    const setter = Object.getOwnPropertyDescriptor(nativeProto(element), "value")?.set;
    if (setter === undefined)
      element.value = value;
    else
      apply2(setter, element, [value]);
  }
  var inputEvent = (type, data, inputType, cancelable = false) => new InputEvent(type, { bubbles: true, cancelable, composed: true, inputType, data });
  var plainEvent = (type) => new Event(type, { bubbles: true, composed: true });
  var isEditingHost = (element) => localName(element) !== "input" && localName(element) !== "textarea";
  function insertRich(element, text, replace) {
    focusElement(element);
    const selection = element.ownerDocument.defaultView?.getSelection();
    if (selection) {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      if (!replace)
        range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
    const exec = element.ownerDocument.execCommand;
    if (typeof exec === "function" && apply2(exec, element.ownerDocument, text === "" ? ["delete"] : ["insertText", false, text]))
      return;
    if (!fire(element, inputEvent("beforeinput", text, "insertText", true)))
      return;
    element.textContent = replace ? text : (element.textContent ?? "") + text;
    fire(element, inputEvent("input", text, "insertText"));
  }
  function typeChars(element, text) {
    if (isEditingHost(element))
      return insertRich(element, text, false);
    focusElement(element);
    const field = element;
    for (const char of text) {
      const init = { key: char, code: "", bubbles: true, cancelable: true, composed: true };
      const proceed = fire(element, keyEvent("keydown", init)) && fire(element, keyEvent("keypress", init));
      if (proceed && fire(element, inputEvent("beforeinput", char, "insertText", true))) {
        const before = control(element, "value") ?? "";
        const start = control(element, "selectionStart") ?? before.length;
        const end = control(element, "selectionEnd") ?? before.length;
        const setRange = Object.getOwnPropertyDescriptor(nativeProto(element), "setRangeText")?.value;
        try {
          if (setRange === undefined)
            throw new Error("no setRangeText");
          apply2(setRange, field, [char, start, end, "end"]);
        } catch {
          setValue(element, before.slice(0, start) + char + before.slice(end));
        }
        fire(element, inputEvent("input", char, "insertText"));
      }
      fire(element, keyEvent("keyup", init));
    }
  }
  function fillValue(element, text) {
    if (isEditingHost(element))
      return insertRich(element, text, true);
    focusElement(element);
    setValue(element, text);
    fire(element, inputEvent("input", text, "insertText"));
    fire(element, plainEvent("change"));
  }
  function selectOption(element, wanted) {
    const select = element;
    const options = Array.from(select.options);
    const option = options.find((candidate) => candidate.value === wanted) ?? options.find((candidate) => (candidate.label || candidate.text).trim() === wanted.trim());
    if (option === undefined)
      return failure(BrowserDriverResultCode.NotFound);
    if (option.disabled)
      return failure(BrowserDriverResultCode.NotEnabled);
    focusElement(element);
    option.selected = true;
    fire(element, plainEvent("input"));
    fire(element, plainEvent("change"));
    return success(true);
  }
  var FOCUSABLE = "a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]";
  function moveFocus(from, backwards) {
    const list = Array.from(from.ownerDocument.querySelectorAll(FOCUSABLE)).filter((candidate) => !candidate.disabled && candidate.getAttribute("tabindex") !== "-1" && isVisible(candidate));
    const index = list.indexOf(from);
    const next = list[(index + (backwards ? -1 : 1) + list.length) % list.length];
    if (next !== undefined)
      focusElement(next);
  }
  function submitForm(element) {
    const form = element.form;
    if (form === null || form === undefined)
      return;
    const button = form.querySelector("button:not([type]), button[type=submit], input[type=submit]");
    if (button !== null)
      button.click();
    else if (typeof form.requestSubmit === "function")
      form.requestSubmit();
    else
      fire(form, new Event("submit", { bubbles: true, cancelable: true }));
  }
  function press(element, text) {
    const key = parseKey(text);
    if (key === null)
      return failure(BrowserDriverResultCode.InvalidRequest);
    const target = element.ownerDocument.activeElement && element.contains(element.ownerDocument.activeElement) ? element.ownerDocument.activeElement : element;
    if (target === element)
      focusElement(element);
    const down = fire(target, keyEvent("keydown", key.init));
    const printable = key.key.length === 1 || key.key === "Enter";
    const pressed = down && printable ? fire(target, keyEvent("keypress", key.init)) : down;
    if (pressed) {
      const tag = localName(target);
      const textual = tag === "textarea" || tag === "input" && !["button", "submit", "checkbox", "radio", "reset", "image"].includes(inputType(target));
      if (key.key === "Enter") {
        if (tag === "textarea")
          typeChars(target, `
`);
        else if (tag === "input" && textual)
          submitForm(target);
        else if (tag === "button" || tag === "a" || tag === "summary")
          target.click();
      } else if (key.key === "Tab")
        moveFocus(target, key.init.shiftKey === true);
      else if (key.key.length === 1 && key.key !== " " && textual && !key.init.ctrlKey && !key.init.metaKey)
        typeChars(target, key.key);
    }
    fire(target, keyEvent("keyup", key.init));
    if (pressed && key.key === " ") {
      const tag = localName(target);
      if (tag === "button" || tag === "input" && ["button", "submit", "checkbox", "radio", "reset"].includes(inputType(target)))
        target.click();
    }
    return success(true);
  }
  function scroll(element, request) {
    const box = element;
    const range = { y: box.scrollHeight - box.clientHeight, x: box.scrollWidth - box.clientWidth };
    if (request.interior !== null && (range.y > 0 || range.x > 0)) {
      box.scrollTo?.({ left: range.x * Math.min(1, Math.max(0, request.interior.x)), top: range.y * Math.min(1, Math.max(0, request.interior.y)) });
    } else
      box.scrollIntoView?.({ block: "center", inline: "center" });
    return success(false);
  }
  function drag(element, request) {
    if (request.interior === null)
      return failure(BrowserDriverResultCode.InvalidRequest);
    const rect = elementRect(element);
    const from = pointIn(rect, null);
    const to = pointIn(rect, request.interior);
    const dropTarget = hitTarget(element, to.x, to.y) ?? element;
    const transfer = typeof DataTransfer === "function" ? new DataTransfer : null;
    const dragEvent = (type, point) => {
      const event = pointerEvent(type, point);
      if (transfer !== null)
        Object.defineProperty(event, "dataTransfer", { value: transfer });
      return event;
    };
    fireMouse(element, "pointerdown", from, { buttons: 1 });
    fireMouse(element, "mousedown", from, { buttons: 1 });
    fire(element, dragEvent("dragstart", from));
    fireMouse(dropTarget, "pointermove", to, { buttons: 1 });
    fireMouse(dropTarget, "mousemove", to, { buttons: 1 });
    fire(dropTarget, dragEvent("dragenter", to));
    fire(dropTarget, dragEvent("dragover", to));
    fire(dropTarget, dragEvent("drop", to));
    fire(element, dragEvent("dragend", to));
    fireMouse(dropTarget, "pointerup", to);
    fireMouse(dropTarget, "mouseup", to);
    return success(true);
  }
  var base64Bytes = (data) => Math.floor(data.length * 3 / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  function upload(element, files) {
    if (files === undefined || files.length === 0)
      return failure(BrowserDriverResultCode.InvalidRequest);
    if (files.reduce((sum, file) => sum + base64Bytes(file.bytesBase64), 0) > UPLOAD_MAX_BYTES)
      return failure(BrowserDriverResultCode.InvalidRequest);
    if (files.length > 1 && control(element, "multiple") !== true)
      return failure(BrowserDriverResultCode.InvalidRequest);
    if (typeof DataTransfer !== "function")
      return failure(BrowserDriverResultCode.UnsupportedKind);
    const transfer = new DataTransfer;
    for (const file of files) {
      const bytes = Uint8Array.from(atob(file.bytesBase64), (char) => char.charCodeAt(0));
      transfer.items.add(new File([bytes], file.name, { type: file.type }));
    }
    element.files = transfer.files;
    fire(element, plainEvent("input"));
    fire(element, plainEvent("change"));
    return success(true);
  }
  function check(element, point) {
    const state = checkedState(element);
    if (state === null)
      return failure(BrowserDriverResultCode.UnsupportedKind);
    if (state === true)
      return success(false);
    clickSequence(element, point);
    if (localName(element) === "input" && checkedState(element) !== true)
      return failure(BrowserDriverResultCode.OutcomeUnknown, true);
    return success(true);
  }
  function dispatch(element, request, ctx) {
    const text = request.text ?? "";
    const point = pointIn(elementRect(element), request.interior);
    switch (request.kind) {
      case K2.Click:
        clickSequence(element, point);
        return success(true);
      case K2.Hover:
        hover(element, point);
        return success(false);
      case K2.Type:
        typeChars(element, text);
        return success(true);
      case K2.Fill:
        fillValue(element, text);
        return success(true);
      case K2.Select:
        return selectOption(element, text);
      case K2.Check:
        return check(element, point);
      case K2.Press:
        return press(element, text);
      case K2.Scroll:
        return scroll(element, request);
      case K2.Drag:
        return drag(element, request);
      case K2.Upload:
        return upload(element, ctx.files);
      case K2.Focus:
        focusElement(element);
        return element.ownerDocument.activeElement === element ? success(false) : failure(BrowserDriverResultCode.UnsupportedKind);
      case K2.Wait:
        return success(false);
    }
  }
  async function act(request, ctx) {
    const env = ctx.env ?? REAL_ACTION_ENV;
    if (request.kind === K2.Wait) {
      await (ctx.settle ?? (() => settle()))();
      return success(false);
    }
    const resolved = ctx.refs.resolveRef(request.ref);
    if (resolved.kind === RefPhase.Stale)
      return failure(resolved.code);
    const element = resolved.element;
    const deadlineAt = env.now() + request.deadlineMs;
    const refused = await runActionability(element, request, deadlineAt, env, ctx.options);
    if (refused !== null)
      return refused;
    let result;
    try {
      result = dispatch(element, request, ctx);
    } catch {
      return failure(BrowserDriverResultCode.OutcomeUnknown, true);
    }
    if (ctx.options?.strictLegacy === true && result.status === "ok" && (!isConnected(element) || !isVisible(element)))
      return failure(BrowserDriverResultCode.OutcomeUnknown, true);
    return result;
  }

  var DRIVER_KEY = Symbol.for("agent-harness.browser-driver");
  var DOCUMENT_ID_BYTES = 8;
  var FRAME_NUMBER_RANGE = 1e6;
  function isTopFrame(win) {
    try {
      return win.top === win;
    } catch {
      return false;
    }
  }
  function bootstrap(win = window, options = {}) {
    const holder = win;
    const existing = holder[DRIVER_KEY];
    if (existing !== undefined)
      return existing;
    const isTop = isTopFrame(win);
    const frameNumber = options.frameNumber ?? (isTop ? 0 : 1 + Math.floor(Math.random() * FRAME_NUMBER_RANGE));
    const refs = createRefTable(frameNumber);
    const context = { documentId: randomHex(DOCUMENT_ID_BYTES), frameId: `f${frameNumber}`, isTop, ...options.nonce === undefined ? {} : { nonce: options.nonce }, refs };
    Object.defineProperty(win, DRIVER_KEY, { value: context, enumerable: false, configurable: false, writable: false });
    win.addEventListener("pagehide", () => refs.invalidateAll());
    return context;
  }

  var FENCE_OPEN = "UNTRUSTED_PAGE_CONTENT";
  var FENCE_CLOSE = "/UNTRUSTED_PAGE_CONTENT";
  var NONCE_BYTES = 12;
  var ORIGIN_LIMIT = 200;
  var MARKER = /\[(\s*\/?\s*)UNTRUSTED_PAGE_CONTENT/gi;
  var ORIGIN_UNSAFE = /[^A-Za-z0-9:/.\-_@%+~]/g;
  function neutralizeMarkers(content) {
    return content.replace(MARKER, (_match, slash) => `(${slash}UNTRUSTED_PAGE_CONTENT`);
  }
  function sanitizeOrigin(origin) {
    const safe = origin.replace(ORIGIN_UNSAFE, "_").slice(0, ORIGIN_LIMIT);
    return safe === "" ? "unknown" : safe;
  }
  function fenceUntrusted(content, origin, nonce = randomHex(NONCE_BYTES)) {
    return `[${FENCE_OPEN} nonce=${nonce} origin=${sanitizeOrigin(origin)}]
${neutralizeMarkers(content)}
[${FENCE_CLOSE} nonce=${nonce}]`;
  }

  var MODAL_NOTE = "[modal dialog open: only the dialog is shown, the rest of the page is behind it]";
  var refusal = (code) => ({ status: BrowserDriverStatus.Refused, code, mutated: false });
  var pageOrigin = () => globalThis.location?.origin ?? "null";
  var INTERACTIVE_ROLES = new Set([
    "button",
    "link",
    "checkbox",
    "radio",
    "textbox",
    "searchbox",
    "combobox",
    "listbox",
    "option",
    "slider",
    "spinbutton",
    "switch",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "treeitem"
  ]);
  var TRANSPARENT_ROLES = new Set(["presentation", "none", "generic", "paragraph", "emphasis", "strong", "subscript", "superscript", "deletion", "insertion", "code", "math"]);
  var TEXT_SUPPRESSING_ROLES = new Set([...NAME_FROM_CONTENT_ROLES].filter((role) => role !== "row").concat(["textbox", "searchbox", "spinbutton"]));
  var VALUE_ROLES = new Set(["textbox", "searchbox", "spinbutton", "combobox", "slider", "listbox"]);
  var SKIPPED_TAGS = new Set(["script", "style", "noscript", "template", "head", "title", "meta", "link", "base"]);
  var FRAME_TAGS = new Set(["iframe", "frame"]);
  var SCROLLING = new Set(["auto", "scroll"]);
  var COLLECT_LIMIT = 50000;
  var NAME_LIMIT2 = 200;
  var TEXT_LIMIT = 300;
  var VALUE_LIMIT = 200;
  var HREF_LIMIT = 300;
  var STUB_BYTES = 6;
  var MODAL_SELECTOR = 'dialog[open], [aria-modal="true"]';
  var normalize2 = (text) => text.replace(/\s+/g, " ").trim();
  var quote = (text, limit) => JSON.stringify(normalize2(text).slice(0, limit));
  function isHidden(element) {
    if (hasAttribute(element, "hidden") || getAttribute(element, "aria-hidden") === "true")
      return true;
    if (localName(element) === "input" && getAttribute(element, "type")?.toLowerCase() === "hidden")
      return true;
    return isRenderedNone(element);
  }
  var isInteractive = (element, role) => role !== null && INTERACTIVE_ROLES.has(role) || looksClickable(element);
  function isScrollable(element) {
    const overflow = [computedValue(element, "overflow-y"), computedValue(element, "overflow-x"), computedValue(element, "overflow")];
    if (!overflow.some((value) => SCROLLING.has(value)))
      return false;
    return element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth;
  }
  function collect(node, into, budget, quiet) {
    if (budget.left <= 0) {
      budget.capped = true;
      return;
    }
    const kind = nodeType(node);
    if (kind === NodeKind.Text) {
      const text = quiet ? "" : normalize2(textData(node));
      if (text !== "") {
        budget.left -= 1;
        into.push({ element: null, text, label: "text", interactive: false, scrollable: false, children: [] });
      }
      return;
    }
    if (kind !== NodeKind.Element) {
      for (const child of flatChildren(node))
        collect(child, into, budget, quiet);
      return;
    }
    const element = node;
    if (SKIPPED_TAGS.has(localName(element)) || isHidden(element))
      return;
    const role = roleOf(element);
    const interactive = isInteractive(element, role);
    const scrollable = isScrollable(element);
    const frame = FRAME_TAGS.has(localName(element));
    const shown = role !== null && !TRANSPARENT_ROLES.has(role) || interactive || scrollable || frame;
    if (!shown) {
      for (const child of flatChildren(element))
        collect(child, into, budget, quiet);
      return;
    }
    budget.left -= 1;
    const item = { element, text: null, label: frame ? "iframe" : role ?? (interactive ? "clickable" : "generic"), interactive, scrollable, children: [] };
    into.push(item);
    if (frame)
      return;
    const hushed = quiet || role !== null && TEXT_SUPPRESSING_ROLES.has(role);
    for (const child of flatChildren(element))
      collect(child, item.children, budget, hushed);
  }
  function prune(items, interactiveOnly) {
    if (!interactiveOnly)
      return [...items];
    const kept = [];
    for (const item of items) {
      if (item.text !== null)
        continue;
      const children = prune(item.children, true);
      if (item.interactive || children.length > 0)
        kept.push({ ...item, children });
    }
    return kept;
  }
  function flatten(items, depth, out) {
    for (const item of items) {
      out.push({ item, depth });
      flatten(item.children, depth + 1, out);
    }
  }
  var stubs = new WeakMap;
  var stubOf = (frame) => {
    let stub = stubs.get(frame);
    if (stub === undefined) {
      stub = randomHex(STUB_BYTES);
      stubs.set(frame, stub);
    }
    return stub;
  };
  function headingLevel(element) {
    const tag = /^h([1-6])$/.exec(localName(element));
    if (tag !== null)
      return Number(tag[1]);
    const level = Number.parseInt(getAttribute(element, "aria-level") ?? "", 10);
    return Number.isFinite(level) && level > 0 ? level : null;
  }
  function resolvedHref(element) {
    const raw = getAttribute(element, "href");
    if (raw === null || raw.trim() === "")
      return null;
    try {
      return new URL(raw, globalThis.document?.baseURI).href;
    } catch {
      return raw;
    }
  }
  function hintFor(element) {
    const hints = [];
    const title = element.querySelector("svg title")?.textContent ?? "";
    if (normalize2(title) !== "")
      hints.push(`icon svg title ${quote(title, 60)}`);
    const use = element.querySelector("svg use");
    const symbol = use === null ? null : getAttribute(use, "href") ?? getAttribute(use, "xlink:href");
    if (symbol !== null)
      hints.push(`icon ${quote(symbol, 60)}`);
    for (const attribute of ["id", "name", "data-testid", "data-test", "class"]) {
      const value = getAttribute(element, attribute);
      if (value !== null && normalize2(value) !== "")
        hints.push(`${attribute}=${quote(value, 40)}`);
    }
    const rect = elementRect(element);
    if (rect.width > 0 && rect.height > 0)
      hints.push(`at ${Math.round(rect.x)},${Math.round(rect.y)}`);
    return hints.length === 0 ? "no hint" : `hint: ${hints.join("; ")}`;
  }
  function stateFlags(element) {
    const states = readStates(element);
    const flags = [];
    if (states.disabled)
      flags.push("disabled");
    if (states.checked === true)
      flags.push("checked");
    else if (states.checked === "mixed")
      flags.push("checked=mixed");
    if (states.expanded !== null)
      flags.push(states.expanded ? "expanded" : "collapsed");
    if (states.selected === true)
      flags.push("selected");
    if (states.pressed === true)
      flags.push("pressed");
    else if (states.pressed === "mixed")
      flags.push("pressed=mixed");
    if (states.readonly)
      flags.push("readonly");
    if (states.required)
      flags.push("required");
    if (states.invalid)
      flags.push("invalid");
    return flags;
  }
  function lineFor(item, depth, ctx) {
    const indent = "  ".repeat(depth);
    const element = item.element;
    if (element === null)
      return `${indent}- text ${quote(item.text ?? "", TEXT_LIMIT)}`;
    const role = roleOf(element);
    const name = normalize2(accessibleName(element)).slice(0, NAME_LIMIT2);
    const parts = [`- ${item.label}`];
    if (name !== "")
      parts.push(JSON.stringify(name));
    parts.push(`[ref=${ctx.refs.refFor(element)}]`);
    const level = role === "heading" ? headingLevel(element) : null;
    if (level !== null)
      parts.push(`[level=${level}]`);
    for (const flag of stateFlags(element))
      parts.push(`[${flag}]`);
    if (item.scrollable)
      parts.push("[scrollable]");
    if (role !== null && VALUE_ROLES.has(role)) {
      const value = readStates(element).value;
      if (value !== null && value !== "")
        parts.push(`value=${quote(value, VALUE_LIMIT)}`);
    }
    const href = role === "link" ? resolvedHref(element) : null;
    if (href !== null)
      parts.push(`href=${quote(href, HREF_LIMIT)}`);
    if (item.label === "iframe") {
      const src = getAttribute(element, "src");
      if (src !== null)
        parts.push(`src=${quote(src, HREF_LIMIT)}`);
      parts.push(`stub=${stubOf(element)}`);
    }
    if (item.interactive && name === "" && item.label !== "iframe")
      parts.push(`(unnamed ${item.label}, ${hintFor(element)})`);
    return indent + parts.join(" ");
  }
  function topmostModal() {
    const found = rootCall("querySelectorAll")(globalThis.document, MODAL_SELECTOR);
    const open = Array.from(found ?? []).filter((element) => !isHidden(element));
    return open.length === 0 ? null : open[open.length - 1];
  }
  var lastLines = new WeakMap;
  function snapshot(request, ctx) {
    let root = null;
    let modal = false;
    if (request.scopeRef !== null) {
      const resolved = ctx.refs.resolveRef(request.scopeRef);
      if (resolved.kind !== RefPhase.Live)
        return refusal(resolved.code);
      root = resolved.element;
    } else {
      root = topmostModal();
      modal = root !== null;
      root ??= globalThis.document.body ?? globalThis.document.documentElement;
    }
    const budget = { left: COLLECT_LIMIT, capped: false };
    const collected = [];
    collect(root, collected, budget, false);
    const flat = [];
    flatten(prune(collected, request.interactiveOnly), 0, flat);
    const lines = modal ? [MODAL_NOTE] : [];
    let chars = lines.join(`
`).length;
    let taken = 0;
    for (const { item, depth } of flat) {
      if (taken >= request.maxNodes)
        break;
      const line = lineFor(item, depth, ctx);
      if (chars + line.length + 1 > request.maxTextChars)
        break;
      lines.push(line);
      chars += line.length + 1;
      taken += 1;
    }
    const remaining = flat.length - taken;
    const truncated = remaining > 0 || budget.capped;
    if (truncated)
      lines.push(`[truncated: ${remaining}${budget.capped ? "+" : ""} more nodes]`);
    const plain = lines.join(`
`);
    lastLines.set(ctx, plain);
    return { tree: fenceUntrusted(plain, pageOrigin(), ctx.nonce), nodeCount: taken, truncated, documentId: ctx.documentId };
  }

  var STRIP_TAGS = new Set(["script", "style", "noscript", "template", "nav", "aside", "footer", "iframe", "frame", "svg", "canvas", "head", "button", "select"]);
  var STRIP_ROLES = new Set(["navigation", "complementary", "contentinfo", "banner", "search"]);
  var EXPLICIT_MAIN = "main, article, [role=main]";
  var MIN_MAIN_SHARE = 0.25;
  var MIN_PARAGRAPH = 25;
  var MIN_SCORE = 10;
  var GREP_LINE_LIMIT = 300;
  var GREP_PATTERN_LIMIT = 500;
  var SAFE_FLAGS = /^[imsu]*$/;
  var TRUNCATED_NOTE = `
[truncated]`;
  var normalize3 = (text) => text.replace(/\s+/g, " ").trim();
  function shouldStrip(original) {
    if (STRIP_TAGS.has(localName(original)))
      return true;
    if (STRIP_ROLES.has(getAttribute(original, "role")?.trim().toLowerCase() ?? ""))
      return true;
    return isHidden(original);
  }
  function pruneClone(original, copy) {
    const originals = Array.from(childNodes(original));
    const copies = Array.from(childNodes(copy));
    const doomed = [];
    originals.forEach((child, position) => {
      const twin = copies[position];
      if (twin === undefined || nodeType(child) !== NodeKind.Element)
        return;
      if (shouldStrip(child))
        doomed.push(twin);
      else
        pruneClone(child, twin);
    });
    for (const node of doomed)
      node.remove();
  }
  var textOf = (element) => normalize3(element.textContent ?? "");
  function linkDensity(element) {
    const total = textOf(element).length;
    if (total === 0)
      return 1;
    const linked = Array.from(element.querySelectorAll("a")).reduce((sum, anchor) => sum + textOf(anchor).length, 0);
    return Math.min(1, linked / total);
  }
  function pickContent(body) {
    const total = textOf(body).length;
    const explicit = Array.from(body.querySelectorAll(EXPLICIT_MAIN)).sort((a, b) => textOf(b).length - textOf(a).length)[0];
    if (explicit !== undefined && textOf(explicit).length >= total * MIN_MAIN_SHARE)
      return explicit;
    const scores = new Map;
    for (const paragraph of Array.from(body.querySelectorAll("p, pre, td"))) {
      const text = textOf(paragraph);
      if (text.length < MIN_PARAGRAPH)
        continue;
      const points = 1 + (text.match(/[,，]/g)?.length ?? 0) + Math.min(Math.floor(text.length / 100), 3);
      const parent = paragraph.parentElement;
      if (parent === null)
        continue;
      scores.set(parent, (scores.get(parent) ?? 0) + points);
      const grand = parent.parentElement;
      if (grand !== null)
        scores.set(grand, (scores.get(grand) ?? 0) + points / 2);
    }
    let best = null;
    let bestScore = MIN_SCORE;
    for (const [candidate, score] of scores) {
      const adjusted = score * (1 - linkDensity(candidate));
      if (adjusted > bestScore) {
        best = candidate;
        bestScore = adjusted;
      }
    }
    return best ?? body;
  }
  var collapse = (text) => text.replace(/\s+/g, " ");
  var block = (text) => text.trim() === "" ? "" : `

${text.trim()}

`;
  function resolvedUrl(raw) {
    if (raw === null || raw.trim() === "" || raw.trim().startsWith("#"))
      return null;
    if (/^\s*javascript:/i.test(raw))
      return null;
    try {
      return new URL(raw, globalThis.document?.baseURI).href;
    } catch {
      return raw;
    }
  }
  function tableRows(table) {
    const rows = [];
    const visit = (node) => {
      for (const child of Array.from(childNodes(node))) {
        if (nodeType(child) !== NodeKind.Element)
          continue;
        const tag = localName(child);
        if (tag === "tr")
          rows.push(child);
        else if (tag !== "table")
          visit(child);
      }
    };
    visit(table);
    return rows;
  }
  function convertTable(table) {
    const rows = tableRows(table).map((row) => Array.from(childNodes(row)).filter((cell) => nodeType(cell) === NodeKind.Element && ["td", "th"].includes(localName(cell))).map((cell) => convertChildren(cell).replace(/\s*\n+\s*/g, " ").replace(/\|/g, "\\|").trim()));
    if (rows.length === 0)
      return "";
    const width = Math.max(...rows.map((row) => row.length));
    const pad = (row) => `| ${Array.from({ length: width }, (_, index) => row[index] ?? "").join(" | ")} |`;
    const [head, ...rest] = rows;
    return block([pad(head), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...rest.map(pad)].join(`
`));
  }
  function convertList(list, ordered) {
    const items = Array.from(childNodes(list)).filter((child) => nodeType(child) === NodeKind.Element && localName(child) === "li");
    const lines = items.map((item, position) => {
      const marker = ordered ? `${position + 1}. ` : "- ";
      const body = convertChildren(item).trim().replace(/\n{2,}/g, `
`).replace(/\n/g, `
${" ".repeat(marker.length)}`);
      return `${marker}${body}`;
    });
    return block(lines.join(`
`));
  }
  function convertChildren(element) {
    return Array.from(childNodes(element)).map(convertNode).join("");
  }
  function convertNode(node) {
    const kind = nodeType(node);
    if (kind === NodeKind.Text)
      return collapse(textData(node));
    if (kind !== NodeKind.Element)
      return "";
    const element = node;
    const tag = localName(element);
    const inner = () => convertChildren(element);
    const heading = /^h([1-6])$/.exec(tag);
    if (heading !== null)
      return block(`${"#".repeat(Number(heading[1]))} ${collapse(inner()).trim()}`);
    switch (tag) {
      case "ul":
        return convertList(element, false);
      case "ol":
        return convertList(element, true);
      case "pre":
        return block(`\`\`\`
${(element.textContent ?? "").replace(/\n$/, "")}
\`\`\``);
      case "code":
        return `\`${(element.textContent ?? "").replace(/\s+/g, " ").trim()}\``;
      case "a": {
        const text = collapse(inner()).trim();
        const href = resolvedUrl(getAttribute(element, "href"));
        return text === "" ? "" : href === null ? text : `[${text}](${href})`;
      }
      case "strong":
      case "b":
        return emphasis(inner(), "**");
      case "em":
      case "i":
        return emphasis(inner(), "*");
      case "br":
        return `  
`;
      case "hr":
        return block("---");
      case "blockquote":
        return block(convertChildren(element).trim().split(`
`).map((line) => `> ${line}`.trimEnd()).join(`
`));
      case "img": {
        const alt = collapse(getAttribute(element, "alt") ?? "").trim();
        const src = resolvedUrl(getAttribute(element, "src"));
        return alt === "" || src === null ? "" : `![${alt}](${src})`;
      }
      case "table":
        return convertTable(element);
      case "p":
      case "div":
      case "section":
      case "article":
      case "main":
      case "figure":
      case "figcaption":
      case "details":
      case "summary":
      case "dl":
      case "dt":
      case "dd":
      case "header":
      case "address":
        return block(inner());
      default:
        return inner();
    }
  }
  function emphasis(text, mark) {
    const trimmed = collapse(text).trim();
    if (trimmed === "")
      return text;
    return `${text.startsWith(" ") ? " " : ""}${mark}${trimmed}${mark}${text.endsWith(" ") ? " " : ""}`;
  }
  function toMarkdown(root) {
    return convertNode(root).replace(/[ \t]+\n/g, `
`).replace(/\n{3,}/g, `

`).trim();
  }
  function read2(request, ctx) {
    const document2 = globalThis.document;
    let source = document2.body ?? document2.documentElement;
    if (request.scopeRef !== undefined && request.scopeRef !== null) {
      const resolved = ctx.refs.resolveRef(request.scopeRef);
      if (resolved.kind !== RefPhase.Live)
        return refusal(resolved.code);
      source = resolved.element;
    }
    const copy = source.cloneNode(true);
    pruneClone(source, copy);
    const content = request.scopeRef === undefined || request.scopeRef === null ? pickContent(copy) : copy;
    const markdown = toMarkdown(content);
    const truncated = markdown.length > request.maxChars;
    const text = truncated ? markdown.slice(0, request.maxChars) + TRUNCATED_NOTE : markdown;
    return { text: fenceUntrusted(text, pageOrigin(), ctx.nonce), truncated, documentId: ctx.documentId };
  }
  var LINE_BREAKERS = new Set([
    "address",
    "article",
    "aside",
    "blockquote",
    "br",
    "dd",
    "details",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hr",
    "li",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "summary",
    "table",
    "td",
    "th",
    "tr",
    "ul",
    "option"
  ]);
  var GREP_SKIPPED = new Set(["script", "style", "noscript", "template", "head", "svg", "canvas"]);
  function readableLines(ctx) {
    const lines = [];
    let current = { text: "", ref: null };
    const flush = () => {
      const text = normalize3(current.text);
      if (text !== "")
        lines.push({ text, ref: current.ref });
      current = { text: "", ref: null };
    };
    const walk = (node, owner) => {
      const kind = nodeType(node);
      if (kind === NodeKind.Text) {
        const text = textData(node);
        if (normalize3(text) === "") {
          current.text += " ";
          return;
        }
        current.text += text;
        if (current.ref === null && owner !== null)
          current.ref = ctx.refs.refFor(owner);
        return;
      }
      if (kind !== NodeKind.Element) {
        for (const child of flatChildren(node))
          walk(child, owner);
        return;
      }
      const element = node;
      const tag = localName(element);
      if (GREP_SKIPPED.has(tag) || isHidden(element))
        return;
      const breaks = LINE_BREAKERS.has(tag);
      if (breaks)
        flush();
      const own = isInteractive(element, roleOf(element)) ? element : owner;
      for (const child of flatChildren(element))
        walk(child, own);
      if (breaks)
        flush();
    };
    walk(globalThis.document.body ?? globalThis.document.documentElement, null);
    flush();
    return lines;
  }
  function compile(request) {
    if (request.pattern === "" || request.pattern.length > GREP_PATTERN_LIMIT || !SAFE_FLAGS.test(request.flags))
      return null;
    try {
      return new RegExp(request.pattern, request.flags);
    } catch {
      return null;
    }
  }
  function grep(request, ctx) {
    const expression = compile(request);
    if (expression === null)
      return refusal(BrowserDriverResultCode.InvalidRequest);
    const lines = readableLines(ctx);
    const matching = [];
    lines.forEach((line, position) => {
      if (expression.test(line.text.slice(0, GREP_LINE_LIMIT)))
        matching.push(position);
    });
    const shown = matching.slice(0, request.maxMatches);
    const context = Math.max(0, request.context);
    const wanted = new Set;
    for (const position of shown)
      for (let near = position - context;near <= position + context; near += 1)
        if (near >= 0 && near < lines.length)
          wanted.add(near);
    const hits = new Set(shown);
    const out = [];
    let previous = -2;
    for (const position of [...wanted].sort((a, b) => a - b)) {
      if (previous >= 0 && position > previous + 1)
        out.push("--");
      const line = lines[position];
      const text = line.text.slice(0, GREP_LINE_LIMIT);
      out.push(hits.has(position) ? `${position + 1}: ${text}${line.ref === null ? "" : ` [ref=${line.ref}]`}` : `${position + 1}- ${text}`);
      previous = position;
    }
    const omitted = matching.length - shown.length;
    if (omitted > 0)
      out.push(`[${omitted} more matches omitted]`);
    const text = out.length === 0 ? "(no matches)" : out.join(`
`);
    return { text: fenceUntrusted(text, pageOrigin(), ctx.nonce), matchCount: matching.length, truncated: omitted > 0, documentId: ctx.documentId };
  }

  var FORWARD_TIMEOUT_MS = 1e4;
  var REQUEST_ID_LIMIT = 128;
  var REF_PATTERN = /^[^\x00-\x20\x7f]{1,256}$/;
  var FRAME_ID_PATTERN = /^f\d{1,9}$/;
  var FLAGS_PATTERN = /^[dgimsuvy]*$/;
  var GREP_PATTERN_LIMIT2 = 1000;
  var READ_CHARS_LIMIT = 200000;
  var FILE_LIMIT = 16;
  var isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  function own(source, key) {
    const found = Object.getOwnPropertyDescriptor(source, key);
    return found !== undefined && "value" in found ? found.value : undefined;
  }
  var isInt = (value, min, max) => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
  var isRef = (value) => typeof value === "string" && REF_PATTERN.test(value);
  var orNull = (value) => value === undefined ? null : value;
  var bad = { ok: false };
  var good = (value) => ({ ok: true, value });
  function validateSnapshotPayload(payload) {
    if (!isRecord(payload))
      return bad;
    const maxNodes = own(payload, "max_nodes");
    const maxTextChars = own(payload, "max_text_chars");
    const interactiveOnly = own(payload, "interactive_only");
    const scopeRef = orNull(own(payload, "scope_ref"));
    if (!isInt(maxNodes, 1, BROWSER_DRIVER_LIMITS.snapshotNodes) || !isInt(maxTextChars, 1, BROWSER_DRIVER_LIMITS.snapshotTextChars) || typeof interactiveOnly !== "boolean")
      return bad;
    if (scopeRef !== null && !isRef(scopeRef))
      return bad;
    return good({ maxNodes, maxTextChars, interactiveOnly, scopeRef });
  }
  var KINDS = new Set(Object.values(BrowserDriverActionKind));
  function validateFiles(value) {
    if (!Array.isArray(value) || value.length > FILE_LIMIT)
      return bad;
    const files = [];
    for (const entry of value) {
      if (!isRecord(entry))
        return bad;
      const name = own(entry, "name");
      const type = own(entry, "type");
      const bytes = own(entry, "bytes_base64");
      if (typeof name !== "string" || typeof type !== "string" || typeof bytes !== "string")
        return bad;
      files.push({ name, type, bytesBase64: bytes });
    }
    return good(files);
  }
  function validateActPayload(payload) {
    if (!isRecord(payload))
      return bad;
    const kind = own(payload, "kind");
    const ref = own(payload, "ref");
    const text = orNull(own(payload, "text"));
    const deadlineMs = own(payload, "deadline_ms");
    const interior = orNull(own(payload, "interior"));
    if (typeof kind !== "string" || !KINDS.has(kind) || !isRef(ref) || !isInt(deadlineMs, 1, BROWSER_DRIVER_LIMITS.actionDurationMs))
      return bad;
    const typedKind = kind;
    if (BROWSER_DRIVER_TEXT_KINDS.includes(typedKind) !== (text !== null))
      return bad;
    if (text !== null && (typeof text !== "string" || text.length > BROWSER_DRIVER_TEXT_MAX_CHARS || !text.isWellFormed()))
      return bad;
    let point = null;
    if (interior !== null) {
      if (!isRecord(interior))
        return bad;
      const x = own(interior, "x");
      const y = own(interior, "y");
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y))
        return bad;
      point = { x, y };
    }
    const rawFiles = own(payload, "files");
    let files;
    if (rawFiles !== undefined && rawFiles !== null) {
      const checked = validateFiles(rawFiles);
      if (!checked.ok)
        return bad;
      files = checked.value;
    }
    return good({ request: { kind: typedKind, ref, text, deadlineMs, interior: point }, files });
  }
  function validateReadPayload(payload) {
    if (!isRecord(payload))
      return bad;
    const maxChars = own(payload, "max_chars");
    const scopeRef = orNull(own(payload, "scope_ref"));
    if (!isInt(maxChars, 1, READ_CHARS_LIMIT) || scopeRef !== null && !isRef(scopeRef))
      return bad;
    return good({ maxChars, scopeRef });
  }
  function validateGrepPayload(payload) {
    if (!isRecord(payload))
      return bad;
    const pattern = own(payload, "pattern");
    const flags = own(payload, "flags") ?? "";
    const context = own(payload, "context") ?? 0;
    const maxMatches = own(payload, "max_matches");
    if (typeof pattern !== "string" || pattern === "" || pattern.length > GREP_PATTERN_LIMIT2 || typeof flags !== "string" || !FLAGS_PATTERN.test(flags))
      return bad;
    if (!isInt(context, 0, 20) || !isInt(maxMatches, 1, 500))
      return bad;
    return good({ pattern, flags, context, maxMatches });
  }
  function validateSettlePayload(payload) {
    if (payload === undefined || payload === null)
      return good({});
    if (!isRecord(payload))
      return bad;
    const out = {};
    for (const [wire, key] of [["quiet_ms", "quietMs"], ["network_quiet_ms", "networkQuietMs"], ["cap_ms", "capMs"]]) {
      const value = own(payload, wire);
      if (value === undefined)
        continue;
      if (!isInt(value, 0, BROWSER_DRIVER_LIMITS.actionDurationMs))
        return bad;
      out[key] = value;
    }
    return good(out);
  }
  var sameText = (a, b) => {
    if (a.length !== b.length)
      return false;
    let diff = 0;
    for (let index = 0;index < a.length; index += 1)
      diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
    return diff === 0;
  };
  function wireResult(result) {
    if (!isRecord(result))
      return result;
    if ("status" in result)
      return { status: result.status, ...result.status === BrowserDriverStatus.Ok ? {} : { code: result.code }, mutated: result.mutated };
    return Object.fromEntries(Object.entries(result).map(([key, value]) => [key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), value]));
  }
  function installed(win) {
    return win[Symbol.for(BROWSER_DRIVER_GLOBAL_KEY)];
  }
  function installDriver(win = window, options = {}) {
    const existing = installed(win);
    if (existing !== undefined)
      return existing;
    const holder = win;
    const init = holder[BROWSER_DRIVER_INIT_GLOBAL];
    delete holder[BROWSER_DRIVER_INIT_GLOBAL];
    const initial = options.nonce ?? (isRecord(init) && typeof own(init, "nonce") === "string" ? own(init, "nonce") : "");
    let nonce = initial;
    const ctx = bootstrap(win);
    const children = new Map;
    const reply = (requestId, frameId, outcome) => ({ nonce, requestId, frameId, ...outcome });
    const fault = (requestId, frameId, code, message) => reply(requestId, frameId, { ok: false, fault: { code, message } });
    async function run(command, payload, requestId) {
      const done = (result) => reply(requestId, ctx.frameId, { ok: true, result });
      const invalid = () => fault(requestId, ctx.frameId, BrowserDriverResultCode.InvalidRequest, `invalid ${command} request`);
      try {
        switch (command) {
          case BrowserDriverCommand.Hello:
            return done({ version: BROWSER_DRIVER_BRIDGE_VERSION, frame_id: ctx.frameId, document_id: ctx.documentId, is_top: ctx.isTop });
          case BrowserDriverCommand.Snapshot: {
            const checked = validateSnapshotPayload(payload);
            return checked.ok ? done(wireResult(snapshot(checked.value, ctx))) : invalid();
          }
          case BrowserDriverCommand.Act: {
            const checked = validateActPayload(payload);
            return checked.ok ? done(wireResult(await act(checked.value.request, { refs: ctx.refs, ...checked.value.files === undefined ? {} : { files: checked.value.files } }))) : invalid();
          }
          case BrowserDriverCommand.Read: {
            const checked = validateReadPayload(payload);
            return checked.ok ? done(wireResult(read2(checked.value, ctx))) : invalid();
          }
          case BrowserDriverCommand.Grep: {
            const checked = validateGrepPayload(payload);
            return checked.ok ? done(wireResult(grep(checked.value, ctx))) : invalid();
          }
          case BrowserDriverCommand.Settle: {
            const checked = validateSettlePayload(payload);
            return checked.ok ? done(wireResult(await settle(checked.value))) : invalid();
          }
          default:
            return invalid();
        }
      } catch {
        return fault(requestId, ctx.frameId, BrowserDriverResultCode.OutcomeUnknown, `${command} failed inside the page`);
      }
    }
    function authenticate(value) {
      if (nonce === "" || !isRecord(value))
        return null;
      const given = own(value, "nonce");
      if (typeof given !== "string" || !sameText(given, nonce))
        return null;
      const requestId = own(value, "requestId");
      const frameId = own(value, "frameId");
      const command = own(value, "command");
      if (typeof requestId !== "string" || requestId === "" || requestId.length > REQUEST_ID_LIMIT || typeof frameId !== "string" || typeof command !== "string")
        return null;
      return { requestId, frameId, command, payload: own(value, "payload") };
    }
    function forward(child, envelope) {
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          child.pending.delete(envelope.requestId);
          resolve(fault(envelope.requestId, envelope.frameId, BrowserDriverResultCode.Timeout, "the frame did not answer"));
        }, FORWARD_TIMEOUT_MS);
        child.pending.set(envelope.requestId, (answer) => {
          clearTimeout(timer);
          resolve(answer ?? fault(envelope.requestId, envelope.frameId, BrowserDriverResultCode.OutcomeUnknown, "the frame answered with an invalid reply"));
        });
        child.port.postMessage({ nonce, requestId: envelope.requestId, frameId: envelope.frameId, command: envelope.command, payload: envelope.payload });
      });
    }
    const handle = async (command) => {
      const envelope = authenticate(command);
      if (envelope === null)
        return null;
      if (envelope.frameId === ctx.frameId)
        return run(envelope.command, envelope.payload, envelope.requestId);
      const child = ctx.isTop ? children.get(envelope.frameId) : undefined;
      return child === undefined ? fault(envelope.requestId, envelope.frameId, BrowserDriverResultCode.InvalidRequest, "unknown frame") : forward(child, envelope);
    };
    const handleJson = async (text) => {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return "null";
      }
      return JSON.stringify(await handle(parsed));
    };
    const handleObject = Object.freeze({ handle, handleJson });
    Object.defineProperty(win, Symbol.for(BROWSER_DRIVER_GLOBAL_KEY), { value: handleObject, enumerable: false, configurable: false, writable: false });
    function onMessage(event) {
      const data = event.data;
      if (!isRecord(data))
        return;
      const command = own(data, "command");
      if (ctx.isTop && command === BrowserDriverCommand.FrameHello)
        return acceptChild(event, data);
      if (!ctx.isTop && command === BrowserDriverCommand.Hello)
        return acceptChannel(event, data);
    }
    function acceptChild(event, data) {
      const frameId = own(data, "frameId");
      const source = event.source;
      if (nonce === "" || typeof frameId !== "string" || !FRAME_ID_PATTERN.test(frameId) || frameId === ctx.frameId || children.has(frameId) || source === null || source === win)
        return;
      try {
        if (source.parent !== win)
          return;
      } catch {
        return;
      }
      const channel = new MessageChannel;
      const child = { port: channel.port1, pending: new Map };
      channel.port1.onmessage = (message) => {
        const answer = message.data;
        const requestId = isRecord(answer) ? own(answer, "requestId") : undefined;
        const waiting = typeof requestId === "string" ? child.pending.get(requestId) : undefined;
        if (waiting === undefined || typeof requestId !== "string")
          return;
        child.pending.delete(requestId);
        const given = isRecord(answer) ? own(answer, "nonce") : undefined;
        waiting(typeof given === "string" && sameText(given, nonce) && own(answer, "frameId") === frameId ? answer : null);
      };
      children.set(frameId, child);
      source.postMessage({ nonce, requestId: "hello", frameId, command: BrowserDriverCommand.Hello, payload: null }, event.origin === "null" ? "*" : event.origin, [channel.port2]);
    }
    function acceptChannel(event, data) {
      const port = event.ports[0];
      const envelope = authenticate(data);
      if (envelope === null || port === undefined || event.source === null || event.source !== win.parent || envelope.frameId !== ctx.frameId)
        return;
      port.onmessage = (message) => {
        const inner = authenticate(message.data);
        if (inner === null || inner.frameId !== ctx.frameId)
          return;
        run(inner.command, inner.payload, inner.requestId).then((answer) => port.postMessage(answer));
      };
    }
    win.addEventListener("message", onMessage);
    win.addEventListener("pagehide", () => {
      for (const child of children.values())
        child.port.close();
      children.clear();
    });
    if (!ctx.isTop)
      win.parent.postMessage({ requestId: "hello", frameId: ctx.frameId, command: BrowserDriverCommand.FrameHello }, "*");
    return handleObject;
  }

  installDriver(window);
})();
