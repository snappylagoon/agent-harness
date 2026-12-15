//! Engine-neutral browser driver: traits, result codes, and the pure operation state machine.
//! Compiled on every platform. Windows `automation.rs` mirrors these states; no engine code lives here.
#![allow(dead_code)]
mod engine;
pub(crate) mod profile;
#[cfg(test)]
mod fake;
mod observe;
pub(crate) mod inpage;
pub(crate) mod nonce;
#[cfg(windows)]
pub(crate) mod cdp;
mod state;
pub(crate) mod watchdog;
pub(crate) use engine::*;
pub(crate) use observe::*;
pub(crate) use state::*;
pub(crate) use watchdog::*;
