//! Installs and removes the nftables table that sends new connections to us.

use anyhow::{bail, Context, Result};
use std::io::Write;
use std::process::{Command, Stdio};

pub const TABLE: &str = "hearth";
/// Packets carrying this mark are rejected at the top of the output chain.
pub const REJECT_MARK: u32 = 0x00fe_0001;

pub fn ruleset(queue: u16, intercept_loopback: bool) -> String {
    let loopback = if intercept_loopback {
        String::new()
    } else {
        "        oifname \"lo\" accept\n".to_string()
    };
    format!(
        "table inet {TABLE} {{}}\n\
         delete table inet {TABLE}\n\
         table inet {TABLE} {{\n\
         \x20   chain output {{\n\
         \x20       type filter hook output priority mangle; policy accept;\n\
         \x20       meta mark {REJECT_MARK:#010x} meta l4proto tcp reject with tcp reset\n\
         \x20       meta mark {REJECT_MARK:#010x} reject\n\
         {loopback}\
         \x20       ct state new meta l4proto {{ tcp, udp }} queue num {queue} bypass\n\
         \x20   }}\n\
         \x20   chain input {{\n\
         \x20       type filter hook input priority mangle; policy accept;\n\
         \x20       udp sport 53 queue num {queue} bypass\n\
         \x20   }}\n\
         }}\n"
    )
}

pub fn install(queue: u16, intercept_loopback: bool) -> Result<()> {
    run_nft(&ruleset(queue, intercept_loopback)).context("could not load nftables rules")
}

pub fn remove() -> Result<()> {
    run_nft(&format!("table inet {TABLE} {{}}\ndelete table inet {TABLE}\n"))
}

fn run_nft(script: &str) -> Result<()> {
    let mut child = Command::new("nft")
        .args(["-f", "-"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .context("nft is not installed (package: nftables)")?;
    child.stdin.take().unwrap().write_all(script.as_bytes())?;
    let out = child.wait_with_output()?;
    if !out.status.success() {
        bail!("nft: {}", String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(())
}
