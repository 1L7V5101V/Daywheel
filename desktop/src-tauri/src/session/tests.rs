use super::*;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};

const SERVER: &str = "https://one.example";

#[derive(Clone, Debug, PartialEq, Eq)]
enum Trace {
    Load,
    Save,
    Clear,
    Config,
    Event(SessionEvent),
}

#[derive(Default)]
struct MemoryState {
    saved: RefCell<Option<(String, String)>>,
    fail_load: Cell<bool>,
    fail_save: Cell<bool>,
    fail_clear: Cell<bool>,
}

#[derive(Clone, Default)]
struct MemoryStore {
    state: Rc<MemoryState>,
    trace: Rc<RefCell<Vec<Trace>>>,
}

impl SessionPersistence for MemoryStore {
    fn load(&self, server_url: &str) -> Result<Option<String>, String> {
        self.trace.borrow_mut().push(Trace::Load);
        if self.state.fail_load.get() {
            return Err("Synthetic load failure".into());
        }
        Ok(self
            .state
            .saved
            .borrow()
            .as_ref()
            .filter(|(server, _)| server == server_url)
            .map(|(_, token)| token.clone()))
    }

    fn save(&self, server_url: &str, token: &str) -> Result<(), String> {
        self.trace.borrow_mut().push(Trace::Save);
        if self.state.fail_save.get() {
            return Err("Synthetic save failure".into());
        }
        *self.state.saved.borrow_mut() = Some((server_url.into(), token.into()));
        Ok(())
    }

    fn clear(&self) -> Result<(), String> {
        self.trace.borrow_mut().push(Trace::Clear);
        if self.state.fail_clear.get() {
            return Err("Synthetic clear failure".into());
        }
        *self.state.saved.borrow_mut() = None;
        Ok(())
    }
}

struct RecordedEffects(Rc<RefCell<Vec<Trace>>>);

impl SessionEffects for RecordedEffects {
    fn emit(&self, event: SessionEvent) {
        self.0.borrow_mut().push(Trace::Event(event));
    }
}

fn fixture(token: Option<&str>) -> (WindowsSession<MemoryStore>, MemoryStore, RecordedEffects) {
    let store = MemoryStore::default();
    *store.state.saved.borrow_mut() = token.map(|token| (SERVER.into(), token.into()));
    let session = WindowsSession::load(SERVER, store.clone()).unwrap();
    store.trace.borrow_mut().clear();
    let effects = RecordedEffects(store.trace.clone());
    (session, store, effects)
}

#[test]
fn cookie_lifecycle_persists_before_connecting_and_revokes_old_requests() {
    let (mut session, store, effects) = fixture(None);
    let anonymous = session.credentials();
    assert!(!anonymous.can_connect());
    session
        .apply_cookie(
            &anonymous,
            CookieUpdate::Set("synthetic-one".into()),
            &effects,
        )
        .unwrap();
    assert_eq!(
        *store.trace.borrow(),
        vec![
            Trace::Save,
            Trace::Event(SessionEvent::Connection(ConnectionStatus::Connecting)),
            Trace::Event(SessionEvent::Reconnect),
        ]
    );
    assert!(session.with_current(&anonymous, || ()).is_none());
    let authenticated = session.credentials();
    assert!(authenticated.can_connect());
    assert!(authenticated.token() == Some("synthetic-one"));
    assert!(store.load(SERVER).unwrap().as_deref() == authenticated.token());
    session.set_connection(&authenticated, ConnectionStatus::Connected, &effects);
    assert!(session.was_connected(&authenticated));
    store.trace.borrow_mut().clear();
    session
        .apply_cookie(&authenticated, CookieUpdate::Clear, &effects)
        .unwrap();
    assert_eq!(
        *store.trace.borrow(),
        vec![
            Trace::Clear,
            Trace::Event(SessionEvent::Connection(ConnectionStatus::Offline)),
            Trace::Event(SessionEvent::Reconnect),
        ]
    );
    assert!(!session.credentials().can_connect());
    assert!(session.with_current(&authenticated, || ()).is_none());
    assert!(store.load(SERVER).unwrap().is_none());
}

#[test]
fn unchanged_cookies_do_not_write_reconnect_or_invalidate_requests() {
    let (mut session, store, effects) = fixture(Some("synthetic-one"));
    let credentials = session.credentials();
    session
        .apply_cookie(&credentials, CookieUpdate::NoChange, &effects)
        .unwrap();
    session
        .apply_cookie(
            &credentials,
            CookieUpdate::Set("synthetic-one".into()),
            &effects,
        )
        .unwrap();
    assert!(store.trace.borrow().is_empty());
    assert!(session.with_current(&credentials, || ()).is_some());
}

#[test]
fn failed_cookie_save_preserves_the_previous_usable_session() {
    let (mut session, store, effects) = fixture(Some("synthetic-one"));
    let credentials = session.credentials();
    session.set_connection(&credentials, ConnectionStatus::Connected, &effects);
    store.trace.borrow_mut().clear();
    store.state.fail_save.set(true);
    assert!(session
        .apply_cookie(
            &credentials,
            CookieUpdate::Set("synthetic-two".into()),
            &effects
        )
        .is_err());
    assert!(session.credentials().token() == Some("synthetic-one"));
    assert!(session.was_connected(&credentials));
    assert_eq!(*store.trace.borrow(), vec![Trace::Save]);
    assert!(store.load(SERVER).unwrap().as_deref() == Some("synthetic-one"));
}

#[test]
fn failed_clear_still_revokes_memory_and_preserves_each_entrypoints_notifications() {
    for action in ["cookie", "logout", "unauthorized"] {
        let (mut session, store, effects) = fixture(Some("synthetic-one"));
        let credentials = session.credentials();
        store.state.fail_clear.set(true);
        let result = match action {
            "cookie" => session.apply_cookie(&credentials, CookieUpdate::Clear, &effects),
            "logout" => session.clear(&effects),
            _ => session.invalidate(&credentials, &effects),
        };
        assert!(result.is_err());
        assert!(session.credentials().token().is_none());
        assert_eq!(session.connection(), ConnectionStatus::Offline);
        assert!(session.with_current(&credentials, || ()).is_none());
        let connection = Trace::Event(SessionEvent::Connection(ConnectionStatus::Offline));
        let reconnect = Trace::Event(SessionEvent::Reconnect);
        let mut expected = if action == "cookie" {
            vec![Trace::Clear, connection, reconnect]
        } else {
            vec![Trace::Clear, reconnect, connection]
        };
        if action == "unauthorized" {
            expected.push(Trace::Event(SessionEvent::Unauthorized));
        }
        assert_eq!(*store.trace.borrow(), expected);
        store.trace.borrow_mut().clear();
        session
            .apply_cookie(
                &credentials,
                CookieUpdate::Set("stale-response".into()),
                &effects,
            )
            .unwrap();
        assert!(store.trace.borrow().is_empty());
        assert!(!session.credentials().can_connect());
    }
}

#[test]
fn delayed_unauthorized_status_and_events_cannot_affect_a_new_session() {
    let (mut session, store, effects) = fixture(Some("synthetic-one"));
    let old = session.credentials();
    session.clear(&effects).unwrap();
    session
        .apply_cookie(
            &session.credentials(),
            CookieUpdate::Set("synthetic-two".into()),
            &effects,
        )
        .unwrap();
    let current = session.credentials();
    session.set_connection(&current, ConnectionStatus::Connected, &effects);
    store.trace.borrow_mut().clear();
    session.invalidate(&old, &effects).unwrap();
    session
        .apply_cookie(&old, CookieUpdate::Clear, &effects)
        .unwrap();
    session.set_connection(&old, ConnectionStatus::Offline, &effects);
    let mut delivered = false;
    assert!(session.with_current(&old, || delivered = true).is_none());
    assert!(!delivered);
    assert!(session
        .with_current(&current, || delivered = true)
        .is_some());
    assert!(delivered);
    assert!(session.was_connected(&current));
    assert!(!session.was_connected(&old));
    assert!(store.trace.borrow().is_empty());
    assert!(session.credentials().token() == Some("synthetic-two"));
}

#[test]
fn connection_changes_are_deduplicated_without_clearing_credentials() {
    let (mut session, store, effects) = fixture(Some("synthetic-one"));
    let credentials = session.credentials();
    for status in [
        ConnectionStatus::Connecting,
        ConnectionStatus::Connecting,
        ConnectionStatus::Connected,
        ConnectionStatus::Offline,
    ] {
        session.set_connection(&credentials, status, &effects);
    }
    assert_eq!(
        *store.trace.borrow(),
        vec![
            Trace::Event(SessionEvent::Connection(ConnectionStatus::Connecting)),
            Trace::Event(SessionEvent::Connection(ConnectionStatus::Connected)),
            Trace::Event(SessionEvent::Connection(ConnectionStatus::Offline)),
        ]
    );
    assert!(session.credentials().can_connect());
    assert!(session.with_current(&credentials, || ()).is_some());
}

#[test]
fn server_switch_clears_credentials_and_saves_config_before_accepting_the_new_server() {
    let (mut session, store, effects) = fixture(Some("synthetic-one"));
    let old = session.credentials();
    let mut saved_url = String::new();
    session
        .switch_server(
            " https://TWO.example/base/ ",
            |url| {
                store.trace.borrow_mut().push(Trace::Config);
                saved_url = url.into();
                Ok(())
            },
            &effects,
        )
        .unwrap();
    assert_eq!(saved_url, "https://two.example/base");
    assert_eq!(session.credentials().server_url(), saved_url);
    assert_eq!(
        *store.trace.borrow(),
        vec![
            Trace::Event(SessionEvent::Reconnect),
            Trace::Event(SessionEvent::Connection(ConnectionStatus::Offline)),
            Trace::Clear,
            Trace::Config,
        ]
    );
    assert!(session.with_current(&old, || ()).is_none());
    assert!(!session.credentials().can_connect());
    session
        .apply_cookie(
            &session.credentials(),
            CookieUpdate::Set("synthetic-two".into()),
            &effects,
        )
        .unwrap();
    assert!(store.load(SERVER).unwrap().is_none());
    assert!(store.load(&saved_url).unwrap().as_deref() == Some("synthetic-two"));
}

#[test]
fn failed_server_switch_keeps_the_old_address_but_revokes_inflight_credentials() {
    for failure in ["clear", "config"] {
        let (mut session, store, effects) = fixture(Some("synthetic-one"));
        let old = session.credentials();
        store.state.fail_clear.set(failure == "clear");
        let result = session.switch_server(
            "https://two.example",
            |_| {
                store.trace.borrow_mut().push(Trace::Config);
                Err("Synthetic config failure".into())
            },
            &effects,
        );
        assert!(result.is_err());
        assert_eq!(session.credentials().server_url(), SERVER);
        assert!(session.credentials().token().is_none());
        assert_eq!(session.connection(), ConnectionStatus::Offline);
        assert!(session.with_current(&old, || ()).is_none());
        let mut expected = vec![
            Trace::Event(SessionEvent::Reconnect),
            Trace::Event(SessionEvent::Connection(ConnectionStatus::Offline)),
            Trace::Clear,
        ];
        if failure == "config" {
            expected.push(Trace::Config);
        }
        assert_eq!(*store.trace.borrow(), expected);
    }
}

#[test]
fn invalid_and_unchanged_addresses_do_not_touch_the_current_session() {
    let (mut session, store, effects) = fixture(Some("synthetic-one"));
    let credentials = session.credentials();
    assert!(session
        .switch_server("javascript:invalid", |_| panic!("must not save"), &effects)
        .is_err());
    session
        .switch_server(
            "https://one.example/",
            |_| panic!("must not save"),
            &effects,
        )
        .unwrap();
    assert!(session.with_current(&credentials, || ()).is_some());
    assert!(store.trace.borrow().is_empty());
}

#[test]
fn unreadable_persistence_recovers_by_clearing_and_reports_failed_recovery() {
    let store = MemoryStore::default();
    store.state.fail_load.set(true);
    let session = WindowsSession::load(SERVER, store.clone()).unwrap();
    assert!(!session.credentials().can_connect());
    assert_eq!(*store.trace.borrow(), vec![Trace::Load, Trace::Clear]);
    store.state.fail_clear.set(true);
    assert!(WindowsSession::load(SERVER, store).is_err());
}

#[cfg(windows)]
#[test]
fn complete_session_lifecycle_uses_the_real_dpapi_adapter() {
    use crate::config::{tests::TestDir, SessionStore};
    let dir = TestDir::new();
    let effects = RecordedEffects(Rc::default());
    let mut session = WindowsSession::load(SERVER, SessionStore::new(&dir.0)).unwrap();
    session
        .apply_cookie(
            &session.credentials(),
            CookieUpdate::Set("synthetic-persisted".into()),
            &effects,
        )
        .unwrap();
    let mut restored = WindowsSession::load(SERVER, SessionStore::new(&dir.0)).unwrap();
    assert!(restored.credentials().token() == Some("synthetic-persisted"));
    restored
        .invalidate(&restored.credentials(), &effects)
        .unwrap();
    assert!(!WindowsSession::load(SERVER, SessionStore::new(&dir.0))
        .unwrap()
        .credentials()
        .can_connect());
}
