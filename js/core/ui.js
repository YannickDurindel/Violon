// Tiny DOM toolkit: build elements without innerHTML (so no escaping bugs), plus
// the reusable widgets shared by every screen.

const SVG_NS = "http://www.w3.org/2000/svg";

/** h('button', { class: 'btn', onclick: fn, 'aria-label': 'x' }, 'Texte', child) */
export function h(tag, props = {}, ...children) {
  const el = tag === "svg" || props?.svg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || k === "svg") continue;
    // aria-* states are tri-state: "false" is meaningful (aria-pressed, aria-checked, aria-expanded…).
    if (typeof v === "boolean" && k.startsWith("aria-")) { el.setAttribute(k, String(v)); continue; }
    if (v === false) continue;
    if (k === "class") el.setAttribute("class", Array.isArray(v) ? v.filter(Boolean).join(" ") : v);
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "text") el.textContent = v;
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }
export function render(el, ...children) { clear(el); append(el, children); return el; }

const ICONS = {
  tuner: "M3 17a9 9 0 0 1 18 0M12 17l4-6M12 8V6",
  train: "M3 19h4v-4h4v-4h4V7h6",
  play: "M8 5v14l11-7z",
  book: "M4 5h11a3 3 0 0 1 3 3v11H7a3 3 0 0 1-3-3zM8 9h7M8 13h5",
  chart: "M4 20V10M10 20V4M16 20v-8M22 20H2",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4",
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z",
  flame: "M12 3c1 4 5 5 5 10a5 5 0 0 1-10 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 1-9z",
  check: "M5 12.5l4.5 4.5L19 7",
  x: "M6 6l12 12M18 6L6 18",
  mic: "M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3zM6 11a6 6 0 0 0 12 0M12 17v4",
  pause: "M8 5v14M16 5v14",
  stop: "M6 6h12v12H6z",
  skip: "M5 5l9 7-9 7zM18 5v14",
  loop: "M17 3l3 3-3 3M4 11V9a3 3 0 0 1 3-3h13M7 21l-3-3 3-3M20 13v2a3 3 0 0 1-3 3H4",
  speaker: "M4 9v6h4l5 4V5L8 9zM16 9a4 4 0 0 1 0 6",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5",
  heart: "M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.5-7 10-7 10z",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  download: "M12 4v12M7 11l5 5 5-5M4 20h16",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  info: "M12 11v6M12 7.5v.01M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  back: "M15 5l-7 7 7 7",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
};

export function icon(name, size = 20) {
  const svg = h("svg", { svg: true, viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "currentColor",
    "stroke-width": 1.8, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false", class: "icon" });
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", ICONS[name] || ICONS.info);
  svg.append(path);
  return svg;
}

/** Segmented choice (WAI-ARIA radio group: arrows move + select, Home/End, roving tabindex).
 *  Returns { el, set(value), setDisabled(bool), get value }. */
export function pills({ options, value, onChange, label, className = "" }) {
  let current = value, disabled = false;
  const buttons = options.map(o => h("button", {
    type: "button", class: ["pill", o.value === current && "active"], role: "radio", "aria-checked": o.value === current,
    tabindex: o.value === current || (o === options[0] && !options.some(x => x.value === current)) ? 0 : -1, dataset: { value: String(o.value) },
    onclick: () => choose(o.value),
  }, h("span", { class: "n" }, o.label), o.detail ? h("span", { class: "d" }, o.detail) : null));
  const el = h("div", { class: ["pill-row", className], role: "radiogroup", "aria-label": label,
    onkeydown: e => {
      if (disabled) return;
      const i = buttons.indexOf(document.activeElement);
      const next = radioKeyTarget(e.key, i < 0 ? 0 : i, buttons.length);
      if (next == null) return;
      e.preventDefault();
      buttons[next].focus();
      choose(options[next].value);
    } }, buttons);
  function choose(v) { if (disabled || v === current) return; set(v); onChange?.(v); }
  function set(v) {
    current = v;
    let any = options.some(o => o.value === v);
    buttons.forEach((b, i) => {
      const on = options[i].value === v;
      b.classList.toggle("active", on); b.setAttribute("aria-checked", String(on));
      b.tabIndex = on || (!any && i === 0) ? 0 : -1;
    });
  }
  return { el, set, get value() { return current; }, setDisabled(d) { disabled = d; buttons.forEach(b => (b.disabled = d)); } };
}

/** Index to move to for a radio-group key press, or null when the key is not handled. Pure (tested). */
export function radioKeyTarget(key, index, count) {
  if (!count) return null;
  switch (key) {
    case "ArrowRight": case "ArrowDown": return (index + 1) % count;
    case "ArrowLeft": case "ArrowUp": return (index - 1 + count) % count;
    case "Home": return 0;
    case "End": return count - 1;
    default: return null;
  }
}

let uid = 0;
export function toggle({ label, checked = false, onChange, hint }) {
  const id = "sw" + ++uid;
  const input = h("input", { type: "checkbox", id, checked, onchange: () => onChange?.(input.checked) });
  const el = h("label", { class: "switch-row panel", for: id },
    h("span", { class: "switch-label" }, label, hint ? h("small", {}, hint) : null),
    h("span", { class: "switch" }, input, h("span", { class: "switch-track" }, h("span", { class: "switch-thumb" }))));
  return { el, input, set(v) { input.checked = v; }, setDisabled(d) { input.disabled = d; } };
}

/** ±50¢ gauge with a bead, colored by closeness. */
export function centsMeter() {
  const bead = h("span", { class: "meter-bead" });
  const el = h("div", { class: "cents-meter", role: "img", "aria-label": "Justesse" },
    h("div", { class: "meter-line" }, h("span", { class: "tick lo" }), h("span", { class: "tick mid" }), h("span", { class: "tick hi" }), bead));
  return {
    el,
    set(cents, pass = 12, near = 45) {
      if (cents == null) { bead.style.left = "50%"; bead.className = "meter-bead"; return; }
      bead.style.left = 50 + Math.max(-50, Math.min(50, cents)) + "%";
      const a = Math.abs(cents);
      bead.className = "meter-bead " + (a <= pass ? "good" : a <= near ? "near" : "bad");
    },
  };
}

export const fmtCents = c => (c > 0 ? "+" : "") + Math.round(c) + "¢";
export const fmtHz = f => f.toFixed(1) + " Hz";
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---- feedback: toasts and the screen-reader live region ----

/** Toasts: errors persist until dismissed; others auto-dismiss but pause while hovered or focused. */
export function toast(message, { kind = "info", ms = 4200 } = {}) {
  let host = document.getElementById("toasts");
  if (!host) {
    host = h("div", { id: "toasts", class: "toasts", "aria-live": "polite", "aria-atomic": "false" });
    document.body.append(host);
  }
  // Identical messages are not stacked (persistent error toasts would otherwise pile up).
  for (const old of host.children) if (old.dataset.msg === message && old.classList.contains(kind)) return old;
  const t = h("div", { dataset: { msg: message }, class: ["toast", kind], role: kind === "error" ? "alert" : "status" }, h("span", { class: "toast-msg" }, message));
  const dismiss = () => { t.classList.add("out"); setTimeout(() => t.remove(), 300); };
  let timer = null;
  const start = () => { if (kind !== "error") { clearTimeout(timer); timer = setTimeout(dismiss, ms); } };
  const stop = () => clearTimeout(timer);
  if (kind === "error") {
    t.append(h("button", { type: "button", class: "toast-close", "aria-label": "Fermer le message", onclick: dismiss }, icon("x", 16)));
  } else {
    t.addEventListener("pointerenter", stop); t.addEventListener("pointerleave", start);
    t.addEventListener("focusin", stop); t.addEventListener("focusout", start);
  }
  host.append(t);
  start();
  return t;
}

/** Show a modal <dialog> and give focus back to `opener` (default: the element focused before) when it closes. */
export function openDialog(dialog, opener = document.activeElement) {
  const back = opener && opener !== document.body ? opener : null;
  dialog.addEventListener("close", () => {
    if (back && back.isConnected) back.focus({ preventScroll: true });
  }, { once: true });
  if (!dialog.open) dialog.showModal();
  // Native modal dialogs already trap focus and close on Escape; make sure something inside has focus.
  if (!dialog.contains(document.activeElement)) { const f = dialog.querySelector("[autofocus], button, [href], input, select"); if (f) f.focus(); else { dialog.tabIndex = -1; dialog.focus(); } }
  return dialog;
}

export function announce(message) {
  const live = document.getElementById("live");
  if (!live) return;
  live.textContent = "";
  setTimeout(() => (live.textContent = message), 30);
}

/** Stars (0–3) as accessible markup. */
export function stars(n, max = 3) {
  return h("span", { class: "stars", role: "img", "aria-label": `${n} étoile${n > 1 ? "s" : ""} sur ${max}` },
    Array.from({ length: max }, (_, i) => h("span", { class: ["star", i < n && "on"] }, icon("star", 18))));
}
