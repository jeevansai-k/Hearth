//! hearthd — decides, per program, which outbound connections may leave
//! this machine.

mod core;
mod dns;
mod engine;
mod install;
mod ipc;
mod nft;
mod packet;
mod procs;
mod queue;
mod stats;

use crate::core::{Daemon, Options};
use anyhow::Result;
use hearth_proto::Action;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

const DEFAULT_QUEUE: u16 = 1717;
const NF_INET_LOCAL_IN: u8 = 1;

const USAGE: &str = "\
hearthd — Hearth packet filter service

USAGE:
    hearthd [run] [OPTIONS]   Run the service (needs root)
    hearthd install           Install and start the systemd service
    hearthd uninstall         Stop and remove the systemd service
    hearthd cleanup           Remove the nftables table
    hearthd unit <path>       Print a systemd unit for <path>

OPTIONS:
    --config-dir <dir>   Where config.json and rules.json live [/etc/hearth]
    --socket <path>      Control socket [/run/hearth/hearthd.sock]
    --queue <n>          NFQUEUE number [1717]
    --no-firewall        Do not touch nftables (UI development)
    --from <path>        (install) service binary to install
    -V, --version        Print version
";

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1).peekable();
    let mut command = String::from("run");
    let mut config_dir = PathBuf::from("/etc/hearth");
    let mut socket = PathBuf::from(hearth_proto::DEFAULT_SOCKET);
    let mut queue_num = DEFAULT_QUEUE;
    let mut manage_firewall = true;
    let mut from = None;
    let mut positional = Vec::new();
    while let Some(arg) = args.next() {
        let mut value = |name: &str| match args.next() {
            Some(v) => v,
            None => {
                eprintln!("{name} needs a value");
                std::process::exit(2);
            }
        };
        match arg.as_str() {
            "-h" | "--help" => {
                print!("{USAGE}");
                return ExitCode::SUCCESS;
            }
            "-V" | "--version" => {
                println!("hearthd {}", env!("CARGO_PKG_VERSION"));
                return ExitCode::SUCCESS;
            }
            "--config-dir" => config_dir = value("--config-dir").into(),
            "--socket" => socket = value("--socket").into(),
            "--queue" => match value("--queue").parse() {
                Ok(n) => queue_num = n,
                Err(_) => {
                    eprintln!("--queue needs a number");
                    return ExitCode::from(2);
                }
            },
            "--no-firewall" => manage_firewall = false,
            "--from" => from = Some(PathBuf::from(value("--from"))),
            a if a.starts_with('-') => {
                eprintln!("unknown option {a}\n\n{USAGE}");
                return ExitCode::from(2);
            }
            _ => positional.push(arg),
        }
    }
    if let Some(first) = positional.first() {
        command = first.clone();
    }
    let result = match command.as_str() {
        "run" => run(Options {
            config: config_dir.join("config.json"),
            rules: config_dir.join("rules.json"),
            socket,
            queue: queue_num,
            manage_firewall,
        }),
        "install" => install::install(from),
        "uninstall" => install::uninstall(),
        "cleanup" => nft::remove(),
        "unit" => {
            print!("{}", install::unit_file(positional.get(1).map(String::as_str).unwrap_or("/usr/bin/hearthd")));
            Ok(())
        }
        other => {
            eprintln!("unknown command {other}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("hearthd: {e:#}");
            ExitCode::FAILURE
        }
    }
}

fn run(opts: Options) -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("HEARTH_LOG").unwrap_or_else(|_| "info".into()),
        )
        .without_time()
        .with_writer(std::io::stderr)
        .with_ansi(std::io::IsTerminal::is_terminal(&std::io::stderr()))
        .init();
    tokio::runtime::Builder::new_multi_thread().enable_all().build()?.block_on(serve(opts))
}

async fn serve(opts: Options) -> Result<()> {
    let daemon = Daemon::new(opts);
    let (pkt_tx, mut pkt_rx) = tokio::sync::mpsc::unbounded_channel();

    let mut queue = None;
    if daemon.opts.manage_firewall {
        let q = Arc::new(queue::start(daemon.opts.queue, pkt_tx)?);
        let loopback = daemon.config.lock().unwrap().intercept_loopback;
        let result = nft::install(daemon.opts.queue, loopback);
        {
            let mut fw = daemon.firewall.lock().unwrap();
            fw.active = result.is_ok();
            fw.error = result.as_ref().err().map(|e| format!("{e:#}"));
        }
        if let Err(e) = result {
            tracing::error!("{e:#}");
        } else {
            tracing::info!("filtering new connections on queue {}", daemon.opts.queue);
        }
        queue = Some(q);
    } else {
        drop(pkt_tx);
        tracing::warn!("--no-firewall: connections are not being filtered");
    }

    // Packets → verdicts.
    if let Some(q) = queue.clone() {
        let d = daemon.clone();
        tokio::spawn(async move {
            while let Some(msg) = pkt_rx.recv().await {
                let d = d.clone();
                let q = q.clone();
                tokio::spawn(async move {
                    let msg = handle_packet(&d, msg).await;
                    q.verdict(msg);
                });
            }
        });
    }

    // Housekeeping: status for open apps, and saving rule hit counts.
    {
        let d = daemon.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(2));
            let mut n = 0u32;
            loop {
                tick.tick().await;
                n += 1;
                if d.clients.load(std::sync::atomic::Ordering::Relaxed) > 0 {
                    d.broadcast(&hearth_proto::ServerMsg::Status { status: d.status() });
                }
                if n.is_multiple_of(15) {
                    d.engine.lock().unwrap().save_if_dirty();
                }
            }
        });
    }

    let server = tokio::spawn(ipc::serve(daemon.clone()));
    let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = term.recv() => {}
        r = server => match r {
            Ok(Err(e)) => tracing::error!("control socket stopped: {e:#}"),
            Err(e) => tracing::error!("control socket crashed: {e}"),
            Ok(Ok(())) => {}
        },
    }
    tracing::info!("shutting down");
    if daemon.opts.manage_firewall {
        if let Err(e) = nft::remove() {
            tracing::warn!("{e:#}");
        }
    }
    if let Some(q) = queue {
        q.shutdown();
    }
    daemon.engine.lock().unwrap().save_if_dirty();
    let _ = std::fs::remove_file(&daemon.opts.socket);
    Ok(())
}

async fn handle_packet(daemon: &Arc<Daemon>, mut msg: nfq::Message) -> nfq::Message {
    msg.set_verdict(nfq::Verdict::Accept);
    let Some(pkt) = packet::parse(msg.get_payload()) else {
        return msg;
    };
    if msg.get_hook() == NF_INET_LOCAL_IN {
        if pkt.sport == 53 {
            if let Some(payload) = msg.get_payload().get(pkt.payload_offset..) {
                daemon.learn_dns(payload);
            }
        }
        return msg;
    }
    let packet_uid = msg.get_uid();
    let d = daemon.clone();
    let conn = match tokio::task::spawn_blocking(move || d.describe(&pkt, packet_uid)).await {
        Ok(c) => c,
        Err(_) => return msg,
    };
    let verdict = daemon.decide(&conn).await;
    tracing::debug!(
        "{} {} → {}:{} ({:?})",
        match verdict.action { Action::Allow => "allow", Action::Deny => "deny", Action::Reject => "reject" },
        conn.process_label(),
        conn.destination(),
        conn.dst_port,
        verdict.reason
    );
    let action = verdict.action;
    if daemon.remember(&conn, &verdict) {
        daemon.record(conn, &verdict);
    }
    match action {
        Action::Allow => msg.set_verdict(nfq::Verdict::Accept),
        Action::Deny => msg.set_verdict(nfq::Verdict::Drop),
        Action::Reject => {
            msg.set_nfmark(nft::REJECT_MARK);
            msg.set_verdict(nfq::Verdict::Repeat);
        }
    }
    msg
}
