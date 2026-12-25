//! Minimal Jellyfin client: sign-in, playback reports and the requests of web/webapi.js, which holds everything else
//! (queries, tracks, addresses) for Windows and Android. Auth header and reports modelled on JellyCon.
use serde_json::{Value, json};
use std::time::Duration;

pub const TICKS: f64 = 10_000_000.0; // Jellyfin ticks per second
const CLIENT: &str = "Unfold";
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Errors carry a code instead of text: the frontend translates it ('err_<code>' in web/locales/*.js).
#[derive(Debug)]
pub enum AppError {
    Code(&'static str, Value),
    Other(String),
}
pub type Res<T> = Result<T, AppError>;

impl AppError {
    pub fn code(c: &'static str) -> Self {
        AppError::Code(c, json!({}))
    }
}
impl From<String> for AppError {
    fn from(s: String) -> Self {
        AppError::Other(s)
    }
}

pub fn normalize(server: &str) -> Res<String> {
    let s = server.trim().trim_end_matches('/');
    if s.is_empty() {
        return Err(AppError::code("no_server"));
    }
    Ok(if s.contains("://") { s.to_string() } else { format!("http://{s}") })
}

#[derive(Clone)]
pub struct Jellyfin {
    pub server: String,
    pub device_id: String,
    pub token: Option<String>,
    pub user_id: String,
    agent: ureq::Agent,
}

impl Jellyfin {
    pub fn new(server: &str, device_id: &str, token: Option<String>, user_id: &str) -> Res<Self> {
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(15)))
            .http_status_as_error(false)
            // native-tls = Windows certificate store, like urllib did (self-signed CAs installed by the user work)
            .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).build())
            .build()
            .new_agent();
        Ok(Self { server: normalize(server)?, device_id: device_id.into(), token, user_id: user_id.into(), agent })
    }

    fn auth(&self) -> String {
        let h = format!(r#"MediaBrowser Client="{CLIENT}", Device="Desktop", DeviceId="{}", Version="{VERSION}""#, self.device_id);
        match &self.token {
            Some(t) => format!(r#"{h}, Token="{t}""#),
            None => h,
        }
    }

    /// Address of `path` on the signed-in server. Paths come from the page: without the leading '/' something like
    /// "@other.example/" would change the host and take the token with it.
    pub fn url(&self, path: &str) -> Res<String> {
        if !path.starts_with('/') {
            return Err(AppError::Other(format!("bad path: {path}")));
        }
        Ok(format!("{}{path}", self.server))
    }

    pub fn req(&self, method: &str, path: &str, body: Option<Value>) -> Res<Value> {
        let data = body.map(|b| b.to_string().into_bytes()).unwrap_or_default();
        let req = ureq::http::Request::builder()
            .method(method)
            .uri(self.url(path)?)
            .header("Authorization", self.auth())
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .body(data)
            .map_err(|e| AppError::Other(e.to_string()))?;
        let mut r = self.agent.run(req).map_err(|e| AppError::Code("unreachable", json!({"reason": e.to_string()})))?;
        let status = r.status().as_u16();
        if status == 401 {
            return Err(AppError::code("auth"));
        }
        if status >= 400 {
            return Err(AppError::Code("server_error", json!({"code": status})));
        }
        let raw = r
            .body_mut()
            .with_config()
            .limit(256 * 1024 * 1024) // big libraries: the default 10 MB limit is too small
            .read_to_string()
            .map_err(|e| AppError::Code("unreachable", json!({"reason": e.to_string()})))?;
        if raw.is_empty() {
            return Ok(Value::Null);
        }
        serde_json::from_str(&raw).map_err(|e| AppError::Other(format!("JSONDecodeError: {e}")))
    }

    // ---- Account ----
    pub fn login(&mut self, user: &str, password: &str) -> Res<()> {
        let r = self.req("POST", "/Users/AuthenticateByName", Some(json!({"Username": user, "Pw": password})))?;
        let text = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(String::from);
        let (Some(token), Some(user_id)) = (text(&r["AccessToken"]), text(&r["User"]["Id"])) else {
            return Err(AppError::code("auth"));
        };
        (self.token, self.user_id) = (Some(token), user_id);
        Ok(())
    }

    pub fn logout(&self) {
        let _ = self.req("POST", "/Sessions/Logout", None);
    }

    /// kind: "" (start), "Progress" or "Stopped"; info: the report without the position (web/webapi.js).
    /// Reporting must never disturb playback, so errors are dropped.
    pub fn report(&self, kind: &str, info: &Value, pos_s: f64) {
        let mut body = info.clone();
        body["PositionTicks"] = json!((pos_s * TICKS) as i64);
        let path = if kind.is_empty() { "/Sessions/Playing".to_string() } else { format!("/Sessions/Playing/{kind}") };
        let _ = self.req("POST", &path, Some(body));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses() {
        assert_eq!(normalize(" host:8096/ ").unwrap(), "http://host:8096");
        assert!(normalize("  ").is_err());
        let jf = Jellyfin::new("host:8096", "d", None, "u").unwrap();
        assert_eq!(jf.url("/Videos/1/stream?static=true").unwrap(), "http://host:8096/Videos/1/stream?static=true");
        assert!(jf.url("@other.example/x").is_err());
    }
}
