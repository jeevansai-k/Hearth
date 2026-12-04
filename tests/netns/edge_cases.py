"""Edge cases for hearthd in a private network namespace (no root needed)."""
import json, os, socket, subprocess, sys, threading, time
BIN, WORK = sys.argv[1], sys.argv[2]
SOCK = os.path.join(WORK, "daemon.sock")
results = []
def check(name, ok, detail=""):
    results.append(bool(ok)); print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""), flush=True)

class Client:
    def __init__(self, prompts=False, name="t"):
        self.s = socket.socket(socket.AF_UNIX); self.s.connect(SOCK)
        self.f = self.s.makefile("r"); self.n = 0; self.pushes = []; self.replies = {}; self.cv = threading.Condition(); self.closed = False
        threading.Thread(target=self.read, daemon=True).start()
        self.req({"type": "hello", "client": name, "prompts": prompts})
    def read(self):
        try:
            for line in self.f:
                m = json.loads(line)
                with self.cv:
                    (self.replies.__setitem__(m["id"], m) if m["type"] == "reply" else self.pushes.append(m)); self.cv.notify_all()
        except Exception: pass
        with self.cv: self.closed = True; self.cv.notify_all()
    def send_raw(self, b): self.s.sendall(b)
    def req(self, body, timeout=5):
        self.n += 1; i = self.n
        self.s.sendall((json.dumps({"id": i, **body}) + "\n").encode())
        with self.cv:
            self.cv.wait_for(lambda: i in self.replies or self.closed, timeout=timeout); return self.replies.get(i)
    def wait_push(self, kind, timeout=8):
        end = time.time() + timeout
        with self.cv:
            while time.time() < end:
                for m in self.pushes:
                    if m["type"] == kind: self.pushes.remove(m); return m
                self.cv.wait(0.1)
    def close(self):
        try: self.s.shutdown(socket.SHUT_RDWR)
        except OSError: pass
        self.f.close(); self.s.close()

def rule(name, action, conds, lifetime="always"):
    return {"type": "save_rule", "rule": {"id": "", "name": name, "enabled": True, "action": action, "lifetime": lifetime, "priority": 0,
            "conditions": [{"field": f, "op": o, "value": v} for f, o, v in conds]}}

def curl(url, t=4):
    s = time.time(); r = subprocess.run(["curl", "-g", "-s", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", str(t), url], capture_output=True, text=True)
    return r.stdout.strip(), time.time() - s

def start_daemon():
    log = open(os.path.join(WORK, "daemon.log"), "a")
    d = subprocess.Popen([BIN, "run", "--config-dir", WORK, "--socket", SOCK], stdout=log, stderr=log, env={**os.environ, "HEARTH_LOG": "debug"})
    for _ in range(50):
        if os.path.exists(SOCK): break
        time.sleep(0.1)
    time.sleep(0.5); return d

subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
os.makedirs(WORK, exist_ok=True)
srv4 = subprocess.Popen([sys.executable, "-m", "http.server", "8100", "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
srv6 = subprocess.Popen([sys.executable, "-m", "http.server", "8106", "--bind", "::1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
json.dump({"intercept_loopback": True, "default_action": "deny", "prompt_timeout_secs": 5}, open(os.path.join(WORK, "config.json"), "w"))
open(os.path.join(WORK, "rules.json"), "w").write("[{ this is not json")
d = start_daemon()
time.sleep(0.5)

# 1. Corrupted rules file
c = Client(name="admin")
st = c.req({"type": "get_status"})["data"]
broken = [f for f in os.listdir(WORK) if f.startswith("rules.json.broken")]
check("corrupted rules.json: starts with 0 rules and keeps a backup", st["rule_count"] == 0 and len(broken) == 1, f"backups={broken}")

# 2. IPv6 + process attribution
c.req(rule("Allow curl v6", "allow", [("process_name", "is", "curl"), ("port", "is", "8106")]))
code, dt = curl("http://[::1]:8106/")
ev = c.req({"type": "list_events", "limit": 5})["data"]
v6 = [e for e in ev if e["conn"]["dst_port"] == 8106]
check("IPv6 connection filtered and attributed", code == "200" and v6 and v6[-1]["conn"]["process_name"] == "curl", f"code={code}")

# 3. UDP attribution
c.req(rule("Allow python udp", "allow", [("process_name", "wildcard", "python3*"), ("protocol", "is", "udp")]))
u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.sendto(b"hi", ("127.0.0.1", 9999)); time.sleep(0.4)
ev = c.req({"type": "list_events", "limit": 5})["data"]
udp = [e for e in ev if e["conn"]["dst_port"] == 9999]
check("UDP datagram attributed to python", udp and udp[-1]["conn"]["protocol"] == "udp" and udp[-1]["conn"]["pid"] == os.getpid(), str(udp[-1]["conn"]["process_name"] if udp else None))

# 4. Burst of 25 parallel connections → one prompt, one answer releases all
ui = Client(prompts=True, name="ui")
codes = []
lock = threading.Lock()
def one():
    r = curl("http://127.0.0.1:8100/", 8)[0]
    with lock: codes.append(r)
ts = [threading.Thread(target=one) for _ in range(25)]
[t.start() for t in ts]
p = ui.wait_push("prompt")
time.sleep(0.8)
extra = ui.wait_push("prompt", timeout=0.3)
cur = ui.req({"type": "list_prompts"})["data"]
waiting = cur[0]["waiting"] if cur else 0
ui.req({"type": "answer", "prompt_id": p["prompt"]["prompt_id"], "answer": {"action": "allow", "lifetime": "once", "scope": "process_host"}})
[t.join() for t in ts]
check("25 parallel connections share one prompt", p is not None and extra is None and len(cur) == 1, f"waiting={waiting}")
check("one answer releases every waiting connection", codes.count("200") == 25, f"{codes.count('200')}/25 ok")

open(os.path.join(WORK, "daemon.log"), "a").write("=== STEP 5 ===\n")
# 5. App disconnects mid-prompt → prompt settled right away with the default
with c.cv: c.pushes.clear()
res = {}
t = threading.Thread(target=lambda: res.update(r=curl("http://127.0.0.1:8100/x", 4)))
t.start()
p = ui.wait_push("prompt")
closed_at = time.time(); ui.close()
pc = c.wait_push("prompt_closed", timeout=3)
settle = time.time() - closed_at
t.join()
ev = c.req({"type": "list_events", "limit": 3})["data"]
check("closing the app settles its open prompt immediately", p and pc and settle < 0.5 and ev[-1]["reason"]["kind"] == "no_app", f"{settle*1000:.0f} ms, reason={ev[-1]['reason']['kind']}")

open(os.path.join(WORK, "daemon.log"), "a").write("=== STEP 6 ===\n")
# 6. Timeout → default action, and SYN retries neither re-prompt nor duplicate
ui2 = Client(prompts=True, name="ui2")
with c.cv: c.pushes.clear()
start = time.time()
code, dt = curl("http://127.0.0.1:8100/t", 12)
closes = [m for m in c.pushes if m["type"] == "prompt_closed"]
prompts_seen = [m for m in ui2.pushes if m["type"] == "prompt"]
events_t = [m for m in c.pushes if m["type"] == "event" and m["event"]["conn"]["dst_port"] == 8100]
check("unanswered prompt times out to the default", code == "000" and events_t and events_t[0]["event"]["reason"]["kind"] == "timeout"
      and 4.5 < (events_t[0]["event"]["time"] / 1000 - start) < 6, f"decided after {events_t[0]['event']['time']/1000 - start:.1f}s" if events_t else "no event")
check("SYN retries of one connection: one prompt, one activity entry", len(prompts_seen) == 1 and len(events_t) == 1, f"prompts={len(prompts_seen)} events={len(events_t)}")
ui2.close()

open(os.path.join(WORK, "daemon.log"), "a").write("=== STEP 7 ===\n")
# 7. Bad input over the socket
r = c.req(rule("bad", "allow", [("host", "regex", "(")]))
check("invalid regex rule refused with a message", r and not r["ok"] and "pattern" in r["error"].lower(), r and r.get("error"))
c.send_raw(b'{"id": 99, "type": "no_such_thing"}\n')
time.sleep(0.2)
st2 = c.req({"type": "get_status"})
check("unknown request answered with an error, connection stays usable", st2 and st2["ok"])
big = Client(name="big")
try: big.send_raw(b'{"id":1,"type":"get_status","x":"' + b"A" * (1100 * 1024) + b'"}\n')
except BrokenPipeError: pass
time.sleep(0.5)
check("oversized message disconnects only that client", big.closed and c.req({"type": "get_status"})["ok"])

# 8. Latency with a matching rule
c.req(rule("Allow curl local", "allow", [("process_name", "is", "curl"), ("port", "is", "8100")]))
times = [curl("http://127.0.0.1:8100/")[1] for _ in range(40)]
times.sort()
check("rule-matched connections stay fast", times[20] < 0.1, f"median {times[20]*1000:.0f} ms, p95 {times[37]*1000:.0f} ms (includes curl startup)")

# 9. Restart keeps saved rules, drops session rules
c.req(rule("Session only", "allow", [("port", "is", "1")], lifetime="session"))
before = {r["name"] for r in c.req({"type": "list_rules"})["data"]}
c.close(); d.terminate(); d.wait(5)
d = start_daemon(); c = Client(name="admin2")
after = {r["name"] for r in c.req({"type": "list_rules"})["data"]}
check("restart keeps saved rules and drops session rules", "Session only" in before and "Session only" not in after and "Allow curl v6" in after, f"{len(after)} rules")
c.close(); d.terminate(); d.wait(5); srv4.kill(); srv6.kill()
errs = [l for l in open(os.path.join(WORK, "daemon.log")) if "ERROR" in l or "panicked" in l]
print("daemon errors logged:", errs)
print(f"\n{sum(results)}/{len(results)} passed")
