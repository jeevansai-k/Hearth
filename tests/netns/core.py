"""End-to-end test of hearthd inside a private network namespace (no root needed)."""
import json, os, socket, subprocess, sys, threading, time, struct

BIN, WORK = sys.argv[1], sys.argv[2]
SOCK = os.path.join(WORK, "daemon.sock")
results = []

def check(name, ok, detail=""):
    results.append(ok)
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if detail else ""), flush=True)

class Client:
    def __init__(self, prompts=False):
        self.s = socket.socket(socket.AF_UNIX); self.s.connect(SOCK)
        self.f = self.s.makefile("r"); self.n = 0; self.pushes = []; self.replies = {}
        self.cv = threading.Condition()
        threading.Thread(target=self.read, daemon=True).start()
        self.req({"type": "hello", "client": "test", "prompts": prompts})
    def read(self):
        for line in self.f:
            m = json.loads(line)
            with self.cv:
                if m["type"] == "reply": self.replies[m["id"]] = m
                else: self.pushes.append(m)
                self.cv.notify_all()
    def req(self, body):
        self.n += 1; i = self.n
        self.s.sendall((json.dumps({"id": i, **body}) + "\n").encode())
        with self.cv:
            self.cv.wait_for(lambda: i in self.replies, timeout=5)
            return self.replies.get(i)
    def wait_push(self, kind, pred=lambda m: True, timeout=5):
        end = time.time() + timeout
        with self.cv:
            while time.time() < end:
                for m in self.pushes:
                    if m["type"] == kind and pred(m): self.pushes.remove(m); return m
                self.cv.wait(0.1)
    def close(self): self.s.close()

def curl(port, t=3):
    start = time.time()
    r = subprocess.run(["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", str(t), f"http://127.0.0.1:{port}/"], capture_output=True, text=True)
    return r.stdout.strip(), r.returncode, time.time() - start

def rule(name, action, conds, prio=0):
    return {"type": "save_rule", "rule": {"id": "", "name": name, "enabled": True, "action": action, "lifetime": "always", "priority": prio, "conditions": conds}}

# Servers
subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
srv = [subprocess.Popen([sys.executable, "-m", "http.server", str(p), "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) for p in (8081, 8082, 8083, 8084)]

def dns_server():
    u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.bind(("127.0.0.1", 53))
    while True:
        q, addr = u.recvfrom(512)
        qend = 12
        while q[qend] != 0: qend += q[qend] + 1
        qend += 5
        resp = q[:2] + b"\x81\x80" + q[4:6] + b"\x00\x01\x00\x00\x00\x00" + q[12:qend]
        resp += b"\xc0\x0c\x00\x01\x00\x01\x00\x00\x00\x3c\x00\x04" + bytes([127, 0, 0, 1])
        u.sendto(resp, addr)
threading.Thread(target=dns_server, daemon=True).start()

os.makedirs(WORK, exist_ok=True)
json.dump({"intercept_loopback": True, "default_action": "deny", "prompt_timeout_secs": 5}, open(os.path.join(WORK, "config.json"), "w"))
log = open(os.path.join(WORK, "daemon.log"), "w")
d = subprocess.Popen([BIN, "run", "--config-dir", WORK, "--socket", SOCK], stdout=log, stderr=log, env={**os.environ, "HEARTH_LOG": "debug"})
for _ in range(50):
    if os.path.exists(SOCK): break
    time.sleep(0.1)
time.sleep(1)

nft = subprocess.run(["nft", "list", "table", "inet", "hearth"], capture_output=True, text=True)
check("nftables table installed", "queue" in nft.stdout, nft.stderr.strip())

c = Client(prompts=False)
st = c.req({"type": "get_status"})
check("status reports firewall active", st and st["data"]["firewall_active"], json.dumps(st)[:200])

code, rc, dt = curl(8081, 2)
check("no app + default deny blocks curl", code == "000", f"code={code} rc={rc}")

c.req(rule("Allow curl to 8081", "allow", [{"field": "process_name", "op": "is", "value": "curl"}, {"field": "port", "op": "is", "value": "8081"}]))
code, rc, dt = curl(8081)
check("allow rule lets curl through", code == "200", f"code={code} {dt:.2f}s")

c.req(rule("Reject 8082", "reject", [{"field": "port", "op": "is", "value": "8082"}]))
code, rc, dt = curl(8082, 5)
check("reject rule refuses fast", code == "000" and rc == 7 and dt < 1.5, f"rc={rc} {dt:.2f}s")

ev = c.req({"type": "list_events", "limit": 50})["data"]
curl_ev = [e for e in ev if e["conn"]["dst_port"] == 8081 and e["action"] == "allow"]
check("event names the process", bool(curl_ev) and curl_ev[-1]["conn"]["process_path"].endswith("/curl"),
      curl_ev[-1]["conn"]["process_path"] if curl_ev else "none")

# Prompt flow
ui = Client(prompts=True)
def answer_first():
    p = ui.wait_push("prompt", timeout=6)
    if p: ui.req({"type": "answer", "prompt_id": p["prompt"]["prompt_id"], "answer": {"action": "allow", "lifetime": "session", "scope": "process_host_port"}})
    return p
holder = {}
t = threading.Thread(target=lambda: holder.update(p=answer_first())); t.start()
code, rc, dt = curl(8083, 6)
t.join()
p = holder.get("p")
check("unknown connection raises a prompt", p is not None and p["prompt"]["conn"]["process_name"] == "curl")
check("answering allow lets it through", code == "200", f"code={code} {dt:.2f}s")
rules = ui.req({"type": "list_rules"})["data"]
check("session rule created from answer", any(r["lifetime"] == "session" and "8083" in r["name"] for r in rules), str([r["name"] for r in rules]))
code, rc, dt = curl(8083)
check("second connection uses the new rule (no prompt)", code == "200" and dt < 1, f"{dt:.2f}s")

# DNS snooping: resolve a name via our fake DNS server, then connect.
q = struct.pack(">HHHHHH", 0x4242, 0x0100, 1, 0, 0, 0) + b"\x04demo\x06hearth\x04test\x00\x00\x01\x00\x01"
u = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); u.settimeout(2)
c.req(rule("Allow python DNS", "allow", [{"field": "port", "op": "is", "value": "53"}]))
u.sendto(q, ("127.0.0.1", 53)); u.recvfrom(512)
time.sleep(0.2)
c.req(rule("Allow demo host", "allow", [{"field": "host", "op": "wildcard", "value": "*.hearth.test"}]))
code, rc, dt = curl(8084)
ev = c.req({"type": "list_events", "limit": 20})["data"]
hosts = [e["conn"].get("host") for e in ev if e["conn"]["dst_port"] == 8084]
check("DNS answer gives the connection its hostname, host rule matches", code == "200" and "demo.hearth.test" in hosts, f"code={code} hosts={hosts}")

# Timeout → default action
ui2_holder = {}
code, rc, dt = curl(8084 if False else 8082, 1)  # reject rule still applies
c.req({"type": "set_config", "config": {"enabled": False, "default_action": "deny", "prompt_timeout_secs": 5, "intercept_loopback": True, "default_lifetime": "always", "default_scope": "process_host"}})
code, rc, dt = curl(8082)
check("pausing protection lets everything through", code == "200", f"code={code}")

ui.close(); c.close()
d.terminate(); d.wait(5)
nft = subprocess.run(["nft", "list", "table", "inet", "hearth"], capture_output=True, text=True)
check("table removed on shutdown", nft.returncode != 0)
saved = json.load(open(os.path.join(WORK, "rules.json")))
check("only 'always' rules saved to disk", all(r["lifetime"] == "always" for r in saved) and len(saved) == 4, f"{len(saved)} saved")
for s in srv: s.kill()
print(f"\n{sum(results)}/{len(results)} passed")
