use crate::{bridge::normalize_server_url, config::ConnectionStatus, AppState, Credentials};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, Emitter};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};

pub fn build_ws_url(server_url: &str) -> Result<String, String> {
    let server_url = normalize_server_url(server_url)?;
    if server_url.is_empty() {
        return Err("Configure a server URL first".into());
    }
    let mut url =
        url::Url::parse(&format!("{server_url}/api/v1/ws")).map_err(|_| "Invalid WebSocket URL")?;
    let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
    url.set_scheme(scheme)
        .map_err(|_| "Invalid WebSocket URL scheme")?;
    Ok(url.into())
}

pub fn reconnect_delay_ms(attempt: u32) -> u64 {
    (1000 * (1_u64 << attempt.min(5))).min(30_000)
}

#[derive(Debug, PartialEq)]
pub enum RealtimeMessage {
    Pong,
    SyncChanged(Value),
    Reminder {
        title: String,
        body: String,
        raw: Value,
    },
}

pub fn parse_realtime_message(text: &str) -> Option<RealtimeMessage> {
    let raw: Value = serde_json::from_str(text).ok()?;
    match raw.get("type")?.as_str()? {
        "pong" => Some(RealtimeMessage::Pong),
        "sync.changed" if raw.get("module")?.is_string() => Some(RealtimeMessage::SyncChanged(raw)),
        "notification.reminder" => Some(RealtimeMessage::Reminder {
            title: raw.get("title")?.as_str()?.into(),
            body: raw.get("body")?.as_str()?.into(),
            raw,
        }),
        _ => None,
    }
}

pub(crate) fn show_reminder(app: &AppHandle, title: &str, body: &str) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title)
        .body(body)
        .show()
        .map_err(|_| "Could not show native reminder".into())
}

enum SocketEnd {
    Disconnected,
    Unauthorized,
}

async fn connect_and_listen(
    app: &AppHandle,
    state: &AppState,
    credentials: &Credentials,
) -> SocketEnd {
    let request = (|| {
        let mut request = build_ws_url(&credentials.server_url)
            .ok()?
            .into_client_request()
            .ok()?;
        let token = credentials.token.as_deref()?;
        let cookie = http::HeaderValue::from_str(&format!("daywheel_session={token}")).ok()?;
        request.headers_mut().insert(http::header::COOKIE, cookie);
        Some(request)
    })();
    let Some(request) = request else {
        return SocketEnd::Disconnected;
    };
    let connected = tokio::time::timeout(
        Duration::from_secs(20),
        tokio_tungstenite::connect_async(request),
    )
    .await;
    let (mut socket, _) = match connected {
        Ok(Ok(connected)) => connected,
        Ok(Err(tokio_tungstenite::tungstenite::Error::Http(response)))
            if response.status() == 401 =>
        {
            return SocketEnd::Unauthorized;
        }
        _ => return SocketEnd::Disconnected,
    };
    state
        .set_connection(app, credentials, ConnectionStatus::Connected)
        .await;
    let period = Duration::from_secs(30);
    let mut heartbeat = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut awaiting_pong = false;
    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if awaiting_pong { return SocketEnd::Disconnected; }
                if !matches!(tokio::time::timeout(period, socket.send(Message::Text(r#"{"type":"ping"}"#.into()))).await, Ok(Ok(()))) {
                    return SocketEnd::Disconnected;
                }
                awaiting_pong = true;
            }
            message = socket.next() => {
                match message {
                    Some(Ok(Message::Text(text))) => {
                        match parse_realtime_message(&text) {
                            Some(RealtimeMessage::Pong) => awaiting_pong = false,
                            Some(event) => {
                                // Hold the state lock while emitting to reject events from
                                // sockets invalidated by a server switch or logout.
                                let current = state.inner.lock().await;
                                if !credentials.matches(&current) { return SocketEnd::Disconnected; }
                                match event {
                                    RealtimeMessage::SyncChanged(raw) => { let _ = app.emit("daywheel://realtime", raw); }
                                    RealtimeMessage::Reminder { title, body, raw } => {
                                        let _ = app.emit("daywheel://realtime", raw);
                                        let _ = show_reminder(app, &title, &body);
                                    }
                                    RealtimeMessage::Pong => {}
                                }
                            }
                            None => {}
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if !matches!(tokio::time::timeout(period, socket.send(Message::Pong(payload))).await, Ok(Ok(()))) { return SocketEnd::Disconnected; }
                    }
                    Some(Ok(Message::Close(frame))) => {
                        return if frame.is_some_and(|frame| u16::from(frame.code) == 4401) {
                            SocketEnd::Unauthorized
                        } else { SocketEnd::Disconnected };
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) | None => return SocketEnd::Disconnected,
                }
            }
        }
    }
}

pub(crate) async fn run(app: AppHandle, state: Arc<AppState>, mut changes: watch::Receiver<u64>) {
    let mut attempt = 0_u32;
    loop {
        // Mark before taking the snapshot: changes during snapshot/connect are
        // retained by watch and cancel the entire connection future, including sends.
        changes.borrow_and_update();
        let credentials = state.credentials().await;
        if !credentials.can_connect() {
            state
                .set_connection(&app, &credentials, ConnectionStatus::Offline)
                .await;
            if changes.changed().await.is_err() {
                return;
            }
            attempt = 0;
            continue;
        }
        state
            .set_connection(&app, &credentials, ConnectionStatus::Connecting)
            .await;
        let end = tokio::select! {
            biased;
            changed = changes.changed() => {
                if changed.is_err() { return; }
                attempt = 0;
                continue;
            }
            end = connect_and_listen(&app, &state, &credentials) => end,
        };
        if matches!(end, SocketEnd::Unauthorized) {
            // In-memory clearing always runs, even if deleting a file fails.
            let _ = state.invalidate_session(&app, &credentials).await;
            attempt = 0;
            continue;
        }
        // A successful connection resets backoff, including heartbeat failures.
        {
            let current = state.inner.lock().await;
            if credentials.matches(&current) && current.connection == ConnectionStatus::Connected {
                attempt = 0;
            }
        }
        state
            .set_connection(&app, &credentials, ConnectionStatus::Offline)
            .await;
        let delay = Duration::from_millis(reconnect_delay_ms(attempt));
        attempt = attempt.saturating_add(1);
        tokio::select! {
            biased;
            changed = changes.changed() => {
                if changed.is_err() { return; }
                attempt = 0;
            }
            _ = tokio::time::sleep(delay) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn websocket_urls_preserve_base_path_and_port() {
        for (base, expected) in [
            ("http://localhost:8000", "ws://localhost:8000/api/v1/ws"),
            ("https://example.com/", "wss://example.com/api/v1/ws"),
            (
                "https://example.com/daywheel///",
                "wss://example.com/daywheel/api/v1/ws",
            ),
            ("http://[::1]:8000", "ws://[::1]:8000/api/v1/ws"),
        ] {
            assert_eq!(build_ws_url(base).unwrap(), expected);
        }
        for base in [
            "",
            "ftp://example.com",
            "https://user@example.com",
            "https://example.com?q=1",
        ] {
            assert!(build_ws_url(base).is_err());
        }
    }

    #[test]
    fn reconnect_backoff_is_capped_without_overflow() {
        let expected = [1000, 2000, 4000, 8000, 16000, 30000, 30000];
        for (attempt, expected) in expected.into_iter().enumerate() {
            assert_eq!(reconnect_delay_ms(attempt as u32), expected);
        }
        assert_eq!(reconnect_delay_ms(u32::MAX), 30_000);
    }

    #[test]
    fn parses_pong_and_sync_without_changing_payload() {
        assert_eq!(
            parse_realtime_message(r#"{"type":"pong"}"#),
            Some(RealtimeMessage::Pong)
        );
        let raw = serde_json::json!({"type":"sync.changed", "module":"calendar", "reason":"offline.replayed", "timestamp":"2026-11-30T00:00:00Z"});
        assert_eq!(
            parse_realtime_message(&raw.to_string()),
            Some(RealtimeMessage::SyncChanged(raw))
        );
    }

    #[test]
    fn reminder_preserves_all_fields_for_frontend() {
        let raw = serde_json::json!({
            "type":"notification.reminder", "title":"Daywheel", "body":"Meeting starts soon",
            "reminder_type":"calendar", "target_path":"/calendar", "timestamp":"2026-11-30T00:00:00Z",
            "reminder_id":"r1", "event_id":"e1", "occurrence_date":"2026-11-30", "snooze_options":[5,10]
        });
        assert_eq!(
            parse_realtime_message(&raw.to_string()),
            Some(RealtimeMessage::Reminder {
                title: "Daywheel".into(),
                body: "Meeting starts soon".into(),
                raw,
            })
        );
    }

    #[test]
    fn ignores_invalid_and_unknown_messages() {
        for text in [
            "not json",
            "null",
            "[]",
            "1",
            "{}",
            r#"{"type":"unknown"}"#,
            r#"{"type":"sync.changed"}"#,
            r#"{"type":"notification.reminder","title":"missing body"}"#,
            r#"{"type":"notification.reminder","title":1,"body":"bad title"}"#,
        ] {
            assert!(parse_realtime_message(text).is_none());
        }
    }
}
