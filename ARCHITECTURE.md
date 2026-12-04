# Hearth — Architecture

Hearth is an interactive application firewall for Linux. Every new outbound
connection is held for a moment while the daemon works out *which program* made
it. If a rule covers it, the verdict is instant. If not, the desktop app asks the
user, who can allow or deny it once, for this session, or forever.

```
 ┌──────────────── kernel ─────────────────┐
 │ nftables  table inet hearth             │
 │   output: ct state new  → NFQUEUE 1717  │  flag "bypass": traffic flows if the
 │   input : udp sport 53  → NFQUEUE 1717  │  service is not running (fail open)
 └────────────────────┬────────────────────┘
                      │ netlink (pure Rust, no libnetfilter_queue)
 ┌────────────────────▼────────────────────┐
 │ hearthd (root, systemd)                 │
 │  packet parser → process resolver       │  /proc/net/{tcp,udp}{,6} → inode → pid
 │  DNS snooper   → IP → hostname cache    │
 │  rule engine   → verdict / ask the app  │  /etc/hearth/rules.json
 │  IPC server    → /run/hearth/hearthd.sock (JSON lines, SO_PEERCRED auth)
 └────────────────────┬────────────────────┘
                      │ unix socket
 ┌────────────────────▼────────────────────┐
 │ hearth (Tauri 2 desktop app)            │
 │  Rust: socket client, tray, prompt      │
 │  Web UI: Overview · Activity · Rules ·  │
 │          Settings + connection request  │
 └─────────────────────────────────────────┘
```

## Crates

| Path | What it is |
| --- | --- |
| `crates/hearth-proto` | Shared types: rules, connections, IPC messages, matching logic. |
| `crates/hearthd` | The root service. Owns nftables + NFQUEUE, decides verdicts. |
| `app/src-tauri` | The desktop app (Rust side). Bundled with the daemon as a sidecar. |
| `app/ui` | Static web UI (no bundler). Apple-style design system, springs, materials. |

## Verdicts

* `allow` → `NF_ACCEPT`
* `deny` → `NF_DROP` (the program sees a timeout)
* `reject` → `NF_REPEAT` with mark `0x00fe0001`; an nftables rule at the top of the
  output chain rejects marked packets (TCP reset / ICMP unreachable), so the
  program fails fast.

Rule durations: `once`, `session` (until the daemon restarts), `always`
(persisted). Rules are matched in priority order; at equal priority a `deny`/`reject`
beats an `allow`, so a block is never silently overridden.

## IPC

Newline-delimited JSON on `/run/hearth/hearthd.sock`. Clients authenticate by
kernel peer credentials: root, or a member of `sudo`, `admin`, `wheel` or
`hearth`. Requests carry an `id`; the daemon replies with the same `id` and
also pushes `event`, `prompt`, `prompt_closed` and `state` messages.

## Packaging

* `.deb` — app at `/usr/bin/hearth`, daemon at `/usr/bin/hearthd`,
  systemd unit `hearthd.service` enabled on install, autostart entry so
  the prompt UI is always present after login.
* AppImage — app + daemon in one file. If the service is not installed the app
  offers **Turn On Protection**, which runs `pkexec hearthd install`
  (copies the daemon to `/usr/local/sbin` and installs the systemd unit).
