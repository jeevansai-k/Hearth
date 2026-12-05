// Hearth main window.

import { invoke, listen, request } from "./bridge.js";
import {
  h, $, $$, icon, num, ago, since, service, actionLabel, actionVerb, isBlock, verdictPill, destination,
  reasonText, avatar, switchControl, segmented, toast, animate, setStyle, odometer, sparkline,
} from "./ui.js";
import { LiveShield } from "./shield.js";

const state = {
  link: { connected: false },
  status: null,
  rules: [],
  events: [],
  info: {},
  view: "overview",
  filter: "all",
  query: "",
  ruleQuery: "",
  appFilter: null,
  selectedEvent: null,
};
const MAX_EVENTS = 3000;

/* ════════════════════════════════════════════════════════════════════
   Navigation
   ════════════════════════════════════════════════════════════════════ */

const indicator = $(".nav-indicator");

function placeIndicator(instant) {
  const btn = $(`.nav button[data-view="${state.view}"]`);
  if (!btn) return;
  const props = { y: btn.offsetTop };
  instant ? setStyle(indicator, props) : animate(indicator, props, { response: 0.32 });
}

function show(view, instant = false) {
  if (view === state.view) return;
  const prev = $(`#view-${state.view}`);
  const next = $(`#view-${view}`);
  state.view = view;
  $$(".nav button").forEach((b) => b.toggleAttribute("aria-current", b.dataset.view === view));
  placeIndicator(false);
  if (view !== "activity") closeInspector();
  prev.hidden = true;
  next.hidden = false;
  if (instant) setStyle(next, { opacity: 1, y: 0 });
  else {
    setStyle(next, { opacity: 0, y: 6 });
    animate(next, { opacity: 1, y: 0 }, { response: 0.26 });
  }
  if (view === "activity") renderActivity(true);
  ov.shield?.setVisible(view === "overview");
}

$$(".nav button").forEach((b) => {
  // Select on press: the highlight starts moving the instant the pointer goes down.
  b.addEventListener("pointerdown", (e) => e.button === 0 && show(b.dataset.view));
  b.addEventListener("click", () => show(b.dataset.view));
});

$$("[data-icon]").forEach((el) => el.replaceWith(icon(el.dataset.icon)));

for (const view of $$(".view")) {
  view.addEventListener("scroll", () => view.classList.toggle("scrolled", view.scrollTop > 4), { passive: true });
}

document.addEventListener("keydown", (e) => {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && ["1", "2", "3", "4"].includes(e.key)) {
    e.preventDefault();
    show(["overview", "activity", "rules", "settings"][Number(e.key) - 1]);
  } else if (mod && e.key.toLowerCase() === "f" && (state.view === "activity" || state.view === "rules")) {
    e.preventDefault();
    $(state.view === "activity" ? "#activity-search" : "#rules-search").focus();
  } else if (mod && e.key.toLowerCase() === "n" && state.link.connected) {
    e.preventDefault();
    show("rules");
    openRuleSheet(null, $("#new-rule"));
  } else if (e.key === "Escape" && !$(".sheet-layer:not([data-closing])")) {
    closeInspector();
  }
});

/* ════════════════════════════════════════════════════════════════════
   Service connection
   ════════════════════════════════════════════════════════════════════ */

function serviceState() {
  if (!state.link.connected || !state.status) return "off";
  if (!state.status.firewall_active) return "off";
  return state.status.config.enabled ? "on" : "paused";
}

async function refreshAll() {
  try {
    const [status, rules, events] = await Promise.all([
      request("get_status"),
      request("list_rules"),
      request("list_events", { limit: 1500 }),
    ]);
    state.status = status;
    state.rules = rules;
    state.events = events;
    ov.shield?.seed(events.slice(-400));
  } catch (e) {
    toast(String(e), { error: true });
  }
  renderAll();
}

function onLink(link) {
  const was = state.link.connected;
  state.link = link;
  if (link.connected && !was) refreshAll();
  if (!link.connected) {
    state.status = null;
    renderAll();
  }
}

function onPush(msg) {
  if (!msg) return;
  switch (msg.type) {
    case "event":
      ov.shield?.push(msg.event);
      state.events.push(msg.event);
      if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS);
      if (state.view === "activity") renderActivitySoon();
      break;
    case "status":
      state.status = msg.status;
      updateOverview();
      updateSidebar();
      updateSettings();
      break;
    case "rules":
      state.rules = msg.rules;
      renderRules();
      updateSidebar();
      break;
  }
}

let installing = false;
async function turnOn(button) {
  if (installing) return;
  installing = true;
  const label = button?.textContent;
  if (button) { button.disabled = true; button.textContent = "Waiting for permission…"; }
  try {
    await invoke("install_service");
    toast("Protection is on.");
  } catch (e) {
    if (String(e) !== "Cancelled.") toast(String(e) || "Couldn’t start the service.", { error: true, duration: 7000 });
  } finally {
    installing = false;
    if (button) { button.disabled = false; button.textContent = label; }
  }
}

async function setConfig(patch) {
  if (!state.status) return;
  const config = { ...state.status.config, ...patch };
  try {
    state.status = await request("set_config", { config });
  } catch (e) {
    toast(String(e), { error: true });
  }
  updateOverview();
  updateSidebar();
  updateSettings();
}

/* ════════════════════════════════════════════════════════════════════
   Sidebar
   ════════════════════════════════════════════════════════════════════ */

function updateSidebar() {
  const s = serviceState();
  const card = $("#service-card");
  card.dataset.state = s;
  document.body.dataset.state = s;
  const per = state.status?.stats.per_minute?.slice(-24);
  $("#service-spark").replaceChildren(per ? sparkline(per, { width: 160, height: 16 }) : "");
  const st = state.status;
  $("#service-title").textContent = { on: "Protected", paused: "Paused", off: state.link.connected ? "Firewall stopped" : "Service off" }[s];
  $("#service-caption").textContent = st
    ? `${num(st.stats.total)} checked · ${num(st.rule_count)} rules`
    : "Connections aren’t being checked";
  $("#rule-count").textContent = state.link.connected && state.rules.length ? num(state.rules.length) : "";
}

/* ════════════════════════════════════════════════════════════════════
   Overview
   ════════════════════════════════════════════════════════════════════ */

const ov = {};

function buildOverview() {
  const body = $("#overview-body");
  ov.title = h("div", { class: "hero-title" });
  ov.text = h("div", { class: "hero-text-body" });
  ov.action = h("div", { class: "hero-action" });
  ov.live = h("div", { class: "hero-live t-caption" });
  const canvas = h("canvas", { class: "shield-canvas", "aria-hidden": "true" });
  const tip = h("div", { class: "chart-tip shield-tip", hidden: true });
  ov.hero = h("div", { class: "card hero" },
    canvas, tip,
    h("div", { class: "hero-copy" },
      h("div", { class: "t-overline hero-kicker" }, "Live shield"),
      ov.title, ov.text, ov.action, ov.live));
  ov.shield = new LiveShield(canvas, tip);

  const tile = (label, cls) => {
    const value = h("div", { class: `value ${cls}` });
    value.odo = odometer(0);
    value.append(value.odo);
    const caption = h("div", { class: "t-caption" });
    return { el: h("div", { class: "card tile" }, h("div", { class: "t-headline" }, label), value, caption), value, caption };
  };
  ov.allowed = tile("Allowed", "");
  ov.blocked = tile("Blocked", "block");
  ov.asked = tile("Asked you", "ask");

  ov.bars = h("div", { class: "chart" });
  ov.chartSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  ov.chartSvg.setAttribute("viewBox", "0 0 600 120");
  ov.chartSvg.setAttribute("preserveAspectRatio", "none");
  ov.barEls = [];
  for (let y of [0, 60]) {
    const line = document.createElementNS(ov.chartSvg.namespaceURI, "line");
    line.setAttribute("x1", 0); line.setAttribute("x2", 600); line.setAttribute("y1", y + 0.5); line.setAttribute("y2", y + 0.5);
    line.setAttribute("class", "grid");
    ov.chartSvg.append(line);
  }
  for (let i = 0; i < 60; i++) {
    const a = document.createElementNS(ov.chartSvg.namespaceURI, "rect");
    const b = document.createElementNS(ov.chartSvg.namespaceURI, "rect");
    a.setAttribute("class", "bar-allow");
    b.setAttribute("class", "bar-block");
    for (const r of [a, b]) { r.setAttribute("x", i * 10 + 1.5); r.setAttribute("width", 7); r.setAttribute("rx", 1.5); r.setAttribute("y", 120); r.setAttribute("height", 0); }
    ov.chartSvg.append(a, b);
    ov.barEls.push([a, b]);
  }
  ov.tip = h("div", { class: "chart-tip", hidden: true });
  ov.bars.append(ov.chartSvg, ov.tip);
  ov.bars.addEventListener("pointermove", (e) => {
    const per = state.status?.stats.per_minute;
    if (!per) return;
    const rect = ov.bars.getBoundingClientRect();
    const i = Math.max(0, Math.min(59, Math.floor(((e.clientX - rect.left) / rect.width) * 60)));
    const [a, b] = per[i];
    const minsAgo = 59 - i;
    ov.tip.hidden = false;
    ov.tip.style.left = `${((i + 0.5) / 60) * 100}%`;
    ov.tip.replaceChildren(
      h("div", { class: "t-headline" }, minsAgo === 0 ? "This minute" : `${minsAgo} min ago`),
      h("div", { class: "secondary" }, `${num(a)} allowed · ${num(b)} blocked`)
    );
  });
  ov.bars.addEventListener("pointerleave", () => (ov.tip.hidden = true));
  const chartCard = h("div", { class: "card chart-card" },
    h("div", { class: "chart-head" },
      h("div", { class: "t-headline" }, "Last hour"),
      h("div", { class: "legend t-caption secondary" },
        h("span", {}, h("i", { style: { background: "var(--accent)", opacity: 0.55 } }), "Allowed"),
        h("span", {}, h("i", { style: { background: "var(--red)" } }), "Blocked"))),
    ov.bars,
    h("div", { class: "chart-axis t-caption" }, h("span", {}, "60 min ago"), h("span", {}, "30 min"), h("span", {}, "Now")));

  ov.apps = h("div");
  ov.hosts = h("div");
  body.append(
    ov.hero,
    h("div", { class: "tiles" }, ov.allowed.el, ov.blocked.el, ov.asked.el),
    chartCard,
    h("div", { class: "split" },
      h("div", { class: "card list-card" }, h("div", { class: "t-headline" }, "Most active apps"), ov.apps),
      h("div", { class: "card list-card" }, h("div", { class: "t-headline" }, "Top destinations"), ov.hosts))
  );
}

let heroState = null;
let heroSwitch = null;

function updateOverview() {
  const s = serviceState();
  const st = state.status;
  ov.hero.dataset.state = s;
  ov.shield.setState(s);
  if (heroState !== s) {
    heroState = s;
    ov.action.replaceChildren();
    heroSwitch = null;
    if (s === "off") {
      const btn = h("button", { class: "btn primary large" }, "Turn On Protection…");
      btn.addEventListener("click", () => turnOn(btn));
      ov.action.append(btn);
    } else {
      heroSwitch = switchControl({ checked: s === "on", label: "Protection", onChange: (on) => setConfig({ enabled: on }) });
      ov.action.append(heroSwitch, h("span", { class: "t-headline" }, "Protection"));
    }
  }
  heroSwitch?.setChecked(s === "on");

  if (s === "off") {
    ov.title.textContent = state.link.connected ? "The firewall couldn’t start" : "Protection is off";
    ov.text.textContent = state.link.connected
      ? st?.firewall_error || "nftables rules could not be installed."
      : "The Hearth service isn’t running, so apps can connect anywhere without asking.";
  } else if (s === "paused") {
    ov.title.textContent = "Paused";
    ov.text.textContent = "Every connection is allowed until you turn protection back on.";
  } else {
    ov.title.textContent = "Protected";
    ov.text.textContent = `Every new connection passes through the shield. ${num(st.stats.blocked)} blocked since ${since(st.started_at)}.`;
  }
  const lastMin = st?.stats.per_minute?.at(-1);
  ov.live.textContent = lastMin ? `${num(lastMin[0] + lastMin[1])} connections this minute` : "";

  const stats = st?.stats;
  const started = st ? `since ${since(st.started_at)}` : "service not running";
  ov.allowed.value.odo.update(stats?.allowed ?? 0);
  ov.blocked.value.odo.update(stats?.blocked ?? 0);
  ov.asked.value.odo.update(stats?.prompted ?? 0);
  ov.allowed.caption.textContent = started;
  ov.blocked.caption.textContent = started;
  ov.asked.caption.textContent = stats ? `${num(state.rules.length)} rules remember your answers` : started;

  const per = stats?.per_minute || Array(60).fill([0, 0]);
  const peak = Math.max(4, ...per.map(([a, b]) => a + b));
  per.forEach(([a, b], i) => {
    const [ra, rb] = ov.barEls[i];
    const ha = (Math.max(0, a) / peak) * 116, hb = (Math.max(0, b) / peak) * 116;
    ra.setAttribute("y", 120 - ha - hb); ra.setAttribute("height", ha);
    rb.setAttribute("y", 120 - hb); rb.setAttribute("height", hb);
  });

  const meters = (list, kind) => {
    if (!list?.length) {
      return [h("div", { class: "secondary", style: { padding: "10px 0 14px" } }, stats ? "Nothing yet." : "—")];
    }
    const max = Math.max(...list.map((t) => t.allowed + t.blocked));
    return list.slice(0, 6).map((t) => {
      const total = t.allowed + t.blocked;
      const lead = kind === "app" ? avatar({ process_name: t.label }, 24) : h("span", { class: "globe" }, icon("globe"));
      return h("div", { class: "meter-row", title: t.label },
        lead,
        h("div", { style: { minWidth: 0 } },
          h("div", { class: "name" }, t.label),
          h("div", { class: "meter" },
            h("span", { style: { width: `${(t.allowed / max) * 100}%` } }),
            h("span", { class: "block", style: { left: `${(t.allowed / max) * 100}%`, width: `${(t.blocked / max) * 100}%` } }))),
        h("div", { class: "num" }, num(total), t.blocked ? h("span", { style: { color: "var(--red-text)" } }, ` · ${num(t.blocked)}`) : ""));
    });
  };
  const sig = JSON.stringify([stats?.top_processes, stats?.top_hosts]);
  if (ov.lastSig !== sig) {
    ov.lastSig = sig;
    ov.apps.replaceChildren(...meters(stats?.top_processes, "app"));
    ov.hosts.replaceChildren(...meters(stats?.top_hosts, "host"));
  }
}

/* ════════════════════════════════════════════════════════════════════
   Activity
   ════════════════════════════════════════════════════════════════════ */

const filter = segmented({
  label: "Show",
  value: "all",
  options: [["all", "All"], ["allow", "Allowed"], ["block", "Blocked"]],
  onChange: (v) => { state.filter = v; renderActivity(true); },
});
$("#activity-filter").append(filter);
$("#activity-search").addEventListener("input", (e) => { state.query = e.target.value.trim().toLowerCase(); renderActivity(true); });

let seen = new Set();
let firstActivityRender = true;
let activityTimer = 0;
let lastActivityRender = 0;

function renderActivitySoon() {
  if (activityTimer) return;
  const wait = Math.max(0, 350 - (performance.now() - lastActivityRender));
  activityTimer = setTimeout(() => { activityTimer = 0; renderActivity(false); }, wait);
}

function matches(ev) {
  if (state.appFilter && (ev.conn.process_name || "Unknown process") !== state.appFilter) return false;
  if (state.filter === "allow" && isBlock(ev.action)) return false;
  if (state.filter === "block" && !isBlock(ev.action)) return false;
  if (!state.query) return true;
  const c = ev.conn;
  return [c.process_name, c.process_path, c.host, c.dst_ip, String(c.dst_port), c.command, c.user_name, actionLabel(ev.action)]
    .some((v) => v && String(v).toLowerCase().includes(state.query));
}

function renderActivity(reset) {
  lastActivityRender = performance.now();
  const body = $("#activity-body");
  if (!state.link.connected) {
    body.replaceChildren(offlineEmpty());
    return;
  }
  const list = [];
  for (let i = state.events.length - 1; i >= 0 && list.length < 300; i--) {
    if (matches(state.events[i])) list.push(state.events[i]);
  }
  if (!list.length) {
    body.replaceChildren(empty(
      state.query || state.filter !== "all" ? "search" : "activity",
      state.query || state.filter !== "all" ? "No matching connections" : "No connections yet",
      state.query || state.filter !== "all" ? "Try a different search or filter." : "New outbound connections will appear here as apps make them."));
    return;
  }
  const now = Date.now();
  const sections = [];
  const bucket = (t) => {
    const age = now - t;
    if (age < 60000) return "In the last minute";
    if (age < 600000) return "Last 10 minutes";
    if (age < 3600000) return "Last hour";
    return new Date(t).toDateString() === new Date().toDateString() ? "Earlier today" : "Older";
  };
  for (const ev of list) {
    const c = ev.conn;
    const svc = service(c.dst_port);
    const row = h("button", {
      class: `conn-row row-button${!reset && !firstActivityRender && !seen.has(ev.id) ? " fresh" : ""}`,
      role: "listitem",
      "aria-selected": String(state.selectedEvent?.id === ev.id),
      onclick: () => openInspector(ev),
    },
      avatar(c, 28),
      h("div", { class: "who" },
        h("div", { class: "line1" }, c.process_name || "Unknown process"),
        h("div", { class: "line2" }, ev.reason?.kind === "rule" ? ev.reason.rule_name : reasonShort(ev))),
      h("div", { class: "where" },
        h("div", { class: "line1" }, destination(c)),
        h("div", { class: "line2" }, `${c.host ? c.dst_ip + " · " : ""}port ${c.dst_port}${svc ? " · " + svc : ""}`)),
      h("span", { class: "proto" }, c.protocol),
      h("span", {}, verdictPill(ev.action)),
      h("span", { class: "when", title: new Date(ev.time).toLocaleString() }, ago(ev.time, now)));
    const title = bucket(ev.time);
    if (sections.at(-1)?.title !== title) sections.push({ title, card: h("div", { class: "card activity-list", role: "list" }) });
    sections.at(-1).card.append(row);
  }
  seen = new Set(list.map((e) => e.id));
  firstActivityRender = false;
  body.replaceChildren(appStrip(), ...sections.flatMap((sec) => [h("div", { class: "t-overline section-title" }, sec.title), sec.card]));
}

/* Most active apps as a strip of icons: one tap filters the list to that app. */
function appStrip() {
  const counts = new Map();
  for (let i = state.events.length - 1, n = 0; i >= 0 && n < 800; i--, n++) {
    const c = state.events[i].conn;
    const name = c.process_name || "Unknown process";
    const e = counts.get(name) || { name, conn: c, total: 0, blocked: 0 };
    e.total++;
    if (isBlock(state.events[i].action)) e.blocked++;
    counts.set(name, e);
  }
  const apps = [...counts.values()].sort((a, b) => b.total - a.total).slice(0, 9);
  if (state.appFilter && !apps.some((a) => a.name === state.appFilter)) {
    apps.push({ name: state.appFilter, conn: { process_name: state.appFilter }, total: 0, blocked: 0 });
  }
  const strip = h("div", { class: "app-strip", role: "toolbar", "aria-label": "Filter by app" });
  for (const a of apps) {
    const on = state.appFilter === a.name;
    const chip = h("button", { class: `app-chip${on ? " on" : ""}`, "aria-pressed": String(on), title: `${a.name}: ${a.total} connections, ${a.blocked} blocked` },
      h("span", { class: "chip-icon" }, avatar(a.conn, 34), a.blocked ? h("span", { class: "chip-badge" }, a.blocked > 99 ? "99+" : String(a.blocked)) : ""),
      h("span", { class: "chip-name" }, a.name));
    chip.addEventListener("click", () => {
      state.appFilter = on ? null : a.name;
      renderActivity(true);
    });
    strip.append(chip);
  }
  return strip;
}

function reasonShort(ev) {
  return { user: "You answered", timeout: "No answer — default", no_app: "App closed — default", paused: "Protection paused" }[ev.reason?.kind] || "";
}

setInterval(() => state.view === "activity" && renderActivitySoon(), 15000);

/* Inspector: slides in from the right, leaves the same way. */
let inspector = null;

function openInspector(ev) {
  state.selectedEvent = ev;
  $$(".conn-row").forEach((r) => r.setAttribute("aria-selected", "false"));
  const c = ev.conn;
  const svc = service(c.dst_port);
  const rows = (pairs) => h("dl", {}, pairs.filter(([, v]) => v != null && v !== "").map(([k, v, mono]) =>
    h("div", { class: "kv-row" }, h("dt", {}, k), h("dd", { class: mono ? "mono selectable" : "selectable" }, v))));
  const content = [
    h("div", { class: "inspector-head" },
      avatar(c, 42),
      h("div", { class: "titles" },
        h("div", { class: "t-title-3" }, c.process_name || "Unknown process"),
        h("div", { style: { marginTop: "4px" } }, verdictPill(ev.action), h("span", { class: "t-caption tertiary", style: { marginLeft: "8px" } }, since(ev.time)))),
      h("button", { class: "btn icon plain", "aria-label": "Close", onclick: closeInspector }, icon("close"))),
    h("div", { class: "inspector-body" },
      h("div", { class: "reason" }, icon(ev.reason?.kind === "rule" ? "rules" : ev.reason?.kind === "user" ? "person" : "info"), h("span", {}, reasonText(ev))),
      h("section", { class: "kv" }, h("div", { class: "t-overline" }, "Destination"),
        rows([["Host", c.host || "Unknown"], ["Address", c.dst_ip, true], ["Port", `${c.dst_port}${svc ? ` (${svc})` : ""}`], ["Protocol", c.protocol.toUpperCase()]])),
      h("section", { class: "kv" }, h("div", { class: "t-overline" }, "Process"),
        rows([["Path", c.process_path, true], ["Command", c.command, true], ["Process ID", c.pid], ["User", c.user_name ? `${c.user_name} (${c.uid})` : c.uid],
          ["Parent", c.parent_name ? `${c.parent_name} (${c.parent_pid})` : null], ["Folder", c.cwd, true]])),
      h("section", { class: "kv" }, h("div", { class: "t-overline" }, "Source"),
        rows([["Address", `${c.src_ip}:${c.src_port}`, true]]))),
    h("div", { class: "inspector-foot" },
      h("button", { class: "btn", onclick: (e) => openRuleSheet(ruleFromEvent(ev, "deny"), e.currentTarget) }, icon("block"), "Always Block…"),
      h("button", { class: "btn primary", onclick: (e) => openRuleSheet(ruleFromEvent(ev, "allow"), e.currentTarget) }, icon("check"), "Always Allow…")),
  ];
  if (!inspector) {
    inspector = h("aside", { class: "inspector", "aria-label": "Connection details" });
    $(".content").append(inspector);
    setStyle(inspector, { x: 380, opacity: 0 });
  }
  inspector.replaceChildren(...content);
  inspector.dataset.open = "1";
  $("#view-activity").classList.add("with-inspector");
  animate(inspector, { x: 0, opacity: 1 }, { response: 0.36 });
  renderActivitySoon();
}

function closeInspector() {
  if (!inspector || !inspector.dataset.open) return;
  state.selectedEvent = null;
  delete inspector.dataset.open;
  $("#view-activity").classList.remove("with-inspector");
  $$(".conn-row").forEach((r) => r.setAttribute("aria-selected", "false"));
  const el = inspector;
  animate(el, { x: 380, opacity: 0 }, { response: 0.32 }).then(() => {
    if (!el.dataset.open) { el.remove(); if (inspector === el) inspector = null; }
  });
}

function ruleFromEvent(ev, action) {
  const c = ev.conn;
  const conditions = [];
  if (c.process_path) conditions.push({ field: "process_path", op: "is", value: c.process_path, negate: false });
  else if (c.process_name) conditions.push({ field: "process_name", op: "is", value: c.process_name, negate: false });
  if (c.host) conditions.push({ field: "host", op: "is", value: c.host, negate: false });
  else conditions.push({ field: "ip", op: "is", value: c.dst_ip, negate: false });
  return {
    id: "", name: `${actionVerb(action)} ${c.process_name || "app"} → ${destination(c)}`, enabled: true, action,
    lifetime: "always", priority: 0, conditions, created_at: 0, hits: 0, last_hit_at: null, note: null,
  };
}

/* ════════════════════════════════════════════════════════════════════
   Rules
   ════════════════════════════════════════════════════════════════════ */

const FIELDS = [
  ["process_path", "App path"], ["process_name", "App name"], ["command", "Command line"], ["host", "Host name"],
  ["ip", "IP address"], ["port", "Port"], ["protocol", "Protocol"], ["user_id", "User ID"],
];
const FIELD_LABEL = Object.fromEntries(FIELDS);
const kindOf = (f) => ({ ip: "ip", port: "num", user_id: "num", protocol: "proto" })[f] || "text";
const OPS = {
  text: [["is", "is"], ["!is", "is not"], ["wildcard", "matches"], ["!wildcard", "doesn’t match"], ["regex", "matches regex"], ["!regex", "doesn’t match regex"]],
  ip: [["is", "is"], ["!is", "is not"], ["cidr", "is in network"], ["!cidr", "is not in network"]],
  num: [["is", "is"], ["!is", "is not"]],
  proto: [["is", "is"], ["!is", "is not"]],
};
const PLACEHOLDER = {
  process_path: { is: "/usr/bin/firefox", wildcard: "/opt/*/chrome", regex: "/usr/bin/(curl|wget)" },
  process_name: { is: "firefox", wildcard: "python3*", regex: "(curl|wget)" },
  command: { is: "python3 server.py", wildcard: "*--update*", regex: ".*--sync.*" },
  host: { is: "example.com", wildcard: "*.example.com", regex: ".*\\.example\\.(com|org)" },
  ip: { is: "203.0.113.7", cidr: "10.0.0.0/8" },
  port: { is: "443   or   80, 8000-8100" },
  user_id: { is: "1000" },
};

$("#new-rule").addEventListener("click", (e) => openRuleSheet(null, e.currentTarget));
$("#rules-search").addEventListener("input", (e) => { state.ruleQuery = e.target.value.trim().toLowerCase(); renderRules(); });

function renderRules() {
  const body = $("#rules-body");
  if (!state.link.connected) {
    body.replaceChildren(offlineEmpty());
    return;
  }
  const q = state.ruleQuery;
  const list = state.rules.filter((r) => !q || r.name.toLowerCase().includes(q) || r.conditions.some((c) => c.value.toLowerCase().includes(q)));
  if (!list.length) {
    body.replaceChildren(q
      ? empty("search", "No matching rules", "Try a different search.")
      : empty("rules", "No rules yet", "When you answer a connection request with “Forever”, or create a rule here, it appears in this list.",
          h("button", { class: "btn primary", onclick: (e) => openRuleSheet(null, e.currentTarget) }, icon("plus"), "New Rule")));
    return;
  }
  const groups = [["Saved", list.filter((r) => r.lifetime === "always")], ["Until restart", list.filter((r) => r.lifetime !== "always")]];
  const out = [];
  for (const [title, rules] of groups) {
    if (!rules.length) continue;
    out.push(h("div", { class: "t-overline section-title" }, `${title} · ${rules.length}`));
    const card = h("div", { class: "card rules-list" });
    for (const r of rules) card.append(ruleRow(r));
    out.push(card);
  }
  out.push(h("p", { class: "group-foot" }, "Rules higher in a list win. When two rules have the same priority, blocking rules win over allowing ones."));
  body.replaceChildren(...out);
}

function ruleRow(r) {
  const row = h("div", { class: `rule-row${r.enabled ? "" : " disabled"}` });
  const sw = switchControl({
    checked: r.enabled,
    small: true,
    label: `Enable ${r.name}`,
    onChange: async (on) => {
      row.classList.toggle("disabled", !on);
      try { await request("save_rule", { rule: { ...r, enabled: on } }); }
      catch (e) { toast(String(e), { error: true }); sw.setChecked(!on); row.classList.toggle("disabled", on); }
    },
  });
  sw.addEventListener("click", (e) => e.stopPropagation());
  row.append(
    sw,
    h("div", { class: "rule-main" },
      h("div", { class: "t-headline" }, r.name, r.priority > 0 ? h("span", { class: "pill warn", style: { marginLeft: "8px", height: "17px" } }, "Priority") : ""),
      ruleRoute(r)),
    verdictPill(r.action, actionVerb(r.action)),
    h("div", { class: "rule-meta" }, r.hits ? `${num(r.hits)} ${r.hits === 1 ? "match" : "matches"}` : "No matches", h("br"), r.last_hit_at ? `${ago(r.last_hit_at)} ago` : ""),
    icon("chevronRight", "chev"));
  row.addEventListener("click", () => openRuleSheet(r, row));
  return row;
}

/* A rule drawn as the route it controls: [app] —●— [destination] + extras. */
const APP_FIELDS = ["process_path", "process_name", "command"];
const DEST_FIELDS = ["host", "ip"];

function chipText(c) {
  let v = c.value;
  if (c.field === "process_path" && c.op === "is") v = v.split("/").pop() || v;
  if (c.op === "cidr") v = `network ${v}`;
  if (c.op === "regex") v = `/${v}/`;
  return `${c.negate ? "not " : ""}${v}`;
}

function ruleRoute(r) {
  const apps = r.conditions.filter((c) => APP_FIELDS.includes(c.field));
  const dests = r.conditions.filter((c) => DEST_FIELDS.includes(c.field));
  const extras = r.conditions.filter((c) => !APP_FIELDS.includes(c.field) && !DEST_FIELDS.includes(c.field));
  const more = (list) => (list.length > 1 ? h("span", { class: "more" }, `+${list.length - 1}`) : "");
  const appChip = apps.length
    ? h("span", { class: "route-chip", title: apps.map((c) => `${FIELD_LABEL[c.field]} ${c.negate ? "not " : ""}${c.op} ${c.value}`).join("\n") },
        apps[0].op === "is" && !apps[0].negate ? avatar({ process_name: chipText(apps[0]), process_path: apps[0].field === "process_path" ? apps[0].value : null }, 16) : h("span", { class: "chip-glyph" }, icon("terminal")),
        h("span", { class: "chip-label" }, chipText(apps[0])), more(apps))
    : h("span", { class: "route-chip any" }, h("span", { class: "chip-glyph" }, icon("overview")), "Any app");
  const destChip = dests.length
    ? h("span", { class: "route-chip", title: dests.map((c) => `${FIELD_LABEL[c.field]} ${c.negate ? "not " : ""}${c.op} ${c.value}`).join("\n") },
        h("span", { class: "chip-glyph" }, icon("globe")), h("span", { class: "chip-label" }, chipText(dests[0])), more(dests))
    : h("span", { class: "route-chip any" }, h("span", { class: "chip-glyph" }, icon("globe")), "Anywhere");
  const wire = h("span", { class: `wire ${isBlock(r.action) ? (r.action === "reject" ? "reject" : "block") : "allow"}` },
    h("i", {}, icon(isBlock(r.action) ? "block" : "check")));
  return h("div", { class: "route-line" }, appChip, wire, destChip,
    extras.map((c) => h("span", { class: "token" }, `${FIELD_LABEL[c.field]}${c.negate ? " not" : ""}`, h("b", {}, c.field === "protocol" ? c.value.toUpperCase() : c.value))));
}

/* Rule editor sheet: dims the window, grows out of whatever opened it. */
function openRuleSheet(rule, origin) {
  if ($(".sheet-layer:not([data-closing])")) return;
  const editing = !!rule?.id;
  const draft = structuredClone(rule || {
    id: "", name: "", enabled: true, action: "allow", lifetime: "always", priority: 0,
    conditions: [{ field: "process_path", op: "is", value: "", negate: false }], created_at: 0, hits: 0, last_hit_at: null, note: null,
  });

  const name = h("input", { id: "rule-name", type: "text", value: draft.name, placeholder: "Allow Firefox", autocomplete: "off", spellcheck: "false" });
  const actionHint = h("div", { class: "hint" });
  const hints = {
    allow: "Matching connections go through without asking.",
    deny: "Matching connections are silently dropped. The app waits until it gives up.",
    reject: "Matching connections are refused right away, so the app fails fast.",
  };
  actionHint.textContent = hints[draft.action];
  const action = segmented({ label: "Action", value: draft.action, options: [["allow", "Allow"], ["deny", "Block"], ["reject", "Reject"]],
    onChange: (v) => { draft.action = v; actionHint.textContent = hints[v]; } });
  const lifetime = segmented({ label: "Remember", value: draft.lifetime === "always" ? "always" : "session",
    options: [["always", "Forever"], ["session", "Until restart"]], onChange: (v) => (draft.lifetime = v) });
  const priority = switchControl({ checked: draft.priority > 0, small: true, label: "Takes priority",
    onChange: (on) => (draft.priority = on ? Math.max(10, draft.priority) : 0) });

  const condList = h("div", { class: "cond-list" });
  const renderConds = () => {
    condList.replaceChildren(...draft.conditions.map((c, i) => {
      const kind = kindOf(c.field);
      const opKey = `${c.negate ? "!" : ""}${c.op}`;
      const field = h("select", { class: "popup", "aria-label": "Field" }, FIELDS.map(([v, t]) => h("option", { value: v, selected: v === c.field }, t)));
      field.addEventListener("change", () => {
        c.field = field.value;
        const ops = OPS[kindOf(c.field)].map(([v]) => v);
        if (!ops.includes(c.op)) c.op = "is";
        if (c.field === "protocol") c.value = "tcp";
        renderConds();
      });
      const op = h("select", { class: "popup", "aria-label": "Comparison" }, OPS[kind].map(([v, t]) => h("option", { value: v, selected: v === opKey }, t)));
      op.addEventListener("change", () => { c.negate = op.value.startsWith("!"); c.op = op.value.replace("!", ""); renderConds(); });
      let value;
      if (kind === "proto") {
        value = h("select", { class: "popup", "aria-label": "Value" }, [["tcp", "TCP"], ["udp", "UDP"]].map(([v, t]) => h("option", { value: v, selected: v === c.value }, t)));
        value.addEventListener("change", () => (c.value = value.value));
      } else {
        const input = h("input", { type: "text", value: c.value, placeholder: PLACEHOLDER[c.field]?.[c.op] || "", spellcheck: "false", "aria-label": "Value", class: kind === "text" && c.field !== "host" ? "mono" : "" });
        input.addEventListener("input", () => (c.value = input.value));
        value = h("label", { class: "field" }, input);
      }
      const remove = h("button", { class: "btn icon plain", type: "button", "aria-label": "Remove condition", disabled: draft.conditions.length === 1 && !c.value ? true : null,
        onclick: () => { draft.conditions.splice(i, 1); renderConds(); } }, icon("close"));
      return h("div", { class: "cond" }, field, op, value, remove);
    }));
    if (!draft.conditions.length) condList.append(h("div", { class: "secondary", style: { padding: "4px 2px" } }, "No conditions — this rule matches every connection."));
  };
  renderConds();
  const addCond = h("button", { class: "btn plain", type: "button", style: { marginTop: "6px", color: "var(--accent)" },
    onclick: () => { draft.conditions.push({ field: "host", op: "is", value: "", negate: false }); renderConds(); condList.querySelector(".cond:last-child input")?.focus(); } },
    icon("plus"), "Add Condition");

  const error = h("div", { class: "form-error", role: "alert", hidden: true });
  const save = h("button", { class: "btn primary" }, editing ? "Save" : "Create Rule");
  const cancel = h("button", { class: "btn" }, "Cancel");
  const del = editing ? h("button", { class: "btn danger plain" }, icon("trash"), "Delete Rule") : null;

  const sheet = h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-labelledby": "sheet-title" },
    h("div", { class: "sheet-head" }, h("div", { class: "t-title-2", id: "sheet-title" }, editing ? "Edit Rule" : "New Rule")),
    h("div", { class: "sheet-body" },
      error,
      h("div", { class: "form-row" }, h("label", { for: "rule-name" }, "Name"), h("label", { class: "field" }, name)),
      h("div", { class: "form-row" }, h("div", { class: "label" }, "Action"), action, actionHint),
      h("div", { class: "form-row" }, h("div", { class: "label" }, "When all of these match"), condList, addCond),
      h("div", { class: "form-row form-inline" },
        h("div", {}, h("div", { class: "label", style: { fontWeight: 600, marginBottom: "6px" } }, "Remember"), lifetime),
        h("div", {}, h("div", { class: "label", style: { fontWeight: 600, marginBottom: "6px" } }, "Takes priority over other rules"), priority))),
    h("div", { class: "sheet-foot" }, del, h("div", { class: "spacer" }), cancel, save));
  const scrim = h("div", { class: "scrim" });
  const layer = h("div", { class: "sheet-layer" }, scrim, sheet);
  document.body.append(layer);

  // Grow from the control that opened it, and return there on close.
  const anchor = () => {
    const s = sheet.getBoundingClientRect();
    if (!origin?.isConnected) return "50% 50%";
    const o = origin.getBoundingClientRect();
    return `${o.left + o.width / 2 - s.left}px ${o.top + o.height / 2 - s.top}px`;
  };
  sheet.style.transformOrigin = anchor();
  setStyle(sheet, { scale: 0.88, opacity: 0, blur: 8 });
  setStyle(scrim, { opacity: 0 });
  animate(sheet, { scale: 1, opacity: 1, blur: 0 }, { response: 0.36 });
  animate(scrim, { opacity: 1 }, { response: 0.3 });
  requestAnimationFrame(() => (editing ? null : name.focus()));

  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    layer.dataset.closing = "1";
    layer.style.pointerEvents = "none";
    sheet.style.transformOrigin = anchor();
    document.removeEventListener("keydown", onKey, true);
    animate(scrim, { opacity: 0 }, { response: 0.28 });
    animate(sheet, { scale: 0.88, opacity: 0, blur: 8 }, { response: 0.3 }).then(() => layer.remove());
  };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); }
  };
  document.addEventListener("keydown", onKey, true);
  scrim.addEventListener("click", close);
  cancel.addEventListener("click", close);

  const submit = async () => {
    draft.name = name.value.trim();
    draft.conditions = draft.conditions.filter((c) => c.value.trim() !== "" || draft.conditions.length === 1);
    save.disabled = true;
    try {
      await request("save_rule", { rule: draft });
      close();
      toast(editing ? "Rule saved." : `Created “${draft.name}”.`);
      show("rules");
    } catch (e) {
      error.hidden = false;
      error.replaceChildren(icon("info"), h("span", {}, String(e)));
      setStyle(sheet, { x: 0 });
      animate(sheet, { x: 0 }, { damping: 0.3, response: 0.4, velocity: { x: 900 } });
      renderConds();
    } finally {
      save.disabled = false;
    }
  };
  save.addEventListener("click", submit);
  name.addEventListener("keydown", (e) => e.key === "Enter" && submit());

  del?.addEventListener("click", async () => {
    try {
      await request("delete_rule", { rule_id: rule.id });
      close();
      toast(`Deleted “${rule.name}”.`, {
        action: "Undo",
        duration: 7000,
        onAction: () => request("save_rule", { rule }).catch((e) => toast(String(e), { error: true })),
      });
    } catch (e) {
      toast(String(e), { error: true });
    }
  });
}

/* ════════════════════════════════════════════════════════════════════
   Settings
   ════════════════════════════════════════════════════════════════════ */

const st = {};

function setRow(label, caption, control) {
  return h("div", { class: "set-row" },
    h("div", { class: "set-label" }, h("div", {}, label), caption ? h("div", { class: "t-caption" }, caption) : null),
    control);
}

function buildSettings() {
  const body = $("#settings-body");
  const cfg = () => state.status?.config;

  st.enabled = switchControl({ checked: true, label: "Protection", onChange: (v) => setConfig({ enabled: v }) });
  st.defaultAction = segmented({ label: "When nobody answers", value: "deny", options: [["allow", "Allow"], ["deny", "Block"]], onChange: (v) => setConfig({ default_action: v }) });
  st.timeout = h("input", { type: "range", min: 10, max: 120, step: 5, "aria-label": "Prompt timeout" });
  st.timeoutOut = h("output", {}, "30 s");
  const paint = () => {
    const p = ((st.timeout.value - 10) / 110) * 100;
    st.timeout.style.setProperty("--p", `${p}%`);
    st.timeoutOut.textContent = `${st.timeout.value} s`;
  };
  st.timeout.addEventListener("input", paint);
  st.timeout.addEventListener("change", () => setConfig({ prompt_timeout_secs: Number(st.timeout.value) }));
  st.paintTimeout = paint;

  st.lifetime = h("select", { class: "popup", "aria-label": "Remember" },
    h("option", { value: "once" }, "Just this once"), h("option", { value: "session" }, "Until restart"), h("option", { value: "always" }, "Forever"));
  st.lifetime.addEventListener("change", () => setConfig({ default_lifetime: st.lifetime.value }));
  st.scope = h("select", { class: "popup", "aria-label": "Apply to" },
    h("option", { value: "process_host" }, "This app and host"), h("option", { value: "process_host_port" }, "This app, host and port"),
    h("option", { value: "process" }, "This app, any host"), h("option", { value: "host" }, "Any app, this host"));
  st.scope.addEventListener("change", () => setConfig({ default_scope: st.scope.value }));
  st.loopback = switchControl({ checked: false, label: "Filter local connections", onChange: (v) => setConfig({ intercept_loopback: v }) });
  st.theme = segmented({
    label: "Appearance",
    value: window.hearthTheme?.get() || "dark",
    options: [["dark", "Dark"], ["light", "Light"], ["system", "Match system"]],
    onChange: (v) => window.hearthTheme?.set(v),
  });
  st.autostart = switchControl({ checked: !!state.info.autostart, label: "Open at login", onChange: async (v) => {
    try { state.info.autostart = await invoke("set_autostart", { enabled: v }); }
    catch (e) { toast(String(e), { error: true }); st.autostart.setChecked(!v); }
  } });

  st.serviceRows = h("div", { class: "card" });
  st.turnOn = h("button", { class: "btn primary" }, "Turn On Protection…");
  st.turnOn.addEventListener("click", () => turnOn(st.turnOn));
  let armed = 0;
  st.reset = h("button", { class: "btn danger" }, "Reset Statistics…");
  st.reset.addEventListener("click", async () => {
    if (!armed) {
      st.reset.textContent = "Click Again to Reset";
      armed = setTimeout(() => { armed = 0; st.reset.textContent = "Reset Statistics…"; }, 3000);
      return;
    }
    clearTimeout(armed); armed = 0;
    st.reset.textContent = "Reset Statistics…";
    try {
      state.status = await request("reset_stats");
      state.events = [];
      updateOverview(); updateSidebar(); renderActivity(true);
      toast("Statistics and activity cleared.");
    } catch (e) { toast(String(e), { error: true }); }
  });

  st.configGroups = h("div", {},
    h("div", { class: "group" }, h("div", { class: "t-overline" }, "Protection"),
      h("div", { class: "card" },
        setRow("Protection", "When off, every connection is allowed without asking.", st.enabled),
        setRow("When nobody answers", "Used when a request times out or this app isn’t open.", st.defaultAction),
        setRow("Wait for an answer", null, h("div", { class: "range-wrap" }, st.timeout, st.timeoutOut)))),
    h("div", { class: "group" }, h("div", { class: "t-overline" }, "Connection requests"),
      h("div", { class: "card" },
        setRow("Remember my answer", "Pre-selected in each request. You can change it every time.", st.lifetime),
        setRow("Apply my answer to", null, st.scope))),
    h("div", { class: "group" }, h("div", { class: "t-overline" }, "Filtering"),
      h("div", { class: "card" }, setRow("Filter local connections", "Also check connections to this computer (127.0.0.1 and ::1). Most people leave this off.", st.loopback))));

  body.append(
    st.configGroups,
    h("div", { class: "group" }, h("div", { class: "t-overline" }, "App"),
      h("div", { class: "card" },
        setRow("Appearance", "Dark suits a firewall that watches all day. Light and your system setting are here too.", st.theme),
        setRow("Open at login", "Keep Hearth ready to ask about new connections.", st.autostart))),
    h("div", { class: "group" }, h("div", { class: "t-overline" }, "Service"), st.serviceRows),
    h("div", { class: "group", style: { display: "flex", gap: "8px" } },
      st.reset, h("div", { style: { flex: 1 } }),
      h("button", { class: "btn", onclick: () => invoke("quit_app") }, icon("power"), "Quit Hearth")),
  );
  updateSettings();
}

function updateSettings() {
  if (!st.serviceRows) return;
  const s = state.status;
  const c = s?.config;
  st.configGroups.style.opacity = c ? "" : "0.45";
  st.configGroups.style.pointerEvents = c ? "" : "none";
  if (c) {
    st.enabled.setChecked(c.enabled);
    st.defaultAction.setValue(c.default_action === "allow" ? "allow" : "deny");
    if (document.activeElement !== st.timeout) { st.timeout.value = c.prompt_timeout_secs; st.paintTimeout(); }
    st.lifetime.value = c.default_lifetime;
    st.scope.value = c.default_scope;
    st.loopback.setChecked(c.intercept_loopback);
  }
  const rows = s
    ? [
        setRow("Status", null, h("span", { class: "value" }, s.firewall_active ? (c.enabled ? "Running · filtering" : "Running · paused") : "Running · firewall not active")),
        s.firewall_error ? setRow("Problem", null, h("span", { class: "value mono", style: { color: "var(--red-text)" } }, s.firewall_error)) : null,
        setRow("Running since", null, h("span", { class: "value" }, new Date(s.started_at).toLocaleString())),
        setRow("Rules", null, h("span", { class: "value tabular" }, num(s.rule_count))),
        setRow("DNS names learned", null, h("span", { class: "value tabular" }, num(s.stats.dns_answers))),
        setRow("Version", null, h("span", { class: "value" }, `Service ${s.version} · App ${state.info.version || ""}`)),
      ]
    : [setRow("Status", state.link.error || "The service isn’t running, so connections aren’t being checked.", st.turnOn)];
  const sig = JSON.stringify([!!s, s?.firewall_active, c?.enabled, s?.firewall_error, s?.rule_count, s?.stats.dns_answers, state.link.error]);
  if (st.sig !== sig) {
    st.sig = sig;
    st.serviceRows.replaceChildren(...rows.filter(Boolean));
  }
}

/* ════════════════════════════════════════════════════════════════════
   Shared bits
   ════════════════════════════════════════════════════════════════════ */

function empty(glyph, title, text, action) {
  return h("div", { class: "empty" },
    h("div", { class: "empty-glyph" }, icon(glyph === "rules" ? "rules" : glyph === "search" ? "search" : glyph === "off" ? "shieldSlash" : "activity")),
    h("div", { class: "t-title-3" }, title),
    h("p", {}, text),
    action);
}

function offlineEmpty() {
  const btn = h("button", { class: "btn primary" }, "Turn On Protection…");
  btn.addEventListener("click", () => turnOn(btn));
  return empty("off", "Protection is off", "The Hearth service isn’t running. Turn it on to see and control connections.", btn);
}

function renderAll() {
  updateSidebar();
  updateOverview();
  renderActivity(true);
  renderRules();
  updateSettings();
}

/* ════════════════════════════════════════════════════════════════════
   Start
   ════════════════════════════════════════════════════════════════════ */

buildOverview();
renderAll();
requestAnimationFrame(() => placeIndicator(true));
// The sidebar turns into a tab bar at compact widths; put the highlight back when it returns.
matchMedia("(max-width: 780px)").addEventListener("change", () => requestAnimationFrame(() => placeIndicator(true)));
// ?view=rules opens a section directly (used by the website's live demo).
const startView = new URLSearchParams(location.search).get("view");
if (["activity", "rules", "settings"].includes(startView)) setTimeout(() => show(startView, true), 0);

(async () => {
  state.info = await invoke("app_info").catch(() => ({}));
  buildSettings();
  await listen("fw://link", onLink);
  await listen("fw://push", onPush);
  onLink(await invoke("fw_link"));
})();
