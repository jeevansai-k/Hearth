// Small DOM helpers, icons, formatting, and the shared controls.

import { invoke } from "./bridge.js";
import { Spring, animate, setStyle, valueOf, project, rubberband, VelocityTracker, reducedMotion } from "./spring.js";

/* ── DOM ─────────────────────────────────────────────────────────────── */

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") {
      for (const [prop, val] of Object.entries(v)) {
        if (prop.startsWith("--")) el.style.setProperty(prop, val);
        else el.style[prop] = val;
      }
    }
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/* ── Icons (stroke glyphs drawn on a 24px grid) ───────────────────────── */

const P = {
  shield: '<path d="M12 3.2c-2.4 1.7-5 2.6-8 2.9v6.3c0 4.6 3.3 7.6 8 9.4 4.7-1.8 8-4.8 8-9.4V6.1c-3-.3-5.6-1.2-8-2.9z"/>',
  shieldCheck: '<path d="M12 3.2c-2.4 1.7-5 2.6-8 2.9v6.3c0 4.6 3.3 7.6 8 9.4 4.7-1.8 8-4.8 8-9.4V6.1c-3-.3-5.6-1.2-8-2.9z"/><path d="M8.6 12.3l2.4 2.4 4.6-4.9"/>',
  shieldSlash: '<path d="M12 3.2c-2.4 1.7-5 2.6-8 2.9v6.3c0 4.6 3.3 7.6 8 9.4 4.7-1.8 8-4.8 8-9.4V6.1c-3-.3-5.6-1.2-8-2.9z"/><path d="M3 3l18 18"/>',
  pause: '<path d="M12 3.2c-2.4 1.7-5 2.6-8 2.9v6.3c0 4.6 3.3 7.6 8 9.4 4.7-1.8 8-4.8 8-9.4V6.1c-3-.3-5.6-1.2-8-2.9z"/><path d="M10 9.5v5M14 9.5v5"/>',
  overview: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><rect x="13.5" y="13.5" width="7" height="7" rx="2"/>',
  activity: '<path d="M3 12h3.5l2.5-6 4 12 2.5-6H21"/>',
  rules: '<path d="M8.5 6.5h12M8.5 12h12M8.5 17.5h12"/><circle cx="4.5" cy="6.5" r="1.2"/><circle cx="4.5" cy="12" r="1.2"/><circle cx="4.5" cy="17.5" r="1.2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  chevronRight: '<path d="M9.5 6l6 6-6 6"/>',
  chevronDown: '<path d="M6 9.5l6 6 6-6"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.3 2.4 3.4 5.2 3.4 8.5s-1.1 6.1-3.4 8.5c-2.3-2.4-3.4-5.2-3.4-8.5S9.7 5.9 12 3.5z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  block: '<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.6v.1"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  person: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>',
  terminal: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M7.5 9.5l3 2.5-3 2.5M12.5 15h4"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.9 12.2c.1 1 .9 1.8 1.9 1.8h5.4c1 0 1.8-.8 1.9-1.8L17.5 7"/>',
  power: '<path d="M12 3.5v8"/><path d="M7 6.3a7.5 7.5 0 1 0 10 0"/>',
  bolt: '<path d="M13 3L5.5 13.5H12L11 21l7.5-10.5H12L13 3z"/>',
};

export function icon(name, cls = "") {
  const span = document.createElement("span");
  span.innerHTML = `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || ""}</svg>`;
  return span.firstChild;
}

/* ── Formatting ──────────────────────────────────────────────────────── */

const nf = new Intl.NumberFormat();
export const num = (n) => nf.format(n ?? 0);

export function ago(ms, nowMs = Date.now()) {
  const s = Math.max(0, Math.round((nowMs - ms) / 1000));
  if (s < 5) return "now";
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

export function since(ms) {
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const SERVICES = {
  20: "FTP", 21: "FTP", 22: "SSH", 25: "SMTP", 53: "DNS", 67: "DHCP", 80: "HTTP", 110: "POP3", 123: "NTP",
  143: "IMAP", 443: "HTTPS", 465: "SMTPS", 587: "SMTP", 853: "DNS over TLS", 993: "IMAPS", 995: "POP3S",
  1194: "OpenVPN", 1900: "SSDP", 3478: "STUN", 5222: "XMPP", 5353: "mDNS", 8080: "HTTP", 8443: "HTTPS", 51820: "WireGuard",
};
export const service = (port) => SERVICES[port] || null;

export const actionLabel = (a) => ({ allow: "Allowed", deny: "Blocked", reject: "Rejected" })[a] || a;
export const actionVerb = (a) => ({ allow: "Allow", deny: "Block", reject: "Reject" })[a] || a;
export const isBlock = (a) => a !== "allow";

export function verdictPill(action, label = actionLabel(action)) {
  return h("span", { class: `pill ${isBlock(action) ? "block" : "allow"}` }, icon(isBlock(action) ? "block" : "check"), label);
}

export function destination(c) {
  return c.host || c.dst_ip;
}

export function reasonText(ev) {
  const r = ev.reason || {};
  switch (r.kind) {
    case "rule": return `Matched the rule “${r.rule_name}”.`;
    case "user": return `You ${ev.action === "allow" ? "allowed" : "blocked"} this when asked.`;
    case "timeout": return `Nobody answered in time, so the default (${actionVerb(ev.action).toLowerCase()}) was applied.`;
    case "no_app": return `The app wasn’t open to ask you, so the default (${actionVerb(ev.action).toLowerCase()}) was applied.`;
    case "paused": return "Protection was paused, so everything was allowed.";
    default: return "";
  }
}

/* ── App avatars: real desktop icon when we can find one ──────────────── */

const iconCache = new Map();
function hue(s) {
  let x = 0;
  for (const ch of s) x = (x * 31 + ch.charCodeAt(0)) >>> 0;
  return x % 360;
}

export function avatar(conn, size = 28) {
  const name = conn?.process_name || conn?.label || "";
  const el = h("span", { class: "avatar", style: { "--s": `${size}px`, "--hue": hue(name || "?") } });
  if (!name || name === "Unknown process") {
    el.classList.add("unknown");
    el.append(icon("terminal"));
    el.firstChild.style.cssText = `width:${size * 0.58}px;height:${size * 0.58}px`;
    return el;
  }
  el.append(name.replace(/^[^A-Za-z0-9]+/, "").charAt(0).toUpperCase() || "?");
  const key = `${conn.process_path || ""}|${name}`;
  if (!iconCache.has(key)) {
    iconCache.set(key, invoke("app_icon", { path: conn.process_path || null, name }).catch(() => null));
  }
  iconCache.get(key).then((url) => {
    if (!url) return;
    const img = h("img", { src: url, alt: "" });
    img.onload = () => {
      el.classList.add("has-icon");
      el.firstChild.nodeType === 3 && (el.firstChild.textContent = "");
      img.classList.add("ready");
    };
    el.append(img);
  });
  return el;
}

/* ── Switch: tap to flip, or drag the knob; follows the pointer 1:1 ───── */

export function switchControl({ checked = false, onChange, label, small = false, disabled = false }) {
  const el = h("button", { class: `switch${small ? " small" : ""}`, role: "switch", "aria-checked": String(checked), "aria-label": label, disabled });
  const knob = h("span", { class: "knob" });
  el.append(knob);
  // Track width minus track height (knob is height - 4, with 2px insets).
  const travel = () => (small ? 13 : 16);
  const knobSize = () => (small ? 15 : 18);
  let value = checked;
  requestAnimationFrame(() => setStyle(knob, { x: value ? travel() : 0 }));

  const settle = (next, velocity = 0, fromGesture = false) => {
    const changed = next !== value;
    value = next;
    el.setAttribute("aria-checked", String(next));
    animate(knob, { x: next ? travel() : 0, width: knobSize() }, {
      damping: fromGesture && Math.abs(velocity) > 300 ? 0.78 : 1,
      response: 0.3,
      velocity: { x: velocity },
    });
    if (changed) onChange?.(next);
  };

  let drag = null;
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    el.setPointerCapture(e.pointerId);
      // Press feedback: the knob stretches toward its travel, immediately.
    animate(knob, { width: knobSize() + 6, x: value ? travel() - 6 : 0 }, { response: 0.22 });
    drag = { startX: e.clientX, origin: valueOf(knob, "x"), moved: false, tracker: new VelocityTracker() };
    drag.tracker.add(e.clientX);
  });
  el.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.startX;
    if (!drag.moved && Math.abs(dx) < 3) return;
    drag.moved = true;
    drag.tracker.add(e.clientX);
    const max = travel() - 6;
    let x = drag.origin + dx;
    if (x < 0) x = rubberband(x, 20);
    if (x > max) x = max + rubberband(x - max, 20);
    setStyle(knob, { x });
  });
  const end = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!d.moved) return settle(!value);
    const v = d.tracker.velocity();
    const resting = valueOf(knob, "x") + project(v, 0.99);
    settle(resting > travel() / 2, v, true);
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", () => { drag = null; settle(value); });
  el.addEventListener("lostpointercapture", () => { if (drag) { drag = null; settle(value); } });
  el.addEventListener("keydown", (e) => {
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); settle(!value); }
  });
  el.addEventListener("click", (e) => e.preventDefault());
  el.setChecked = (next) => {
    if (next === value || drag) return;
    value = next;
    el.setAttribute("aria-checked", String(next));
    animate(knob, { x: next ? travel() : 0 }, { response: 0.3 });
  };
  return el;
}

/* ── Segmented control with a sliding thumb ────────────────────────────── */

export function segmented({ options, value, onChange, label }) {
  const el = h("div", { class: "seg", role: "radiogroup", "aria-label": label });
  const thumb = h("span", { class: "seg-thumb" });
  el.append(thumb);
  const buttons = options.map(([v, text]) =>
    h("button", { type: "button", role: "radio", "aria-checked": String(v === value), "data-value": v, tabindex: v === value ? "0" : "-1" }, text)
  );
  el.append(...buttons);
  let current = value;
  let placed = false;

  const place = (instant) => {
    const b = buttons.find((b) => b.dataset.value === current);
    if (!b || !b.offsetWidth) return;
    const props = { x: b.offsetLeft, width: b.offsetWidth };
    if (instant || !placed) { setStyle(thumb, props); placed = true; }
    else animate(thumb, props, { response: 0.32 });
  };
  const select = (v, notify = true) => {
    if (v === current) return;
    current = v;
    buttons.forEach((b) => {
      const on = b.dataset.value === v;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
    });
    place(false);
    if (notify) onChange?.(v);
  };
  // Respond on press, not on release.
  buttons.forEach((b) => b.addEventListener("pointerdown", (e) => { if (e.button === 0) select(b.dataset.value); }));
  buttons.forEach((b) => b.addEventListener("click", () => select(b.dataset.value)));
  el.addEventListener("keydown", (e) => {
    const i = buttons.findIndex((b) => b.dataset.value === current);
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = buttons[(i + d + buttons.length) % buttons.length];
    select(next.dataset.value);
    next.focus();
  });
  new ResizeObserver(() => place(true)).observe(el);
  el.setValue = (v) => select(v, false);
  el.getValue = () => current;
  return el;
}

/* ── Toasts: enter from the bottom edge, leave the same way ────────────── */

export function toast(message, { action, onAction, error = false, duration = 4200 } = {}) {
  const layer = $(".toast-layer") || document.body.appendChild(h("div", { class: "toast-layer" }));
  const el = h("div", { class: `toast${error ? " error" : ""}`, role: "status" }, h("span", {}, message));
  if (action) {
    el.append(h("button", { class: "btn", onclick: () => { onAction?.(); dismiss(); } }, action));
  } else {
    el.style.paddingRight = "16px";
  }
  layer.append(el);
  setStyle(el, { y: 60, opacity: 0, scale: 0.96 });
  animate(el, { y: 0, opacity: 1, scale: 1 }, { response: 0.4 });
  let timer = setTimeout(dismiss, duration);
  el.addEventListener("pointerenter", () => clearTimeout(timer));
  el.addEventListener("pointerleave", () => (timer = setTimeout(dismiss, 1800)));
  let gone = false;
  function dismiss() {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    animate(el, { y: 60, opacity: 0, scale: 0.96 }, { response: 0.35 }).then(() => el.remove());
  }
  return dismiss;
}

export { Spring, animate, setStyle };

/* ── Odometer: digits roll to their new value on a spring ─────────────── */

export function odometer(value = 0, format = num) {
  const el = h("span", { class: "odo", "aria-live": "off" });
  const label = h("span", { class: "sr-only" });
  let text = "";
  let cols = [];
  const build = (next, animateFromOld) => {
    const old = cols;
    el.replaceChildren(label);
    cols = [...next].map((ch, i) => {
      if (!/\d/.test(ch)) {
        const s = h("span", { class: "odo-sep", "aria-hidden": "true" }, ch);
        el.append(s);
        return null;
      }
      const strip = h("span", { class: "odo-strip" }, ..."0123456789".split("").map((d) => h("span", {}, d)));
      const col = h("span", { class: "odo-col", "aria-hidden": "true" }, strip);
      el.append(col);
      // Columns line up from the right so 999 → 1,000 rolls naturally.
      const fromRight = next.length - i;
      const prev = old.find((c) => c && c.fromRight === fromRight);
      const start = animateFromOld && prev ? prev.spring.value : Number(ch);
      const spring = new Spring({ value: start, precision: 0.002, onUpdate: (v) => (strip.style.transform = `translateY(${-v}em)`) });
      strip.style.transform = `translateY(${-start}em)`;
      return { fromRight, spring, strip, digit: Number(ch) };
    });
  };
  el.update = (n) => {
    const next = format(n);
    label.textContent = next;
    if (next === text) return;
    const sameShape = text.length === next.length && [...text].every((c, i) => /\d/.test(c) === /\d/.test(next[i]));
    if (!sameShape) build(next, text !== "");
    text = next;
    [...next].forEach((ch, i) => {
      const c = cols[i];
      if (!c) return;
      const d = Number(ch);
      if (reducedMotion()) c.spring.set(d);
      else c.spring.to(d, { damping: 0.86, response: 0.5 });
    });
  };
  el.update(value);
  return el;
}

/* ── Sparkline (tiny bars) ─────────────────────────────────────────────── */

export function sparkline(values, { width = 120, height = 18, gap = 1.5 } = {}) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("class", "spark");
  svg.setAttribute("aria-hidden", "true");
  const max = Math.max(1, ...values.map(([a, b]) => a + b));
  const bw = width / values.length - gap;
  values.forEach(([a, b], i) => {
    const x = i * (bw + gap);
    const ha = Math.max(a + b > 0 ? 1.5 : 1, ((a + b) / max) * height);
    const hb = (b / max) * height;
    const bar = document.createElementNS(NS, "rect");
    bar.setAttribute("x", x); bar.setAttribute("width", bw); bar.setAttribute("rx", 0.8);
    bar.setAttribute("y", height - ha); bar.setAttribute("height", ha);
    bar.setAttribute("class", a + b ? "s-allow" : "s-none");
    svg.append(bar);
    if (hb > 0) {
      const red = document.createElementNS(NS, "rect");
      red.setAttribute("x", x); red.setAttribute("width", bw); red.setAttribute("rx", 0.8);
      red.setAttribute("y", height - hb); red.setAttribute("height", hb);
      red.setAttribute("class", "s-block");
      svg.append(red);
    }
  });
  return svg;
}
