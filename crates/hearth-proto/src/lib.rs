//! Shared types for Hearth.
//!
//! Everything that crosses the daemon ⇄ app socket lives here, together with the
//! rule matcher so both sides agree on what a rule means.

pub mod ipc;
pub mod matcher;
pub mod model;

pub use ipc::*;
pub use matcher::{conditions_for_scope, name_for_scope, normalize, validate, CompiledRule};
pub use model::*;

/// Default location of the daemon's control socket.
pub const DEFAULT_SOCKET: &str = "/run/hearth/hearthd.sock";
/// Protocol version spoken on the socket.
pub const PROTOCOL_VERSION: u32 = 1;
