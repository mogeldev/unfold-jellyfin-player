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

/// What the Quick Connect addresses answer: 401 = switched off, 404 = the code has expired (after 10 minutes)
fn quick_err(e: AppError) -> AppError {
    match e {
        AppError::Code("auth", _) => AppError::code("quick_off"),
        AppError::Code("server_error", p) if p["code"] == 404 => AppError::code("quick_expired"),
        e => e,
    }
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
        self.sign_in("/Users/AuthenticateByName", json!({"Username": user, "Pw": password})).map(|_| ())
    }

    /// Quick Connect: (code to show, secret to ask with)
    pub fn quick_start(&self) -> Res<(String, String)> {
        let r = self.req("POST", "/QuickConnect/Initiate", None).map_err(quick_err)?;
        match (r["Code"].as_str(), r["Secret"].as_str()) {
            (Some(code), Some(secret)) => Ok((code.into(), secret.into())),
            _ => Err(AppError::code("quick_off")),
        }
    }

    /// Signs in once the code has been entered elsewhere and returns the user name; None = not yet
    pub fn quick_poll(&mut self, secret: &str) -> Res<Option<String>> {
        let r = self.req("GET", &format!("/QuickConnect/Connect?secret={secret}"), None).map_err(quick_err)?;
        if r["Authenticated"] != true {
            return Ok(None);
        }
        self.sign_in("/Users/AuthenticateWithQuickConnect", json!({"Secret": secret})).map(Some)
    }

    /// Takes over token and user id, returns the user name
    fn sign_in(&mut self, path: &str, body: Value) -> Res<String> {
        let r = self.req("POST", path, Some(body))?;
        let text = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(String::from);
        let (Some(token), Some(user_id)) = (text(&r["AccessToken"]), text(&r["User"]["Id"])) else {
            return Err(AppError::code("auth"));
        };
        (self.token, self.user_id) = (Some(token), user_id);
        Ok(text(&r["User"]["Name"]).unwrap_or_default())
    }

    pub fn logout(&self) {
        let _ = self.req("POST", "/Sessions/Logout", None);
    }

    /// kind: "" (start), "Progress" or "Stopped"; info: the report without position and pause (web/webapi.js).
    /// Reporting must never disturb playback, so errors are dropped.
    pub fn report(&self, kind: &str, info: &Value, pos_s: f64, paused: bool) {
        let mut body = info.clone();
        body["PositionTicks"] = json!((pos_s * TICKS) as i64);
        body["IsPaused"] = json!(paused);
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

    /// Answers one request per entry (status, body) and returns the request lines.
    fn serve(answers: Vec<(u16, &'static str)>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        use std::io::{Read, Write};
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = l.local_addr().unwrap().to_string();
        let t = std::thread::spawn(move || {
            answers.into_iter().map(|(status, body)| {
                let (mut s, _) = l.accept().unwrap();
                let mut buf = [0; 4096];
                let n = s.read(&mut buf).unwrap();
                write!(s, "HTTP/1.1 {status} X\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
                // a request body may still be on its way: closing now would reset the connection
                let _ = s.shutdown(std::net::Shutdown::Write);
                let _ = s.set_read_timeout(Some(Duration::from_secs(1)));
                let _ = s.read(&mut [0; 4096]);
                String::from_utf8_lossy(&buf[..n]).lines().next().unwrap_or("").to_string()
            }).collect()
        });
        (addr, t)
    }

    #[test]
    fn quick_connect() {
        let (addr, t) = serve(vec![
            (200, r#"{"Code":"123456","Secret":"s3"}"#),
            (200, r#"{"Authenticated":false}"#),
            (200, r#"{"Authenticated":true}"#),
            (200, r#"{"AccessToken":"tok","User":{"Id":"u1","Name":"Me"}}"#),
            (404, ""),
            (401, ""),
        ]);
        let mut jf = Jellyfin::new(&addr, "d", None, "").unwrap();
        let (code, secret) = jf.quick_start().unwrap();
        assert_eq!((code.as_str(), secret.as_str()), ("123456", "s3"));
        assert_eq!(jf.quick_poll(&secret).unwrap(), None);
        assert_eq!(jf.quick_poll(&secret).unwrap().as_deref(), Some("Me"));
        assert_eq!((jf.token.as_deref(), jf.user_id.as_str()), (Some("tok"), "u1"));
        assert!(matches!(jf.quick_poll(&secret), Err(AppError::Code("quick_expired", _))));
        assert!(matches!(jf.quick_start(), Err(AppError::Code("quick_off", _))));
        let lines = t.join().unwrap();
        assert_eq!(lines[0], "POST /QuickConnect/Initiate HTTP/1.1");
        assert_eq!(lines[1], "GET /QuickConnect/Connect?secret=s3 HTTP/1.1");
        assert_eq!(lines[3], "POST /Users/AuthenticateWithQuickConnect HTTP/1.1");
    }
}
