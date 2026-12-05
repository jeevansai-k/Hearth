// Hearth website: entrance, reveals and the interactive pieces. Every motion is a
// spring that starts from what is on screen, so any of it can be interrupted.

import { Spring, animate, setStyle, valueOf, project, rubberband, VelocityTracker, reducedMotion } from "./spring.js";
import { LiveShield } from "./shield.js";

window.__hearthSite = true;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));

/* ── Nav: the scroll-edge shadow appears only once content runs under it ── */
const nav = $("#nav");
const onScroll = () => nav.classList.toggle("is-scrolled", scrollY > 8);
addEventListener("scroll", onScroll, { passive: true });
onScroll();

/* ── Hero: arrives once, top to bottom, critically damped ─────────────── */
$$("[data-enter]").forEach((el, i) => {
  const big = el.dataset.enter === "window";
  setStyle(el, { opacity: 0, y: big ? 90 : 22, scale: big ? 0.96 : 1 });
  setTimeout(() => animate(el, { opacity: 1, y: 0, scale: 1 }, { response: big ? 0.9 : 0.62 }), 80 + i * 70);
});

/* ── Reveals: each block rises once when it first comes into view ─────── */
const revealIO = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    revealIO.unobserve(e.target);
    animate(e.target, { opacity: 1, y: 0 }, { response: 0.7 });
  }
}, { threshold: 0.12, rootMargin: "0px 0px -6% 0px" });
$$("[data-reveal]").forEach((el) => { setStyle(el, { opacity: 0, y: 32 }); revealIO.observe(el); });

/* ── The request: drag the packet through the shield, or flick it home ── */
{
  const route = $("#route"), packet = $("#packet"), gate = $("#gate"), ring = $("#gate-ring");
  const planet = $(".planet", route), tile = $(".app-tile", route), status = $("#try-status");
  const SAY = {
    ask: "<b>curl</b> wants to connect to <b>sh.rustup.rs</b> on port 443.",
    toAllow: "Let go to <b>allow</b> it.",
    toBlock: "Let go to <b>block</b> it.",
    allowed: "<b>Allowed.</b> curl → sh.rustup.rs is now a rule.",
    blocked: "<b>Blocked.</b> curl stays home, and Hearth remembers.",
  };
  let g = null, drag = null, settleTimer = 0, phase = "wait";
  const center = (el) => { const r = route.getBoundingClientRect(), b = el.getBoundingClientRect(); return b.left - r.left + b.width / 2; };
  const measure = () => { g = { home: center(tile), gate: center(gate), dest: center(planet) }; g.wait = g.gate - Math.max(48, (g.gate - g.home) * 0.38); };
  const say = (k) => { status.innerHTML = SAY[k]; };

  // Feedback during the drag, 1:1: the destination grows as the packet nears it,
  // the shield tints toward the outcome, home leans in when it heads back.
  const scaleAt = { planet: new Spring({ value: 1, precision: 0.001, onUpdate: (v) => (planet.style.transform = `scale(${v})`) }),
                    tile: new Spring({ value: 1, precision: 0.001, onUpdate: (v) => (tile.style.transform = `scale(${v})`) }) };
  function feedback(x) {
    const toDest = clamp((x - g.wait) / (g.dest - g.wait));
    const toHome = clamp((g.wait - x) / (g.wait - g.home));
    scaleAt.planet.set(1 + 0.14 * toDest);
    scaleAt.tile.set(1 + 0.1 * toHome);
    gate.style.color = toDest > 0.02 ? `rgb(${Math.round(245 - 197 * toDest)}, ${Math.round(241 - 32 * toDest)}, ${Math.round(238 - 150 * toDest)})`
      : toHome > 0.02 ? `rgb(245, ${Math.round(241 - 172 * toHome)}, ${Math.round(238 - 180 * toHome)})` : "";
    if (drag) say(x > g.gate ? "toAllow" : x < g.wait - 24 ? "toBlock" : "ask");
  }
  function flash(color) {
    ring.style.color = color;
    setStyle(ring, { opacity: 1, scale: 1 });
    animate(ring, { opacity: 0, scale: 1.45 }, { response: 0.55 });
  }
  function rest() {
    scaleAt.planet.to(1, { response: 0.4 });
    scaleAt.tile.to(1, { response: 0.4 });
    gate.style.color = "";
  }
  // A new request always arrives from the app's side, where it came from.
  function nextRequest() {
    phase = "wait";
    setStyle(packet, { x: g.home, opacity: 0, scale: 0.6 });
    animate(packet, { x: g.wait, opacity: 1, scale: 1 }, { response: 0.55 });
    rest();
    say("ask");
  }
  function decide(target, velocity = 0) {
    clearTimeout(settleTimer);
    const momentum = Math.abs(velocity) > 300;
    phase = target;
    const to = target === "allow" ? g.dest : target === "block" ? g.home : g.wait;
    // velocity handoff: the spring continues at the pointer's speed; a flick earns a little bounce
    animate(packet, { x: to, scale: target === "wait" ? 1 : 0.8 }, { damping: momentum ? 0.78 : 1, response: 0.45, velocity: { x: velocity } }).then(() => {
      if (phase !== target || target === "wait") return;
      if (target === "allow") { flash("#30d158"); scaleAt.planet.to(1, { damping: 0.5, response: 0.45, velocity: 3 }); say("allowed"); }
      else { flash("#ff453a"); scaleAt.tile.to(1, { damping: 0.5, response: 0.45, velocity: 3 }); say("blocked"); }
      settleTimer = setTimeout(nextRequest, 1700);
    });
    if (target === "wait") { rest(); say("ask"); }
  }

  packet.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    clearTimeout(settleTimer);
    try { packet.setPointerCapture(e.pointerId); } catch {} // keep tracking even off the packet
    const left = route.getBoundingClientRect().left;
    const x0 = valueOf(packet, "x"); // grab it where it is on screen, even mid-flight
    setStyle(packet, { x: x0 });      // and stop its travel there, under the finger
    drag = { offset: e.clientX - left - x0, left, track: new VelocityTracker() };
    drag.track.add(e.clientX);
    animate(packet, { scale: 1.15 }, { response: 0.25 }); // press feedback, instant
    phase = "drag";
  });
  packet.addEventListener("pointermove", (e) => {
    if (!drag) return;
    drag.track.add(e.clientX);
    let x = e.clientX - drag.left - drag.offset;
    if (x < g.home) x = g.home + rubberband(x - g.home, 120);
    if (x > g.dest) x = g.dest + rubberband(x - g.dest, 120);
    setStyle(packet, { x });
    feedback(x);
  });
  const release = () => {
    if (!drag) return;
    const v = drag.track.velocity();
    drag = null;
    const x = valueOf(packet, "x");
    const landing = x + project(v, 0.99); // where the flick is going, not where it was let go
    decide(landing > g.gate + 10 ? "allow" : landing < g.wait - 40 ? "block" : "wait", v);
  };
  packet.addEventListener("pointerup", release);
  packet.addEventListener("pointercancel", release);
  packet.addEventListener("keydown", (e) => {
    if (e.key === "ArrowRight") { e.preventDefault(); decide("allow", 900); }
    if (e.key === "ArrowLeft") { e.preventDefault(); decide("block", -900); }
  });
  $$("[data-answer]").forEach((b) => b.addEventListener("click", () => {
    const allow = b.dataset.answer === "allow";
    if (phase === "allow" || phase === "block") nextRequest();
    requestAnimationFrame(() => decide(allow ? "allow" : "block", allow ? 900 : -900));
  }));

  // Follow the packet with the shield's colour while it flies.
  (function track() { if (g && !drag) feedback(valueOf(packet, "x")); requestAnimationFrame(track); })();
  new ResizeObserver(() => { measure(); if (!drag) setStyle(packet, { x: phase === "allow" ? g.dest : phase === "block" ? g.home : g.wait }); }).observe(route);
  measure();
  setStyle(packet, { x: g.wait });
}

/* ── The film: plays in place, its button steps aside ─────────────────── */
{
  const video = $("#film-video"), play = $("#film-play");
  play.addEventListener("click", () => {
    video.controls = true;
    video.play().catch(() => {});
    animate(play, { opacity: 0, scale: 1.08 }, { response: 0.3 }).then(() => (play.hidden = true));
  });
  video.addEventListener("ended", () => { play.hidden = false; animate(play, { opacity: 1, scale: 1 }, { response: 0.35 }); });
}

/* ── The Live Shield, fed with pretend traffic while it is on screen ──── */
{
  const canvas = $("#shield-canvas"), tip = $("#shield-tip");
  const shield = new LiveShield(canvas, tip);
  shield.setState("on");
  const HOSTS = ["github.com", "sh.rustup.rs", "wss-primary.slack.com", "1.1.1.1", "archive.ubuntu.com", "update.code.visualstudio.com",
    "push.services.mozilla.com", "api.steampowered.com", "zoom.us", "gateway.discord.gg", "fonts.gstatic.com", "client.dropbox.com",
    "apresolve.spotify.com", "edgeapi.slack.com", "crates.io", "registry.npmjs.org", "pypi.org", "flathub.org"];
  const BLOCKED = ["ads-fa.spotify.com", "dc.services.visualstudio.com", "telemetry.example.net"];
  const ev = (host, blocked, ago = 0) => ({ time: Date.now() - ago, action: blocked ? "deny" : "allow", conn: { host, dst_ip: host } });
  shield.seed(HOSTS.map((h, i) => ev(h, false, i * 40000)).concat(BLOCKED.map((h) => ev(h, true, 90000))));
  let timer = 0;
  const feed = () => {
    const blocked = Math.random() < 0.18;
    const host = blocked ? BLOCKED[(Math.random() * BLOCKED.length) | 0] : HOSTS[(Math.random() * HOSTS.length) | 0];
    shield.push(ev(host, blocked));
    timer = setTimeout(feed, 420 + Math.random() * 520);
  };
  new IntersectionObserver(([e]) => {
    shield.setVisible(e.isIntersecting);
    clearTimeout(timer);
    if (e.isIntersecting && !reducedMotion()) feed();
  }, { threshold: 0.2 }).observe(canvas);
}

/* ── Appearance preview: a segmented control with a spring thumb ─────── */
{
  const seg = $("#look-seg"), thumb = $(".seg__thumb", seg), buttons = $$("button", seg);
  const imgs = Object.fromEntries($$("[data-look-img]").map((i) => [i.dataset.lookImg, i]));
  let current = "dark";
  const place = (instant) => {
    const b = buttons.find((x) => x.dataset.look === current);
    if (!b.offsetWidth) return;
    const props = { x: b.offsetLeft - 3, width: b.offsetWidth };
    instant ? setStyle(thumb, props) : animate(thumb, props, { response: 0.32 });
  };
  const select = (look) => {
    if (look === current) return;
    current = look;
    buttons.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.look === look)));
    place(false);
    animate(imgs.light, { opacity: look === "light" ? 1 : 0 }, { response: 0.45 });
  };
  buttons.forEach((b) => {
    b.addEventListener("pointerdown", (e) => e.button === 0 && select(b.dataset.look)); // respond on press
    b.addEventListener("click", () => select(b.dataset.look));
  });
  seg.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const next = current === "dark" ? "light" : "dark";
    select(next);
    buttons.find((b) => b.dataset.look === next).focus();
  });
  new ResizeObserver(() => place(true)).observe(seg);
}

/* ── Copy buttons ─────────────────────────────────────────────────────── */
$$("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(b.dataset.copy); } catch { return; }
  b.textContent = "Copied";
  b.classList.add("is-done");
  setTimeout(() => { b.textContent = "Copy"; b.classList.remove("is-done"); }, 1600);
}));

/* ── Questions: heights on springs, so a second click reverses mid-way ── */
$$(".faq__item").forEach((item) => {
  const q = $(".faq__q", item), a = $(".faq__a", item), icon = $("svg", q);
  let open = false;
  const s = new Spring({ value: 0, precision: 0.5, onUpdate: (v) => {
    a.style.height = `${Math.max(0, v)}px`;
    const k = clamp(v / Math.max(1, a.scrollHeight));
    icon.style.transform = `rotate(${45 * k}deg)`;
  } });
  q.addEventListener("click", () => {
    open = !open;
    q.setAttribute("aria-expanded", String(open));
    const to = open ? a.scrollHeight : 0;
    reducedMotion() ? s.set(to) : s.to(to, { response: 0.42 });
  });
});

/* ── The real app, loaded only when asked ─────────────────────────────── */
{
  const btn = $("#demo-play");
  btn.addEventListener("click", () => {
    const frame = document.createElement("iframe");
    frame.src = btn.dataset.src;
    frame.title = "Hearth running with pretend traffic";
    btn.parentElement.append(frame);
    setStyle(frame, { opacity: 0 });
    frame.addEventListener("load", () => animate(frame, { opacity: 1 }, { response: 0.4 }));
    animate(btn, { opacity: 0 }, { response: 0.25 }).then(() => btn.remove());
    frame.focus();
  });
}
