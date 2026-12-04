//! Owns the NFQUEUE socket on a dedicated thread. Packets go out over a channel;
//! verdicts come back over another, in any order, so a packet waiting on the
//! user never holds up the others.

use anyhow::{Context, Result};
use nfq::{Message, Queue};
use std::io::{ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use tokio::sync::mpsc::UnboundedSender;

pub struct QueueHandle {
    verdicts: mpsc::Sender<Message>,
    wake: UnixStream,
    stop: Arc<AtomicBool>,
    thread: std::sync::Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl QueueHandle {
    /// Hands a packet with its verdict set back to the kernel.
    pub fn verdict(&self, msg: Message) {
        if self.verdicts.send(msg).is_ok() {
            let _ = (&self.wake).write(&[1]);
        }
    }

    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::SeqCst);
        let _ = (&self.wake).write(&[1]);
        if let Some(t) = self.thread.lock().unwrap().take() {
            let _ = t.join();
        }
    }
}

pub fn start(queue_num: u16, packets: UnboundedSender<Message>) -> Result<QueueHandle> {
    let mut queue = Queue::open().context("cannot open netfilter queue socket (are we root?)")?;
    queue
        .bind(queue_num)
        .with_context(|| format!("cannot bind netfilter queue {queue_num} (is another firewall using it?)"))?;
    queue.set_copy_range(queue_num, 4096)?;
    queue.set_queue_max_len(queue_num, 8192)?;
    // If we fall behind, let traffic through rather than dropping it.
    queue.set_fail_open(queue_num, true)?;
    let _ = queue.set_recv_uid_gid(queue_num, true);
    queue.set_nonblocking(true);

    let (verdict_tx, verdict_rx) = mpsc::channel();
    let (wake_tx, wake_rx) = UnixStream::pair()?;
    wake_tx.set_nonblocking(true)?;
    wake_rx.set_nonblocking(true)?;
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let thread = std::thread::Builder::new()
        .name("nfqueue".into())
        .spawn(move || run(queue, queue_num, packets, verdict_rx, wake_rx, stop2))?;
    Ok(QueueHandle { verdicts: verdict_tx, wake: wake_tx, stop, thread: std::sync::Mutex::new(Some(thread)) })
}

fn run(
    mut queue: Queue,
    queue_num: u16,
    packets: UnboundedSender<Message>,
    verdicts: mpsc::Receiver<Message>,
    mut wake: UnixStream,
    stop: Arc<AtomicBool>,
) {
    let mut fds = [
        libc::pollfd { fd: queue.as_raw_fd(), events: libc::POLLIN, revents: 0 },
        libc::pollfd { fd: wake.as_raw_fd(), events: libc::POLLIN, revents: 0 },
    ];
    let mut scratch = [0u8; 256];
    loop {
        unsafe { libc::poll(fds.as_mut_ptr(), 2, 500) };
        if stop.load(Ordering::SeqCst) {
            break;
        }
        while matches!(wake.read(&mut scratch), Ok(n) if n > 0) {}
        while let Ok(msg) = verdicts.try_recv() {
            if let Err(e) = queue.verdict(msg) {
                tracing::warn!("verdict failed: {e}");
            }
        }
        loop {
            match queue.recv() {
                Ok(msg) => {
                    if packets.send(msg).is_err() {
                        return;
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                Err(e) => {
                    tracing::warn!("queue receive error: {e}");
                    break;
                }
            }
        }
    }
    let _ = queue.unbind(queue_num);
}
