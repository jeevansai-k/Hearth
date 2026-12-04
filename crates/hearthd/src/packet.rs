//! Minimal IPv4/IPv6 + TCP/UDP header parsing.

use hearth_proto::Protocol;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

#[derive(Debug, Clone, PartialEq)]
pub struct Packet {
    pub protocol: Protocol,
    pub src: IpAddr,
    pub dst: IpAddr,
    pub sport: u16,
    pub dport: u16,
    /// Offset of the transport payload (after the TCP/UDP header).
    pub payload_offset: usize,
}

pub fn parse(data: &[u8]) -> Option<Packet> {
    let version = data.first()? >> 4;
    let (proto, src, dst, l4) = match version {
        4 => {
            if data.len() < 20 {
                return None;
            }
            let ihl = (data[0] & 0x0f) as usize * 4;
            let frag_offset = u16::from_be_bytes([data[6], data[7]]) & 0x1fff;
            if ihl < 20 || frag_offset != 0 {
                return None;
            }
            let src = Ipv4Addr::new(data[12], data[13], data[14], data[15]);
            let dst = Ipv4Addr::new(data[16], data[17], data[18], data[19]);
            (data[9], IpAddr::V4(src), IpAddr::V4(dst), ihl)
        }
        6 => {
            if data.len() < 40 {
                return None;
            }
            let src = Ipv6Addr::from(<[u8; 16]>::try_from(&data[8..24]).ok()?);
            let dst = Ipv6Addr::from(<[u8; 16]>::try_from(&data[24..40]).ok()?);
            let mut next = data[6];
            let mut off = 40usize;
            // Walk extension headers until we reach the transport header.
            for _ in 0..8 {
                match next {
                    0 | 43 | 60 => {
                        let hdr = data.get(off..off + 2)?;
                        next = hdr[0];
                        off += (hdr[1] as usize + 1) * 8;
                    }
                    44 => {
                        let hdr = data.get(off..off + 8)?;
                        let frag_offset = u16::from_be_bytes([hdr[2], hdr[3]]) >> 3;
                        if frag_offset != 0 {
                            return None;
                        }
                        next = hdr[0];
                        off += 8;
                    }
                    51 => {
                        let hdr = data.get(off..off + 2)?;
                        next = hdr[0];
                        off += (hdr[1] as usize + 2) * 4;
                    }
                    _ => break,
                }
            }
            (next, IpAddr::V6(src), IpAddr::V6(dst), off)
        }
        _ => return None,
    };
    let protocol = match proto {
        6 => Protocol::Tcp,
        17 => Protocol::Udp,
        _ => return None,
    };
    let hdr = data.get(l4..l4 + 4)?;
    let sport = u16::from_be_bytes([hdr[0], hdr[1]]);
    let dport = u16::from_be_bytes([hdr[2], hdr[3]]);
    let payload_offset = match protocol {
        Protocol::Udp => l4 + 8,
        Protocol::Tcp => l4 + ((*data.get(l4 + 12)? >> 4) as usize * 4),
    };
    Some(Packet { protocol, src, dst, sport, dport, payload_offset })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ipv4_tcp_syn() {
        let mut p = vec![0u8; 40];
        p[0] = 0x45;
        p[9] = 6;
        p[12..16].copy_from_slice(&[10, 0, 0, 2]);
        p[16..20].copy_from_slice(&[1, 1, 1, 1]);
        p[20..22].copy_from_slice(&40000u16.to_be_bytes());
        p[22..24].copy_from_slice(&443u16.to_be_bytes());
        p[32] = 5 << 4;
        let pkt = parse(&p).unwrap();
        assert_eq!(pkt.protocol, Protocol::Tcp);
        assert_eq!(pkt.dst, "1.1.1.1".parse::<IpAddr>().unwrap());
        assert_eq!((pkt.sport, pkt.dport, pkt.payload_offset), (40000, 443, 40));
    }

    #[test]
    fn parses_ipv6_udp_with_hop_by_hop() {
        let mut p = vec![0u8; 40 + 8 + 8];
        p[0] = 0x60;
        p[6] = 0; // hop-by-hop
        p[23] = 1; // src ::1
        p[39] = 2; // dst ::2
        p[40] = 17; // next = udp
        p[41] = 0; // len (0+1)*8
        p[48..50].copy_from_slice(&5353u16.to_be_bytes());
        p[50..52].copy_from_slice(&53u16.to_be_bytes());
        let pkt = parse(&p).unwrap();
        assert_eq!(pkt.protocol, Protocol::Udp);
        assert_eq!((pkt.sport, pkt.dport, pkt.payload_offset), (5353, 53, 56));
    }

    #[test]
    fn rejects_garbage() {
        assert!(parse(&[]).is_none());
        assert!(parse(&[0x45, 0, 0]).is_none());
        assert!(parse(&[0x70; 60]).is_none());
    }
}

#[cfg(test)]
mod fuzz {
    /// Random and truncated input must never panic any parser.
    #[test]
    fn parsers_survive_random_bytes() {
        let mut seed: u64 = 0x9e37_79b9_7f4a_7c15;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for round in 0..200_000 {
            let len = (next() % 160) as usize;
            let mut buf: Vec<u8> = (0..len).map(|_| next() as u8).collect();
            // Make many inputs look like real headers so deeper paths run.
            if len > 0 {
                buf[0] = if round % 2 == 0 { 0x45 } else { 0x60 };
            }
            if len > 9 && round % 3 == 0 {
                buf[9] = 17;
                if len > 6 {
                    buf[6] = [0u8, 43, 44, 51, 60, 17, 6][round % 7];
                }
            }
            let _ = super::parse(&buf);
            let _ = crate::dns::parse_answers(&buf);
            if len > 3 {
                buf[2] |= 0x80;
                let _ = crate::dns::parse_answers(&buf);
            }
            let line = String::from_utf8_lossy(&buf);
            let _ = crate::procs::parse_socket_line(&line);
        }
    }
}
