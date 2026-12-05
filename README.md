<p align="center">
  <img src="media/banner.png" alt="Hearth — every app asks before it connects" width="100%">
</p>

<p align="center">
  <a href="https://github.com/jeevansai-k/Hearth/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/jeevansai-k/Hearth?style=flat-square&color=c2410c&label=release"></a>
  <img alt="Linux" src="https://img.shields.io/badge/linux-.deb%20%C2%B7%20AppImage-1c1416?style=flat-square&logo=linux&logoColor=white">
  <img alt="Rust" src="https://img.shields.io/badge/service-Rust-1c1416?style=flat-square&logo=rust&logoColor=white">
  <img alt="Tauri" src="https://img.shields.io/badge/app-Tauri%202-1c1416?style=flat-square&logo=tauri&logoColor=white">
  <a href="https://jeevansai-k.github.io/Hearth/"><img alt="Website" src="https://img.shields.io/badge/website-jeevansai--k.github.io%2FHearth-c2410c?style=flat-square"></a>
</p>

<h3 align="center">Who is your computer talking to?</h3>

<p align="center">
  Hearth is an <b>application firewall for Linux desktops</b>.<br>
  The moment any app opens a new connection, Hearth stops it at the door, tells you <i>who</i> is knocking and <i>where</i> they want to go,<br>
  and turns your answer into a rule — so you only ever answer once.
</p>

<br>

<!-- The launch film, playing right here in the README (30 s; the website plays it with sound). -->
<p align="center">
  <img src="media/hearth-launch.webp" alt="Hearth launch film: a request from curl is allowed, a request from Spotify's ad server is blocked, the answers become rules, and the live shield shows every connection" width="100%">
</p>

<p align="center"><sub>The 30-second launch film. The <a href="https://jeevansai-k.github.io/Hearth/#film">website</a> plays it with its soundtrack.</sub></p>

---

## 🔥 A conversation at the door

Every new outgoing connection goes through the same short exchange:

```text
  curl     ──▶  sh.rustup.rs:443        “let me out”
  Hearth   ⏸   holds the packet         “curl wants to connect to sh.rustup.rs · port 443 · HTTPS”
  you      ✔   Allow · Forever          (or Block · Just once · Until restart …)
  Hearth   ✎   rule saved               curl → sh.rustup.rs  ✔ allow
  curl     ──▶  connected               every later connection matches the rule instantly
```

Nobody around to answer? After 30 seconds (you pick 10–120) Hearth applies your default. And if Hearth itself ever stops, **traffic keeps flowing** — the kernel queue is set to fail open, so the firewall can never lock you out of your own machine.

<br>

## ✨ What you get

<table>
<tr>
<td width="50%" valign="top">

### 🚪 A request window per connection
A small window names the **app**, the **host** and the **port**, draws the route
`app → shield → host`, and counts down to your default.
<kbd>Esc</kbd> blocks · <kbd>Ctrl</kbd>+<kbd>Enter</kbd> allows.
Keys are ignored for the first moment, so typing in another window never answers it by accident.

</td>
<td width="50%" valign="top">

### 🧭 The real process behind every packet
Hearth reads the kernel's socket tables, so each request shows the executable's real **path**,
its **command line**, **user** and **parent** — not just a port number.
Host names come from the DNS answers your apps receive.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📜 Rules you can read
Answers become rules drawn as routes — `firefox —✔— anywhere`, `any app —⊘— ads-*.spotify.com`.
Match on app path or name, command line, host (exact, `*.wildcard` or regex), IP or network
(`10.0.0.0/8`), ports (`80,443,8000-8100`), protocol and user. Every rule has its own switch,
and a deleted rule comes back with **Undo**.

</td>
<td width="50%" valign="top">

### 🛡️ The Live Shield
Every connection flies out of your computer as a particle. Allowed ones pass the ring and light up
their destination; blocked ones strike the ring and bounce back. Each host keeps a fixed spot, so a
**constellation of where your apps go** forms as you work.

</td>
</tr>
</table>

<br>

## 👀 A look inside

<table>
<tr>
<td width="62%"><img src="docs/media/overview-dark.png" alt="Overview: the Live Shield, allowed and blocked counts and the last hour as a chart"></td>
<td width="38%"><img src="docs/media/prompt-dark.png" alt="A request: curl wants to connect to sh.rustup.rs"></td>
</tr>
<tr>
<td width="62%"><img src="docs/media/rules-dark.png" alt="Rules drawn as routes from app to destination"></td>
<td width="38%"><img src="docs/media/settings-dark.png" alt="Settings: protection, defaults for requests, appearance and the service"></td>
</tr>
<tr>
<td colspan="2"><img src="docs/media/activity-dark.png" alt="Activity: every decided connection with the app behind it, grouped by time, with a strip of the most active apps"></td>
</tr>
</table>

<sub>🌙 <b>Dark by default</b> — Hearth glows in a dark room, like the hearth it's named after. Light or <i>Match system</i> is one click away in Settings. Motion uses interruptible springs and calms down under <i>reduce motion</i>.</sub>

<br>

## 📦 Install

Grab a package from the **[latest release](https://github.com/jeevansai-k/Hearth/releases/latest)**.

<details open>
<summary><b>.deb</b> — Ubuntu, Debian, Pop!_OS, Linux Mint</summary>

```bash
sudo apt install ./Hearth_0.1.0_amd64.deb
```

The service (`hearthd`) starts right away with systemd, and the Hearth app opens at every login.
To remove it: `sudo apt remove hearth`.

</details>

<details>
<summary><b>AppImage</b> — other distributions with systemd and nftables</summary>

```bash
chmod +x Hearth_0.1.0_amd64.AppImage
./Hearth_0.1.0_amd64.AppImage
```

Click **Turn On Protection…** and enter your password once: Hearth installs its service to
`/usr/local/sbin` and starts it. To remove it: `sudo hearthd uninstall`.

</details>

**Needs:** systemd, nftables (`nft`), polkit (`pkexec`, for the AppImage step), and an administrator
account (`sudo`, `admin` or `wheel`) — only administrators can talk to the service.

<br>

## ⚙️ How it works

```mermaid
flowchart LR
    A["🧩 an app<br/>opens a connection"] --> K["🐧 nftables<br/>ct state new → NFQUEUE 1717"]
    K --> D{"🔥 hearthd<br/>(Rust, root)"}
    D -- "rule says allow" --> OK["✔ packet goes out"]
    D -- "rule says block" --> NO["⊘ dropped or refused"]
    D -- "no rule yet" --> P["🚪 Hearth app asks you"]
    P -- "your answer" --> D
    DNS["📨 DNS answers"] -. "host names" .-> D
```

| Piece | Where | What it does |
| --- | --- | --- |
| **`hearthd`** | `crates/hearthd` | Root service. Installs one nftables table, reads the netfilter queue in pure Rust (no `libnetfilter_queue`), finds the process from `/proc`, learns host names from DNS answers, matches rules, decides. |
| **`hearth`** | `app/src-tauri` + `app/ui` | The desktop app (Tauri 2). Request window, Overview · Activity · Rules · Settings, tray menu. |
| **`hearth-proto`** | `crates/hearth-proto` | Shared types and the rule matcher, so both sides agree on what a rule means. |

<details>
<summary><b>Rule order, verdicts and the small print</b></summary>

- Higher priority wins. At equal priority, **blocking beats allowing**, so a block is never silently overridden.
- `allow` → accept · `deny` → drop (the app waits until it gives up) · `reject` → refused at once (a TCP reset or ICMP unreachable).
- Answers last **just once**, **until restart** (memory only) or **forever** (`/etc/hearth/rules.json`).
- Retries of a connection you already answered (a resent TCP SYN) get the same answer for 60 s and show up once in Activity.
- Twenty-five parallel connections to the same place share **one** request.
- Hearth checks **outgoing** TCP and UDP. It does not filter incoming traffic — keep a port firewall for that.
- Apps that use DNS over HTTPS hide host names; Hearth then shows the IP address.

</details>

<br>

## 📁 Where things live

| Path | What |
| --- | --- |
| `/etc/hearth/rules.json` | Saved rules (a corrupt file is moved aside as `rules.json.broken-…`, never overwritten) |
| `/etc/hearth/config.json` | Settings |
| `/run/hearth/hearthd.sock` | Control socket (newline-delimited JSON, checked with kernel peer credentials) |
| `journalctl -u hearthd` | Service log · set `HEARTH_LOG=debug` for every decision |

<br>

## 🛠️ Build it yourself

You need Rust, the Tauri CLI (`cargo install tauri-cli`) and WebKitGTK 4.1 development packages.

```bash
./scripts/build-packages.sh     # tests, then dist/Hearth_0.1.0_amd64.deb and .AppImage
cargo test                      # 19 unit tests, including 200,000 rounds of random packets
./scripts/test-netns.sh         # 27 live checks against the real kernel queue, no root needed
python3 scripts/serve-ui.py     # the app's UI in a browser with demo data (port 4173)
node tests/site/interactions.mjs   # the website's gestures in headless Chrome (17 checks)
```

`test-netns.sh` runs `hearthd` inside a private user and network namespace and drives it with real
`curl` traffic: allow, block, reject, prompts, bursts, timeouts, IPv6, UDP, DNS names, restarts and
malformed messages.

<details>
<summary><b>Project layout</b></summary>

```text
crates/hearth-proto   rules, connections, IPC messages, the matcher
crates/hearthd        the service: nftables, NFQUEUE, /proc lookup, DNS, rules, socket
app/src-tauri         the desktop app (Rust side): socket client, windows, tray
app/ui                the app's web UI: design system, springs, Live Shield
packaging/            systemd unit, autostart entry, .deb scripts
docs/                 the website (GitHub Pages)
tests/netns/          live end-to-end suites
ARCHITECTURE.md       how the pieces fit
```

</details>

<br>

## ❓ Questions

<details>
<summary><b>Is Hearth free?</b></summary>
Yes. It costs nothing to download and use, and the source is right here.
</details>

<details>
<summary><b>What happens if Hearth crashes?</b></summary>
Traffic keeps flowing. The nftables rules carry the queue's <i>bypass</i> flag, so packets go through whenever no service is listening.
</details>

<details>
<summary><b>Can I pause it?</b></summary>
Yes — from the Overview, Settings or the tray menu. While paused every connection is allowed and still shows up in Activity.
</details>

<details>
<summary><b>Does it slow my connections down?</b></summary>
Only the first packet of a new connection is held. A connection that matches a rule is decided in milliseconds; later packets of that connection never go through Hearth.
</details>

<br>

<p align="center">
  <img src="app/src-tauri/icons/64x64.png" width="40" alt=""><br>
  <sub><b>Hearth</b> · an application firewall for Linux desktops · <a href="https://jeevansai-k.github.io/Hearth/">website</a> · <a href="https://github.com/jeevansai-k/Hearth/releases/latest">download</a></sub>
</p>
