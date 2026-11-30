use crate::{bridge::normalize_server_url, config::ConnectionStatus};

// Never derive Debug or Serialize for values containing credentials.
#[derive(PartialEq, Eq)]
pub enum CookieUpdate {
    NoChange,
    Set(String),
    Clear,
}

pub(crate) struct Credentials {
    server_url: String,
    token: Option<String>,
    generation: u64,
}

impl Credentials {
    pub(crate) fn server_url(&self) -> &str {
        &self.server_url
    }

    pub(crate) fn token(&self) -> Option<&str> {
        self.token.as_deref()
    }

    pub(crate) fn can_connect(&self) -> bool {
        !self.server_url.is_empty() && self.token.is_some()
    }
}

pub(crate) trait SessionPersistence {
    fn load(&self, server_url: &str) -> Result<Option<String>, String>;
    fn save(&self, server_url: &str, token: &str) -> Result<(), String>;
    fn clear(&self) -> Result<(), String>;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum SessionEvent {
    Connection(ConnectionStatus),
    Reconnect,
    Unauthorized,
}

pub(crate) trait SessionEffects {
    fn emit(&self, event: SessionEvent);
}

/// Owns credential validity, persistence ordering and connection transitions.
/// Callers serialize access, including with_current callbacks, under one lock.
pub(crate) struct WindowsSession<S> {
    server_url: String,
    token: Option<String>,
    generation: u64,
    connection: ConnectionStatus,
    store: S,
}

impl<S: SessionPersistence> WindowsSession<S> {
    pub(crate) fn load(server_url: &str, store: S) -> Result<Self, String> {
        let server_url = normalize_server_url(server_url)?;
        let token = match store.load(&server_url) {
            Ok(token) => token,
            Err(_) => {
                store.clear()?;
                None
            }
        };
        Ok(Self {
            server_url,
            token,
            generation: 0,
            connection: ConnectionStatus::Offline,
            store,
        })
    }

    pub(crate) fn credentials(&self) -> Credentials {
        Credentials {
            server_url: self.server_url.clone(),
            token: self.token.clone(),
            generation: self.generation,
        }
    }

    pub(crate) fn connection(&self) -> ConnectionStatus {
        self.connection
    }

    fn matches(&self, credentials: &Credentials) -> bool {
        self.server_url == credentials.server_url && self.generation == credentials.generation
    }

    pub(crate) fn with_current<T>(
        &self,
        credentials: &Credentials,
        action: impl FnOnce() -> T,
    ) -> Option<T> {
        self.matches(credentials).then(action)
    }

    pub(crate) fn was_connected(&self, credentials: &Credentials) -> bool {
        self.matches(credentials) && self.connection == ConnectionStatus::Connected
    }

    pub(crate) fn set_connection(
        &mut self,
        credentials: &Credentials,
        status: ConnectionStatus,
        effects: &impl SessionEffects,
    ) {
        if self.matches(credentials) && self.connection != status {
            self.connection = status;
            effects.emit(SessionEvent::Connection(status));
        }
    }

    fn revoke(&mut self) {
        self.token = None;
        self.generation = self.generation.wrapping_add(1);
        self.connection = ConnectionStatus::Offline;
    }

    pub(crate) fn apply_cookie(
        &mut self,
        credentials: &Credentials,
        update: CookieUpdate,
        effects: &impl SessionEffects,
    ) -> Result<(), String> {
        if !self.matches(credentials) {
            return Ok(());
        }
        let persistence = match update {
            CookieUpdate::NoChange => return Ok(()),
            CookieUpdate::Set(token) => {
                if self.token.as_deref() == Some(token.as_str()) {
                    return Ok(());
                }
                // A failed save must leave the previous in-memory session usable.
                self.store.save(&self.server_url, &token)?;
                self.token = Some(token);
                self.generation = self.generation.wrapping_add(1);
                self.connection = ConnectionStatus::Connecting;
                Ok(())
            }
            CookieUpdate::Clear => {
                // Revocation still takes effect if removing the file fails.
                self.revoke();
                self.store.clear()
            }
        };
        effects.emit(SessionEvent::Connection(self.connection));
        effects.emit(SessionEvent::Reconnect);
        persistence
    }

    pub(crate) fn invalidate(
        &mut self,
        credentials: &Credentials,
        effects: &impl SessionEffects,
    ) -> Result<(), String> {
        if !self.matches(credentials) {
            return Ok(());
        }
        let result = self.clear(effects);
        effects.emit(SessionEvent::Unauthorized);
        result
    }

    pub(crate) fn clear(&mut self, effects: &impl SessionEffects) -> Result<(), String> {
        self.revoke();
        let result = self.store.clear();
        effects.emit(SessionEvent::Reconnect);
        effects.emit(SessionEvent::Connection(ConnectionStatus::Offline));
        result
    }

    pub(crate) fn switch_server(
        &mut self,
        server_url: &str,
        save_config: impl FnOnce(&str) -> Result<(), String>,
        effects: &impl SessionEffects,
    ) -> Result<(), String> {
        let server_url = normalize_server_url(server_url)?;
        if self.server_url == server_url {
            return Ok(());
        }
        self.revoke();
        effects.emit(SessionEvent::Reconnect);
        effects.emit(SessionEvent::Connection(ConnectionStatus::Offline));
        self.store.clear()?;
        save_config(&server_url)?;
        self.server_url = server_url;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
