//! Learns hostnames from DNS answers so connections can be shown (and matched)
//! by name instead of by IP address.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::{Duration, Instant};

/// Parses a DNS response and returns `(queried name, address)` pairs.
pub fn parse_answers(msg: &[u8]) -> Vec<(String, IpAddr)> {
    let mut out = Vec::new();
    if msg.len() < 12 || msg[2] & 0x80 == 0 {
        return out; // too short, or a query rather than a response
    }
    let qd = u16::from_be_bytes([msg[4], msg[5]]) as usize;
    let an = u16::from_be_bytes([msg[6], msg[7]]) as usize;
    let mut off = 12;
    let mut question = None;
    for _ in 0..qd {
        let Some((name, next)) = read_name(msg, off) else { return out };
        question.get_or_insert(name);
        off = next + 4;
    }
    let Some(question) = question else { return out };
    for _ in 0..an.min(64) {
        let Some((_, next)) = read_name(msg, off) else { break };
        let Some(hdr) = msg.get(next..next + 10) else { break };
        let ty = u16::from_be_bytes([hdr[0], hdr[1]]);
        let len = u16::from_be_bytes([hdr[8], hdr[9]]) as usize;
        let data_at = next + 10;
        let Some(rdata) = msg.get(data_at..data_at + len) else { break };
        match (ty, len) {
            (1, 4) => out.push((
                question.clone(),
                IpAddr::V4(Ipv4Addr::new(rdata[0], rdata[1], rdata[2], rdata[3])),
            )),
            (28, 16) => {
                let bytes: [u8; 16] = rdata.try_into().unwrap();
                out.push((question.clone(), IpAddr::V6(Ipv6Addr::from(bytes))));
            }
            _ => {}
        }
        off = data_at + len;
    }
    out
}

/// Reads a (possibly compressed) domain name; returns it and the offset after it.
fn read_name(msg: &[u8], start: usize) -> Option<(String, usize)> {
    let mut labels: Vec<String> = Vec::new();
    let mut off = start;
    let mut end = None;
    for _ in 0..128 {
        let len = *msg.get(off)? as usize;
        if len == 0 {
            end.get_or_insert(off + 1);
            let name = labels.join(".").to_ascii_lowercase();
            return Some((name, end?));
        }
        if len & 0xc0 == 0xc0 {
            let ptr = ((len & 0x3f) << 8) | *msg.get(off + 1)? as usize;
            end.get_or_insert(off + 2);
            if ptr >= msg.len() {
                return None;
            }
            off = ptr;
            continue;
        }
        let label = msg.get(off + 1..off + 1 + len)?;
        labels.push(String::from_utf8_lossy(label).into_owned());
        off += 1 + len;
    }
    None
}

/// IP → hostname, most recent answer wins.
pub struct DnsCache {
    map: HashMap<IpAddr, (String, Instant)>,
}

const MAX_ENTRIES: usize = 20_000;
const MAX_AGE: Duration = Duration::from_secs(6 * 3600);

impl DnsCache {
    pub fn new() -> Self {
        DnsCache { map: HashMap::new() }
    }

    pub fn insert(&mut self, name: String, ip: IpAddr) {
        if self.map.len() >= MAX_ENTRIES {
            let cutoff = Instant::now() - Duration::from_secs(600);
            self.map.retain(|_, (_, seen)| *seen > cutoff);
            if self.map.len() >= MAX_ENTRIES {
                self.map.clear();
            }
        }
        self.map.insert(hearth_proto::normalize(ip), (name, Instant::now()));
    }

    pub fn lookup(&self, ip: IpAddr) -> Option<String> {
        self.map
            .get(&hearth_proto::normalize(ip))
            .filter(|(_, seen)| seen.elapsed() < MAX_AGE)
            .map(|(name, _)| name.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Response for example.com: a CNAME then an A record, using compression.
    fn sample() -> Vec<u8> {
        let mut m = vec![0x12, 0x34, 0x81, 0x80, 0, 1, 0, 2, 0, 0, 0, 0];
        m.extend_from_slice(b"\x03www\x07example\x03com\x00");
        m.extend_from_slice(&[0, 1, 0, 1]);
        // CNAME www.example.com -> cdn.example.com (cdn + pointer to "example.com" at 16)
        m.extend_from_slice(&[0xc0, 12, 0, 5, 0, 1, 0, 0, 0, 60, 0, 6]);
        m.extend_from_slice(b"\x03cdn\xc0\x10");
        // A cdn.example.com -> 93.184.216.34 (name is a pointer to the cname target)
        let cname_target = 12 + 21 + 12;
        m.extend_from_slice(&[0xc0, cname_target as u8, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4]);
        m.extend_from_slice(&[93, 184, 216, 34]);
        m
    }

    #[test]
    fn maps_address_to_the_name_that_was_asked() {
        let answers = parse_answers(&sample());
        assert_eq!(answers, vec![("www.example.com".to_string(), "93.184.216.34".parse().unwrap())]);
    }

    #[test]
    fn ignores_queries_and_truncated_data() {
        let mut q = sample();
        q[2] = 0x01;
        assert!(parse_answers(&q).is_empty());
        let s = sample();
        assert!(parse_answers(&s[..s.len() - 2]).is_empty());
    }

    #[test]
    fn pointer_loops_do_not_hang() {
        let mut m = vec![0, 0, 0x81, 0x80, 0, 1, 0, 0, 0, 0, 0, 0];
        m.extend_from_slice(&[0xc0, 12]);
        assert!(parse_answers(&m).is_empty());
    }

    #[test]
    fn cache_normalizes_mapped_addresses() {
        let mut c = DnsCache::new();
        c.insert("a.test".into(), "1.2.3.4".parse().unwrap());
        assert_eq!(c.lookup("::ffff:1.2.3.4".parse().unwrap()).as_deref(), Some("a.test"));
    }
}
