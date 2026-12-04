// Interruptible springs, described the way designers think about them:
//   damping  — 1 = no overshoot, < 1 = bounce
//   response — roughly how quickly the value gets there, in seconds (not a duration)
// A spring always continues from its current value and velocity, so a new
// target mid-flight bends the motion instead of restarting it.

const reduceQuery = matchMedia("(prefers-reduced-motion: reduce)");
export const reducedMotion = () => reduceQuery.matches;

const active = new Set();
let frame = 0;
let last = 0;

function tick(now) {
  // Real elapsed time (sub-stepped below), so slow or throttled frames never stretch the motion.
  const dt = Math.min(0.5, last ? (now - last) / 1000 : 1 / 60);
  last = now;
  for (const s of [...active]) s._step(dt);
  frame = active.size ? requestAnimationFrame(tick) : 0;
  if (!frame) last = 0;
}

export class Spring {
  constructor({ value = 0, damping = 1, response = 0.35, precision = 0.01, onUpdate, onRest } = {}) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.damping = damping;
    this.response = response;
    this.precision = precision;
    this.onUpdate = onUpdate;
    this.onRest = onRest;
    this._waiters = [];
  }

  /** Moves toward `target`. Velocity is kept unless a new one is handed over. */
  to(target, { velocity, damping, response } = {}) {
    this.target = target;
    if (velocity !== undefined) this.velocity = velocity;
    if (damping !== undefined) this.damping = damping;
    if (response !== undefined) this.response = response;
    if (this._atRest()) {
      this._settle();
      return Promise.resolve();
    }
    active.add(this);
    if (!frame) frame = requestAnimationFrame(tick);
    return new Promise((resolve) => this._waiters.push(resolve));
  }

  /** Jumps without animating (used while the pointer is in control). */
  set(value) {
    active.delete(this);
    this.value = this.target = value;
    this.velocity = 0;
    this.onUpdate?.(value);
    this._flush();
  }

  stop() {
    active.delete(this);
    this.target = this.value;
    this._flush();
  }

  _atRest() {
    return Math.abs(this.velocity) < this.precision * 10 && Math.abs(this.target - this.value) < this.precision;
  }

  _step(dt) {
    const k = (2 * Math.PI / this.response) ** 2;
    const c = (4 * Math.PI * this.damping) / this.response;
    // Fixed sub-steps keep stiff springs stable on slow frames.
    const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) {
      const a = -k * (this.value - this.target) - c * this.velocity;
      this.velocity += a * h;
      this.value += this.velocity * h;
    }
    if (this._atRest()) this._settle();
    else this.onUpdate?.(this.value);
  }

  _settle() {
    active.delete(this);
    this.value = this.target;
    this.velocity = 0;
    this.onUpdate?.(this.value);
    this.onRest?.();
    this._flush();
  }

  _flush() {
    const w = this._waiters;
    this._waiters = [];
    w.forEach((r) => r());
  }
}

/* ── Element animation ──────────────────────────────────────────────────── */

const DEFAULTS = { x: 0, y: 0, scale: 1, opacity: 1, blur: 0, width: null };
const PRECISION = { x: 0.1, y: 0.1, scale: 0.0005, opacity: 0.002, blur: 0.05, width: 0.1 };

function springsFor(el) {
  if (!el.__springs) {
    el.__springs = {};
    el.__apply = () => {
      const v = (k) => (el.__springs[k] ? el.__springs[k].value : DEFAULTS[k]);
      el.style.transform = `translate3d(${v("x")}px, ${v("y")}px, 0) scale(${v("scale")})`;
      if (el.__springs.opacity) el.style.opacity = v("opacity");
      if (el.__springs.blur) el.style.filter = v("blur") > 0.05 ? `blur(${v("blur")}px)` : "";
      if (el.__springs.width) el.style.width = `${v("width")}px`;
    };
  }
  return el.__springs;
}

/** Current on-screen value of an animated property. */
export function valueOf(el, key) {
  return el.__springs?.[key]?.value ?? DEFAULTS[key];
}

/** Sets properties immediately (no motion). */
export function setStyle(el, props) {
  const springs = springsFor(el);
  for (const [key, value] of Object.entries(props)) {
    springs[key] ??= new Spring({ value, precision: PRECISION[key], onUpdate: () => el.__apply() });
    springs[key].set(value);
  }
  el.__apply();
}

/**
 * Animates transform/opacity/blur/width with springs. Starts from whatever is
 * on screen, so calling it again mid-flight redirects smoothly.
 * options: { damping, response, velocity: {x: px/s, ...} }
 */
export function animate(el, props, { damping = 1, response = 0.35, velocity = {} } = {}) {
  const springs = springsFor(el);
  const reduce = reducedMotion();
  const waits = [];
  for (const [key, target] of Object.entries(props)) {
    springs[key] ??= new Spring({
      value: key === "width" ? el.getBoundingClientRect().width : DEFAULTS[key],
      precision: PRECISION[key],
      onUpdate: () => el.__apply(),
    });
    // Reduced motion: no travel, scaling or blur — only a gentle fade.
    if (reduce && key !== "opacity") {
      springs[key].set(target);
      continue;
    }
    waits.push(
      springs[key].to(target, {
        damping: reduce ? 1 : damping,
        response: reduce ? 0.2 : response,
        velocity: velocity[key],
      })
    );
  }
  el.__apply();
  return Promise.all(waits);
}

/* ── Gesture helpers ────────────────────────────────────────────────────── */

/** Where a flick would come to rest (scroll-style exponential deceleration). */
export function project(velocity, decelerationRate = 0.998) {
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate);
}

/** Resistance past an edge: the further out, the less it follows. */
export function rubberband(overshoot, dimension, constant = 0.55) {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/** Tracks recent pointer positions to measure release velocity (px/s). */
export class VelocityTracker {
  constructor() { this.samples = []; }
  add(x, t = performance.now()) {
    this.samples.push({ x, t });
    while (this.samples.length > 2 && t - this.samples[0].t > 100) this.samples.shift();
  }
  velocity() {
    const s = this.samples;
    if (s.length < 2) return 0;
    const a = s[0], b = s[s.length - 1];
    const dt = (b.t - a.t) / 1000;
    return dt > 0 ? (b.x - a.x) / dt : 0;
  }
}
