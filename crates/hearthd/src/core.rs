//! Shared daemon state and the decision pipeline for each packet.

use crate::dns::DnsCache;
use crate::engine::Engine;
use crate::procs::{self, Resolver, SocketQuery};
use crate::stats::StatsBook;
use hearth_proto::*;
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::net::IpAddr;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{broadcast, oneshot};

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub struct Options {
    pub config: PathBuf,
    pub rules: PathBuf,
    pub socket: PathBuf,
    pub queue: u16,
    /// Install nftables rules and listen on the queue (off for UI development).
    pub manage_firewall: bool,
}

#[derive(Debug, Clone)]
pub struct Verdict {
    pub action: Action,
    pub reason: Reason,
}

struct PendingPrompt {
    prompt: Prompt,
    key: String,
    waiters: Vec<oneshot::Sender<Verdict>>,
}

#[derive(Default)]
struct Prompts {
    by_id: HashMap<u64, PendingPrompt>,
    by_key: HashMap<String, u64>,
}

#[derive(Default, Clone)]
pub struct FirewallState {
    pub active: bool,
    pub error: Option<String>,
}

pub struct Daemon {
    pub opts: Options,
    pub config: Mutex<Config>,
    pub engine: Mutex<Engine>,
    pub dns: Mutex<DnsCache>,
    pub stats: Mutex<StatsBook>,
    pub events: Mutex<VecDeque<ConnEvent>>,
    prompts: Mutex<Prompts>,
    recent: Mutex<HashMap<ConnKey, (Verdict, Instant)>>,
    pub resolver: Resolver,
    pub firewall: Mutex<FirewallState>,
    pub tx: broadcast::Sender<Arc<str>>,
    pub prompt_clients: AtomicU32,
    pub clients: AtomicU32,
    pub started_at: u64,
    next_id: AtomicU64,
}

const EVENT_HISTORY: usize = 2000;
/// How long a verdict sticks to one exact connection, so retransmitted packets
/// (TCP SYN retries, repeated UDP sends) neither prompt again nor show up twice.
const STICKY: Duration = Duration::from_secs(60);

/// protocol, source address/port, destination address/port
type ConnKey = (Protocol, IpAddr, u16, IpAddr, u16);

fn conn_key(c: &Connection) -> ConnKey {
    (c.protocol, normalize(c.src_ip), c.src_port, normalize(c.dst_ip), c.dst_port)
}

impl Daemon {
    pub fn new(opts: Options) -> Arc<Self> {
        let config = load_config(&opts.config);
        let engine = Engine::load(opts.rules.clone());
        let (tx, _) = broadcast::channel(2048);
        Arc::new(Daemon {
            opts,
            config: Mutex::new(config),
            engine: Mutex::new(engine),
            dns: Mutex::new(DnsCache::new()),
            stats: Mutex::new(StatsBook::default()),
            events: Mutex::new(VecDeque::with_capacity(EVENT_HISTORY)),
            prompts: Mutex::new(Prompts::default()),
            recent: Mutex::new(HashMap::new()),
            resolver: Resolver::new(),
            firewall: Mutex::new(FirewallState::default()),
            tx,
            prompt_clients: AtomicU32::new(0),
            clients: AtomicU32::new(0),
            started_at: now_ms(),
            next_id: AtomicU64::new(1),
        })
    }

    pub fn next_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    pub fn new_rule_id(&self) -> String {
        format!("r{:x}{:04x}", now_ms(), self.next_id() & 0xffff)
    }

    pub fn broadcast(&self, msg: &ServerMsg) {
        if self.tx.receiver_count() == 0 {
            return;
        }
        if let Ok(mut line) = serde_json::to_string(msg) {
            line.push('\n');
            let _ = self.tx.send(Arc::from(line));
        }
    }

    pub fn status(&self) -> Status {
        let fw = self.firewall.lock().unwrap().clone();
        Status {
            version: env!("CARGO_PKG_VERSION").into(),
            started_at: self.started_at,
            config: self.config.lock().unwrap().clone(),
            stats: self.stats.lock().unwrap().snapshot(now_ms()),
            rule_count: self.engine.lock().unwrap().len(),
            firewall_active: fw.active,
            firewall_error: fw.error,
            apps_connected: self.clients.load(Ordering::Relaxed),
        }
    }

    pub fn broadcast_rules(&self) {
        let rules = self.engine.lock().unwrap().list();
        self.broadcast(&ServerMsg::Rules { rules });
    }

    pub fn save_config(&self) {
        let config = self.config.lock().unwrap().clone();
        let result = (|| -> std::io::Result<()> {
            if let Some(dir) = self.opts.config.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = self.opts.config.with_extension("json.tmp");
            std::fs::write(&tmp, serde_json::to_vec_pretty(&config)?)?;
            std::fs::rename(tmp, &self.opts.config)
        })();
        if let Err(e) = result {
            tracing::error!("cannot save {}: {e}", self.opts.config.display());
        }
    }

    pub fn list_prompts(&self) -> Vec<Prompt> {
        let mut v: Vec<Prompt> = self.prompts.lock().unwrap().by_id.values().map(|p| p.prompt.clone()).collect();
        v.sort_by_key(|p| p.prompt_id);
        v
    }

    // ── Packet pipeline ────────────────────────────────────────────────

    /// Feeds a DNS response into the hostname cache.
    pub fn learn_dns(&self, payload: &[u8]) {
        let answers = crate::dns::parse_answers(payload);
        if answers.is_empty() {
            return;
        }
        self.stats.lock().unwrap().dns_answers += answers.len() as u64;
        let mut dns = self.dns.lock().unwrap();
        for (name, ip) in answers {
            dns.insert(name, ip);
        }
    }

    /// Builds the full picture of a connection (process lookup is blocking I/O).
    pub fn describe(self: &Arc<Self>, pkt: &crate::packet::Packet, packet_uid: Option<u32>) -> Connection {
        let host = self.dns.lock().unwrap().lookup(pkt.dst);
        let query = SocketQuery { protocol: pkt.protocol, src: pkt.src, sport: pkt.sport, dst: pkt.dst, dport: pkt.dport };
        let socket = self.resolver.find_socket(&query);
        let pid = socket.and_then(|(_, inode)| self.resolver.pid_for_inode(inode));
        let info = pid.map(|p| self.resolver.process_info(p)).unwrap_or_default();
        let uid = socket.map(|(uid, _)| uid).or(packet_uid).or(info.uid);
        Connection {
            protocol: pkt.protocol,
            src_ip: pkt.src,
            src_port: pkt.sport,
            dst_ip: pkt.dst,
            dst_port: pkt.dport,
            host,
            pid,
            uid,
            user_name: uid.and_then(procs::user_name),
            process_path: info.path,
            process_name: info.name,
            command: info.command,
            cwd: info.cwd,
            parent_pid: info.parent_pid,
            parent_name: info.parent_name,
        }
    }

    /// Decides what happens to a connection. May wait for the user.
    pub async fn decide(self: &Arc<Self>, conn: &Connection) -> Verdict {
        let config = self.config.lock().unwrap().clone();
        if !config.enabled {
            return Verdict { action: Action::Allow, reason: Reason::Paused };
        }
        if let Some(hit) = self.engine.lock().unwrap().decide(conn, now_ms()) {
            return Verdict { action: hit.action, reason: Reason::Rule { rule_id: hit.id, rule_name: hit.name } };
        }
        // A retry of a connection that was already answered keeps that answer.
        if let Some(v) = self.sticky_answer(conn) {
            return v;
        }
        if self.prompt_clients.load(Ordering::SeqCst) == 0 {
            return Verdict { action: config.default_action, reason: Reason::NoApp };
        }
        let rx = self.ask(conn, &config);
        rx.await.unwrap_or(Verdict { action: config.default_action, reason: Reason::Timeout })
    }

    fn ask(self: &Arc<Self>, conn: &Connection, config: &Config) -> oneshot::Receiver<Verdict> {
        let (tx, rx) = oneshot::channel();
        let key = format!(
            "{}|{}|{}|{}",
            conn.process_path.as_deref().or(conn.process_name.as_deref()).unwrap_or("?"),
            conn.destination(),
            conn.dst_port,
            conn.protocol.as_str()
        );
        let mut prompts = self.prompts.lock().unwrap();
        if let Some(id) = prompts.by_key.get(&key).copied() {
            if let Some(p) = prompts.by_id.get_mut(&id) {
                p.waiters.push(tx);
                p.prompt.waiting += 1;
                return rx;
            }
        }
        let id = self.next_id();
        let created_at = now_ms();
        let timeout = Duration::from_secs(config.prompt_timeout_secs.clamp(5, 600) as u64);
        let prompt = Prompt {
            prompt_id: id,
            conn: conn.clone(),
            created_at,
            expires_at: created_at + timeout.as_millis() as u64,
            default_action: config.default_action,
            default_lifetime: config.default_lifetime,
            default_scope: config.default_scope,
            waiting: 1,
        };
        prompts.by_key.insert(key.clone(), id);
        prompts.by_id.insert(id, PendingPrompt { prompt: prompt.clone(), key, waiters: vec![tx] });
        drop(prompts);
        self.stats.lock().unwrap().prompted += 1;
        self.broadcast(&ServerMsg::Prompt { prompt });
        let me = self.clone();
        let default = config.default_action;
        tokio::spawn(async move {
            tokio::time::sleep(timeout).await;
            me.resolve(id, Verdict { action: default, reason: Reason::Timeout });
        });
        rx
    }

    /// Settles a prompt for everyone waiting on it. Returns the prompt if it was still open.
    fn resolve(&self, id: u64, verdict: Verdict) -> Option<Prompt> {
        let pending = {
            let mut prompts = self.prompts.lock().unwrap();
            let p = prompts.by_id.remove(&id)?;
            prompts.by_key.remove(&p.key);
            p
        };
        for w in pending.waiters {
            let _ = w.send(verdict.clone());
        }
        self.broadcast(&ServerMsg::PromptClosed { prompt_id: id, action: verdict.action });
        Some(pending.prompt)
    }

    /// Applies the user's answer: verdict for waiting packets, and a rule if asked.
    pub fn answer(&self, prompt_id: u64, answer: Answer) -> Result<Option<Rule>, String> {
        let prompt = self
            .resolve(prompt_id, Verdict { action: answer.action, reason: Reason::User })
            .ok_or("That request has already been answered or timed out.")?;
        if answer.lifetime == Lifetime::Once {
            return Ok(None);
        }
        let rule = Rule {
            id: String::new(),
            name: name_for_scope(&prompt.conn, answer.scope, answer.action),
            enabled: true,
            action: answer.action,
            lifetime: answer.lifetime,
            priority: 0,
            conditions: conditions_for_scope(&prompt.conn, answer.scope),
            created_at: 0,
            hits: 0,
            last_hit_at: None,
            note: None,
        };
        let saved = {
            let mut engine = self.engine.lock().unwrap();
            let saved = engine.upsert(rule, now_ms(), || self.new_rule_id())?;
            engine.save_if_dirty();
            saved
        };
        self.broadcast_rules();
        Ok(Some(saved))
    }

    /// No app is left to answer: settle everything with the default action.
    pub fn resolve_all_pending(&self) {
        let ids: Vec<u64> = self.prompts.lock().unwrap().by_id.keys().copied().collect();
        let default = self.config.lock().unwrap().default_action;
        for id in ids {
            self.resolve(id, Verdict { action: default, reason: Reason::NoApp });
        }
    }

    fn sticky_answer(&self, conn: &Connection) -> Option<Verdict> {
        let recent = self.recent.lock().unwrap();
        let (v, at) = recent.get(&conn_key(conn))?;
        let answered = matches!(v.reason, Reason::User | Reason::Timeout | Reason::NoApp);
        (answered && at.elapsed() < STICKY).then(|| v.clone())
    }

    /// Notes the verdict for this exact connection. Returns false when it is a
    /// retransmission of a connection already decided the same way.
    pub fn remember(&self, conn: &Connection, verdict: &Verdict) -> bool {
        let mut recent = self.recent.lock().unwrap();
        let key = conn_key(conn);
        if let Some((v, at)) = recent.get(&key) {
            if v.action == verdict.action && at.elapsed() < STICKY {
                return false;
            }
        }
        if recent.len() >= 4096 {
            recent.retain(|_, (_, at)| at.elapsed() < STICKY);
        }
        recent.insert(key, (verdict.clone(), Instant::now()));
        true
    }

    pub fn record(&self, conn: Connection, verdict: &Verdict) {
        let event = ConnEvent { id: self.next_id(), time: now_ms(), conn, action: verdict.action, reason: verdict.reason.clone() };
        self.stats.lock().unwrap().record(&event);
        {
            let mut events = self.events.lock().unwrap();
            if events.len() >= EVENT_HISTORY {
                events.pop_front();
            }
            events.push_back(event.clone());
        }
        self.broadcast(&ServerMsg::Event { event });
    }
}

fn load_config(path: &PathBuf) -> Config {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
            tracing::error!("{} is not valid ({e}); using defaults", path.display());
            Config::default()
        }),
        Err(_) => Config::default(),
    }
}
