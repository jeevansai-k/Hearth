use serde::{Deserialize, Serialize};
use std::net::IpAddr;

/// What happens to a connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Allow,
    /// Silently drop: the program sees a timeout.
    Deny,
    /// Refuse: the program gets "connection refused" straight away.
    Reject,
}

impl Action {
    pub fn is_block(self) -> bool {
        !matches!(self, Action::Allow)
    }
}

/// How long a decision lasts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Lifetime {
    /// Only the connection that was asked about.
    Once,
    /// Until the daemon restarts (not saved to disk).
    Session,
    /// Saved to disk.
    Always,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Protocol {
    Tcp,
    Udp,
}

impl Protocol {
    pub fn as_str(self) -> &'static str {
        match self {
            Protocol::Tcp => "tcp",
            Protocol::Udp => "udp",
        }
    }
}

/// A new outbound connection, with everything the daemon could learn about it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Connection {
    pub protocol: Protocol,
    pub src_ip: IpAddr,
    pub src_port: u16,
    pub dst_ip: IpAddr,
    pub dst_port: u16,
    /// Hostname learned from DNS answers for `dst_ip`, if any.
    pub host: Option<String>,
    pub pid: Option<u32>,
    pub uid: Option<u32>,
    pub user_name: Option<String>,
    /// Absolute path of the executable.
    pub process_path: Option<String>,
    /// Short name (basename of the executable, or `comm`).
    pub process_name: Option<String>,
    /// Full command line, arguments joined by spaces.
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub parent_pid: Option<u32>,
    pub parent_name: Option<String>,
}

impl Connection {
    /// The best human label for the destination.
    pub fn destination(&self) -> String {
        self.host.clone().unwrap_or_else(|| self.dst_ip.to_string())
    }

    pub fn process_label(&self) -> String {
        self.process_name
            .clone()
            .or_else(|| self.process_path.clone())
            .unwrap_or_else(|| "Unknown process".into())
    }
}

/// The thing a rule condition looks at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Field {
    ProcessPath,
    ProcessName,
    Command,
    Host,
    Ip,
    Port,
    Protocol,
    UserId,
}

/// How a condition compares.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    /// Exact match. For numbers, a comma list of values and ranges: `80,443,8000-8100`.
    Is,
    /// Shell-style wildcard: `*.example.com`, `/usr/bin/*`.
    Wildcard,
    /// Regular expression (whole-string).
    Regex,
    /// IP network in CIDR form: `10.0.0.0/8`, `fe80::/10`. Only for `ip`.
    Cidr,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Condition {
    pub field: Field,
    pub op: Op,
    pub value: String,
    /// Invert the result.
    #[serde(default)]
    pub negate: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Rule {
    pub id: String,
    pub name: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    pub action: Action,
    pub lifetime: Lifetime,
    /// Higher runs first. At equal priority blocking rules win.
    #[serde(default)]
    pub priority: i32,
    /// All conditions must match. An empty list matches everything.
    pub conditions: Vec<Condition>,
    /// Unix milliseconds.
    #[serde(default)]
    pub created_at: u64,
    #[serde(default)]
    pub hits: u64,
    #[serde(default)]
    pub last_hit_at: Option<u64>,
    #[serde(default)]
    pub note: Option<String>,
}

fn yes() -> bool {
    true
}

/// Which part of a prompt's connection a new rule should cover.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    /// This program, any destination.
    Process,
    /// This program, this host (or IP).
    ProcessHost,
    /// This program, this host, this port.
    ProcessHostPort,
    /// Any program, this host.
    Host,
}

/// The user's answer to a prompt.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Answer {
    pub action: Action,
    pub lifetime: Lifetime,
    pub scope: Scope,
}

/// Daemon settings, stored in `/etc/hearth/config.json`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    /// When false, every connection is allowed without asking (paused).
    pub enabled: bool,
    /// Applied when nobody answers a prompt, or no app is connected.
    pub default_action: Action,
    /// Seconds a prompt waits before the default action applies.
    pub prompt_timeout_secs: u32,
    /// Also filter connections to 127.0.0.1 / ::1.
    pub intercept_loopback: bool,
    /// Lifetime pre-selected in the prompt.
    pub default_lifetime: Lifetime,
    /// Scope pre-selected in the prompt.
    pub default_scope: Scope,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            enabled: true,
            default_action: Action::Allow,
            prompt_timeout_secs: 30,
            intercept_loopback: false,
            default_lifetime: Lifetime::Always,
            default_scope: Scope::ProcessHost,
        }
    }
}

/// Why a verdict was given.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Reason {
    Rule { rule_id: String, rule_name: String },
    User,
    Timeout,
    NoApp,
    Paused,
}

/// One decided connection, as shown in Activity.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConnEvent {
    pub id: u64,
    /// Unix milliseconds.
    pub time: u64,
    pub conn: Connection,
    pub action: Action,
    pub reason: Reason,
}

/// A connection waiting for the user.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Prompt {
    pub prompt_id: u64,
    pub conn: Connection,
    /// Unix milliseconds when the prompt was raised.
    pub created_at: u64,
    /// Unix milliseconds when the default action applies.
    pub expires_at: u64,
    pub default_action: Action,
    pub default_lifetime: Lifetime,
    pub default_scope: Scope,
    /// How many identical connections are waiting on this answer.
    pub waiting: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Tally {
    pub label: String,
    pub allowed: u64,
    pub blocked: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Stats {
    pub total: u64,
    pub allowed: u64,
    pub blocked: u64,
    pub prompted: u64,
    pub dns_answers: u64,
    pub top_processes: Vec<Tally>,
    pub top_hosts: Vec<Tally>,
    /// Connections per minute for the last 60 minutes, oldest first: (allowed, blocked).
    pub per_minute: Vec<(u32, u32)>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Status {
    pub version: String,
    pub started_at: u64,
    pub config: Config,
    pub stats: Stats,
    pub rule_count: usize,
    pub firewall_active: bool,
    pub firewall_error: Option<String>,
    pub apps_connected: u32,
}
