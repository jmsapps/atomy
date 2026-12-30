/**
 * GUI-04: the only code Atomy runs inside the application under test.
 *
 * Plain DOM APIs, delegated listeners installed once per document, no framework
 * dependency and no target-specific code. It changes no layout: the single
 * highlight overlay is fixed-position and `pointer-events: none`, so it cannot
 * intercept hit testing either.
 *
 * Sensitive material is suppressed where it is produced (REC-03): a credential
 * control never contributes a value, pasted text is never read, and printable
 * keystrokes are never reported.
 */
export function instrumentationSource(sessionId: string): string {
  return SOURCE.replace(/__SESSION_ID__/g, JSON.stringify(sessionId));
}

const SOURCE = String.raw`
(() => {
  const SESSION_ID = __SESSION_ID__;
  const MARKER = "__atomySession";

  // Guard by session and document: repeated initialization must never duplicate
  // listeners (GUI-04).
  if (window[MARKER] === SESSION_ID) return;
  window[MARKER] = SESSION_ID;

  const documentId = SESSION_ID + ":" + Math.random().toString(36).slice(2, 10);
  let sequence = 0;
  let mode = "idle";
  let highlight = null;
  let hovered = null;
  // Controls whose next commit must not be recorded: edited while capture was paused
  // (AT-03), or filled by the controller, which records that fill itself. Keyed by a
  // stable description rather than node identity, because a framework may replace the
  // node between the edit and its commit. The marker survives until the analyst edits
  // the control again, because one value can be committed more than once.
  const suppressedEdits = new Set();
  // What a control held when focus reached it, so an untouched control commits nothing.
  const focusValues = new WeakMap();
  // True while the controller applies a confirmed fill through Playwright. That fill
  // is already recorded by the controller, so the page must not record it again.
  let controllerFill = false;
  // Where focus was before the analyst reached for the strip, so Escape can put it
  // back exactly there (REC-01).
  let lastApplicationFocus = null;

  const edited = new WeakSet();
  let capturing = false;
  let pickedElement = null;
  let candidate = null;

  const deliver = (payload) => {
    if (typeof atomyEmit === "function") atomyEmit(JSON.stringify(payload));
  };

  const emit = (payload) => {
    sequence += 1;
    const envelope = Object.assign(
      { sessionId: SESSION_ID, documentId, frameUrl: location.href, sequence },
      payload,
    );
    deliver(envelope);
  };

  const requestControl = (control) => deliver({ sessionId: SESSION_ID, control: control });

  // ---------------------------------------------------------------- sensitivity
  const SENSITIVE_HINTS = /pass|secret|otp|token|cvv|security.?code/i;

  const isSensitive = (element) => {
    if (!element) return false;
    if (element.type === "password") return true;
    const autocomplete = (element.getAttribute("autocomplete") || "").toLowerCase();
    if (autocomplete === "current-password" || autocomplete === "new-password") return true;
    const hints = [element.name, element.id, element.getAttribute("aria-label")]
      .filter(Boolean)
      .join(" ");
    return SENSITIVE_HINTS.test(hints);
  };

  // --------------------------------------------------------------- descriptions
  const ROLE_FOR_TAG = {
    A: "link",
    BUTTON: "button",
    H1: "heading",
    H2: "heading",
    H3: "heading",
    H4: "heading",
    H5: "heading",
    H6: "heading",
    SELECT: "combobox",
    TEXTAREA: "textbox",
    TABLE: "table",
    NAV: "navigation",
  };

  const BUTTON_INPUT_CAPTIONS = { button: "", submit: "Submit", reset: "Reset", image: "Submit" };

  const isButtonInput = (element) => element.tagName === "INPUT" && element.type in BUTTON_INPUT_CAPTIONS;

  const captionOfButtonInput = (element) =>
    ((element.type === "image" ? element.getAttribute("alt") : element.value) || BUTTON_INPUT_CAPTIONS[element.type]).trim();

  const roleOf = (element) => {
    const explicit = element.getAttribute("role");
    if (explicit) return explicit;
    if (element.tagName === "INPUT") {
      const type = (element.type || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "search") return "searchbox";
      if (isButtonInput(element)) return "button";
      return "textbox";
    }
    return ROLE_FOR_TAG[element.tagName] || undefined;
  };

  const tidy = (text) => (text || "").replace(/\s+/g, " ").trim();

  const captionOf = (label) => {
    const copy = label.cloneNode(true);
    for (const control of copy.querySelectorAll("select, input, textarea, button, script, style")) control.remove();
    return tidy(copy.textContent);
  };

  const labelTextFor = (element) => {
    const aria = element.getAttribute("aria-label");
    if (aria) return aria.trim();
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      const owner = document.getElementById(labelledBy);
      if (owner) return (owner.textContent || "").trim();
    }
    if (element.id) {
      const label = document.querySelector('label[for="' + CSS.escape(element.id) + '"]');
      if (label) return captionOf(label);
    }
    const wrapping = element.closest("label");
    if (wrapping) return captionOf(wrapping);
    return undefined;
  };

  const drawnText = (element, position) => {
    const drawn = /^"(.*)"$/.exec(getComputedStyle(element, position).content);
    return drawn ? drawn[1] : "";
  };

  const contentText = (element) =>
    drawnText(element, "::before") + [...element.childNodes].map(spokenPart).join("") + drawnText(element, "::after");

  const spokenPart = (node) => {
    if (node.nodeType === Node.TEXT_NODE) return node.nodeValue || "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const style = getComputedStyle(node);
    if (node.getAttribute("aria-hidden") === "true" || style.display === "none" || style.visibility === "hidden") return "";
    if (node.matches("select, input, textarea, script, style")) return "";
    const replacement = node.getAttribute("aria-label") || node.getAttribute("alt") ||
      (node.matches("svg") ? (node.querySelector("title") || {}).textContent : "");
    const text = replacement || contentText(node);
    return style.display === "inline" ? text : " " + text + " ";
  };

  const spokenText = (element) => tidy(element.getAttribute("aria-label") || contentText(element));

  const spokenLabel = (element) => {
    const owners = (element.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)).filter(Boolean);
    if (owners.length > 0) return tidy(owners.map(spokenText).join(" "));
    return tidy(element.getAttribute("aria-label")) || tidy([...(element.labels || [])].map(spokenText).join(" "));
  };

  const ROLES_NAMED_BY_CONTENT = [
    "button", "cell", "checkbox", "columnheader", "gridcell", "heading", "link", "menuitem", "menuitemcheckbox",
    "menuitemradio", "option", "radio", "row", "rowheader", "switch", "tab", "tooltip", "treeitem",
  ];
  const FORM_ROLES = ["textbox", "searchbox", "combobox", "listbox", "spinbutton", "slider"];

  const isNamedByRole = (role) => ROLES_NAMED_BY_CONTENT.includes(role) || FORM_ROLES.includes(role);

  const nameFor = (element) => {
    const role = roleOf(element);
    const label = role ? spokenLabel(element) : labelTextFor(element);
    if (label) return label;
    if (isButtonInput(element)) return captionOfButtonInput(element) || undefined;
    const text = ROLES_NAMED_BY_CONTENT.includes(role)
      ? spokenText(element)
      : FORM_ROLES.includes(role) ? "" : (element.textContent || "").trim();
    if (text && text.length <= 120) return text;
    if (!isNamedByRole(role)) return undefined;
    return tidy(element.getAttribute("title")) || tidy(element.getAttribute("placeholder")) || undefined;
  };

  // REC-02: report how many elements the proposed locator matches right now.
  const countMatches = (element, role, name) => {
    if (!name) return 1;
    let count = 0;
    const candidates = document.querySelectorAll(element.tagName);
    for (const candidate of candidates) {
      if (candidate.closest && candidate.closest("[data-atomy-ui]")) continue;
      if (roleOf(candidate) !== role) continue;
      if (nameFor(candidate) === name) count += 1;
    }
    return count || 1;
  };

  const isFoundByText = (element, role, name) =>
    !!role && !!name && !isNamedByRole(role) && !spokenLabel(element);

  const describe = (element) => {
    if (!element || element.nodeType !== 1) return undefined;
    if (element.closest && element.closest("[data-atomy-ui]")) return undefined;
    const role = roleOf(element);
    const name = nameFor(element);
    const label = labelTextFor(element);
    const description = {
      tag: element.tagName.toLowerCase(),
      matchCount: countMatches(element, role, name),
    };
    if (role && !isFoundByText(element, role, name)) description.role = role;
    if (name) description.name = name;
    if (label) description.label = label;
    if (element.tagName === "INPUT") description.inputType = (element.type || "text").toLowerCase();
    // A target identified only by position is fragile (REC-02).
    if (!name && !label) description.fragile = true;
    if (description.matchCount > 1) description.within = containersOf(element);
    return description;
  };

  const CLICKABLE = "button, a[href], [role=button], [role=link], [role=menuitem], [role=tab]";

  const clickedControl = (element) => {
    if (!element || element.nodeType !== 1 || element.matches("input, select, textarea") || nameFor(element)) return element;
    const control = element.closest(CLICKABLE);
    return control && nameFor(control) ? control : element;
  };

  const CONTAINER_ROLES = {
    FIELDSET: "group", FORM: "form", SECTION: "region", NAV: "navigation", ARTICLE: "article",
    ASIDE: "complementary", DIALOG: "dialog", TABLE: "table", TR: "row", LI: "listitem",
  };

  const containersOf = (element) => {
    const found = [];
    for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
      const role = node.getAttribute("role") || CONTAINER_ROLES[node.tagName];
      if (!role) continue;
      const legend = node.tagName === "FIELDSET" ? node.querySelector("legend") : null;
      const name = spokenLabel(node) || (legend ? spokenText(legend) : "");
      if (name && name.length <= 120) found.push({ role: role, name: name });
    }
    return found;
  };

  const FILLABLE_TYPES = ["text", "email", "search", "tel", "url", "password", "number"];

  const fillable = (element) => {
    const tag = element.tagName.toLowerCase();
    if (tag === "textarea") return !element.disabled && !element.readOnly;
    if (tag !== "input") return false;
    const type = (element.type || "text").toLowerCase();
    return FILLABLE_TYPES.indexOf(type) !== -1 && !element.disabled && !element.readOnly;
  };

  const observe = (element) => {
    const sensitive = isSensitive(element);
    const holdsValue = element.tagName === "INPUT" || element.tagName === "TEXTAREA";
    const observation = {
      text: sensitive || holdsValue ? "" : (element.textContent || "").trim().slice(0, 500),
      fillable: fillable(element),
      sensitive: sensitive,
    };
    if (element.id) observation.selector = "#" + CSS.escape(element.id);
    else if (element.name) observation.selector = '[name="' + CSS.escape(element.name) + '"]';
    if (element.tagName === "SELECT") {
      observation.options = [].slice
        .call(element.options)
        .map((option) => (option.label || option.textContent || "").trim());
    }
    if (element.type === "checkbox" || element.type === "radio") {
      observation.state = element.checked ? "checked" : "unchecked";
    } else if ("disabled" in element) {
      observation.state = element.disabled ? "disabled" : "enabled";
    }
    return observation;
  };

  const surfaces = {};
  let surfaceUrl = null;
  let hiddenForCapture = false;
  let chromeObserver = null;

  const DOCK_STYLE = {
    top: { top: "12px", left: "50%", transform: "translateX(-50%)" },
    bottom: { bottom: "12px", left: "50%", transform: "translateX(-50%)" },
    left: { left: "12px", top: "50%", transform: "translateY(-50%)" },
    right: { right: "12px", top: "50%", transform: "translateY(-50%)" },
    "top-right": { right: "24px", top: "84px" },
    "bottom-right": { right: "22px", bottom: "22px" },
  };

  const attachHost = (host) => {
    const parent = document.documentElement;
    if (parent && !host.isConnected) parent.appendChild(host);
  };

  const surface = (name) => {
    if (surfaces[name]) return surfaces[name];
    if (surfaceUrl === null) return null;
    const host = document.createElement("div");
    host.setAttribute("data-atomy-ui", "");
    const root = host.attachShadow({ mode: "closed" });
    const frame = document.createElement("iframe");
    frame.title = name === "strip" ? "Atomy recorder" : "Atomy notification";
    frame.src = surfaceUrl + "&surface=" + name;
    frame.style.cssText = "display:block;border:0;width:100%;height:100%;color-scheme:light;";
    root.appendChild(frame);
    surfaces[name] = { host: host, frame: frame, visible: false, dock: "top", area: null, width: 1, height: 1, dx: 0, dy: 0 };
    layout(surfaces[name]);
    attachHost(host);
    return surfaces[name];
  };

  const hiddenEdge = (entry) => ({
    right: entry.area ? Math.max(0, window.innerWidth - entry.area.width) : 0,
    bottom: entry.area ? Math.max(0, window.innerHeight - entry.area.height) : 0,
  });

  const layout = (entry) => {
    const shown = entry.visible && !hiddenForCapture;
    const covered = hiddenEdge(entry);
    const position = Object.assign({}, DOCK_STYLE[entry.dock]);
    for (const edge of ["right", "bottom"]) {
      if (position[edge]) position[edge] = parseInt(position[edge], 10) + covered[edge] + "px";
    }
    if (position.top === "50%") position.top = (window.innerHeight - covered.bottom) / 2 + "px";
    const rules = Object.assign(
      {
        all: "initial",
        position: "fixed",
        "z-index": "2147483646",
        width: entry.width + "px",
        height: entry.height + "px",
        overflow: "hidden",
        "border-radius": "12px",
        "box-shadow": "0 4px 18px rgba(23,41,54,0.22)",
        visibility: shown ? "visible" : "hidden",
        "pointer-events": shown ? "auto" : "none",
      },
      position,
    );
    if (entry.dx || entry.dy) {
      rules.transform = (rules.transform || "") + " translate(" + entry.dx + "px," + entry.dy + "px)";
    }
    entry.host.removeAttribute("style");
    for (const rule of Object.keys(rules)) entry.host.style.setProperty(rule, rules[rule], "important");
  };

  const placeSurface = (name, next) => {
    if (next === null) {
      if (surfaces[name]) surfaces[name].host.remove();
      delete surfaces[name];
      return false;
    }
    const entry = surface(name);
    if (entry === null) return false;
    Object.assign(entry, next);
    layout(entry);
    return true;
  };

  const mountChrome = (url) => {
    surfaceUrl = url;
    surface("strip");
    if (chromeObserver === null) {
      chromeObserver = new MutationObserver(() => {
        for (const name of Object.keys(surfaces)) attachHost(surfaces[name].host);
      });
      chromeObserver.observe(document, { childList: true, subtree: true });
    }
  };

  const nearestEdge = (box) => {
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const distances = { top: y, bottom: window.innerHeight - y, left: x, right: window.innerWidth - x };
    return Object.keys(distances).reduce((best, edge) => (distances[edge] < distances[best] ? edge : best));
  };

  const dragStrip = (dx, dy, done) => {
    const entry = surfaces.strip;
    if (!entry) return null;
    Object.assign(entry, { dx: dx, dy: dy });
    layout(entry);
    if (!done) return null;
    const edge = nearestEdge(entry.host.getBoundingClientRect());
    Object.assign(entry, { dx: 0, dy: 0 });
    layout(entry);
    return edge;
  };

  let pickModifier = "ctrlKey";

  const modifierHeld = (event) => !!event[pickModifier];

  const labelFor = (description) => {
    if (!description) return "";
    const name = description.name || description.label || "";
    const role = description.role || (name && !description.label ? "text" : description.tag);
    const title = role.charAt(0).toUpperCase() + role.slice(1);
    return (name ? title + " · " + name : title) + " · " + description.matchCount + " match" + (description.matchCount === 1 ? "" : "es");
  };

  let hint = null;

  const showHint = (element, description) => {
    if (!hint || !hint.isConnected) {
      hint = document.createElement("div");
      hint.setAttribute("data-atomy-ui", "");
      hint.style.cssText =
        "position:fixed;z-index:2147483647;pointer-events:none;font:12px/1.4 system-ui,sans-serif;" +
        "background:#17343e;color:#fff;padding:4px 9px;border-radius:6px;max-width:60vw;" +
        "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      document.documentElement.appendChild(hint);
    }
    const box = element.getBoundingClientRect();
    hint.textContent = labelFor(description);
    hint.style.display = "block";
    hint.style.left = Math.max(0, box.left) + "px";
    hint.style.top = (box.top >= 38 ? box.top - 38 : box.bottom + 10) + "px";
  };

  const hideHint = () => {
    if (hint && hint.isConnected) hint.style.display = "none";
  };

  const proposePick = (element) => {
    const description = describe(element);
    if (!description) return;
    pickedElement = element;
    showHighlight(element);
    hideHint();
    emit({ type: "pick", target: description, observed: observe(element) });
  };

  const releasePick = (restoreFocus) => {
    const element = pickedElement;
    pickedElement = null;
    candidate = null;
    clearHighlight();
    hideHint();
    if (restoreFocus !== true) return false;
    if (element && element.isConnected && typeof element.focus === "function") {
      element.focus({ preventScroll: true });
      if (document.activeElement === element) return true;
    }
    if (lastApplicationFocus && lastApplicationFocus.isConnected) {
      lastApplicationFocus.focus({ preventScroll: true });
      return document.activeElement === lastApplicationFocus;
    }
    return false;
  };

  const PICKABLE =
    "a[href],button,input:not([type=hidden]),select,textarea,h1,h2,h3,h4,h5,h6,table,img,[role],p,label,li";

  const pickable = () =>
    [].slice.call(document.querySelectorAll(PICKABLE)).filter((element) => {
      if (element.closest("[data-atomy-ui]")) return false;
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility === "visible";
    });

  const moveCandidate = (step) => {
    const elements = pickable();
    if (elements.length === 0) return;
    const from = elements.indexOf(candidate || lastApplicationFocus);
    const next = from === -1 ? (step > 0 ? 0 : elements.length - 1) : from + step;
    candidate = elements[(next + elements.length) % elements.length];
    candidate.scrollIntoView({ block: "nearest", inline: "nearest" });
    hovered = candidate;
    showHighlight(candidate);
    showHint(candidate, describe(candidate));
  };

  // ----------------------------------------------------------------- highlight
  const ensureHighlight = () => {
    if (highlight && highlight.isConnected) return highlight;
    highlight = document.createElement("div");
    highlight.setAttribute("data-atomy-highlight", "");
    // Fixed and non-interactive: no layout shift, no hit-test interception.
    highlight.style.cssText =
      "position:fixed;pointer-events:none;z-index:2147483645;border:3px solid #098a79;box-sizing:border-box;" +
      "background:rgba(9,138,121,0.06);border-radius:5px;transition:none;margin:0;padding:0;";
    document.documentElement.appendChild(highlight);
    return highlight;
  };

  const showHighlight = (element) => {
    if (!element || element.nodeType !== 1) return;
    const box = element.getBoundingClientRect();
    const node = ensureHighlight();
    node.style.display = "block";
    node.style.left = box.left - 6 + "px";
    node.style.top = box.top - 6 + "px";
    node.style.width = box.width + 12 + "px";
    node.style.height = box.height + 12 + "px";
  };

  const clearHighlight = () => {
    if (highlight && highlight.isConnected) highlight.style.display = "none";
    hovered = null;
    if (pickedElement && pickedElement.isConnected) showHighlight(pickedElement);
  };

  const followPick = () => {
    const element = pickedElement || candidate;
    if (element && element.isConnected) showHighlight(element);
  };

  // ------------------------------------------------------------------ listeners
  // REC-01: Atomy's own controls are never an application target. Every delegated
  // listener ignores anything that happened inside the strip, and the strip's host
  // is skipped by description and matching, so it cannot appear in a locator.
  const insideChrome = (event) => {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    const target = event.target;
    return !!(target && target.nodeType === 1 && target.closest && target.closest("[data-atomy-ui]"));
  };

  const onPointerMove = (event) => {
    if (insideChrome(event)) return;
    // REC-02: Ctrl+hover outlines the candidate during recording; inspect mode
    // outlines without a modifier, as a deliberate picking session.
    const outlining = mode === "inspect" || (mode === "record" && modifierHeld(event));
    if (!outlining) {
      if (hovered !== null) {
        clearHighlight();
        hideHint();
      }
      return;
    }
    const element = event.target;
    if (element === hovered) return;
    hovered = element;
    showHighlight(element);
    const description = describe(element);
    if (description) showHint(element, description);
  };

  // While paused, interaction is reported as identity only so the editor can flag a
  // gap (GUI-06). No target, value or key ever accompanies it.
  const noteGap = () => {
    if (mode === "paused") emit({ type: "gap" });
  };

  const onClick = (event) => {
    if (insideChrome(event) || !event.isTrusted) return;
    noteGap();
    // REC-02: a modified click picks the target. It never activates the control,
    // so a picked Sign in cannot submit the form.
    if (mode === "inspect" || (mode === "record" && modifierHeld(event))) {
      // GUI-05: consume the selection gesture so it cannot activate the control.
      event.preventDefault();
      event.stopImmediatePropagation();
      proposePick(event.target);
      return;
    }
    if (mode !== "record") return;
    emit({ type: "click", target: describe(clickedControl(event.target)) });
  };

  const onChange = (event) => {
    if (insideChrome(event) || !event.isTrusted) return;
    if (controllerFill) return;
    noteGap();
    if (mode !== "record") return;
    const element = event.target;
    if (!element || element.nodeType !== 1) return;
    const type = (element.type || "").toLowerCase();
    if (type === "checkbox" || type === "radio") {
      emit({ type: "change", target: describe(element), checked: !!element.checked });
      return;
    }
    if (element.tagName === "SELECT") {
      emit({ type: "change", target: describe(element), value: element.value });
      return;
    }
    commitEdit(element);
  };

  const editKey = (element) =>
    [element.id, element.name, labelTextFor(element) || "", element.tagName].join("|");

  const onInput = (event) => {
    if (insideChrome(event)) return;
    if (controllerFill) return;
    const element = event.target;
    if (!element || element.nodeType !== 1) return;
    // A framework echoing a value back into a control is not a user edit, and must
    // not clear the paused-edit marker.
    if (!event.isTrusted) return;
    if (mode === "record" && !edited.has(element)) requestControl("editing");
    edited.add(element);
    if (mode === "paused") {
      suppressedEdits.add(editKey(element));
      noteGap();
      return;
    }
    if (mode === "record") suppressedEdits.delete(editKey(element));
  };

  const commitEdit = (element) => {
    if (controllerFill) return;
    if (mode !== "record") return;
    // REC-02: a commit flushes a pending edit. Leaving a control the analyst only
    // looked at is not an edit, so it records nothing.
    if (!element || !edited.has(element)) return;
    if (focusValues.has(element) && focusValues.get(element) === element.value) return;
    // Typed during the gap: the gap is already flagged and the value is never
    // recorded. The marker stays until the analyst edits the control again, because
    // one commit can be followed by further commits from the same stale value.
    if (suppressedEdits.has(editKey(element))) return;
    if (!element || (element.tagName !== "INPUT" && element.tagName !== "TEXTAREA")) return;
    const type = (element.type || "text").toLowerCase();
    if (type === "checkbox" || type === "radio" || type === "hidden" || type === "file") return;
    if (isSensitive(element)) {
      // The value never leaves the page for a credential control.
      emit({ type: "input-commit", target: describe(element), sensitive: true });
    } else {
      emit({ type: "input-commit", target: describe(element), value: element.value });
    }
    focusValues.set(element, element.value);
    edited.delete(element);
  };

  const onFocusOut = (event) => {
    if (insideChrome(event)) return;
    commitEdit(event.target);
  };

  const onFocusIn = (event) => {
    if (insideChrome(event)) return;
    lastApplicationFocus = event.target;
    const element = event.target;
    if (element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA")) {
      focusValues.set(element, element.value);
    }
  };

  const shortcut = (event, letter) =>
    event.isTrusted && event.altKey && event.shiftKey && event.code === "Key" + letter;

  // REC-01: a discoverable shortcut focuses the strip; Escape returns to the page.
  const onChromeKeyDown = (event) => {
    if (shortcut(event, "A")) {
      event.preventDefault();
      requestControl("focus-strip");
    } else if (capturing && shortcut(event, "P")) {
      event.preventDefault();
      const element = insideChrome(event) ? lastApplicationFocus : event.target;
      if (element && element !== document.body) proposePick(element);
      else requestControl("pick-element");
    } else if (event.isTrusted && event.key === "Escape" && pickedElement !== null) {
      event.preventDefault();
      event.stopImmediatePropagation();
      requestControl("escape");
    }
  };

  const onPickKeyDown = (event) => {
    if (event.key === "Escape") requestControl("pick-cancelled");
    else if (event.key === "Enter" && candidate) proposePick(candidate);
    else if (event.key === "ArrowDown" || event.key === "ArrowRight") moveCandidate(1);
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") moveCandidate(-1);
    else if (event.key === "Tab") moveCandidate(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  const onKeyDown = (event) => {
    if (insideChrome(event) || !event.isTrusted) return;
    if (mode === "inspect") {
      onPickKeyDown(event);
      return;
    }
    noteGap();
    if (mode !== "record") return;
    // Only deliberate commit keys are reported; printable keystrokes never are.
    if (event.key !== "Enter" && event.key !== "Tab" && event.key !== "Escape") return;
    if (event.key === "Enter") {
      const element = event.target;
      if (element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA")) commitEdit(element);
      emit({ type: "key-commit", key: "Enter", target: describe(event.target) });
    }
  };

  const onPickPress = (event) => {
    if (insideChrome(event) || !event.isTrusted) return;
    if (mode !== "inspect" && !(mode === "record" && modifierHeld(event))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  // REC-02: some platforms reserve the modified click for their own menu — macOS
  // turns Ctrl+click into a context menu and never fires a click at all. Picking
  // therefore also listens here, so the documented gesture works everywhere. An
  // unmodified right-click stays the application's own.
  const onContextMenu = (event) => {
    if (insideChrome(event) || !event.isTrusted) return;
    if (mode !== "record" && mode !== "inspect") return;
    if (mode === "record" && !modifierHeld(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    proposePick(event.target);
  };

  // Pasted content is never read, in any mode.
  const onPaste = (event) => {
    if (insideChrome(event)) return;
    if (mode !== "record") return;
    const element = event.target;
    if (element && isSensitive(element)) event.stopPropagation();
  };

  const CAPTURE_LISTENERS = [
    ["pointermove", onPointerMove],
    ["pointerdown", onPickPress],
    ["mousedown", onPickPress],
    ["mouseup", onPickPress],
    ["click", onClick],
    ["input", onInput],
    ["change", onChange],
    ["focusout", onFocusOut],
    ["keydown", onKeyDown],
    ["contextmenu", onContextMenu],
    ["paste", onPaste],
  ];

  const setCapturing = (active) => {
    if (active === capturing) return;
    capturing = active;
    for (const entry of CAPTURE_LISTENERS) {
      if (active) document.addEventListener(entry[0], entry[1], true);
      else document.removeEventListener(entry[0], entry[1], true);
    }
  };

  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("keydown", onChromeKeyDown, true);
  document.addEventListener("scroll", followPick, true);
  window.addEventListener("resize", followPick);
  window.addEventListener("pagehide", clearHighlight);

  // ---------------------------------------------------------------- control API
  window.__atomySetMode = (next) => {
    mode = next === "record" || next === "inspect" || next === "paused" ? next : "idle";
    if (mode !== "idle") setCapturing(true);
    if (mode !== "inspect") candidate = null;
    clearHighlight();
    if (mode === "inspect") moveCandidate(0);
    return mode;
  };

  window.__atomyMountChrome = mountChrome;
  window.__atomyPlace = placeSurface;
  window.__atomyDragStrip = dragStrip;
  window.__atomyReleasePick = releasePick;

  window.__atomyFocusSurface = (name) => {
    const entry = surfaces[name];
    if (!entry || !entry.visible) return false;
    entry.frame.focus({ preventScroll: true });
    return true;
  };

  window.__atomyChromeVisible = (visible) => {
    hiddenForCapture = visible === false;
    for (const name of Object.keys(surfaces)) layout(surfaces[name]);
    if (hiddenForCapture) {
      if (highlight) highlight.style.display = "none";
      hideHint();
    } else {
      clearHighlight();
    }
    return !hiddenForCapture;
  };

  window.__atomyChromeState = () => {
    const strip = surfaces.strip;
    const box = strip ? strip.host.getBoundingClientRect() : null;
    return {
      mounted: !!(strip && strip.host.isConnected),
      visible: !!(strip && strip.visible && !hiddenForCapture),
      hosts: document.querySelectorAll("[data-atomy-ui]").length,
      dock: strip ? strip.dock : null,
      mode: mode,
      capturing: capturing,
      reachable: !!(strip && strip.host.shadowRoot),
      box: box && { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
      picked: pickedElement !== null,
    };
  };

  // REC-02: the picking modifier is configurable.
  window.__atomySetPickModifier = (next) => {
    pickModifier =
      next === "altKey" || next === "metaKey" || next === "shiftKey" ? next : "ctrlKey";
    return pickModifier;
  };

  window.__atomyTeardown = () => {
    setCapturing(false);
    pickedElement = null;
    candidate = null;
    clearHighlight();
    if (highlight) highlight.remove();
    highlight = null;
    if (hint) hint.remove();
    hint = null;
    mode = "idle";
  };

  window.__atomyFlush = () => commitEdit(document.activeElement);

  window.__atomyControllerFill = (active) => {
    controllerFill = active === true;
    return controllerFill;
  };

  // The controller records its own confirmed fills, so the page must not record the
  // commit that follows when focus later leaves the control.
  window.__atomyControllerFilled = (selector) => {
    const element = document.querySelector(selector);
    if (!element) return;
    suppressedEdits.add(editKey(element));
    // The controller already recorded this value, so a later focusout must not
    // read it as a pending edit of the analyst's.
    focusValues.set(element, element.value);
  };

  window.__atomyDocumentId = () => documentId;
})();
`;
