// The Live Shield: every connection is a particle leaving this computer.
// Allowed ones pass the shield ring and light up their destination; blocked ones
// strike the ring and recoil. Each host keeps a fixed place, so over time the
// destinations form a constellation you can recognise.

import { reducedMotion } from "./spring.js";

const TAU = Math.PI * 2;

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const easeOut = (t) => 1 - (1 - t) ** 3;
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

export class LiveShield {
  constructor(canvas, tooltip) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.tooltip = tooltip;
    this.dests = new Map(); // host → { angle, radius, allowed, blocked, last, flash }
    this.particles = [];
    this.impacts = [];
    this.state = "off";
    this.running = false;
    this.visible = true;
    this.icon = new Image();
    this.icon.src = "img/app-icon.png";
    this.icon.onload = () => this.draw();
    this.readColors();
    document.addEventListener("hearth-theme", () => requestAnimationFrame(() => { this.readColors(); this.draw(); }));
    new ResizeObserver(() => this.resize()).observe(canvas);
    canvas.addEventListener("pointermove", (e) => this.hover(e));
    canvas.addEventListener("pointerleave", () => (this.tooltip.hidden = true));
    // Fading destinations only need an occasional repaint while idle.
    setInterval(() => !this.running && this.visible && this.draw(), 4000);
  }

  readColors() {
    const css = getComputedStyle(document.documentElement);
    const v = (n) => css.getPropertyValue(n).trim();
    this.colors = {
      on: v("--green"), paused: v("--orange"), off: v("--label-3"),
      allow: v("--accent"), block: v("--red"), label: v("--label-3"), faint: v("--separator"),
    };
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    if (!r.width) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(r.width * dpr);
    this.canvas.height = Math.round(r.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
    // A layout can reserve a band at the bottom for the shield (the app's compact layout does).
    const band = parseFloat(getComputedStyle(this.canvas).getPropertyValue("--shield-band")) || 0;
    if (band) {
      this.cx = r.width / 2;
      this.cy = r.height - band / 2;
      this.ring = Math.min(band * 0.27, 74);
      this.outer = Math.min(band / 2 - 8, this.ring + 62, r.width / 2 - 14);
    } else {
      this.cx = r.width > 640 ? r.width * 0.72 : r.width / 2;
      this.cy = r.height / 2;
      this.ring = Math.min(r.height * 0.3, 74);
      this.outer = Math.min(r.height * 0.47, this.ring + 62, r.width - this.cx - 14);
    }
    this.draw();
  }

  setState(state) {
    if (state === this.state) return;
    this.state = state;
    this.draw();
  }

  setVisible(v) {
    this.visible = v;
    if (v) { this.resize(); this.kick(); }
  }

  dest(host) {
    let d = this.dests.get(host);
    if (!d) {
      const h = hash(host);
      d = { angle: (h % 3600) / 3600 * TAU, spread: ((h >>> 12) % 1000) / 1000, allowed: 0, blocked: 0, last: 0, flash: 0 };
      this.dests.set(host, d);
      if (this.dests.size > 400) {
        const oldest = [...this.dests.entries()].sort((a, b) => a[1].last - b[1].last).slice(0, 100);
        oldest.forEach(([k]) => this.dests.delete(k));
      }
    }
    return d;
  }

  destPoint(d) {
    const r = this.ring + 18 + d.spread * (this.outer - this.ring - 18);
    return [this.cx + Math.cos(d.angle) * r, this.cy + Math.sin(d.angle) * r, r];
  }

  /** Remembers past connections without animating them. */
  seed(events) {
    for (const ev of events) {
      const d = this.dest(ev.conn.host || ev.conn.dst_ip);
      ev.action === "allow" ? d.allowed++ : d.blocked++;
      d.last = Math.max(d.last, ev.time);
      d.label = ev.conn.host || ev.conn.dst_ip;
    }
    this.draw();
  }

  push(ev) {
    const host = ev.conn.host || ev.conn.dst_ip;
    const d = this.dest(host);
    d.label = host;
    const blocked = ev.action !== "allow";
    if (!this.visible || reducedMotion() || this.particles.length > 80) {
      blocked ? d.blocked++ : d.allowed++;
      d.last = Date.now();
      d.flash = performance.now();
      if (this.visible) this.kick();
      return;
    }
    this.particles.push({ d, blocked, t0: performance.now(), jitter: (Math.random() - 0.5) * 0.06 });
    this.kick();
  }

  kick() {
    if (this.running || !this.visible) return;
    this.running = true;
    const loop = (now) => {
      this.step(now);
      this.draw(now);
      const flashing = [...this.dests.values()].some((d) => now - d.flash < 900);
      if (this.particles.length || this.impacts.length || flashing) requestAnimationFrame(loop);
      else this.running = false;
    };
    requestAnimationFrame(loop);
  }

  step(now) {
    this.particles = this.particles.filter((p) => {
      const age = now - p.t0;
      if (!p.blocked && age > 950 && !p.done) {
        p.done = true;
        p.d.allowed++;
        p.d.last = Date.now();
        p.d.flash = now;
      }
      if (p.blocked && age > 520 && !p.hit) {
        p.hit = true;
        p.d.blocked++;
        p.d.last = Date.now();
        this.impacts.push({ angle: p.d.angle + p.jitter, t0: now });
      }
      return age < (p.blocked ? 1150 : 1100);
    });
    this.impacts = this.impacts.filter((i) => now - i.t0 < 700);
  }

  draw(now = performance.now()) {
    const { ctx, w, h, cx, cy, ring, colors } = this;
    if (!w) return;
    ctx.clearRect(0, 0, w, h);
    const tint = colors[this.state];

    // Halo and the destination orbit.
    const halo = ctx.createRadialGradient(cx, cy, 0, cx, cy, this.outer + 30);
    halo.addColorStop(0, withAlpha(tint, 0.16));
    halo.addColorStop(1, withAlpha(tint, 0));
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);
    ctx.setLineDash([2, 5]);
    ctx.strokeStyle = colors.faint;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, this.outer, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);

    // Destinations: brighter when recent, red when mostly blocked.
    const wall = Date.now();
    for (const d of this.dests.values()) {
      const [x, y] = this.destPoint(d);
      const ageMin = (wall - d.last) / 60000;
      const life = Math.max(0.18, 1 - ageMin / 30);
      const total = d.allowed + d.blocked;
      const size = 1.6 + Math.min(4, Math.log2(1 + total) * 0.9);
      const color = d.blocked > d.allowed ? colors.block : colors.allow;
      const f = Math.max(0, 1 - (now - d.flash) / 900);
      if (f > 0) {
        ctx.fillStyle = withAlpha(color, 0.25 * f);
        ctx.beginPath();
        ctx.arc(x, y, size + 8 * f, 0, TAU);
        ctx.fill();
      }
      ctx.fillStyle = withAlpha(color, life * 0.85);
      ctx.beginPath();
      ctx.arc(x, y, size, 0, TAU);
      ctx.fill();
    }

    // The shield ring.
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = withAlpha(tint, this.state === "off" ? 0.5 : 0.9);
    if (this.state === "paused") ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.arc(cx, cy, ring, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = withAlpha(tint, 0.07);
    ctx.fill();

    // Impacts flare along the ring where a blocked connection struck.
    for (const i of this.impacts) {
      const k = (now - i.t0) / 700;
      ctx.strokeStyle = withAlpha(colors.block, 1 - k);
      ctx.lineWidth = 4 * (1 - k) + 1;
      ctx.beginPath();
      ctx.arc(cx, cy, ring, i.angle - 0.28 - k * 0.2, i.angle + 0.28 + k * 0.2);
      ctx.stroke();
    }

    // Particles with a short trail (motion reads as speed).
    for (const p of this.particles) {
      const age = now - p.t0;
      const [dx, dy, dr] = this.destPoint(p.d);
      const angle = p.blocked ? p.d.angle + p.jitter : Math.atan2(dy - cy, dx - cx);
      const radiusAt = (t) => {
        if (!p.blocked) return 16 + easeInOut(Math.min(1, t / 950)) * (dr - 16);
        if (t < 520) return 16 + easeOut(t / 520) ** 1.6 * (ring - 19);
        const q = Math.min(1, (t - 520) / 630);
        return ring - 3 - 30 * easeOut(q) + 10 * q * q;
      };
      const alphaAt = (t) => (p.blocked ? (t < 520 ? 1 : 1 - (t - 520) / 630) : t < 950 ? 1 : 1 - (t - 950) / 150);
      const color = p.blocked ? colors.block : colors.allow;
      for (let k = 3; k >= 0; k--) {
        const t = Math.max(0, age - k * 22);
        const r = radiusAt(t);
        ctx.fillStyle = withAlpha(color, Math.max(0, alphaAt(t)) * (k === 0 ? 1 : 0.22));
        ctx.beginPath();
        ctx.arc(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r, k === 0 ? 3 : 2.4, 0, TAU);
        ctx.fill();
      }
    }

    // This computer.
    if (this.icon.complete && this.icon.naturalWidth) {
      ctx.globalAlpha = this.state === "off" ? 0.45 : 1;
      ctx.drawImage(this.icon, cx - 20, cy - 20, 40, 40);
      ctx.globalAlpha = 1;
    }
  }

  hover(e) {
    const r = this.canvas.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bestD = 14;
    for (const d of this.dests.values()) {
      const [dx, dy] = this.destPoint(d);
      const dist = Math.hypot(dx - x, dy - y);
      if (dist < bestD) { best = d; bestD = dist; }
    }
    if (!best) { this.tooltip.hidden = true; return; }
    const [dx, dy] = this.destPoint(best);
    this.tooltip.hidden = false;
    this.tooltip.style.left = `${dx}px`;
    this.tooltip.style.top = `${dy - 10}px`;
    this.tooltip.innerHTML = "";
    const title = document.createElement("div");
    title.className = "t-headline";
    title.textContent = best.label;
    const sub = document.createElement("div");
    sub.className = "secondary";
    sub.textContent = `${best.allowed} allowed · ${best.blocked} blocked`;
    this.tooltip.append(title, sub);
  }
}

function withAlpha(color, a) {
  if (!color) return `rgba(128,128,128,${a})`;
  if (color.startsWith("#")) {
    let hex = color.slice(1);
    if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
    const n = parseInt(hex.slice(0, 6), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const m = color.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const [r, g, b, base = 1] = m[1].split(",").map((s) => parseFloat(s));
    return `rgba(${r},${g},${b},${a * base})`;
  }
  return color;
}
