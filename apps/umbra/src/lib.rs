//! Umbra's agent: reads this machine's state for the Penumbra server
//! (docs/UMBRA.md). Read-only: it never changes the system it watches.

pub mod client;
pub mod collect;
pub mod pinned;
pub mod run;
pub mod shape;
pub mod state;

pub use collect::collect;
pub use umbra_proto::{Snapshot, snapshot};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
