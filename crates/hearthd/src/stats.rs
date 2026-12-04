//! Counters for the Overview screen.

use hearth_proto::{ConnEvent, Stats, Tally};
use std::collections::{HashMap, VecDeque};

#[derive(Default)]
pub struct StatsBook {
    total: u64,
    allowed: u64,
    blocked: u64,
    pub prompted: u64,
    pub dns_answers: u64,
    processes: HashMap<String, (u64, u64)>,
    hosts: HashMap<String, (u64, u64)>,
    /// (minute since epoch, allowed, blocked)
    minutes: VecDeque<(u64, u32, u32)>,
}

impl StatsBook {
    pub fn record(&mut self, ev: &ConnEvent) {
        let blocked = ev.action.is_block();
        self.total += 1;
        if blocked {
            self.blocked += 1;
        } else {
            self.allowed += 1;
        }
        let bump = |map: &mut HashMap<String, (u64, u64)>, key: String| {
            if map.len() > 5000 && !map.contains_key(&key) {
                return;
            }
            let e = map.entry(key).or_default();
            if blocked {
                e.1 += 1
            } else {
                e.0 += 1
            }
        };
        bump(&mut self.processes, ev.conn.process_label());
        bump(&mut self.hosts, ev.conn.destination());
        let minute = ev.time / 60_000;
        match self.minutes.back_mut() {
            Some(m) if m.0 == minute => {
                if blocked { m.2 += 1 } else { m.1 += 1 }
            }
            _ => {
                self.minutes.push_back((minute, (!blocked) as u32, blocked as u32));
                while self.minutes.len() > 60 {
                    self.minutes.pop_front();
                }
            }
        }
    }

    pub fn snapshot(&self, now_ms: u64) -> Stats {
        let top = |map: &HashMap<String, (u64, u64)>| {
            let mut v: Vec<Tally> = map
                .iter()
                .map(|(k, (a, b))| Tally { label: k.clone(), allowed: *a, blocked: *b })
                .collect();
            v.sort_by(|x, y| (y.allowed + y.blocked).cmp(&(x.allowed + x.blocked)).then(x.label.cmp(&y.label)));
            v.truncate(8);
            v
        };
        let now_min = now_ms / 60_000;
        let per_minute = (0..60)
            .rev()
            .map(|ago| {
                let m = now_min.saturating_sub(ago);
                self.minutes
                    .iter()
                    .find(|(mm, _, _)| *mm == m)
                    .map(|(_, a, b)| (*a, *b))
                    .unwrap_or((0, 0))
            })
            .collect();
        Stats {
            total: self.total,
            allowed: self.allowed,
            blocked: self.blocked,
            prompted: self.prompted,
            dns_answers: self.dns_answers,
            top_processes: top(&self.processes),
            top_hosts: top(&self.hosts),
            per_minute,
        }
    }
}
