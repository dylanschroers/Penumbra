//! What Umbra's agent and the Penumbra server say to each other
//! (docs/UMBRA.md). Both sides build against this crate by path, so a change
//! here is a change to both.

pub mod pin;
pub mod snapshot;
pub mod wire;

pub use snapshot::Snapshot;
