//! Finds the process behind a packet: socket tables in /proc/net give the socket
//! inode, and /proc/<pid>/fd tells which process holds that inode.

use hearth_proto::{normalize, Protocol};
use std::collections::VecDeque;
use std::fs;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::path::Path;
use std::sync::Mutex;

#[derive(Debug, Clone, Default)]
#[allow(dead_code)]
pub struct ProcInfo {
    pub pid: u32,
    pub uid: Option<u32>,
    pub path: Option<String>,
    pub name: Option<String>,
    pub command: Option<String>,
    pub cwd: Option<String>,
    pub parent_pid: Option<u32>,
    pub parent_name: Option<String>,
}

#[derive(Debug, Clone, Copy)]
pub struct SocketQuery {
    pub protocol: Protocol,
    pub src: IpAddr,
    pub sport: u16,
    pub dst: IpAddr,
    pub dport: u16,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SocketEntry {
    pub local: IpAddr,
    pub lport: u16,
    pub remote: IpAddr,
    pub rport: u16,
    pub uid: u32,
    pub inode: u64,
}

pub struct Resolver {
    /// Processes that opened connections recently are checked first.
    recent: Mutex<VecDeque<u32>>,
    proc_root: String,
}

impl Resolver {
    pub fn new() -> Self {
        Resolver { recent: Mutex::new(VecDeque::new()), proc_root: "/proc".into() }
    }

    /// Finds the socket for a packet. Returns (uid, inode).
    pub fn find_socket(&self, q: &SocketQuery) -> Option<(u32, u64)> {
        let files: [&str; 2] = match q.protocol {
            Protocol::Tcp => ["net/tcp", "net/tcp6"],
            Protocol::Udp => ["net/udp", "net/udp6"],
        };
        // The socket can take a moment to show up for UDP; try a few times.
        for attempt in 0..3 {
            let mut fallback = None;
            for file in files {
                let Ok(text) = fs::read_to_string(Path::new(&self.proc_root).join(file)) else {
                    continue;
                };
                for entry in text.lines().skip(1).filter_map(parse_socket_line) {
                    match score(&entry, q) {
                        2 => return Some((entry.uid, entry.inode)),
                        1 if fallback.is_none() => fallback = Some((entry.uid, entry.inode)),
                        _ => {}
                    }
                }
            }
            if fallback.is_some() {
                return fallback;
            }
            if attempt < 2 {
                std::thread::sleep(std::time::Duration::from_millis(3));
            }
        }
        None
    }

    /// Finds which process holds a socket inode.
    pub fn pid_for_inode(&self, inode: u64) -> Option<u32> {
        let target = format!("socket:[{inode}]");
        let recent: Vec<u32> = self.recent.lock().unwrap().iter().copied().collect();
        if let Some(pid) = recent.into_iter().find(|pid| self.owns(*pid, &target)) {
            return Some(pid);
        }
        let mut pids: Vec<u32> = fs::read_dir(&self.proc_root)
            .ok()?
            .filter_map(|e| e.ok()?.file_name().to_str()?.parse().ok())
            .collect();
        // Newer processes are likelier to be opening connections.
        pids.sort_unstable_by(|a, b| b.cmp(a));
        let pid = pids.into_iter().find(|pid| self.owns(*pid, &target))?;
        let mut recent = self.recent.lock().unwrap();
        recent.retain(|p| *p != pid);
        recent.push_front(pid);
        recent.truncate(64);
        Some(pid)
    }

    fn owns(&self, pid: u32, target: &str) -> bool {
        let Ok(dir) = fs::read_dir(format!("{}/{pid}/fd", self.proc_root)) else {
            return false;
        };
        dir.filter_map(Result::ok)
            .any(|fd| fs::read_link(fd.path()).is_ok_and(|l| l.as_os_str() == target))
    }

    pub fn process_info(&self, pid: u32) -> ProcInfo {
        let base = format!("{}/{pid}", self.proc_root);
        let path = fs::read_link(format!("{base}/exe"))
            .ok()
            .map(|p| p.to_string_lossy().trim_end_matches(" (deleted)").to_string());
        let comm = read_trim(&format!("{base}/comm"));
        let name = path
            .as_deref()
            .and_then(|p| p.rsplit('/').next())
            .filter(|n| !n.is_empty())
            .map(str::to_string)
            .or(comm);
        let command = fs::read(format!("{base}/cmdline")).ok().and_then(|raw| {
            let mut parts: Vec<String> = raw
                .split(|b| *b == 0)
                .filter(|s| !s.is_empty())
                .map(|s| String::from_utf8_lossy(s).into_owned())
                .collect();
            if parts.is_empty() {
                return None;
            }
            let mut joined = std::mem::take(&mut parts).join(" ");
            if joined.len() > 4096 {
                let mut cut = 4096;
                while !joined.is_char_boundary(cut) {
                    cut -= 1;
                }
                joined.truncate(cut);
            }
            Some(joined)
        });
        let cwd = fs::read_link(format!("{base}/cwd")).ok().map(|p| p.to_string_lossy().into_owned());
        let status = fs::read_to_string(format!("{base}/status")).unwrap_or_default();
        let field = |key: &str| {
            status
                .lines()
                .find_map(|l| l.strip_prefix(key))
                .and_then(|v| v.split_whitespace().next())
                .and_then(|v| v.parse::<u32>().ok())
        };
        let parent_pid = field("PPid:").filter(|p| *p != 0);
        let parent_name = parent_pid.and_then(|pp| read_trim(&format!("{}/{pp}/comm", self.proc_root)));
        ProcInfo { pid, uid: field("Uid:"), path, name, command, cwd, parent_pid, parent_name }
    }
}

fn read_trim(path: &str) -> Option<String> {
    fs::read_to_string(path).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// 2 = exact 4-tuple match, 1 = plausible (unconnected/wildcard UDP), 0 = no.
fn score(e: &SocketEntry, q: &SocketQuery) -> u8 {
    if e.inode == 0 || e.lport != q.sport {
        return 0;
    }
    let (local, remote) = (normalize(e.local), normalize(e.remote));
    let (src, dst) = (normalize(q.src), normalize(q.dst));
    if local == src && remote == dst && e.rport == q.dport {
        return 2;
    }
    let local_ok = local == src || local.is_unspecified();
    let remote_ok = (remote == dst && e.rport == q.dport) || (remote.is_unspecified() && e.rport == 0);
    if local_ok && remote_ok {
        1
    } else {
        0
    }
}

pub fn parse_socket_line(line: &str) -> Option<SocketEntry> {
    let cols: Vec<&str> = line.split_whitespace().collect();
    if cols.len() < 10 {
        return None;
    }
    let (local, lport) = parse_endpoint(cols[1])?;
    let (remote, rport) = parse_endpoint(cols[2])?;
    Some(SocketEntry {
        local,
        lport,
        remote,
        rport,
        uid: cols[7].parse().ok()?,
        inode: cols[9].parse().ok()?,
    })
}

fn parse_endpoint(s: &str) -> Option<(IpAddr, u16)> {
    let (addr, port) = s.split_once(':')?;
    let port = u16::from_str_radix(port, 16).ok()?;
    let ip = match addr.len() {
        8 => IpAddr::V4(Ipv4Addr::from(u32::from_str_radix(addr, 16).ok()?.to_ne_bytes())),
        32 => {
            let mut bytes = [0u8; 16];
            for i in 0..4 {
                let word = u32::from_str_radix(&addr[i * 8..i * 8 + 8], 16).ok()?;
                bytes[i * 4..i * 4 + 4].copy_from_slice(&word.to_ne_bytes());
            }
            IpAddr::V6(Ipv6Addr::from(bytes))
        }
        _ => return None,
    };
    Some((ip, port))
}

/// uid → user name, from /etc/passwd.
pub fn user_name(uid: u32) -> Option<String> {
    let passwd = fs::read_to_string("/etc/passwd").ok()?;
    passwd.lines().find_map(|line| {
        let mut f = line.split(':');
        let name = f.next()?;
        let id: u32 = f.nth(1)?.parse().ok()?;
        (id == uid).then(|| name.to_string())
    })
}

#[cfg(all(test, target_endian = "little"))]
mod tests {
    use super::*;

    #[test]
    fn parses_proc_net_lines() {
        let v4 = "   1: 0100007F:1F90 0201A8C0:01BB 01 00000000:00000000 00:00000000 00000000  1000        0 123456 1 0000000000000000 20 4 30 10 -1";
        let e = parse_socket_line(v4).unwrap();
        assert_eq!(e.local, "127.0.0.1".parse::<IpAddr>().unwrap());
        assert_eq!(e.lport, 8080);
        assert_eq!(e.remote, "192.168.1.2".parse::<IpAddr>().unwrap());
        assert_eq!((e.rport, e.uid, e.inode), (443, 1000, 123456));

        let v6 = "   0: 0000000000000000FFFF00000501A8C0:9C40 00000000000000000000000001010101:0035 07 00000000:00000000 00:00000000 00000000     0        0 777 2 0000000000000000 0";
        let e = parse_socket_line(v6).unwrap();
        assert_eq!(normalize(e.local), "192.168.1.5".parse::<IpAddr>().unwrap());
        assert_eq!(e.lport, 40000);
    }

    #[test]
    fn scores_exact_and_wildcard_sockets() {
        let q = SocketQuery {
            protocol: Protocol::Udp,
            src: "192.168.1.5".parse().unwrap(),
            sport: 5000,
            dst: "8.8.8.8".parse().unwrap(),
            dport: 53,
        };
        let mut e = SocketEntry {
            local: "0.0.0.0".parse().unwrap(),
            lport: 5000,
            remote: "0.0.0.0".parse().unwrap(),
            rport: 0,
            uid: 0,
            inode: 9,
        };
        assert_eq!(score(&e, &q), 1);
        e.local = q.src;
        e.remote = q.dst;
        e.rport = 53;
        assert_eq!(score(&e, &q), 2);
        e.lport = 5001;
        assert_eq!(score(&e, &q), 0);
    }

    #[test]
    fn finds_own_process() {
        let r = Resolver::new();
        let me = std::process::id();
        let info = r.process_info(me);
        assert_eq!(info.pid, me);
        assert!(info.path.is_some());
        let sock = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
        let port = sock.local_addr().unwrap().port();
        let q = SocketQuery {
            protocol: Protocol::Udp,
            src: "127.0.0.1".parse().unwrap(),
            sport: port,
            dst: "127.0.0.1".parse().unwrap(),
            dport: 9,
        };
        let (_, inode) = r.find_socket(&q).expect("socket listed");
        assert_eq!(r.pid_for_inode(inode), Some(me));
    }
}
