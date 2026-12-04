//! Compiles a [`Rule`] once so matching a connection is cheap.

use crate::model::*;
use regex::{Regex, RegexBuilder};
use std::net::IpAddr;

#[derive(Debug, Clone)]
enum Test {
    Text(String),
    Pattern(Regex),
    Numbers(Vec<(u32, u32)>),
    Net(IpAddr, u8),
    Proto(Protocol),
}

#[derive(Debug, Clone)]
struct CompiledCondition {
    field: Field,
    test: Test,
    negate: bool,
}

/// A rule ready for matching.
#[derive(Debug, Clone)]
pub struct CompiledRule {
    pub rule: Rule,
    conditions: Vec<CompiledCondition>,
}

impl CompiledRule {
    pub fn new(rule: Rule) -> Result<Self, String> {
        let conditions = rule
            .conditions
            .iter()
            .map(compile)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(CompiledRule { rule, conditions })
    }

    pub fn matches(&self, conn: &Connection) -> bool {
        self.rule.enabled && self.conditions.iter().all(|c| c.matches(conn) != c.negate)
    }
}

/// Checks a condition without building a rule; used to validate input.
pub fn validate(cond: &Condition) -> Result<(), String> {
    compile(cond).map(|_| ())
}

fn case_insensitive(field: Field) -> bool {
    matches!(field, Field::Host)
}

fn compile(cond: &Condition) -> Result<CompiledCondition, String> {
    let value = cond.value.trim();
    if value.is_empty() {
        return Err("A condition needs a value.".into());
    }
    let test = match (cond.field, cond.op) {
        (Field::Port | Field::UserId, Op::Is) => Test::Numbers(parse_numbers(value)?),
        (Field::Protocol, Op::Is) => Test::Proto(match value.to_ascii_lowercase().as_str() {
            "tcp" => Protocol::Tcp,
            "udp" => Protocol::Udp,
            other => return Err(format!("Unknown protocol “{other}”. Use tcp or udp.")),
        }),
        (Field::Ip, Op::Cidr) => {
            let (net, prefix) = parse_cidr(value)?;
            Test::Net(net, prefix)
        }
        (Field::Ip, Op::Is) => {
            let ip: IpAddr = value
                .parse()
                .map_err(|_| format!("“{value}” is not an IP address."))?;
            Test::Net(ip, if ip.is_ipv4() { 32 } else { 128 })
        }
        (_, Op::Cidr) => return Err("CIDR only applies to IP addresses.".into()),
        (field, Op::Is) => Test::Text(if case_insensitive(field) {
            value.to_ascii_lowercase()
        } else {
            value.to_string()
        }),
        (field, Op::Wildcard) => Test::Pattern(build_regex(&wildcard_to_regex(value), field)?),
        (field, Op::Regex) => Test::Pattern(build_regex(&format!("^(?:{value})$"), field)?),
    };
    Ok(CompiledCondition {
        field: cond.field,
        test,
        negate: cond.negate,
    })
}

fn build_regex(pattern: &str, field: Field) -> Result<Regex, String> {
    RegexBuilder::new(pattern)
        .case_insensitive(case_insensitive(field))
        .size_limit(1 << 20)
        .build()
        .map_err(|e| format!("Invalid pattern: {e}"))
}

fn wildcard_to_regex(glob: &str) -> String {
    let mut out = String::from("^");
    for ch in glob.chars() {
        match ch {
            '*' => out.push_str(".*"),
            '?' => out.push('.'),
            c => out.push_str(&regex::escape(&c.to_string())),
        }
    }
    out.push('$');
    out
}

fn parse_numbers(value: &str) -> Result<Vec<(u32, u32)>, String> {
    value
        .split(',')
        .map(|part| {
            let part = part.trim();
            let num = |s: &str| {
                s.trim()
                    .parse::<u32>()
                    .map_err(|_| format!("“{s}” is not a number."))
            };
            match part.split_once('-') {
                Some((a, b)) => {
                    let (a, b) = (num(a)?, num(b)?);
                    if a > b {
                        Err(format!("Range {a}-{b} is backwards."))
                    } else {
                        Ok((a, b))
                    }
                }
                None => num(part).map(|n| (n, n)),
            }
        })
        .collect()
}

fn parse_cidr(value: &str) -> Result<(IpAddr, u8), String> {
    let (ip, prefix) = value.split_once('/').unwrap_or((value, ""));
    let ip: IpAddr = ip
        .trim()
        .parse()
        .map_err(|_| format!("“{ip}” is not an IP address."))?;
    let max = if ip.is_ipv4() { 32 } else { 128 };
    let prefix = if prefix.is_empty() {
        max
    } else {
        prefix
            .trim()
            .parse::<u8>()
            .ok()
            .filter(|p| *p <= max)
            .ok_or_else(|| format!("“/{prefix}” is not a valid prefix length."))?
    };
    Ok((ip, prefix))
}

fn in_net(ip: IpAddr, net: IpAddr, prefix: u8) -> bool {
    let ip = normalize(ip);
    match (ip, net) {
        (IpAddr::V4(a), IpAddr::V4(b)) => {
            let mask = if prefix == 0 { 0 } else { u32::MAX << (32 - prefix) };
            u32::from(a) & mask == u32::from(b) & mask
        }
        (IpAddr::V6(a), IpAddr::V6(b)) => {
            let mask = if prefix == 0 { 0 } else { u128::MAX << (128 - prefix) };
            u128::from(a) & mask == u128::from(b) & mask
        }
        _ => false,
    }
}

/// Treats `::ffff:1.2.3.4` as `1.2.3.4`.
pub fn normalize(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map(IpAddr::V4).unwrap_or(ip),
        v4 => v4,
    }
}

impl CompiledCondition {
    fn matches(&self, c: &Connection) -> bool {
        match self.field {
            Field::ProcessPath => self.text(c.process_path.as_deref()),
            Field::ProcessName => self.text(c.process_name.as_deref()),
            Field::Command => self.text(c.command.as_deref()),
            Field::Host => match &c.host {
                Some(h) => self.text(Some(&h.to_ascii_lowercase())),
                None => false,
            },
            Field::Ip => match &self.test {
                Test::Net(net, prefix) => in_net(c.dst_ip, *net, *prefix),
                _ => self.text(Some(&normalize(c.dst_ip).to_string())),
            },
            Field::Port => self.number(Some(c.dst_port as u32)),
            Field::UserId => self.number(c.uid),
            Field::Protocol => matches!(self.test, Test::Proto(p) if p == c.protocol),
        }
    }

    fn text(&self, value: Option<&str>) -> bool {
        let Some(value) = value else { return false };
        match &self.test {
            Test::Text(t) => t == value,
            Test::Pattern(re) => re.is_match(value),
            _ => false,
        }
    }

    fn number(&self, value: Option<u32>) -> bool {
        let Some(v) = value else { return false };
        match &self.test {
            Test::Numbers(ranges) => ranges.iter().any(|(a, b)| (*a..=*b).contains(&v)),
            _ => false,
        }
    }
}

/// Builds the conditions for a rule created from a prompt answer.
pub fn conditions_for_scope(conn: &Connection, scope: Scope) -> Vec<Condition> {
    let cond = |field, op, value: String| Condition {
        field,
        op,
        value,
        negate: false,
    };
    let process = || match (&conn.process_path, &conn.process_name) {
        (Some(path), _) => cond(Field::ProcessPath, Op::Is, path.clone()),
        (None, Some(name)) => cond(Field::ProcessName, Op::Is, name.clone()),
        (None, None) => cond(Field::UserId, Op::Is, conn.uid.unwrap_or(0).to_string()),
    };
    let dest = || match &conn.host {
        Some(h) => cond(Field::Host, Op::Is, h.clone()),
        None => cond(Field::Ip, Op::Is, normalize(conn.dst_ip).to_string()),
    };
    let port = || cond(Field::Port, Op::Is, conn.dst_port.to_string());
    let proto = || cond(Field::Protocol, Op::Is, conn.protocol.as_str().into());
    match scope {
        Scope::Process => vec![process()],
        Scope::ProcessHost => vec![process(), dest()],
        Scope::ProcessHostPort => vec![process(), dest(), port(), proto()],
        Scope::Host => vec![dest()],
    }
}

/// A readable name for a rule created from a prompt answer.
pub fn name_for_scope(conn: &Connection, scope: Scope, action: Action) -> String {
    let verb = if action.is_block() { "Block" } else { "Allow" };
    let who = conn.process_label();
    let dest = conn.destination();
    match scope {
        Scope::Process => format!("{verb} {who}"),
        Scope::ProcessHost => format!("{verb} {who} → {dest}"),
        Scope::ProcessHostPort => format!("{verb} {who} → {dest}:{}", conn.dst_port),
        Scope::Host => format!("{verb} all apps → {dest}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn conn() -> Connection {
        Connection {
            protocol: Protocol::Tcp,
            src_ip: "192.168.1.5".parse().unwrap(),
            src_port: 40000,
            dst_ip: "93.184.216.34".parse().unwrap(),
            dst_port: 443,
            host: Some("www.Example.com".into()),
            pid: Some(42),
            uid: Some(1000),
            user_name: Some("me".into()),
            process_path: Some("/usr/bin/curl".into()),
            process_name: Some("curl".into()),
            command: Some("curl https://www.example.com".into()),
            cwd: None,
            parent_pid: None,
            parent_name: None,
        }
    }

    fn rule(conds: Vec<Condition>) -> CompiledRule {
        CompiledRule::new(Rule {
            id: "r".into(),
            name: "t".into(),
            enabled: true,
            action: Action::Allow,
            lifetime: Lifetime::Always,
            priority: 0,
            conditions: conds,
            created_at: 0,
            hits: 0,
            last_hit_at: None,
            note: None,
        })
        .unwrap()
    }

    fn c(field: Field, op: Op, value: &str) -> Condition {
        Condition { field, op, value: value.into(), negate: false }
    }

    #[test]
    fn host_matching_ignores_case() {
        assert!(rule(vec![c(Field::Host, Op::Is, "WWW.example.COM")]).matches(&conn()));
        assert!(rule(vec![c(Field::Host, Op::Wildcard, "*.example.com")]).matches(&conn()));
        assert!(!rule(vec![c(Field::Host, Op::Wildcard, "*.example.org")]).matches(&conn()));
    }

    #[test]
    fn ports_lists_and_ranges() {
        assert!(rule(vec![c(Field::Port, Op::Is, "80, 443")]).matches(&conn()));
        assert!(rule(vec![c(Field::Port, Op::Is, "400-500")]).matches(&conn()));
        assert!(!rule(vec![c(Field::Port, Op::Is, "80")]).matches(&conn()));
    }

    #[test]
    fn cidr_and_mapped_addresses() {
        assert!(rule(vec![c(Field::Ip, Op::Cidr, "93.184.0.0/16")]).matches(&conn()));
        let mut v6 = conn();
        v6.dst_ip = "::ffff:93.184.216.34".parse().unwrap();
        assert!(rule(vec![c(Field::Ip, Op::Is, "93.184.216.34")]).matches(&v6));
        assert!(!rule(vec![c(Field::Ip, Op::Cidr, "10.0.0.0/8")]).matches(&conn()));
    }

    #[test]
    fn regex_is_anchored_and_negate_works() {
        assert!(rule(vec![c(Field::ProcessPath, Op::Regex, "/usr/bin/(curl|wget)")]).matches(&conn()));
        assert!(!rule(vec![c(Field::ProcessPath, Op::Regex, "curl")]).matches(&conn()));
        let mut neg = c(Field::ProcessName, Op::Is, "firefox");
        neg.negate = true;
        assert!(rule(vec![neg]).matches(&conn()));
    }

    #[test]
    fn bad_input_is_rejected() {
        assert!(validate(&c(Field::Port, Op::Is, "http")).is_err());
        assert!(validate(&c(Field::Ip, Op::Cidr, "10.0.0.0/33")).is_err());
        assert!(validate(&c(Field::Host, Op::Regex, "(")).is_err());
        assert!(validate(&c(Field::Host, Op::Cidr, "x")).is_err());
    }

    #[test]
    fn scope_rules_match_their_connection() {
        for scope in [Scope::Process, Scope::ProcessHost, Scope::ProcessHostPort, Scope::Host] {
            assert!(rule(conditions_for_scope(&conn(), scope)).matches(&conn()), "{scope:?}");
        }
    }
}
