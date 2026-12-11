//! Umbra's agent: reads this machine's state for the Penumbra server
//! (docs/UMBRA.md). Read-only: it never changes the system it watches.

pub mod collect;
pub mod shape;
pub mod snapshot;

pub use collect::collect;
pub use snapshot::Snapshot;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
