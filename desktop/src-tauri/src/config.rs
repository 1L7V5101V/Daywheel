use serde::{Deserialize, Serialize};
use std::{fs, io::ErrorKind, path::Path, path::PathBuf};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowMode {
    Display,
    #[default]
    Interactive,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConnectionStatus {
    Connected,
    Connecting,
    #[default]
    Offline,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct DesktopConfig {
    pub server_url: String,
    pub mode: WindowMode,
    pub opacity: f64,
    pub always_on_top: bool,
    pub autostart: bool,
    pub shortcut: String,
    pub window_x: Option<i32>,
    pub window_y: Option<i32>,
    pub window_width: f64,
    pub window_height: f64,
}

pub fn resolve_default_server_url(raw: Option<&str>) -> String {
    raw.and_then(|value| crate::bridge::normalize_server_url(value).ok())
        .unwrap_or_default()
}

pub fn default_server_url() -> String {
    resolve_default_server_url(option_env!("DAYWHEEL_DEFAULT_SERVER_URL"))
}

impl Default for DesktopConfig {
    fn default() -> Self {
        Self {
            server_url: default_server_url(),
            mode: WindowMode::Interactive,
            opacity: 0.88,
            always_on_top: false,
            autostart: false,
            shortcut: "Ctrl+Shift+D".into(),
            window_x: None,
            window_y: None,
            window_width: 340.0,
            window_height: 540.0,
        }
    }
}

impl DesktopConfig {
    pub fn load(dir: &Path) -> Result<Self, String> {
        let bytes = match fs::read(dir.join("desktop_config.json")) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Self::default()),
            Err(_) => return Err("Could not read desktop configuration".into()),
        };
        let mut config: Self = serde_json::from_slice(&bytes)
            .map_err(|_| "Invalid desktop configuration".to_string())?;
        config.server_url = crate::bridge::normalize_server_url(&config.server_url)?;
        if config.server_url.is_empty() {
            config.server_url = default_server_url();
        }
        if !config.opacity.is_finite() {
            return Err("Invalid window opacity".into());
        }
        config.opacity = config.opacity.clamp(0.35, 1.0);
        if !config.window_width.is_finite() || !config.window_height.is_finite() {
            return Err("Invalid window size".into());
        }
        config.window_width = config.window_width.max(300.0);
        config.window_height = config.window_height.max(420.0);
        Ok(config)
    }

    pub fn save(&self, dir: &Path) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|_| "Could not create configuration directory")?;
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|_| "Could not serialize desktop configuration")?;
        fs::write(dir.join("desktop_config.json"), bytes)
            .map_err(|_| "Could not save desktop configuration".into())
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopState {
    pub server_url: String,
    pub mode: WindowMode,
    pub opacity: f64,
    pub always_on_top: bool,
    pub autostart: bool,
    pub shortcut: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shortcut_error: Option<String>,
    pub connection_status: ConnectionStatus,
}

impl DesktopState {
    pub fn from_config(
        config: &DesktopConfig,
        connection_status: ConnectionStatus,
        shortcut_error: Option<&str>,
    ) -> Self {
        Self {
            server_url: config.server_url.clone(),
            mode: config.mode,
            opacity: config.opacity,
            always_on_top: config.always_on_top,
            autostart: config.autostart,
            shortcut: config.shortcut.clone(),
            shortcut_error: shortcut_error.map(str::to_owned),
            connection_status,
        }
    }
}

// No Debug implementation: an envelope must never appear in diagnostic output.
#[derive(Serialize, Deserialize)]
struct SessionEnvelope {
    server_url: String,
    token: String,
}

pub struct SessionStore {
    path: PathBuf,
}

impl SessionStore {
    pub fn new(dir: &Path) -> Self {
        Self {
            path: dir.join("session.bin"),
        }
    }

    pub fn load(&self, server_url: &str) -> Result<Option<String>, String> {
        let encrypted = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("Could not read encrypted session".into()),
        };
        let plaintext = decrypt_session(&encrypted)?;
        let session: SessionEnvelope = serde_json::from_slice(&plaintext)
            .map_err(|_| "Invalid encrypted session".to_string())?;
        if session.server_url != server_url || !crate::bridge::valid_session_token(&session.token) {
            return Ok(None);
        }
        Ok(Some(session.token))
    }

    pub fn save(&self, server_url: &str, token: &str) -> Result<(), String> {
        if !crate::bridge::valid_session_token(token) {
            return Err("Invalid session token".into());
        }
        let envelope = SessionEnvelope {
            server_url: server_url.into(),
            token: token.into(),
        };
        let plaintext = serde_json::to_vec(&envelope).map_err(|_| "Could not encode session")?;
        // Encryption must succeed before opening any file. There is no plaintext fallback.
        let encrypted = encrypt_session(&plaintext)?;
        if let Some(dir) = self.path.parent() {
            fs::create_dir_all(dir).map_err(|_| "Could not create session directory")?;
        }
        fs::write(&self.path, encrypted).map_err(|_| "Could not save encrypted session".into())
    }

    pub fn clear(&self) -> Result<(), String> {
        match fs::remove_file(&self.path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Could not remove encrypted session".into()),
        }
    }
}

impl crate::session::SessionPersistence for SessionStore {
    fn load(&self, server_url: &str) -> Result<Option<String>, String> {
        SessionStore::load(self, server_url)
    }

    fn save(&self, server_url: &str, token: &str) -> Result<(), String> {
        SessionStore::save(self, server_url, token)
    }

    fn clear(&self) -> Result<(), String> {
        SessionStore::clear(self)
    }
}

#[cfg(windows)]
fn dpapi(input: &[u8], protect: bool) -> Result<Vec<u8>, String> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };

    if input.is_empty() || input.len() > u32::MAX as usize {
        return Err("Invalid DPAPI input length".into());
    }
    let source = CRYPT_INTEGER_BLOB {
        cbData: input.len() as u32,
        pbData: input.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: null_mut(),
    };
    // SAFETY: input lives through this call; output is allocated by DPAPI, copied
    // before release, and always released with LocalFree. UI is forbidden.
    unsafe {
        let success = if protect {
            CryptProtectData(
                &source,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        } else {
            CryptUnprotectData(
                &source,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        let result = if success == 0 || output.pbData.is_null() || output.cbData == 0 {
            Err("Windows DPAPI operation failed".into())
        } else {
            Ok(std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec())
        };
        if !output.pbData.is_null() {
            LocalFree(output.pbData.cast());
        }
        result
    }
}

pub fn encrypt_session(input: &[u8]) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    {
        dpapi(input, true)
    }
    #[cfg(not(windows))]
    {
        let _ = input;
        Err("Session persistence requires Windows DPAPI".into())
    }
}

pub fn decrypt_session(input: &[u8]) -> Result<Vec<u8>, String> {
    #[cfg(windows)]
    {
        dpapi(input, false)
    }
    #[cfg(not(windows))]
    {
        let _ = input;
        Err("Session persistence requires Windows DPAPI".into())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    pub(crate) struct TestDir(pub PathBuf);
    impl TestDir {
        pub fn new() -> Self {
            static SEQUENCE: AtomicU64 = AtomicU64::new(0);
            let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("target")
                .join(format!(
                    "config-test-{}-{}",
                    std::process::id(),
                    SEQUENCE.fetch_add(1, Ordering::Relaxed)
                ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn config_round_trip_and_defaults() {
        let dir = TestDir::new();
        assert_eq!(
            DesktopConfig::load(&dir.0).unwrap(),
            DesktopConfig::default()
        );
        let config = DesktopConfig {
            server_url: "https://example.com/daywheel".into(),
            mode: WindowMode::Display,
            opacity: 0.55,
            always_on_top: true,
            autostart: true,
            window_x: Some(-120),
            window_y: Some(180),
            window_width: 410.0,
            window_height: 620.0,
            ..DesktopConfig::default()
        };
        config.save(&dir.0).unwrap();
        assert_eq!(DesktopConfig::load(&dir.0).unwrap(), config);
        assert!(fs::read_to_string(dir.0.join("desktop_config.json"))
            .unwrap()
            .contains("server_url"));
    }

    #[test]
    fn invalid_config_is_reported_and_partial_config_gets_defaults() {
        let dir = TestDir::new();
        fs::write(dir.0.join("desktop_config.json"), "not json").unwrap();
        assert!(DesktopConfig::load(&dir.0).is_err());
        fs::write(dir.0.join("desktop_config.json"), r#"{"opacity":0.1}"#).unwrap();
        let config = DesktopConfig::load(&dir.0).unwrap();
        assert_eq!(config.opacity, 0.35);
        assert_eq!(config.shortcut, "Ctrl+Shift+D");
    }

    #[test]
    fn state_serializes_exact_bridge_fields() {
        let state = DesktopState::from_config(
            &DesktopConfig::default(),
            ConnectionStatus::Connecting,
            None,
        );
        assert_eq!(
            serde_json::to_value(&state).unwrap(),
            serde_json::json!({
                "serverUrl":"", "mode":"interactive", "opacity":0.88, "alwaysOnTop":false,
                "autostart":false, "shortcut":"Ctrl+Shift+D", "connectionStatus":"connecting"
            })
        );
        let state = DesktopState::from_config(
            &DesktopConfig::default(),
            ConnectionStatus::Connecting,
            Some("Shortcut unavailable"),
        );
        assert_eq!(
            serde_json::to_value(state).unwrap()["shortcutError"],
            "Shortcut unavailable"
        );
    }

    #[test]
    fn dpapi_rejects_empty_and_invalid_ciphertext() {
        assert!(encrypt_session(&[]).is_err());
        assert!(decrypt_session(&[]).is_err());
        assert!(decrypt_session(b"invalid ciphertext").is_err());
    }

    #[cfg(windows)]
    #[test]
    fn dpapi_round_trip_and_tamper() {
        let input = b"synthetic unit-test session";
        let encrypted = encrypt_session(input).unwrap();
        assert!(encrypted != input);
        assert!(decrypt_session(&encrypted).unwrap() == input);
        let mut damaged = encrypted;
        let last = damaged.len() - 1;
        damaged[last] ^= 0xff;
        assert!(decrypt_session(&damaged).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn encrypted_session_is_bound_to_server_and_can_be_cleared() {
        let dir = TestDir::new();
        let store = SessionStore::new(&dir.0);
        assert!(store.load("https://a.example").unwrap().is_none());
        let token = "synthetic-test-token";
        store.save("https://a.example", token).unwrap();
        let bytes = fs::read(dir.0.join("session.bin")).unwrap();
        assert!(!bytes
            .windows(token.len())
            .any(|window| window == token.as_bytes()));
        assert!(store.load("https://a.example").unwrap().as_deref() == Some(token));
        assert!(store.load("https://b.example").unwrap().is_none());
        store.clear().unwrap();
        store.clear().unwrap();
        assert!(store.load("https://a.example").unwrap().is_none());
    }

    #[test]
    fn resolves_optional_build_time_default_server_url() {
        assert_eq!(resolve_default_server_url(None), "");
        assert_eq!(resolve_default_server_url(Some("   ")), "");
        assert_eq!(resolve_default_server_url(Some("ftp://invalid.example")), "");
        assert_eq!(
            resolve_default_server_url(Some("https://example.com/")),
            "https://example.com"
        );
    }
}
