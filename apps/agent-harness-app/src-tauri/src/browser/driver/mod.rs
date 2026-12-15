//! Engine-neutral browser driver: traits, result codes, and the pure operation state machine.
//! Compiled on every platform. Windows `automation.rs` mirrors these states; no engine code lives here.
#![allow(dead_code)]
mod engine;
#[cfg(test)]
mod fake;
mod observe;
mod state;
pub(crate) use engine::*;
pub(crate) use observe::*;
pub(crate) use state::*;
