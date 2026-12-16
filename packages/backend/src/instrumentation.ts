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
  // True while the controller applies a confirmed fill through Playwright. That fill
  // is already recorded by the controller, so the page must not record it again.
  let controllerFill = false;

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
      if (roleOf(candidate) !== role) continue;
      if (nameFor(candidate) === name) count += 1;
    }
    return count || 1;
  };

  const describe = (element) => {
    if (!element || element.nodeType !== 1) return undefined;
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
  const onPointerMove = (event) => {
    if (mode !== "inspect") return;
    const element = event.target;
    if (element === hovered) return;
    hovered = element;
    showHighlight(element);
  };

  // While paused, interaction is reported as identity only so the editor can flag a
  // gap (GUI-06). No target, value or key ever accompanies it.
  const noteGap = () => {
    if (mode === "paused") emit({ type: "gap" });
  };

  const onClick = (event) => {
    noteGap();
    if (mode === "inspect") {
      // GUI-05: consume the selection gesture so it cannot activate the control.
      event.preventDefault();
      event.stopImmediatePropagation();
      emit({ type: "pick", target: describe(event.target) });
      return;
    }
    if (mode !== "record") return;
    emit({ type: "click", target: describe(event.target) });
  };

  const onChange = (event) => {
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

  const onFocusOut = (event) => commitEdit(event.target);

  const onKeyDown = (event) => {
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

  // Pasted content is never read, in any mode.
  const onPaste = (event) => {
    if (mode !== "record") return;
    const element = event.target;
    if (element && isSensitive(element)) event.stopPropagation();
  };

  document.addEventListener("pointermove", onPointerMove, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("input", onInput, true);
  document.addEventListener("change", onChange, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("paste", onPaste, true);

  window.addEventListener("pagehide", clearHighlight);

  // ---------------------------------------------------------------- control API
  window.__atomySetMode = (next) => {
    mode = next === "record" || next === "inspect" || next === "paused" ? next : "idle";
    if (mode !== "inspect") clearHighlight();
    return mode;
  };

  window.__atomyTeardown = () => {
    document.removeEventListener("pointermove", onPointerMove, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("input", onInput, true);
    document.removeEventListener("change", onChange, true);
    document.removeEventListener("focusout", onFocusOut, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("paste", onPaste, true);
    clearHighlight();
    if (highlight && highlight.isConnected) highlight.remove();
    highlight = null;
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
    if (element) suppressedEdits.add(editKey(element));
  };

  window.__atomyDocumentId = () => documentId;
})();
`;
