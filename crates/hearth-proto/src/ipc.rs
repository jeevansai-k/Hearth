//! Newline-delimited JSON messages spoken on the daemon socket.

use crate::model::*;
use serde::{Deserialize, Serialize};

/// A request from an app to the daemon. Every request carries an `id` that the
/// daemon echoes in its [`ServerMsg::Reply`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Request {
    pub id: u64,
    #[serde(flatten)]
    pub body: RequestBody,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RequestBody {
    /// Introduce the client. `prompts: true` means this client can answer prompts.
    Hello { client: String, prompts: bool },
    GetStatus,
    ListRules,
    /// Recent decided connections, newest last.
    ListEvents { limit: Option<usize> },
    ListPrompts,
    /// Insert, or replace the rule with the same id. An empty id creates a new rule.
    SaveRule { rule: Rule },
    DeleteRule { rule_id: String },
    SetConfig { config: Config },
    Answer { prompt_id: u64, answer: Answer },
    /// Forget all statistics and recent activity.
    ResetStats,
}

/// A message from the daemon.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMsg {
    Reply {
        id: u64,
        ok: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<String>,
        #[serde(default)]
        data: serde_json::Value,
    },
    Event { event: ConnEvent },
    Prompt { prompt: Prompt },
    PromptClosed { prompt_id: u64, action: Action },
    Rules { rules: Vec<Rule> },
    Status { status: Status },
}

impl ServerMsg {
    pub fn ok(id: u64, data: impl Serialize) -> Self {
        ServerMsg::Reply {
            id,
            ok: true,
            error: None,
            data: serde_json::to_value(data).unwrap_or(serde_json::Value::Null),
        }
    }

    pub fn err(id: u64, error: impl Into<String>) -> Self {
        ServerMsg::Reply {
            id,
            ok: false,
            error: Some(error.into()),
            data: serde_json::Value::Null,
        }
    }
}
