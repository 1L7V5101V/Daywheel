use crate::{config::ConnectionStatus, AppState, Credentials};
use reqwest::{header, Method};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, sync::Arc, time::SystemTime};
use tauri::AppHandle;
use url::Url;

pub fn normalize_server_url(raw: &str) -> Result<String, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(String::new());
    }
    let invalid =
        || "Server URL must be HTTP(S), without credentials, query or fragment".to_string();
    if raw.contains('\\') || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(invalid());
    }
    let url = Url::parse(raw).map_err(|_| invalid())?;
    let authority = raw
        .split_once("://")
        .ok_or_else(invalid)?
        .1
        .split('/')
        .next()
        .unwrap_or("");
    if authority.is_empty()
        || !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || authority.contains('@')
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

pub fn validate_api_path(path: &str) -> Result<&str, String> {
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains('\\')
        || path.contains('#')
        || path.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Invalid API path".into());
    }
    // URL parsers normalize dot segments, including %2e. Reject them before
    // concatenation so requests cannot leave the configured /api/v1 prefix.
    for segment in path.split('?').next().unwrap_or("").split('/') {
        let lower = segment.to_ascii_lowercase();
        if lower.contains("%2f") || lower.contains("%5c") || lower.contains("%25") {
            return Err("Invalid API path".into());
        }
        let dots = lower.replace("%2e", ".");
        if matches!(dots.as_str(), "." | "..") {
            return Err("Invalid API path".into());
        }
    }
    Ok(path)
}

pub(crate) fn valid_session_token(token: &str) -> bool {
    !token.is_empty()
        && token.bytes().all(|byte| {
            matches!(byte,
                0x21 | 0x23..=0x2b | 0x2d..=0x3a | 0x3c..=0x5b | 0x5d..=0x7e
            )
        })
}

// Deliberately no Debug: Set contains a credential.
#[derive(PartialEq, Eq)]
pub enum CookieUpdate {
    NoChange,
    Set(String),
    Clear,
}

pub fn extract_session_cookie_update(set_cookie_headers: &[&str]) -> CookieUpdate {
    let mut update = CookieUpdate::NoChange;
    for value in set_cookie_headers {
        let mut parts = value.split(';');
        let Some((name, token)) = parts.next().and_then(|part| part.split_once('=')) else {
            continue;
        };
        if name.trim() != "daywheel_session" {
            continue;
        }
        let token = token.trim();
        let mut max_age = None;
        let mut expired = false;
        for part in parts {
            let Some((name, value)) = part.trim().split_once('=') else {
                continue;
            };
            if name.trim().eq_ignore_ascii_case("max-age") {
                max_age = value.trim().parse::<i64>().ok();
            } else if name.trim().eq_ignore_ascii_case("expires") {
                expired = httpdate::parse_http_date(value.trim())
                    .map(|expires| expires <= SystemTime::now())
                    .unwrap_or(false);
            }
        }
        update = if token.is_empty() || max_age.map(|age| age <= 0).unwrap_or(expired) {
            CookieUpdate::Clear
        } else if valid_session_token(token) {
            CookieUpdate::Set(token.into())
        } else {
            CookieUpdate::NoChange
        };
    }
    update
}

#[derive(Deserialize, Serialize)]
pub struct ApiRequest {
    pub path: String,
    pub method: String,
    pub headers: Option<BTreeMap<String, String>>,
    pub body: Option<String>,
}

#[derive(Deserialize, Serialize)]
pub struct ApiReply {
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers: Option<BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

impl ApiReply {
    fn offline() -> Self {
        Self {
            status: 0,
            headers: None,
            body: None,
        }
    }
}

pub(crate) fn is_login_endpoint(path: &str) -> bool {
    let path = path.split('?').next().unwrap_or(path);
    path.starts_with("/auth/login") || path == "/auth/password" || path.starts_with("/auth/totp/")
}

fn may_forward_header(name: &header::HeaderName) -> bool {
    !matches!(
        name.as_str(),
        "cookie"
            | "cookie2"
            | "set-cookie"
            | "host"
            | "content-length"
            | "connection"
            | "transfer-encoding"
            | "upgrade"
            | "proxy-authorization"
            | "proxy-connection"
    )
}

async fn network_failure(app: &AppHandle, state: &AppState, credentials: &Credentials) -> ApiReply {
    state
        .set_connection(app, credentials, ConnectionStatus::Offline)
        .await;
    ApiReply::offline()
}

pub async fn execute_api_request(
    app: &AppHandle,
    state: &Arc<AppState>,
    request: ApiRequest,
) -> Result<ApiReply, String> {
    validate_api_path(&request.path)?;
    let method =
        Method::from_bytes(request.method.as_bytes()).map_err(|_| "Invalid HTTP method")?;
    let credentials = state.credentials().await;
    if credentials.server_url.is_empty() {
        return Ok(network_failure(app, state, &credentials).await);
    }
    let url = format!("{}/api/v1{}", credentials.server_url, request.path);
    let mut outbound = state.client.request(method, url);
    for (name, value) in request.headers.unwrap_or_default() {
        let name = header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| "Invalid HTTP header name")?;
        if may_forward_header(&name) {
            let value =
                header::HeaderValue::from_str(&value).map_err(|_| "Invalid HTTP header value")?;
            outbound = outbound.header(name, value);
        }
    }
    if let Some(token) = &credentials.token {
        outbound = outbound.header(header::COOKIE, format!("daywheel_session={token}"));
    }
    if let Some(body) = request.body {
        outbound = outbound.body(body);
    }
    let response = match outbound.send().await {
        Ok(response) => response,
        Err(_) => return Ok(network_failure(app, state, &credentials).await),
    };
    let status = response.status().as_u16();
    let cookies: Vec<&str> = response
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .collect();
    let update = extract_session_cookie_update(&cookies);
    let headers = response
        .headers()
        .iter()
        // Preserve the HttpOnly boundary: JS never sees a session Set-Cookie.
        .filter(|(name, _)| !matches!(name.as_str(), "set-cookie" | "set-cookie2"))
        .filter_map(|(name, value)| {
            value
                .to_str()
                .ok()
                .map(|value| (name.to_string(), value.to_owned()))
        })
        .collect();

    if status == 401 && !is_login_endpoint(&request.path) {
        state.invalidate_session(app, &credentials).await?;
    } else {
        state.apply_cookie_update(app, &credentials, update).await?;
    }
    let body = match response.text().await {
        Ok(body) => body,
        Err(_) => return Ok(network_failure(app, state, &credentials).await),
    };
    Ok(ApiReply {
        status,
        headers: Some(headers),
        body: Some(body),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_server_urls() {
        for (raw, expected) in [
            ("", ""),
            ("  ", ""),
            (" http://localhost:8000/// ", "http://localhost:8000"),
            ("https://EXAMPLE.com/base/", "https://example.com/base"),
            ("http://[::1]:8000/", "http://[::1]:8000"),
        ] {
            assert_eq!(normalize_server_url(raw).unwrap(), expected);
        }
    }

    #[test]
    fn rejects_malicious_server_urls() {
        for raw in [
            "ftp://example.com",
            "javascript:alert(1)",
            "//example.com",
            "https:example.com",
            "https:///example.com",
            "https://user@example.com",
            "https://user:password@example.com",
            "https://@example.com",
            "https://example.com?secret=1",
            "https://example.com?",
            "https://example.com#",
            "https://example.com/#x",
            "https://example.com\\@evil.com",
            "https://exa mple.com",
            "https://example.com/\npath",
        ] {
            assert!(normalize_server_url(raw).is_err(), "accepted {raw}");
        }
    }

    #[test]
    fn validates_relative_api_paths_and_rejects_traversal() {
        for path in [
            "/",
            "/auth/login",
            "/calendar?from=2026-11-30&to=2026-12-01",
            "/data/export?name=a%20b",
            "/items/a.b",
        ] {
            assert_eq!(validate_api_path(path).unwrap(), path);
        }
        for path in [
            "",
            "auth/login",
            "https://evil.com",
            "//evil.com",
            "/\\evil.com",
            "/x\r\nCookie:x",
            "/../auth",
            "/%2e%2E/auth",
            "/.%2e/auth",
            "/a/./b",
            "/%2f%2fevil.com",
            "/%5cadmin",
            "/%252e%252e/admin",
            "/x#fragment",
            "/ x",
        ] {
            assert!(validate_api_path(path).is_err(), "accepted {path}");
        }
    }

    #[test]
    fn session_cookie_set_clear_and_unrelated_headers() {
        assert!(matches!(
            extract_session_cookie_update(&[]),
            CookieUpdate::NoChange
        ));
        assert!(matches!(
            extract_session_cookie_update(&["other=abc; Max-Age=0"]),
            CookieUpdate::NoChange
        ));
        assert!(
            matches!(extract_session_cookie_update(&["daywheel_session=test-token; HttpOnly; Secure; Path=/"]), CookieUpdate::Set(token) if token == "test-token")
        );
        for cookie in [
            "daywheel_session=; Path=/",
            "daywheel_session=value; Max-Age=0",
            "daywheel_session=value; mAx-AgE = 0",
            "daywheel_session=value; Max-Age=-1",
            "daywheel_session=value; eXpIrEs=Thu, 01 Jan 1970 00:00:00 GMT",
        ] {
            assert!(matches!(
                extract_session_cookie_update(&[cookie]),
                CookieUpdate::Clear
            ));
        }
        assert!(matches!(
            extract_session_cookie_update(&[
                "daywheel_session=x; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=60"
            ]),
            CookieUpdate::Set(_)
        ));
        assert!(matches!(
            extract_session_cookie_update(&[
                "daywheel_session=x; Expires=Thu, 01 Jan 2099 00:00:00 GMT"
            ]),
            CookieUpdate::Set(_)
        ));
        assert!(matches!(
            extract_session_cookie_update(&["daywheel_session=x", "daywheel_session=; Max-Age=0"]),
            CookieUpdate::Clear
        ));
        assert!(matches!(
            extract_session_cookie_update(&["daywheel_session=bad\r\nvalue"]),
            CookieUpdate::NoChange
        ));
    }

    #[test]
    fn auth_failure_exceptions_and_cookie_header_protection() {
        for path in [
            "/auth/login",
            "/auth/login/totp",
            "/auth/password",
            "/auth/totp/verify?step=2",
        ] {
            assert!(is_login_endpoint(path));
        }
        for path in [
            "/auth/me",
            "/auth/logout",
            "/timewheel",
            "/auth/password-reset",
        ] {
            assert!(!is_login_endpoint(path));
        }
        assert!(!may_forward_header(&header::COOKIE));
        assert!(!may_forward_header(&header::HOST));
        assert!(may_forward_header(&header::CONTENT_TYPE));
    }

    #[test]
    fn api_shapes_match_javascript_contract() {
        let request: ApiRequest = serde_json::from_value(serde_json::json!({
            "path":"/auth/login", "method":"POST", "headers":{"content-type":"application/json"}, "body":"{}"
        })).unwrap();
        assert_eq!(request.path, "/auth/login");
        let minimal: ApiRequest =
            serde_json::from_str(r#"{"path":"/auth/me","method":"GET"}"#).unwrap();
        assert!(minimal.body.is_none() && minimal.headers.is_none());
        assert_eq!(
            serde_json::to_value(ApiReply::offline()).unwrap(),
            serde_json::json!({"status":0})
        );
        assert_eq!(
            serde_json::to_value(ApiReply {
                status: 204,
                headers: None,
                body: None
            })
            .unwrap()["status"],
            204
        );
    }
}
