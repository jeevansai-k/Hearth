//! The control socket. Apps connect here to receive events and prompts and to
//! manage rules. Only administrators may connect.

use crate::core::{now_ms, Daemon};
use anyhow::{Context, Result};
use hearth_proto::*;
use std::os::unix::fs::PermissionsExt;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::{broadcast, mpsc};

const MAX_LINE: u64 = 1 << 20;
const ADMIN_GROUPS: [&str; 4] = ["sudo", "admin", "wheel", "hearth"];

pub async fn serve(daemon: Arc<Daemon>) -> Result<()> {
    let path = daemon.opts.socket.clone();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o755));
    }
    let _ = std::fs::remove_file(&path);
    let listener = UnixListener::bind(&path).with_context(|| format!("cannot listen on {}", path.display()))?;
    // Anyone may connect; peer credentials decide who is let in.
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o666))?;
    tracing::info!("listening on {}", path.display());
    loop {
        let (stream, _) = listener.accept().await?;
        tokio::spawn(handle(daemon.clone(), stream));
    }
}

async fn handle(daemon: Arc<Daemon>, stream: UnixStream) {
    let uid = stream.peer_cred().map(|c| c.uid()).unwrap_or(u32::MAX);
    if !is_admin(uid) {
        tracing::warn!("refused connection from uid {uid}: not an administrator");
        let mut stream = stream;
        let msg = ServerMsg::err(0, "Only administrators can control Hearth.");
        let _ = stream.write_all(format!("{}\n", serde_json::to_string(&msg).unwrap()).as_bytes()).await;
        return;
    }
    daemon.clients.fetch_add(1, Ordering::SeqCst);
    let (read, mut write) = stream.into_split();
    let mut pushes = daemon.tx.subscribe();
    let (reply_tx, mut replies) = mpsc::unbounded_channel::<String>();

    let writer = tokio::spawn(async move {
        loop {
            let line: Arc<str> = tokio::select! {
                r = replies.recv() => match r { Some(l) => Arc::from(l), None => break },
                p = pushes.recv() => match p {
                    Ok(l) => l,
                    Err(broadcast::error::RecvError::Lagged(n)) => { tracing::debug!("client lagged by {n}"); continue }
                    Err(broadcast::error::RecvError::Closed) => break,
                },
            };
            if write.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
    });

    let mut reader = BufReader::new(read);
    let mut answers_prompts = false;
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match (&mut reader).take(MAX_LINE).read_until(b'\n', &mut buf).await {
            Ok(0) => break,
            Ok(_) if buf.last() != Some(&b'\n') => {
                tracing::warn!("client sent an oversized message; disconnecting");
                break;
            }
            Ok(_) => {}
            Err(_) => break,
        }
        let reply = match serde_json::from_slice::<Request>(&buf) {
            Ok(req) => handle_request(&daemon, req, &mut answers_prompts).await,
            Err(e) => ServerMsg::err(0, format!("bad request: {e}")),
        };
        let mut line = serde_json::to_string(&reply).unwrap_or_default();
        line.push('\n');
        if reply_tx.send(line).is_err() {
            break;
        }
    }
    drop(reply_tx);
    writer.abort();
    daemon.clients.fetch_sub(1, Ordering::SeqCst);
    if answers_prompts && daemon.prompt_clients.fetch_sub(1, Ordering::SeqCst) == 1 {
        daemon.resolve_all_pending();
    }
}

async fn handle_request(daemon: &Arc<Daemon>, req: Request, answers_prompts: &mut bool) -> ServerMsg {
    let id = req.id;
    match req.body {
        RequestBody::Hello { client, prompts } => {
            tracing::info!("app connected: {client}");
            if prompts && !*answers_prompts {
                *answers_prompts = true;
                daemon.prompt_clients.fetch_add(1, Ordering::SeqCst);
            }
            ServerMsg::ok(id, serde_json::json!({ "protocol": PROTOCOL_VERSION, "status": daemon.status() }))
        }
        RequestBody::GetStatus => ServerMsg::ok(id, daemon.status()),
        RequestBody::ListRules => ServerMsg::ok(id, daemon.engine.lock().unwrap().list()),
        RequestBody::ListEvents { limit } => {
            let events = daemon.events.lock().unwrap();
            let n = limit.unwrap_or(500).min(events.len());
            let list: Vec<&ConnEvent> = events.iter().skip(events.len() - n).collect();
            ServerMsg::ok(id, list)
        }
        RequestBody::ListPrompts => ServerMsg::ok(id, daemon.list_prompts()),
        RequestBody::SaveRule { rule } => {
            let result = {
                let mut engine = daemon.engine.lock().unwrap();
                let r = engine.upsert(rule, now_ms(), || daemon.new_rule_id());
                engine.save_if_dirty();
                r
            };
            match result {
                Ok(rule) => {
                    daemon.broadcast_rules();
                    ServerMsg::ok(id, rule)
                }
                Err(e) => ServerMsg::err(id, e),
            }
        }
        RequestBody::DeleteRule { rule_id } => {
            let removed = {
                let mut engine = daemon.engine.lock().unwrap();
                let removed = engine.delete(&rule_id);
                engine.save_if_dirty();
                removed
            };
            if removed {
                daemon.broadcast_rules();
                ServerMsg::ok(id, true)
            } else {
                ServerMsg::err(id, "No rule with that id.")
            }
        }
        RequestBody::SetConfig { mut config } => {
            config.prompt_timeout_secs = config.prompt_timeout_secs.clamp(5, 600);
            let loopback_changed = {
                let mut current = daemon.config.lock().unwrap();
                let changed = current.intercept_loopback != config.intercept_loopback;
                *current = config.clone();
                changed
            };
            daemon.save_config();
            if loopback_changed && daemon.opts.manage_firewall {
                let result = crate::nft::install(daemon.opts.queue, config.intercept_loopback);
                let mut fw = daemon.firewall.lock().unwrap();
                fw.active = result.is_ok();
                fw.error = result.err().map(|e| format!("{e:#}"));
            }
            let status = daemon.status();
            daemon.broadcast(&ServerMsg::Status { status: status.clone() });
            ServerMsg::ok(id, status)
        }
        RequestBody::Answer { prompt_id, answer } => match daemon.answer(prompt_id, answer) {
            Ok(rule) => ServerMsg::ok(id, rule),
            Err(e) => ServerMsg::err(id, e),
        },
        RequestBody::ResetStats => {
            *daemon.stats.lock().unwrap() = Default::default();
            daemon.events.lock().unwrap().clear();
            let status = daemon.status();
            daemon.broadcast(&ServerMsg::Status { status: status.clone() });
            ServerMsg::ok(id, status)
        }
    }
}

/// Root, the daemon's own user, or a member of an administrator group.
pub fn is_admin(uid: u32) -> bool {
    if uid == 0 || uid == unsafe { libc::geteuid() } {
        return true;
    }
    let passwd = std::fs::read_to_string("/etc/passwd").unwrap_or_default();
    let Some((name, gid)) = passwd.lines().find_map(|l| {
        let f: Vec<&str> = l.split(':').collect();
        (f.len() > 3 && f[2].parse() == Ok(uid)).then(|| (f[0].to_string(), f[3].parse::<u32>().ok()))
    }) else {
        return false;
    };
    let groups = std::fs::read_to_string("/etc/group").unwrap_or_default();
    groups.lines().any(|l| {
        let f: Vec<&str> = l.split(':').collect();
        f.len() > 3
            && ADMIN_GROUPS.contains(&f[0])
            && ((gid.is_some() && f[2].parse::<u32>().ok() == gid) || f[3].split(',').any(|m| m == name))
    })
}
