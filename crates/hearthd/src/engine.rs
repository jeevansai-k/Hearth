//! The rule list: ordering, matching, persistence.

use hearth_proto::{validate, Action, CompiledRule, Connection, Lifetime, Rule};
use std::path::PathBuf;

pub struct Engine {
    rules: Vec<CompiledRule>,
    path: PathBuf,
    dirty: bool,
}

pub struct Hit {
    pub id: String,
    pub name: String,
    pub action: Action,
}

impl Engine {
    pub fn load(path: PathBuf) -> Self {
        let mut engine = Engine { rules: Vec::new(), path, dirty: false };
        match std::fs::read_to_string(&engine.path) {
            Ok(text) => match serde_json::from_str::<Vec<Rule>>(&text) {
                Ok(rules) => {
                    for rule in rules {
                        let name = rule.name.clone();
                        match CompiledRule::new(rule) {
                            Ok(r) => engine.rules.push(r),
                            Err(e) => tracing::warn!("skipping rule “{name}”: {e}"),
                        }
                    }
                }
                Err(e) => {
                    // Keep the user's file instead of overwriting it on the next save.
                    let stamp = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_secs())
                        .unwrap_or(0);
                    let backup = engine.path.with_extension(format!("json.broken-{stamp}"));
                    let _ = std::fs::rename(&engine.path, &backup);
                    tracing::error!(
                        "{} is not valid ({e}); moved it to {} and started with no rules",
                        engine.path.display(),
                        backup.display()
                    );
                }
            },
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => tracing::error!("cannot read {}: {e}", engine.path.display()),
        }
        engine.sort();
        tracing::info!("loaded {} rules", engine.rules.len());
        engine
    }

    fn sort(&mut self) {
        // Stable: equal rules keep creation order.
        self.rules.sort_by(|a, b| {
            b.rule
                .priority
                .cmp(&a.rule.priority)
                .then(b.rule.action.is_block().cmp(&a.rule.action.is_block()))
        });
    }

    pub fn decide(&mut self, conn: &Connection, now: u64) -> Option<Hit> {
        let r = self.rules.iter_mut().find(|r| r.matches(conn))?;
        r.rule.hits += 1;
        r.rule.last_hit_at = Some(now);
        if r.rule.lifetime == Lifetime::Always {
            self.dirty = true;
        }
        Some(Hit { id: r.rule.id.clone(), name: r.rule.name.clone(), action: r.rule.action })
    }

    pub fn upsert(&mut self, mut rule: Rule, now: u64, new_id: impl FnOnce() -> String) -> Result<Rule, String> {
        if rule.name.trim().is_empty() {
            return Err("Give the rule a name.".into());
        }
        if rule.lifetime == Lifetime::Once {
            rule.lifetime = Lifetime::Session;
        }
        for c in &rule.conditions {
            validate(c)?;
        }
        if rule.id.is_empty() {
            rule.id = new_id();
            rule.created_at = now;
        }
        if let Some(existing) = self.rules.iter().find(|r| r.rule.id == rule.id) {
            rule.hits = existing.rule.hits;
            rule.last_hit_at = existing.rule.last_hit_at;
            rule.created_at = existing.rule.created_at;
        }
        let compiled = CompiledRule::new(rule.clone())?;
        self.rules.retain(|r| r.rule.id != rule.id);
        self.rules.push(compiled);
        self.sort();
        self.dirty = true;
        Ok(rule)
    }

    pub fn delete(&mut self, id: &str) -> bool {
        let before = self.rules.len();
        self.rules.retain(|r| r.rule.id != id);
        let removed = self.rules.len() != before;
        self.dirty |= removed;
        removed
    }

    pub fn list(&self) -> Vec<Rule> {
        self.rules.iter().map(|r| r.rule.clone()).collect()
    }

    pub fn len(&self) -> usize {
        self.rules.len()
    }

    /// Writes saved ("always") rules to disk if anything changed.
    pub fn save_if_dirty(&mut self) {
        if !self.dirty {
            return;
        }
        let saved: Vec<&Rule> = self
            .rules
            .iter()
            .map(|r| &r.rule)
            .filter(|r| r.lifetime == Lifetime::Always)
            .collect();
        let result = (|| -> std::io::Result<()> {
            if let Some(dir) = self.path.parent() {
                std::fs::create_dir_all(dir)?;
            }
            let tmp = self.path.with_extension("json.tmp");
            std::fs::write(&tmp, serde_json::to_vec_pretty(&saved)?)?;
            std::fs::rename(&tmp, &self.path)
        })();
        match result {
            Ok(()) => self.dirty = false,
            Err(e) => tracing::error!("cannot save rules to {}: {e}", self.path.display()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hearth_proto::{Condition, Field, Op, Protocol};

    fn rule(name: &str, action: Action, priority: i32, host: &str) -> Rule {
        Rule {
            id: String::new(),
            name: name.into(),
            enabled: true,
            action,
            lifetime: Lifetime::Always,
            priority,
            conditions: vec![Condition { field: Field::Host, op: Op::Wildcard, value: host.into(), negate: false }],
            created_at: 0,
            hits: 0,
            last_hit_at: None,
            note: None,
        }
    }

    fn conn(host: &str) -> Connection {
        Connection {
            protocol: Protocol::Tcp,
            src_ip: "10.0.0.2".parse().unwrap(),
            src_port: 1,
            dst_ip: "10.0.0.3".parse().unwrap(),
            dst_port: 443,
            host: Some(host.into()),
            pid: None,
            uid: None,
            user_name: None,
            process_path: None,
            process_name: None,
            command: None,
            cwd: None,
            parent_pid: None,
            parent_name: None,
        }
    }

    #[test]
    fn block_wins_ties_priority_wins_overall_and_rules_persist() {
        let dir = std::env::temp_dir().join(format!("fw-engine-{}", std::process::id()));
        let path = dir.join("rules.json");
        let mut e = Engine::load(path.clone());
        let mut n = 0;
        let mut id = || { n += 1; format!("r{n}") };
        e.upsert(rule("allow all", Action::Allow, 0, "*"), 1, &mut id).unwrap();
        e.upsert(rule("block ads", Action::Deny, 0, "*.ads.test"), 1, &mut id).unwrap();
        assert_eq!(e.decide(&conn("x.ads.test"), 2).unwrap().action, Action::Deny);
        assert_eq!(e.decide(&conn("example.test"), 2).unwrap().action, Action::Allow);
        e.upsert(rule("trust ads", Action::Allow, 10, "good.ads.test"), 1, &mut id).unwrap();
        assert_eq!(e.decide(&conn("good.ads.test"), 2).unwrap().name, "trust ads");
        e.save_if_dirty();
        let reloaded = Engine::load(path);
        assert_eq!(reloaded.len(), 3);
        assert!(reloaded.list().iter().any(|r| r.name == "block ads" && r.hits == 1));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn invalid_rules_are_refused() {
        let mut e = Engine::load(std::env::temp_dir().join("fw-nonexistent/rules.json"));
        let mut r = rule("bad", Action::Allow, 0, "*");
        r.conditions[0].op = Op::Cidr;
        assert!(e.upsert(r, 0, || "x".into()).is_err());
        assert!(e.upsert(rule(" ", Action::Allow, 0, "*"), 0, || "x".into()).is_err());
    }
}
