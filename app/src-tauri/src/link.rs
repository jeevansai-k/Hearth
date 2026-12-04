//! The connection to hearthd. Reconnects forever; relays pushes to the
//! web UI as events and keeps the list of open prompts for the prompt window.

use hearth_proto::{Prompt, ServerMsg};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::sync::{mpsc, oneshot};

#[derive(Default)]
pub struct Link {
    writer: Mutex<Option<mpsc::UnboundedSender<String>>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next_id: AtomicU64,
    connected: AtomicBool,
    pub prompts: Mutex<Vec<Prompt>>,
    last_error: Mutex<Option<String>>,
}

#[derive(Serialize, Clone)]
pub struct LinkState {
    pub connected: bool,
    pub socket: String,
    pub error: Option<String>,
}

pub fn socket_path() -> String {
    std::env::var("HEARTH_SOCKET").unwrap_or_else(|_| hearth_proto::DEFAULT_SOCKET.into())
}

impl Link {
    pub fn state(&self) -> LinkState {
        LinkState {
            connected: self.connected.load(Ordering::SeqCst),
            socket: socket_path(),
            error: self.last_error.lock().unwrap().clone(),
        }
    }

    /// Sends a request body (`{"type": ..., ...}`) and waits for the reply data.
    pub async fn request(&self, mut body: Value) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst) + 1;
        let obj = body.as_object_mut().ok_or("request must be an object")?;
        obj.insert("id".into(), id.into());
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        let sent = match self.writer.lock().unwrap().as_ref() {
            Some(w) => w.send(format!("{body}\n")).is_ok(),
            None => false,
        };
        if !sent {
            self.pending.lock().unwrap().remove(&id);
            return Err("The Hearth service isn’t running.".into());
        }
        match tokio::time::timeout(Duration::from_secs(10), rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("Lost the connection to the Hearth service.".into()),
            Err(_) => {
                self.pending.lock().unwrap().remove(&id);
                Err("The Hearth service didn’t answer in time.".into())
            }
        }
    }
}

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut delay = Duration::from_millis(400);
        loop {
            match UnixStream::connect(socket_path()).await {
                Ok(stream) => {
                    delay = Duration::from_millis(400);
                    session(&app, stream).await;
                }
                Err(e) => {
                    let link = app.state::<Link>();
                    let msg = match e.kind() {
                        std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused => None,
                        _ => Some(e.to_string()),
                    };
                    let changed = *link.last_error.lock().unwrap() != msg;
                    *link.last_error.lock().unwrap() = msg;
                    if changed {
                        let _ = app.emit("fw://link", link.state());
                    }
                }
            }
            tokio::time::sleep(delay).await;
            delay = (delay * 2).min(Duration::from_secs(3));
        }
    });
}

async fn session(app: &AppHandle, stream: UnixStream) {
    let link = app.state::<Link>();
    let (read, mut write) = stream.into_split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    *link.writer.lock().unwrap() = Some(tx);
    let writer = tauri::async_runtime::spawn(async move {
        while let Some(line) = rx.recv().await {
            if write.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
    });

    // Introduce ourselves; a refusal (not an administrator) arrives as id 0.
    let hello = serde_json::json!({"type": "hello", "client": "Hearth app", "prompts": true});
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let link = app2.state::<Link>();
        if let Ok(reply) = link.request(hello).await {
            crate::sync_tray(&app2, reply["status"]["config"]["enabled"].as_bool());
            link.connected.store(true, Ordering::SeqCst);
            *link.last_error.lock().unwrap() = None;
            let _ = app2.emit("fw://link", link.state());
            if let Ok(list) = link.request(serde_json::json!({"type": "list_prompts"})).await {
                let prompts: Vec<Prompt> = serde_json::from_value(list).unwrap_or_default();
                if !prompts.is_empty() {
                    *link.prompts.lock().unwrap() = prompts;
                    crate::show_prompt_window(&app2);
                    let _ = app2.emit("fw://prompts", link.prompts.lock().unwrap().clone());
                }
            }
        }
    });

    let mut lines = BufReader::new(read).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let Ok(msg) = serde_json::from_str::<ServerMsg>(&line) else { continue };
        match msg {
            ServerMsg::Reply { id, ok, error, data } => {
                if id == 0 && !ok {
                    *link.last_error.lock().unwrap() = error;
                    continue;
                }
                if let Some(tx) = link.pending.lock().unwrap().remove(&id) {
                    let _ = tx.send(if ok { Ok(data) } else { Err(error.unwrap_or_else(|| "Unknown error".into())) });
                }
            }
            ServerMsg::Prompt { prompt } => {
                {
                    let mut prompts = link.prompts.lock().unwrap();
                    prompts.retain(|p| p.prompt_id != prompt.prompt_id);
                    prompts.push(prompt);
                }
                crate::show_prompt_window(app);
                let _ = app.emit("fw://prompts", link.prompts.lock().unwrap().clone());
            }
            ServerMsg::PromptClosed { prompt_id, .. } => {
                let empty = {
                    let mut prompts = link.prompts.lock().unwrap();
                    prompts.retain(|p| p.prompt_id != prompt_id);
                    prompts.is_empty()
                };
                let _ = app.emit("fw://prompts", link.prompts.lock().unwrap().clone());
                if empty {
                    // Let the answer animation finish before the window goes away.
                    let app2 = app.clone();
                    tauri::async_runtime::spawn(async move {
                        tokio::time::sleep(Duration::from_millis(650)).await;
                        if app2.state::<Link>().prompts.lock().unwrap().is_empty() {
                            crate::hide_prompt_window(&app2);
                        }
                    });
                }
                let _ = app.emit("fw://push", &line_value(&line));
            }
            ServerMsg::Status { ref status } => {
                crate::sync_tray(app, Some(status.config.enabled));
                let _ = app.emit("fw://push", &line_value(&line));
            }
            _ => {
                let _ = app.emit("fw://push", &line_value(&line));
            }
        }
    }

    // Disconnected.
    crate::sync_tray(app, None);
    *link.writer.lock().unwrap() = None;
    writer.abort();
    for (_, tx) in link.pending.lock().unwrap().drain() {
        let _ = tx.send(Err("Lost the connection to the Hearth service.".into()));
    }
    link.connected.store(false, Ordering::SeqCst);
    link.prompts.lock().unwrap().clear();
    crate::hide_prompt_window(app);
    let _ = app.emit("fw://prompts", Vec::<Prompt>::new());
    let _ = app.emit("fw://link", link.state());
}

fn line_value(line: &str) -> Value {
    serde_json::from_str(line).unwrap_or(Value::Null)
}
