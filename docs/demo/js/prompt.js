// Connection request window: one request at a time, newest waits its turn.

import { invoke, listen, request, appWindow } from "./bridge.js";
import { h, $, icon, avatar, service, toast, animate, setStyle } from "./ui.js";
import { reducedMotion } from "./spring.js";

let prompts = [];
let current = null;
let busy = false;
let armedAt = 0;
let expanded = false;

const stage = $("#stage");
const scopeSel = $("#scope");
const lifetimeSel = $("#lifetime");
const actions = $(".actions");
const GUARD_MS = 700;

lifetimeSel.addEventListener("change", () => (scopeSel.disabled = lifetimeSel.value === "once"));

function scopeOptions(c) {
  const app = c.process_name || "This app";
  const dest = c.host || c.dst_ip;
  return [
    ["process_host", `${app} → ${dest}`],
    ["process_host_port", `${app} → ${dest}:${c.dst_port}`],
    ["process", `${app} → any host`],
    ["host", `Any app → ${dest}`],
  ];
}

function kv(pairs) {
  return h("dl", {}, pairs.filter(([, v]) => v != null && v !== "").map(([k, v, mono]) =>
    h("div", { class: "kv-row" }, h("dt", {}, k), h("dd", { class: mono ? "mono selectable" : "selectable" }, String(v)))));
}

function card(p) {
  const c = p.conn;
  const svc = service(c.dst_port);
  const details = h("div", { class: "details", hidden: !expanded },
    kv([["Path", c.process_path, true], ["Command", c.command, true], ["Process", c.pid], ["User", c.user_name ? `${c.user_name} (${c.uid})` : c.uid],
      ["Parent", c.parent_name ? `${c.parent_name} (${c.parent_pid})` : null], ["Address", c.dst_ip, true], ["From", `${c.src_ip}:${c.src_port}`, true]]));
  const toggle = h("button", { class: "disclosure", "aria-expanded": String(expanded) }, icon("chevronRight"), "Details");
  toggle.addEventListener("click", () => {
    expanded = !expanded;
    toggle.setAttribute("aria-expanded", String(expanded));
    details.hidden = !expanded;
    fitWindow();
  });
  const host = c.host || c.dst_ip;
  const C = 2 * Math.PI * 21;
  const ring = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  ring.setAttribute("viewBox", "0 0 46 46");
  ring.setAttribute("class", "ring");
  ring.innerHTML = `<circle cx="23" cy="23" r="21" class="ring-track"/><circle cx="23" cy="23" r="21" class="ring-time" stroke-dasharray="${C}" stroke-dashoffset="0"/>`;
  const packet = h("span", { class: `packet${p.default_action === "allow" ? "" : " wary"}` });
  const route = h("div", { class: "route", "aria-hidden": "true" },
    h("div", { class: "node node-app" }, avatar(c, 46), h("span", { class: "node-label" }, c.process_name || "Unknown")),
    h("div", { class: "lane" }),
    h("div", { class: "gate" }, ring, icon("shield")),
    h("div", { class: "lane" }),
    h("div", { class: "node node-dest" }, h("span", { class: "planet" }, icon("globe")), h("span", { class: "node-label" }, host)),
    packet);
  const el = h("div", { class: "req" },
    route,
    h("div", { class: "headline" }, h("b", {}, c.process_name || "An unknown process"), " wants to connect to ", h("b", { class: "selectable" }, host)),
    h("div", { class: "sub" }, `Port ${c.dst_port}${svc ? ` · ${svc}` : ""} · ${c.protocol.toUpperCase()}`, c.host ? [" · ", h("span", { class: "mono" }, c.dst_ip)] : ""),
    p.waiting > 1 ? h("span", { class: "pill neutral waiting" }, `${p.waiting} connections waiting on this answer`) : null,
    toggle,
    details);
  el.ring = ring.querySelector(".ring-time");
  el.ringLength = C;
  el.packet = packet;
  el.route = route;
  // Park the packet just before the gate once the layout exists.
  requestAnimationFrame(() => setStyle(packet, { x: geometry(route).wait }));
  return el;
}

function geometry(route) {
  const r = route.getBoundingClientRect();
  const center = (sel) => {
    const b = route.querySelector(sel).getBoundingClientRect();
    return b.left - r.left + b.width / 2 - 5;
  };
  const gate = route.querySelector(".gate").getBoundingClientRect();
  return { app: center(".node-app .avatar"), wait: gate.left - r.left - 16, gate: gate.left - r.left + 4, dest: center(".planet") };
}

/** Plays the answer out: through the gate to the destination, or back home. */
function playAnswer(el, action) {
  if (!el?.route || reducedMotion()) return new Promise((r) => setTimeout(r, 120));
  const g = geometry(el.route);
  const gate = el.route.querySelector(".gate");
  if (action === "allow") {
    gate.classList.add("pass");
    el.packet.classList.remove("wary");
    animate(el.packet, { x: g.dest }, { response: 0.42 }).then(() => el.route.querySelector(".node-dest").classList.add("arrived"));
    return new Promise((r) => setTimeout(r, 560));
  }
  el.packet.classList.add("wary");
  return animate(el.packet, { x: g.gate }, { response: 0.16 }).then(() => {
    gate.classList.add("hit");
    animate(el.packet, { x: g.app + 26 }, { damping: 0.62, response: 0.5, velocity: { x: -700 } });
    return new Promise((r) => setTimeout(r, 420));
  });
}

let fitTimer = 0;
function fitWindow() {
  const win = appWindow();
  const dpi = window.__TAURI__?.dpi;
  if (!win || !dpi) return;
  cancelAnimationFrame(fitTimer);
  fitTimer = requestAnimationFrame(() => {
    const req = stage.querySelector(".req:last-child");
    if (!req) return;
    const chrome = document.body.scrollHeight - stage.clientHeight;
    const height = Math.min(680, Math.max(400, Math.ceil(chrome + req.scrollHeight + 8)));
    win.setSize(new dpi.LogicalSize(440, height)).catch(() => {});
  });
}

function show(p, direction = 1) {
  const prev = stage.querySelector(".req");
  current = p;
  updateCounter();
  if (!p) {
    if (prev) animate(prev, { x: -50 * direction, opacity: 0 }, { response: 0.3 }).then(() => prev.remove());
    if (!window.__TAURI__) stage.append(h("div", { class: "done" }, h("div", {}, h("div", { class: "t-title-3" }, "All caught up"), "No connections are waiting.")));
    else appWindow()?.hide();
    return;
  }
  scopeSel.replaceChildren(...scopeOptions(p.conn).map(([v, t]) => h("option", { value: v }, t)));
  scopeSel.value = p.default_scope;
  lifetimeSel.value = p.default_lifetime;
  scopeSel.disabled = lifetimeSel.value === "once";
  $("#deny").textContent = "Block";
  const next = card(p);
  stage.append(next);
  if (prev) {
    // Answered request leaves to the left; the next one arrives from the right.
    animate(prev, { x: -60 * direction, opacity: 0 }, { response: 0.32 }).then(() => prev.remove());
    setStyle(next, { x: 60 * direction, opacity: 0 });
    animate(next, { x: 0, opacity: 1 }, { response: 0.36 });
  } else {
    setStyle(next, { y: 8, opacity: 0, scale: 0.98 });
    animate(next, { y: 0, opacity: 1, scale: 1 }, { response: 0.34 });
  }
  // Guard against a keystroke meant for another window answering this one.
  armedAt = performance.now() + GUARD_MS;
  actions.classList.add("guard");
  setTimeout(() => current === p && actions.classList.remove("guard"), GUARD_MS);
  fitWindow();
}

function updateCounter() {
  const i = current ? prompts.findIndex((p) => p.prompt_id === current.prompt_id) : -1;
  $("#counter").textContent = prompts.length > 1 && i >= 0 ? `${i + 1} of ${prompts.length}` : "";
}

async function answer(action) {
  if (!current || busy || performance.now() < armedAt) return;
  busy = true;
  const p = current;
  const el = stage.querySelector(".req:last-child");
  actions.classList.add("guard");
  // The answer goes out immediately; the animation is feedback, not a wait.
  const sent = request("answer", {
    prompt_id: p.prompt_id,
    answer: { action, lifetime: lifetimeSel.value, scope: scopeSel.value },
  }).catch((e) => {
    if (!String(e).includes("already")) toast(String(e), { error: true });
  });
  await Promise.all([sent, playAnswer(el, action)]);
  prompts = prompts.filter((x) => x.prompt_id !== p.prompt_id);
  busy = false;
  show(prompts[0] || null);
}

$("#allow").addEventListener("click", () => answer("allow"));
$("#deny").addEventListener("click", () => answer("deny"));
document.addEventListener("keydown", (e) => {
  if (performance.now() < armedAt + 300) return;
  if (e.key === "Escape") { e.preventDefault(); answer("deny"); }
  else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); answer("allow"); }
});

function onPrompts(list) {
  prompts = [...list].sort((a, b) => a.prompt_id - b.prompt_id);
  // While an answer is playing out, answer() moves on when it finishes.
  if (busy) return updateCounter();
  if (current && !prompts.some((p) => p.prompt_id === current.prompt_id)) {
    // Timed out or answered elsewhere.
    show(prompts[0] || null);
  } else if (!current && prompts.length) {
    show(prompts[0]);
  } else {
    updateCounter();
  }
}

/* Countdown to the default action. */
function tick() {
  const bar = $("#progress");
  const text = $("#countdown-text");
  const box = $(".countdown");
  if (current) {
    const total = current.expires_at - current.created_at;
    const left = Math.max(0, current.expires_at - Date.now());
    bar.style.transform = `scaleX(${total > 0 ? left / total : 0})`;
    const el = stage.querySelector(".req:last-child");
    if (el?.ring) el.ring.style.strokeDashoffset = String(el.ringLength * (1 - (total > 0 ? left / total : 0)));
    const secs = Math.ceil(left / 1000);
    const verb = current.default_action === "allow" ? "Allows" : "Blocks";
    text.textContent = `${verb} automatically in ${secs}s`;
    box.classList.toggle("urgent", secs <= 5);
  } else {
    bar.style.transform = "scaleX(0)";
    text.textContent = "";
  }
  requestAnimationFrame(tick);
}
requestAnimationFrame(tick);

(async () => {
  await listen("fw://prompts", onPrompts);
  onPrompts(await invoke("fw_prompts"));
})();
