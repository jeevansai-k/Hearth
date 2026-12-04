// A pretend service for previewing the UI in a browser. Not used in the app.

const listeners = new Map();
const emit = (event, payload) => (listeners.get(event) || []).forEach((h) => h(payload));
const now = () => Date.now();
let nextId = 100;

const apps = [
  { name: "firefox", path: "/usr/lib/firefox/firefox", command: "/usr/lib/firefox/firefox --new-window", uid: 1000, hosts: [["www.mozilla.org", 443], ["push.services.mozilla.com", 443], ["github.com", 443], ["fonts.gstatic.com", 443]] },
  { name: "Slack", path: "/usr/lib/slack/slack", command: "/usr/lib/slack/slack --enable-crashpad", uid: 1000, hosts: [["wss-primary.slack.com", 443], ["edgeapi.slack.com", 443]] },
  { name: "code", path: "/usr/share/code/code", command: "/usr/share/code/code --unity-launch", uid: 1000, hosts: [["marketplace.visualstudio.com", 443], ["update.code.visualstudio.com", 443], ["dc.services.visualstudio.com", 443]] },
  { name: "systemd-resolved", path: "/usr/lib/systemd/systemd-resolved", command: "/usr/lib/systemd/systemd-resolved", uid: 991, hosts: [[null, 53, "1.1.1.1", "udp"]] },
  { name: "spotify", path: "/usr/share/spotify/spotify", command: "/usr/share/spotify/spotify", uid: 1000, hosts: [["apresolve.spotify.com", 443], ["ads-fa.spotify.com", 443]] },
  { name: "curl", path: "/usr/bin/curl", command: "curl -fsSL https://sh.rustup.rs", uid: 1000, hosts: [["sh.rustup.rs", 443], ["static.rust-lang.org", 443]] },
  { name: "apt", path: "/usr/lib/apt/methods/http", command: "/usr/lib/apt/methods/http", uid: 0, hosts: [["archive.ubuntu.com", 80], ["apt.pop-os.org", 443]] },
];

const rand = (a) => a[Math.floor(Math.random() * a.length)];
const ip = () => `${100 + Math.floor(Math.random() * 120)}.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}.${1 + Math.floor(Math.random() * 250)}`;

function conn(app = rand(apps), dest = rand(app.hosts)) {
  return {
    protocol: dest[3] || "tcp",
    src_ip: "192.168.1.24",
    src_port: 30000 + Math.floor(Math.random() * 30000),
    dst_ip: dest[2] || ip(),
    dst_port: dest[1],
    host: dest[0],
    pid: 1000 + Math.floor(Math.random() * 40000),
    uid: app.uid,
    user_name: app.uid === 0 ? "root" : app.uid === 1000 ? "alex" : "systemd-resolve",
    process_path: app.path,
    process_name: app.name,
    command: app.command,
    cwd: "/home/alex",
    parent_pid: 1,
    parent_name: app.uid === 1000 ? "gnome-shell" : "systemd",
  };
}

const rules = [
  rule("Allow firefox", "allow", [["process_path", "is", "/usr/lib/firefox/firefox"]], 4210),
  rule("Allow system DNS", "allow", [["process_name", "is", "systemd-resolved"], ["port", "is", "53"]], 1820),
  rule("Block Spotify ads", "deny", [["host", "wildcard", "ads-*.spotify.com"]], 37, 10),
  rule("Allow Slack → *.slack.com", "allow", [["process_path", "is", "/usr/lib/slack/slack"], ["host", "wildcard", "*.slack.com"]], 610),
  rule("Allow apt updates", "allow", [["process_path", "wildcard", "/usr/lib/apt/methods/*"]], 88),
  rule("Reject telemetry", "reject", [["host", "regex", "dc\\.services\\..*|telemetry\\..*"]], 12, 10),
  { ...rule("Allow code → marketplace.visualstudio.com", "allow", [["process_path", "is", "/usr/share/code/code"], ["host", "is", "marketplace.visualstudio.com"]], 3), lifetime: "session" },
];
function rule(name, action, conds, hits = 0, priority = 0) {
  return {
    id: "r" + nextId++, name, enabled: true, action, lifetime: "always", priority,
    conditions: conds.map(([field, op, value]) => ({ field, op, value, negate: false })),
    created_at: now() - 86400000 * 3, hits, last_hit_at: now() - Math.floor(Math.random() * 3600000), note: null,
  };
}

const config = { enabled: true, default_action: "deny", prompt_timeout_secs: 30, intercept_loopback: false, default_lifetime: "always", default_scope: "process_host" };
const events = [];
const prompts = [];
const per = Array.from({ length: 60 }, (_, i) => [Math.max(0, Math.round(10 + 9 * Math.sin(i / 6) + Math.random() * 9)), Math.random() < 0.35 ? Math.ceil(Math.random() * 4) : 0]);
const totals = { allowed: 1196, blocked: 58, prompted: 14 };

function decide(c) {
  const r = rules.find((r) => r.enabled && r.conditions.every((k) =>
    (k.field === "process_path" && (k.op === "is" ? c.process_path === k.value : new RegExp("^" + k.value.replace(/[.]/g, "\\.").replace(/\*/g, ".*") + "$").test(c.process_path))) ||
    (k.field === "process_name" && c.process_name === k.value) ||
    (k.field === "port" && String(c.dst_port) === k.value) ||
    (k.field === "host" && c.host && (k.op === "is" ? c.host === k.value : k.op === "wildcard" ? new RegExp("^" + k.value.replace(/[.]/g, "\\.").replace(/\*/g, ".*") + "$").test(c.host) : new RegExp("^(?:" + k.value + ")$").test(c.host)))));
  return r;
}

function addEvent(c, action, reason) {
  const ev = { id: nextId++, time: now(), conn: c, action, reason };
  events.push(ev);
  if (events.length > 2000) events.shift();
  if (action === "allow") { totals.allowed++; per[59][0]++; } else { totals.blocked++; per[59][1]++; }
  emit("fw://push", { type: "event", event: ev });
}

for (let i = 0; i < 40; i++) {
  const c = conn();
  const r = decide(c);
  const ev = { id: nextId++, time: now() - (40 - i) * 47000, conn: c, action: r ? r.action : "allow", reason: r ? { kind: "rule", rule_id: r.id, rule_name: r.name } : { kind: "user" } };
  events.push(ev);
}

function status() {
  const tally = (key) => {
    const m = new Map();
    for (const e of events) {
      const k = key(e.conn);
      const t = m.get(k) || { label: k, allowed: 0, blocked: 0 };
      e.action === "allow" ? t.allowed++ : t.blocked++;
      m.set(k, t);
    }
    return [...m.values()].sort((a, b) => b.allowed + b.blocked - (a.allowed + a.blocked)).slice(0, 6).map((t) => ({ ...t, allowed: t.allowed * 23, blocked: t.blocked * 23 }));
  };
  return {
    version: "0.1.0", started_at: now() - 3 * 3600000 - 1200000, config: { ...config },
    stats: { total: totals.allowed + totals.blocked, allowed: totals.allowed, blocked: totals.blocked, prompted: totals.prompted, dns_answers: 5120,
      top_processes: tally((c) => c.process_name), top_hosts: tally((c) => c.host || c.dst_ip), per_minute: per },
    rule_count: rules.length, firewall_active: true, firewall_error: null, apps_connected: 1,
  };
}

function raisePrompt(c = conn(apps[5], ["sh.rustup.rs", 443])) {
  const p = { prompt_id: nextId++, conn: c, created_at: now(), expires_at: now() + config.prompt_timeout_secs * 1000,
    default_action: config.default_action, default_lifetime: config.default_lifetime, default_scope: config.default_scope, waiting: 1 + Math.floor(Math.random() * 3) };
  prompts.push(p);
  emit("fw://prompts", [...prompts]);
}

setInterval(() => {
  const c = conn();
  const r = decide(c);
  addEvent(c, r ? r.action : config.default_action === "allow" ? "allow" : "deny", r ? { kind: "rule", rule_id: r.id, rule_name: r.name } : { kind: "timeout" });
  if (r) r.hits++;
}, 1800);
setInterval(() => emit("fw://push", { type: "status", status: status() }), 2000);

if (location.pathname.endsWith("prompt.html")) {
  raisePrompt();
  raisePrompt(conn(apps[2], ["dc.services.visualstudio.com", 443]));
  raisePrompt(conn(apps[3], [null, 853, "9.9.9.9", "tcp"]));
}

export async function listen(event, handler) {
  if (!listeners.has(event)) listeners.set(event, []);
  listeners.get(event).push(handler);
  return () => {};
}

export async function invoke(cmd, args) {
  await new Promise((r) => setTimeout(r, 40));
  switch (cmd) {
    case "fw_link": return { connected: true, socket: "/run/hearth/hearthd.sock", error: null };
    case "fw_prompts": return [...prompts];
    case "app_info": return { version: "0.1.0", appimage: false, autostart: true };
    case "app_icon": return null;
    case "set_autostart": return args.enabled;
    case "install_service": return "ok";
    case "show_main": case "quit_app": return null;
    case "fw_request": return request(args.body);
  }
  throw new Error("unknown command " + cmd);
}

function request(body) {
  switch (body.type) {
    case "get_status": return status();
    case "list_rules": return rules.map((r) => ({ ...r }));
    case "list_events": return events.slice(-(body.limit || 500));
    case "list_prompts": return [...prompts];
    case "save_rule": {
      const r = { ...body.rule };
      if (!r.name.trim()) throw "Give the rule a name.";
      if (r.conditions.some((c) => !c.value.trim())) throw "A condition needs a value.";
      if (!r.id) { r.id = "r" + nextId++; r.created_at = now(); r.hits = 0; }
      const i = rules.findIndex((x) => x.id === r.id);
      i >= 0 ? (rules[i] = r) : rules.push(r);
      emit("fw://push", { type: "rules", rules: rules.map((r) => ({ ...r })) });
      return r;
    }
    case "delete_rule": {
      const i = rules.findIndex((x) => x.id === body.rule_id);
      if (i >= 0) rules.splice(i, 1);
      emit("fw://push", { type: "rules", rules: rules.map((r) => ({ ...r })) });
      return true;
    }
    case "set_config": Object.assign(config, body.config); emit("fw://push", { type: "status", status: status() }); return status();
    case "reset_stats": events.length = 0; totals.allowed = totals.blocked = totals.prompted = 0; per.forEach((p) => (p[0] = p[1] = 0)); return status();
    case "answer": {
      const i = prompts.findIndex((p) => p.prompt_id === body.prompt_id);
      if (i < 0) throw "That request has already been answered or timed out.";
      const [p] = prompts.splice(i, 1);
      addEvent(p.conn, body.answer.action, { kind: "user" });
      emit("fw://prompts", [...prompts]);
      if (!prompts.length) setTimeout(() => { raisePrompt(conn(apps[4], ["ads-fa.spotify.com", 443])); }, 2500);
      return null;
    }
  }
  throw "unsupported";
}
