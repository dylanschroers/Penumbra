use std::sync::Arc;

use crate::{clock::Clock, config::Config, db::Db, devices::store::Devices};

#[derive(Clone, Debug)]
pub struct AppState {
    pub config: Arc<Config>,
    pub db: Db,
    pub devices: Devices,
    pub server_id: Arc<str>,
}

impl AppState {
    #[must_use]
    pub fn new(config: Config, db: Db, server_id: String, clock: Arc<dyn Clock>) -> Self {
        Self {
            config: Arc::new(config),
            devices: Devices::new(db.clone(), clock),
            db,
            server_id: server_id.into(),
        }
    }
}
