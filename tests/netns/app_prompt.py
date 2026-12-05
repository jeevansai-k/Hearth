"""The packaged hearthd in a private network namespace; the real Hearth app (outside) connects to it.

Run with:  unshare -rn python3 tests/netns/app_prompt.py <hearthd> <workdir>
then start the app with HEARTH_SOCKET=<workdir>/daemon.sock once this prints READY.
"""
import json, os, socket, subprocess, sys, threading, time

BIN, WORK = sys.argv[1], sys.argv[2]
SOCK = os.path.join(WORK, "daemon.sock")
os.makedirs(WORK, exist_ok=True)
subprocess.run(["ip", "link", "set", "lo", "up"], check=True)
srv = subprocess.Popen([sys.executable, "-m", "http.server", "8090", "--bind", "127.0.0.1"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
json.dump({"intercept_loopback": True, "default_action": "deny", "prompt_timeout_secs": 20}, open(os.path.join(WORK, "config.json"), "w"))
log_path = os.path.join(WORK, "daemon.log")
d = subprocess.Popen([BIN, "run", "--config-dir", WORK, "--socket", SOCK], stdout=open(log_path, "w"), stderr=subprocess.STDOUT)
print("READY", flush=True)
for _ in range(300):
    if "app connected: Hearth app" in open(log_path).read():
        break
    time.sleep(0.1)
else:
    print("FAIL app never connected"); d.terminate(); sys.exit(1)
print("PASS app connected to the packaged service", flush=True)

s = socket.socket(socket.AF_UNIX); s.connect(SOCK); f = s.makefile("r")
s.sendall(b'{"id":1,"type":"hello","client":"checker","prompts":false}\n'); f.readline()
time.sleep(1.5)
res = {}
t = threading.Thread(target=lambda: res.update(r=subprocess.run(
    ["curl", "-s", "-o", "/dev/null", "-w", "%{http_code}", "--max-time", "25", "http://127.0.0.1:8090/"], capture_output=True, text=True)))
t.start()
prompt = None
end = time.time() + 10
while time.time() < end and not prompt:
    m = json.loads(f.readline())
    if m["type"] == "prompt":
        prompt = m["prompt"]
print(("PASS" if prompt else "FAIL") + " request raised while the app is connected", flush=True)
time.sleep(4)  # the app's request window is on screen now
s.sendall((json.dumps({"id": 2, "type": "answer", "prompt_id": prompt["prompt_id"],
                       "answer": {"action": "allow", "lifetime": "once", "scope": "process_host"}}) + "\n").encode())
t.join()
print(("PASS" if res["r"].stdout == "200" else "FAIL") + f" the answer lets curl through ({res['r'].stdout})", flush=True)
time.sleep(1.5)
print("DONE", flush=True)
time.sleep(1)
d.terminate(); d.wait(5); srv.kill()
