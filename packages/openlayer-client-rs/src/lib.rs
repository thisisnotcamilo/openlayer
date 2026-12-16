//! UI-free core of the openlayer terminal client.
//!
//! Every behavior here is checked against something outside this crate: the Electric
//! shape stream, the API contract, the web viewer's block model, and web renders.
//! The crate must never depend on ratatui or crossterm, so a future client can reuse it.

pub mod api;
pub mod auto_advance;
pub mod board;
pub mod commands;
pub mod document;
pub mod domain;
pub mod environment;
pub mod error;
pub mod feedback;
pub mod models;
pub mod render;
pub mod sessions;
pub mod sync;

pub use error::{Error, Result};
