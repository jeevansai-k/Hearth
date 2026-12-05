// Drives the Hearth website (docs/) in headless Chrome with real mouse input and checks its interactions.
// usage: node tests/site/interactions.mjs [--reduced]     (needs google-chrome)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import os from "node:os";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../docs");
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".svg": "image/svg+xml" };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  if (!p.startsWith(ROOT) || !fs.existsSync(p)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const reduced = process.argv.includes("--reduced");
const chrome = spawn("google-chrome", ["--headless=new", "--no-first-run", "--hide-scrollbars", "--remote-debugging-port=9334",
  `--user-data-dir=${fs.mkdtempSync(path.join(os.tmpdir(), "hearth-site-"))}`, "--window-size=1440,900", ...(reduced ? ["--force-prefers-reduced-motion"] : []), "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target;
for (let i = 0; i < 50 && !target; i++) { try { target = (await (await fetch("http://127.0.0.1:9334/json/list")).json()).find((t) => t.type === "page"); } catch { await sleep(200); } }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map(); const errors = [];
ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); } else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description?.slice(0, 200)); else if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errors.push(JSON.stringify(d.params.args).slice(0, 200)); };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => (await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
const mouse = (type, x, y) => send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });

await send("Runtime.enable");
await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: `http://127.0.0.1:${port}/` });
await sleep(2500);
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`); };

check("hero arrived", await ev(`[...document.querySelectorAll('[data-enter]')].every(e => parseFloat(getComputedStyle(e).opacity) > 0.99)`));
await ev(`document.getElementById('request').scrollIntoView({behavior:'instant'})`);
await sleep(1200);
const geo = await ev(`(() => { const r = document.getElementById('route').getBoundingClientRect(), p = document.getElementById('packet').getBoundingClientRect(), c = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return b.left - r.left + b.width / 2; }; return { left: r.left, py: p.top + p.height / 2, px: p.left + p.width / 2, home: c('.app-tile'), gate: c('#gate'), dest: c('.planet') }; })()`);
const pos = () => ev(`(() => { const r = document.getElementById('route').getBoundingClientRect(), p = document.getElementById('packet').getBoundingClientRect(); return Math.round(p.left + p.width / 2 - r.left); })()`);
const status = () => ev(`document.getElementById('try-status').textContent`);

// 1:1 tracking with the grab offset respected
const grabX = geo.px + 6;
await mouse("mousePressed", grabX, geo.py);
for (let i = 1; i <= 15; i++) { await mouse("mouseMoved", grabX + i * 10, geo.py); await sleep(25); }
const mid = await pos();
const expected = Math.round(geo.px - geo.left + 150);
check("packet follows the pointer 1:1 while dragged", Math.abs(mid - expected) <= 3, `at ${mid}, pointer moved it to ${expected}`);
for (let i = 16; i <= 40; i++) { await mouse("mouseMoved", grabX + i * 10, geo.py); await sleep(25); }
check("status hints the outcome during the drag", (await status()).includes("allow"));
await mouse("mouseReleased", grabX + 400, geo.py);
await sleep(900);
check("release past the shield allows it", Math.abs((await pos()) - geo.dest) < 6 && (await status()).startsWith("Allowed"), `${await pos()} vs dest ${Math.round(geo.dest)}`);
await sleep(2300);
const wait1 = await pos();
check("a new request arrives and waits before the shield", wait1 < geo.gate && wait1 > geo.home, `${wait1}`);

// a flick: short and fast toward home — momentum projection should carry it all the way
const fx = wait1 + geo.left;
await mouse("mousePressed", fx, geo.py);
for (let i = 1; i <= 4; i++) { await mouse("mouseMoved", fx - i * 9, geo.py); await sleep(12); }
await mouse("mouseReleased", fx - 36, geo.py);
await sleep(1000);
check("a short fast flick home blocks it (momentum projected)", Math.abs((await pos()) - geo.home) < 6 && (await status()).startsWith("Blocked"), `${await pos()} vs home ${Math.round(geo.home)}`);
await sleep(2300);

// a slow nudge that goes nowhere returns to the shield
const nx = (await pos()) + geo.left;
await mouse("mousePressed", nx, geo.py);
await mouse("mouseMoved", nx + 15, geo.py); await sleep(250); await mouse("mouseMoved", nx + 16, geo.py); await sleep(250);
await mouse("mouseReleased", nx + 16, geo.py);
await sleep(900);
check("a slow nudge settles back at the shield", Math.abs((await pos()) - wait1) < 6, `${await pos()} vs ${wait1}`);

// interruptible: grab it mid-flight and it stays under the pointer
await ev(`document.querySelector('[data-answer="allow"]').click()`);
await sleep(140);
const flying = await pos();
await mouse("mousePressed", flying + geo.left, geo.py);
await sleep(80);
const held = await pos();
await mouse("mouseMoved", flying + geo.left - 30, geo.py); await sleep(60);
const after = await pos();
await mouse("mouseReleased", flying + geo.left - 30, geo.py);
check("grabbing mid-flight stops it where it is and follows the pointer", Math.abs(held - flying) < 25 && Math.abs(after - (held - 30)) < 6, `flying ${flying}, held ${held}, moved ${after}`);
await sleep(2600);

// keyboard
await ev(`document.getElementById('packet').focus()`);
await send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 });
await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 });
await sleep(1000);
check("arrow key blocks it", (await status()).startsWith("Blocked"));

// appearance preview, FAQ, film, demo
await ev(`document.getElementById('features').scrollIntoView({behavior:'instant'})`);
await sleep(800);
await ev(`document.querySelector('[data-look="light"]').click()`);
await sleep(900);
check("appearance preview crossfades to light", await ev(`parseFloat(getComputedStyle(document.querySelector('[data-look-img="light"]')).opacity) > 0.95 && document.querySelector('[data-look="light"]').getAttribute('aria-checked') === 'true'`));
await ev(`document.getElementById('faq').scrollIntoView({behavior:'instant'})`);
await sleep(800);
await ev(`document.querySelector('.faq__q').click()`);
await sleep(900);
const h = await ev(`[document.querySelector('.faq__a').offsetHeight, document.querySelector('.faq__a').scrollHeight, document.querySelector('.faq__q').getAttribute('aria-expanded')]`);
check("a question opens to its full height", Math.abs(h[0] - h[1]) <= 1 && h[2] === "true", h.join(" / "));
await ev(`document.querySelector('.faq__q').click()`);
await sleep(900);
check("and closes again", (await ev(`document.querySelector('.faq__a').offsetHeight`)) === 0);
await ev(`document.getElementById('film').scrollIntoView({behavior:'instant'})`);
await sleep(600);
await ev(`document.getElementById('film-play').click()`);
await sleep(1500);
check("film plays in place", await ev(`(() => { const v = document.getElementById('film-video'); return v.controls && !v.paused && v.currentTime > 0.2; })()`));
await ev(`document.getElementById('app').scrollIntoView({behavior:'instant'})`);
await sleep(600);
await ev(`document.getElementById('demo-play').click()`);
await sleep(3000);
check("live demo loads the real app", await ev(`(() => { const f = document.querySelector('#app iframe'); return !!f && f.contentDocument?.querySelector('.conn-row') !== null; })()`));
await ev(`document.getElementById('shield').scrollIntoView({behavior:'instant'})`);
await sleep(2500);
check("live shield draws particles on screen", await ev(`(() => { const c = document.getElementById('shield-canvas'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let lit = 0; for (let i = 3; i < d.length; i += 400) if (d[i] > 0) lit++; return lit > 50; })()`));
await ev(`window.scrollTo(0, document.body.scrollHeight)`);
await sleep(1500);
check("every reveal arrives once scrolled to", await ev(`(async () => { for (const el of document.querySelectorAll('[data-reveal]')) { el.scrollIntoView({block:'center', behavior:'instant'}); await new Promise(r => setTimeout(r, 120)); } await new Promise(r => setTimeout(r, 1500)); return [...document.querySelectorAll('[data-reveal]')].every(e => parseFloat(getComputedStyle(e).opacity) > 0.99); })()`));
check("no script errors", errors.length === 0, errors.join(" | "));
console.log(`\n${results.filter(Boolean).length}/${results.length} passed${reduced ? " (reduced motion)" : ""}`);
ws.close(); chrome.kill(); server.close();
