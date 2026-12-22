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

  const emit = (payload) => {
    sequence += 1;
    const envelope = Object.assign(
      { sessionId: SESSION_ID, documentId, frameUrl: location.href, sequence },
      payload,
    );
    try {
      if (typeof window.__atomyEmit === "function") window.__atomyEmit(envelope);
    } catch (_) {
      /* the channel is gone; nothing to do inside the page */
    }
  };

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

  const roleOf = (element) => {
    const explicit = element.getAttribute("role");
    if (explicit) return explicit;
    if (element.tagName === "INPUT") {
      const type = (element.type || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "search") return "searchbox";
      if (type === "submit" || type === "button") return "button";
      return "textbox";
    }
    return ROLE_FOR_TAG[element.tagName] || undefined;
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
      if (label) return (label.textContent || "").trim();
    }
    const wrapping = element.closest("label");
    if (wrapping) return (wrapping.textContent || "").trim();
    return undefined;
  };

  const nameFor = (element) => {
    const label = labelTextFor(element);
    if (label) return label;
    const text = (element.textContent || "").trim();
    if (text && text.length <= 120) return text;
    const placeholder = element.getAttribute("placeholder");
    return placeholder ? placeholder.trim() : undefined;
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
    if (role) description.role = role;
    if (name) description.name = name;
    if (label) description.label = label;
    if (element.tagName === "INPUT") description.inputType = (element.type || "text").toLowerCase();
    // A target identified only by position is fragile (REC-02).
    if (!name && !label) description.fragile = true;
    return description;
  };

  // --------------------------------------------------------------------- strip
  // REC-01: one compact strip, idle on the first line and recording on the second.
  // It lives in a closed shadow root so the application's styles and scripts cannot
  // reach into it, but that isolation is presentation only (§8.1): every privileged
  // action goes to the controller, which decides from the frame it really came from.
  let chromeHost = null;
  let chromeRoot = null;
  let chromeObserver = null;
  let dock = "top";
  let expanded = false;
  let kind = "Case";

  const DOCK_STYLE = {
    top: "top:0;left:50%;transform:translateX(-50%);",
    bottom: "bottom:0;left:50%;transform:translateX(-50%);",
    left: "left:0;top:50%;transform:translateY(-50%);",
    right: "right:0;top:50%;transform:translateY(-50%);",
  };

  const send = (type) => {
    try {
      if (typeof window.__atomyCommand === "function") return window.__atomyCommand({ type: type });
    } catch (_) {
      /* the channel is gone */
    }
    return undefined;
  };

  const chromeStyles =
    ":host{all:initial;}" +
    ".strip{position:fixed;z-index:2147483646;display:flex;gap:6px;align-items:center;" +
    "font:13px/1.4 system-ui,sans-serif;background:#111827;color:#f9fafb;padding:6px 8px;" +
    "border-radius:6px;box-shadow:0 1px 6px rgba(0,0,0,0.3);margin:6px;}" +
    "button,select{font:inherit;background:#1f2937;color:#f9fafb;border:1px solid #374151;" +
    "border-radius:4px;padding:3px 8px;cursor:pointer;}" +
    "button:focus-visible,select:focus-visible{outline:2px solid #60a5fa;outline-offset:1px;}" +
    "button[disabled],select[disabled]{opacity:0.5;cursor:default;}" +
    ".more{display:flex;gap:6px;}";

  const buildChrome = () => {
    const host = document.createElement("div");
    host.setAttribute("data-atomy-ui", "");
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = chromeStyles;
    const strip = document.createElement("div");
    strip.className = "strip";
    strip.setAttribute("role", "toolbar");
    strip.setAttribute("aria-label", "Atomy recorder");
    strip.tabIndex = -1;
    root.appendChild(style);
    root.appendChild(strip);
    return { host: host, root: root, strip: strip };
  };

  const action = (label, type, disabled) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("data-atomy-action", type);
    if (disabled) button.disabled = true;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      send(type);
    });
    return button;
  };

  const renderChrome = () => {
    if (!chromeRoot) return;
    const strip = chromeRoot.querySelector(".strip");
    if (!strip) return;
    strip.style.cssText = DOCK_STYLE[dock] || DOCK_STYLE.top;
    const status = strip.querySelector("[data-atomy-status]");
    while (strip.firstChild) strip.removeChild(strip.firstChild);

    const selector = document.createElement("select");
    selector.setAttribute("aria-label", "Recording kind");
    for (const option of ["Case", "Block"]) {
      const entry = document.createElement("option");
      entry.value = option;
      entry.textContent = option;
      if (option === kind) entry.selected = true;
      selector.appendChild(entry);
    }
    // REC-01: visible throughout, and locked from Record until save or discard.
    selector.disabled = mode !== "idle";
    selector.addEventListener("change", () => {
      kind = selector.value;
      send(kind === "Block" ? "kind-block" : "kind-case");
    });
    strip.appendChild(selector);

    if (mode === "record") {
      strip.appendChild(action("Stop", "stop-recording"));
      strip.appendChild(action("Take Screenshot", "take-screenshot"));
      strip.appendChild(action("Save Step", "save-step"));
    } else if (mode === "paused") {
      // Screenshots and Save Step disappear while paused (MVP-24).
      strip.appendChild(action("Resume", "resume-recording"));
      strip.appendChild(action("Stop", "stop-recording"));
    } else {
      strip.appendChild(action("Record", "start-recording"));
    }

    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.textContent = expanded ? "Less" : "More";
    toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
    toggle.setAttribute("aria-label", expanded ? "Collapse recorder" : "Expand recorder");
    toggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      expanded = !expanded;
      renderChrome();
      focusChrome();
    });
    strip.appendChild(toggle);

    if (status) strip.appendChild(status);

    if (expanded) {
      const more = document.createElement("div");
      more.className = "more";
      if (mode === "record") {
        // PROJ-05: Insert asks the manager for the block list; nothing is chosen here.
        more.appendChild(action("Insert", "insert-block"));
        more.appendChild(action("Pause", "pause-recording"));
      }
      more.appendChild(action("Cancel", "cancel-recording"));
      const move = document.createElement("button");
      move.type = "button";
      move.textContent = "Move";
      move.setAttribute("aria-label", "Dock recorder to the next edge");
      move.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        moveChrome();
      });
      more.appendChild(move);
      strip.appendChild(more);
    }
  };

  const EDGES = ["top", "right", "bottom", "left"];

  // REC-01: docking moves the strip to another edge. Nothing resizes: the strip is
  // fixed-position, so the application's layout is identical at every edge.
  const moveChrome = () => {
    dock = EDGES[(EDGES.indexOf(dock) + 1) % EDGES.length];
    renderChrome();
    focusChrome();
  };

  const focusChrome = () => {
    if (!chromeRoot) return;
    const first = chromeRoot.querySelector("select,button");
    if (first) first.focus();
  };

  const mountChrome = () => {
    if (chromeHost && chromeHost.isConnected) return;
    const built = buildChrome();
    chromeHost = built.host;
    chromeRoot = built.root;
    document.documentElement.appendChild(chromeHost);
    renderChrome();
    if (!chromeObserver && typeof MutationObserver === "function") {
      // A framework rerender can detach the strip. Reattaching the same host keeps
      // one strip and one set of listeners (REC-01, GUI-04).
      chromeObserver = new MutationObserver(() => {
        if (chromeHost && !chromeHost.isConnected) document.documentElement.appendChild(chromeHost);
      });
      chromeObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
  };

  const unmountChrome = () => {
    if (chromeObserver) chromeObserver.disconnect();
    chromeObserver = null;
    if (chromeHost && chromeHost.isConnected) chromeHost.remove();
    chromeHost = null;
    chromeRoot = null;
  };

  // ---------------------------------------------------------------- element menu
  // REC-02: Ctrl+hover outlines the candidate and names it; Ctrl+click opens the
  // menu for that target without activating it. The modifier is configurable for
  // platforms that reserve Ctrl.
  let pickModifier = "ctrlKey";
  let menuHost = null;
  let menuRoot = null;
  let menuTarget = null;
  let picked = null;

  const modifierHeld = (event) => !!event[pickModifier];

  const FILLABLE_TYPES = ["text", "email", "search", "tel", "url", "password", "number"];

  const fillable = (element) => {
    const tag = element.tagName.toLowerCase();
    if (tag === "textarea") return !element.disabled && !element.readOnly;
    if (tag !== "input") return false;
    const type = (element.type || "text").toLowerCase();
    return FILLABLE_TYPES.indexOf(type) !== -1 && !element.disabled && !element.readOnly;
  };

  const fieldSelector = (element) =>
    element.id ? "#" + CSS.escape(element.id) : '[name="' + element.name + '"]';

  const labelFor = (description) => {
    if (!description) return "";
    const role = description.role || description.tag;
    const name = description.name || description.label || "";
    const head = name ? role + ' · "' + name + '"' : role;
    return head + "  " + description.matchCount + " match" + (description.matchCount === 1 ? "" : "es");
  };

  let hint = null;

  const showHint = (element, description) => {
    if (!hint || !hint.isConnected) {
      hint = document.createElement("div");
      hint.setAttribute("data-atomy-ui", "");
      hint.style.cssText =
        "position:fixed;z-index:2147483647;pointer-events:none;font:12px/1.4 system-ui,sans-serif;" +
        "background:#111827;color:#f9fafb;padding:2px 6px;border-radius:4px;max-width:60vw;" +
        "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
      document.documentElement.appendChild(hint);
    }
    const box = element.getBoundingClientRect();
    hint.textContent = labelFor(description);
    hint.style.display = "block";
    hint.style.left = Math.max(0, box.left) + "px";
    hint.style.top = Math.max(0, box.top - 22) + "px";
  };

  const hideHint = () => {
    if (hint && hint.isConnected) hint.style.display = "none";
  };

  const closeMenu = () => {
    if (menuHost && menuHost.isConnected) menuHost.remove();
    menuHost = null;
    menuRoot = null;
    menuTarget = null;
  };

  const MENU_STYLES =
    ":host{all:initial;}" +
    ".menu{position:fixed;z-index:2147483647;background:#111827;color:#f9fafb;padding:8px;" +
    "border-radius:6px;box-shadow:0 2px 10px rgba(0,0,0,0.35);font:13px/1.4 system-ui,sans-serif;" +
    "display:flex;flex-direction:column;gap:6px;min-width:220px;max-width:280px;}" +
    ".head{font-weight:600;}" +
    "select,input,button{font:inherit;background:#1f2937;color:#f9fafb;border:1px solid #374151;" +
    "border-radius:4px;padding:3px 6px;}" +
    "button{cursor:pointer;}" +
    "button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid #60a5fa;" +
    "outline-offset:1px;}" +
    ".row{display:flex;gap:6px;justify-content:flex-end;}";

  // REC-02: the panel opens beside the element and flips when it is close to an
  // edge, so its confirmation stays on screen and the page never scrolls.
  const placeMenu = (menu, box) => {
    const width = 280;
    const height = 150;
    const margin = 8;
    const room = window.innerWidth - box.right;
    const left = room < width + margin ? Math.max(margin, box.left - width - margin) : box.right + margin;
    const below = window.innerHeight - box.bottom;
    const top = below < height + margin ? Math.max(margin, box.top - height - margin) : box.bottom + margin;
    menu.style.left = Math.min(left, Math.max(margin, window.innerWidth - width - margin)) + "px";
    menu.style.top = Math.min(top, Math.max(margin, window.innerHeight - height - margin)) + "px";
  };

  const openMenu = (element, description) => {
    closeMenu();
    if (!description) return;
    menuTarget = element;
    picked = description;

    const host = document.createElement("div");
    host.setAttribute("data-atomy-ui", "");
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = MENU_STYLES;
    const menu = document.createElement("div");
    menu.className = "menu";
    menu.setAttribute("role", "dialog");
    menu.setAttribute("aria-label", "Element actions");

    const head = document.createElement("div");
    head.className = "head";
    head.textContent = labelFor(description);
    menu.appendChild(head);

    const property = document.createElement("select");
    property.setAttribute("aria-label", "Check property");
    // CHECK-01: a dropdown can also be checked for the options it offers.
    const properties =
      element.tagName === "SELECT"
        ? ["visibility", "text", "state", "options"]
        : ["visibility", "text", "state"];
    for (const option of properties) {
      const entry = document.createElement("option");
      entry.value = option;
      entry.textContent = option;
      property.appendChild(entry);
    }
    menu.appendChild(property);

    const operator = document.createElement("select");
    operator.setAttribute("aria-label", "Check operator");
    const OPERATORS = {
      visibility: ["visible", "hidden"],
      text: ["equals", "contains"],
      state: ["enabled", "disabled", "checked", "unchecked"],
      options: ["containsExactly"],
    };
    const fillOperators = () => {
      while (operator.firstChild) operator.removeChild(operator.firstChild);
      for (const option of OPERATORS[property.value] || []) {
        const entry = document.createElement("option");
        entry.value = option;
        entry.textContent = option;
        operator.appendChild(entry);
      }
      const checkingOptions = property.value === "options";
      expected.style.display = property.value === "text" ? "" : "none";
      optionList.style.display = checkingOptions ? "" : "none";
      ordered.style.display = checkingOptions ? "" : "none";
      if (checkingOptions) {
        // CHECK-01: list what the page offers now, for the analyst to confirm.
        optionList.value = [].slice
          .call(element.options || [])
          .map((option) => (option.label || option.textContent || "").trim())
          .join("\n");
      }
    };
    menu.appendChild(operator);

    const expected = document.createElement("input");
    expected.setAttribute("aria-label", "Expected value");
    // REC-02: prefill the observed text so a text check is one confirmation away.
    expected.value = (element.textContent || "").trim().slice(0, 120);
    menu.appendChild(expected);

    // CHECK-01: an option list needs its own lines, which an input discards.
    const optionList = document.createElement("textarea");
    optionList.setAttribute("aria-label", "Expected options");
    optionList.rows = 4;
    optionList.style.display = "none";
    menu.appendChild(optionList);

    const ordered = document.createElement("input");
    ordered.type = "checkbox";
    ordered.setAttribute("aria-label", "Require matching order");
    ordered.style.display = "none";
    menu.appendChild(ordered);

    property.addEventListener("change", fillOperators);
    fillOperators();

    const row = document.createElement("div");
    row.className = "row";

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      dismissMenu();
    });

    const add = document.createElement("button");
    add.type = "button";
    add.textContent = "Add check";
    add.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const payload = {
        type: "check",
        target: description,
        property: property.value,
        operator: operator.value,
      };
      if (property.value === "text") payload.expected = expected.value;
      if (property.value === "options") {
        payload.expected = optionList.value;
        payload.requireOrder = ordered.checked;
      }
      emit(payload);
      dismissMenu();
    });

    row.appendChild(cancel);
    row.appendChild(add);
    menu.appendChild(row);

    // CRED-01: at a fillable control the analyst can ask for a saved value. The
    // page proposes where; the prompt itself opens in Atomy, never here.
    if (fillable(element)) {
      const saved = document.createElement("div");
      saved.className = "row";
      for (const choice of [
        { label: "Use saved value", mode: "use" },
        { label: "Create saved value", mode: "create" },
      ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = choice.label;
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          emit({
            type: "credential-request",
            requestMode: choice.mode,
            selector: fieldSelector(element),
            target: description,
          });
          dismissMenu();
        });
        saved.appendChild(button);
      }
      menu.appendChild(saved);
    }

    root.appendChild(style);
    root.appendChild(menu);
    document.documentElement.appendChild(host);
    menuHost = host;
    menuRoot = root;
    placeMenu(menu, element.getBoundingClientRect());
    // The confirmation is reachable immediately, by pointer or keyboard.
    add.focus();
  };

  // REC-02: Escape dismisses the menu and returns focus to the picked element.
  const dismissMenu = () => {
    const element = menuTarget;
    closeMenu();
    hideHint();
    if (element && element.isConnected && typeof element.focus === "function") element.focus();
    else if (lastApplicationFocus && lastApplicationFocus.isConnected) lastApplicationFocus.focus();
  };

  // ----------------------------------------------------------------- highlight
  const ensureHighlight = () => {
    if (highlight && highlight.isConnected) return highlight;
    highlight = document.createElement("div");
    highlight.setAttribute("data-atomy-highlight", "");
    // Fixed and non-interactive: no layout shift, no hit-test interception.
    highlight.style.cssText =
      "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #1d4ed8;" +
      "background:rgba(29,78,216,0.08);border-radius:3px;transition:none;margin:0;padding:0;";
    document.documentElement.appendChild(highlight);
    return highlight;
  };

  const showHighlight = (element) => {
    if (!element || element.nodeType !== 1) return;
    const box = element.getBoundingClientRect();
    const node = ensureHighlight();
    node.style.display = "block";
    node.style.left = box.left + "px";
    node.style.top = box.top + "px";
    node.style.width = box.width + "px";
    node.style.height = box.height + "px";
  };

  const clearHighlight = () => {
    if (highlight && highlight.isConnected) highlight.style.display = "none";
    hovered = null;
  };

  // ------------------------------------------------------------------ listeners
  // REC-01: Atomy's own controls are never an application target. Every delegated
  // listener ignores anything that happened inside the strip, and the strip's host
  // is skipped by description and matching, so it cannot appear in a locator.
  const insideChrome = (event) => {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    for (const node of path) if (node === chromeHost) return true;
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
    if (insideChrome(event)) return;
    noteGap();
    // REC-02: a modified click picks the target. It never activates the control,
    // so a picked Sign in cannot submit the form.
    if (mode === "inspect" || (mode === "record" && modifierHeld(event))) {
      // GUI-05: consume the selection gesture so it cannot activate the control.
      event.preventDefault();
      event.stopImmediatePropagation();
      const description = describe(event.target);
      emit({ type: "pick", target: description });
      openMenu(event.target, description);
      return;
    }
    if (mode !== "record") return;
    emit({ type: "click", target: describe(event.target) });
  };

  const onChange = (event) => {
    if (insideChrome(event)) return;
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
      return;
    }
    emit({ type: "input-commit", target: describe(element), value: element.value });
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

  // REC-01: a discoverable shortcut focuses the strip; Escape returns to the page.
  const onChromeKeyDown = (event) => {
    if (event.altKey && event.shiftKey && (event.key === "A" || event.key === "a")) {
      event.preventDefault();
      focusChrome();
      return true;
    }
    // REC-02: the keyboard alternative to Ctrl+click, for platforms that reserve
    // the gesture. It picks whatever the analyst has focused.
    if (event.altKey && event.shiftKey && (event.key === "P" || event.key === "p")) {
      event.preventDefault();
      const element = insideChrome(event) ? lastApplicationFocus : event.target;
      const description = describe(element);
      if (description) {
        emit({ type: "pick", target: description });
        openMenu(element, description);
      }
      return true;
    }
    if (event.key === "Escape" && menuHost !== null) {
      event.preventDefault();
      dismissMenu();
      return true;
    }
    if (event.key === "Escape" && insideChrome(event)) {
      event.preventDefault();
      if (lastApplicationFocus && lastApplicationFocus.isConnected) lastApplicationFocus.focus();
      else if (document.body) document.body.focus();
      return true;
    }
    return false;
  };

  const onKeyDown = (event) => {
    if (onChromeKeyDown(event)) return;
    if (insideChrome(event)) return;
    noteGap();
    if (mode === "inspect" && event.key === "Escape") {
      clearHighlight();
      return;
    }
    if (mode !== "record") return;
    // Only deliberate commit keys are reported; printable keystrokes never are.
    if (event.key !== "Enter" && event.key !== "Tab" && event.key !== "Escape") return;
    if (event.key === "Enter") {
      const element = event.target;
      if (element && (element.tagName === "INPUT" || element.tagName === "TEXTAREA")) commitEdit(element);
      emit({ type: "key-commit", key: "Enter", target: describe(event.target) });
    }
  };

  // REC-02: some platforms reserve the modified click for their own menu — macOS
  // turns Ctrl+click into a context menu and never fires a click at all. Picking
  // therefore also listens here, so the documented gesture works everywhere. An
  // unmodified right-click stays the application's own.
  const onContextMenu = (event) => {
    if (insideChrome(event)) return;
    if (mode !== "record" && mode !== "inspect") return;
    if (mode === "record" && !modifierHeld(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const description = describe(event.target);
    emit({ type: "pick", target: description });
    openMenu(event.target, description);
  };

  // Pasted content is never read, in any mode.
  const onPaste = (event) => {
    if (insideChrome(event)) return;
    if (mode !== "record") return;
    const element = event.target;
    if (element && isSensitive(element)) event.stopPropagation();
  };

  document.addEventListener("pointermove", onPointerMove, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("input", onInput, true);
  document.addEventListener("change", onChange, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("contextmenu", onContextMenu, true);
  document.addEventListener("paste", onPaste, true);

  window.addEventListener("pagehide", clearHighlight);

  // ---------------------------------------------------------------- control API
  window.__atomySetMode = (next) => {
    mode = next === "record" || next === "inspect" || next === "paused" ? next : "idle";
    if (mode !== "inspect") clearHighlight();
    renderChrome();
    return mode;
  };

  // REC-01: the strip is mounted on an approved page and taken down with the
  // session. Capture hides it so no Atomy pixel can reach a piece of evidence.
  window.__atomyMountChrome = (visible) => {
    if (visible === false) {
      unmountChrome();
      return false;
    }
    mountChrome();
    return true;
  };

  window.__atomyChromeVisible = (visible) => {
    if (!chromeHost) return false;
    chromeHost.style.display = visible === false ? "none" : "";
    return visible !== false;
  };

  // SHOT-01: capture feedback appears in place and never steals focus.
  window.__atomyCaptureFeedback = (caption) => {
    if (!chromeRoot) return false;
    const strip = chromeRoot.querySelector(".strip");
    if (!strip) return false;
    let status = chromeRoot.querySelector("[data-atomy-status]");
    if (!status) {
      status = document.createElement("span");
      status.setAttribute("data-atomy-status", "");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      strip.appendChild(status);
    }
    status.textContent = "Captured " + String(caption || "the current view");
    return true;
  };

  window.__atomyCaptureStatus = () => {
    if (!chromeRoot) return null;
    const status = chromeRoot.querySelector("[data-atomy-status]");
    return status ? status.textContent : null;
  };

  window.__atomyChromeState = () => ({
    mounted: !!(chromeHost && chromeHost.isConnected),
    hosts: document.querySelectorAll("[data-atomy-ui]").length,
    dock: dock,
    expanded: expanded,
    mode: mode,
    reachable: !!(chromeHost && chromeHost.shadowRoot),
  });

  // REC-02: the picking modifier is configurable.
  window.__atomySetPickModifier = (next) => {
    pickModifier =
      next === "altKey" || next === "metaKey" || next === "shiftKey" ? next : "ctrlKey";
    return pickModifier;
  };

  window.__atomyMenuState = () => {
    if (menuRoot === null) return null;
    const menu = menuRoot.querySelector(".menu");
    const box = menu ? menu.getBoundingClientRect() : null;
    return {
      open: true,
      head: (menuRoot.querySelector(".head") || {}).textContent || "",
      target: picked,
      left: box ? box.left : 0,
      top: box ? box.top : 0,
      right: box ? box.right : 0,
      bottom: box ? box.bottom : 0,
    };
  };

  window.__atomyConfirmCheck = () => {
    if (menuRoot === null) return false;
    const buttons = menuRoot.querySelectorAll("button");
    for (const button of buttons) {
      if (button.textContent === "Add check") {
        button.click();
        return true;
      }
    }
    return false;
  };

  window.__atomyCheckEditor = () => {
    if (menuRoot === null) return null;
    const selects = menuRoot.querySelectorAll("select");
    const property = selects[0];
    const operator = selects[1];
    const expected = menuRoot.querySelector('[aria-label="Expected options"]:not([style*="none"])')
      || menuRoot.querySelector('[aria-label="Expected value"]');
    const labels = (node) => [].slice.call(node ? node.options : []).map((option) => option.value);
    return {
      properties: labels(property),
      operators: labels(operator),
      expected: expected ? expected.value : "",
      requireOrder: !!(menuRoot.querySelector('[aria-label="Require matching order"]') || {}).checked,
    };
  };

  window.__atomySelectProperty = (name) => {
    if (menuRoot === null) return false;
    const property = menuRoot.querySelector("select");
    if (!property) return false;
    property.value = name;
    property.dispatchEvent(new Event("change"));
    return property.value === name;
  };

  window.__atomyMenuAction = (label) => {
    if (menuRoot === null) return false;
    const buttons = menuRoot.querySelectorAll("button");
    for (const button of buttons) {
      if (button.textContent === label) {
        button.click();
        return true;
      }
    }
    return false;
  };

  window.__atomyCancelMenu = () => {
    if (menuRoot === null) return false;
    const buttons = menuRoot.querySelectorAll("button");
    for (const button of buttons) {
      if (button.textContent === "Cancel") {
        button.click();
        return true;
      }
    }
    return false;
  };

  window.__atomyTeardown = () => {
    document.removeEventListener("pointermove", onPointerMove, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("focusout", onFocusOut, true);
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("contextmenu", onContextMenu, true);
    document.removeEventListener("paste", onPaste, true);
    clearHighlight();
    if (highlight && highlight.isConnected) highlight.remove();
    highlight = null;
    unmountChrome();
    closeMenu();
    if (hint && hint.isConnected) hint.remove();
    hint = null;
    mode = "idle";
    delete window[MARKER];
  };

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
