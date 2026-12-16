use crate::extensions::{Extensions, Server};
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, ACCEPT, CONTENT_TYPE},
    Client, Response,
};
use serde_json::{json, Value};
use std::{process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, Command},
    time::timeout,
};

const TIMEOUT: Duration = Duration::from_secs(10);
const CLEANUP_TIMEOUT: Duration = Duration::from_millis(250);
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
const TIMED_OUT: &str = "MCP 初始化超时";
const INVALID_RESPONSE: &str = "MCP 服务器未返回有效的初始化响应";
const TOO_LARGE: &str = "MCP 初始化响应过大";
const PROTOCOL_VERSION: &str = "2025-11-25";
const SESSION_HEADER: &str = "mcp-session-id";
const VERSION_HEADER: &str = "mcp-protocol-version";

pub async fn test(server: Server) -> Result<String, String> {
    let config = Extensions {
        servers: vec![server],
        ..Extensions::default()
    };
    config.validate()?;
    let server = &config.servers[0];
    if server.url.is_empty() {
        stdio(server, TIMEOUT).await
    } else {
        timeout(TIMEOUT, http(server))
            .await
            .map_err(|_| TIMED_OUT.to_owned())?
    }
}

fn initialize() -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": PROTOCOL_VERSION,
            "capabilities": {},
            "clientInfo": { "name": "Ply", "version": env!("CARGO_PKG_VERSION") }
        }
    })
}

fn initialized() -> Value {
    json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })
}

struct Peer {
    name: String,
    protocol: String,
}

fn initialize_reply(bytes: &[u8]) -> Result<Option<Peer>, String> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| INVALID_RESPONSE)?;
    if value["id"] != 1 || value.get("method").is_some() {
        return Ok(None);
    }
    if value["jsonrpc"] != "2.0" {
        return Err(INVALID_RESPONSE.into());
    }
    if let Some(error) = value.get("error") {
        let code = error["code"].as_i64().ok_or(INVALID_RESPONSE)?;
        return Err(format!("MCP 服务器拒绝初始化（错误代码 {code}）"));
    }
    let result = &value["result"];
    let protocol = result["protocolVersion"].as_str().ok_or(INVALID_RESPONSE)?;
    if !matches!(
        protocol,
        PROTOCOL_VERSION | "2025-06-18" | "2025-03-26" | "2024-11-05"
    ) {
        return Err("MCP 服务器使用了不兼容的协议版本".into());
    }
    let name = result["serverInfo"]["name"]
        .as_str()
        .filter(|name| !name.trim().is_empty())
        .ok_or(INVALID_RESPONSE)?;
    if !result["serverInfo"]["version"].is_string() || !result["capabilities"].is_object() {
        return Err(INVALID_RESPONSE.into());
    }
    Ok(Some(Peer {
        name: name.to_owned(),
        protocol: protocol.to_owned(),
    }))
}

async fn stdio(server: &Server, limit: Duration) -> Result<String, String> {
    let mut command = Command::new(&server.command);
    command
        .args(&server.args)
        .envs(&server.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    let mut child = ProbeChild::spawn(&mut command)?;
    let mut input = child.child.stdin.take().expect("piped stdin");
    let mut output = BufReader::new(child.child.stdout.take().expect("piped stdout"));
    let result = timeout(limit, async {
        let send_error = |_| "无法向 MCP 进程发送初始化消息";
        input
            .write_all(format!("{}\n", initialize()).as_bytes())
            .await
            .map_err(send_error)?;
        input.flush().await.map_err(send_error)?;
        let mut remaining = MAX_RESPONSE_BYTES;
        loop {
            let mut line = Vec::new();
            let count = (&mut output)
                .take(remaining as u64 + 1)
                .read_until(b'\n', &mut line)
                .await
                .map_err(|_| "读取 MCP 进程响应失败")?;
            if count == 0 {
                return Err("MCP 进程在初始化完成前已退出".into());
            }
            remaining = remaining.checked_sub(count).ok_or(TOO_LARGE)?;
            if line.last() != Some(&b'\n') {
                return Err(INVALID_RESPONSE.into());
            }
            if let Some(peer) = initialize_reply(&line)? {
                input
                    .write_all(format!("{}\n", initialized()).as_bytes())
                    .await
                    .map_err(send_error)?;
                input.flush().await.map_err(send_error)?;
                return Ok(peer.name);
            }
        }
    })
    .await
    .unwrap_or_else(|_| Err(TIMED_OUT.into()));
    // Signal EOF before forcibly closing the process and descendants.
    drop(input);
    drop(output);
    if result.is_ok() {
        let _ = timeout(CLEANUP_TIMEOUT, child.child.wait()).await;
    }
    child.terminate();
    let _ = timeout(CLEANUP_TIMEOUT, child.child.wait()).await;
    result
}

struct ProbeChild {
    child: Child,
    #[cfg(unix)]
    group: i32,
    #[cfg(windows)]
    job: Option<std::os::windows::io::OwnedHandle>,
    terminated: bool,
}

impl ProbeChild {
    fn spawn(command: &mut Command) -> Result<Self, String> {
        let child = command
            .spawn()
            .map_err(|error| format!("无法启动 MCP 进程：{error}"))?;
        Ok(Self {
            #[cfg(unix)]
            group: child.id().expect("new child") as i32,
            #[cfg(windows)]
            job: assign_job(&child),
            child,
            terminated: false,
        })
    }

    fn terminate(&mut self) {
        if std::mem::replace(&mut self.terminated, true) {
            return;
        }
        #[cfg(unix)]
        unsafe {
            // A negative PID addresses the process group created by process_group(0).
            libc::kill(-self.group, libc::SIGKILL);
        }
        #[cfg(windows)]
        if let Some(job) = &self.job {
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::System::JobObjects::TerminateJobObject;
            unsafe { TerminateJobObject(job.as_raw_handle(), 1) };
        }
        let _ = self.child.start_kill();
    }
}

impl Drop for ProbeChild {
    fn drop(&mut self) {
        self.terminate();
    }
}

#[cfg(windows)]
fn assign_job(child: &Child) -> Option<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW};

    let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if raw.is_null() {
        return None;
    }
    let job = unsafe { OwnedHandle::from_raw_handle(raw) };
    (unsafe { AssignProcessToJobObject(raw, child.raw_handle()?) } != 0).then_some(job)
}

fn http_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        TIMED_OUT.into()
    } else if let Some(status) = error.status() {
        format!("MCP 服务器返回 HTTP {status}")
    } else {
        "无法连接 MCP 服务器，请检查地址和网络连接".into()
    }
}

async fn post(
    client: &Client,
    url: &str,
    headers: &HeaderMap,
    message: Value,
) -> Result<Response, String> {
    let response = client
        .post(url)
        .headers(headers.clone())
        .body(message.to_string())
        .send()
        .await
        .map_err(http_error)?;
    if !response.status().is_success() {
        return Err(format!("MCP 服务器返回 HTTP {}", response.status()));
    }
    Ok(response)
}

async fn http(server: &Server) -> Result<String, String> {
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(http_error)?;
    let mut headers = HeaderMap::new();
    for (name, value) in &server.headers {
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| "MCP 请求头名称无效")?;
        let mut value = HeaderValue::from_str(value).map_err(|_| "MCP 请求头值无效")?;
        value.set_sensitive(true);
        headers.insert(name, value);
    }
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("application/json, text/event-stream"),
    );
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.remove(SESSION_HEADER);
    headers.remove(VERSION_HEADER);
    let response = post(&client, &server.url, &headers, initialize()).await?;
    let session = response.headers().get(SESSION_HEADER).cloned();
    if let Some(session) = session.clone() {
        headers.insert(SESSION_HEADER, session);
    }
    let result = async {
        let peer = read_http_reply(response).await?;
        let protocol = HeaderValue::from_str(&peer.protocol).expect("supported protocol version");
        headers.insert(VERSION_HEADER, protocol);
        post(&client, &server.url, &headers, initialized()).await?;
        Ok(peer.name)
    }
    .await;
    if session.is_some() {
        let _ = client
            .delete(&server.url)
            .headers(headers)
            .timeout(CLEANUP_TIMEOUT)
            .send()
            .await;
    }
    result
}

async fn read_http_reply(mut response: Response) -> Result<Peer, String> {
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|header| header.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or_default()
        .trim();
    let is_sse = content_type.eq_ignore_ascii_case("text/event-stream");
    if !is_sse && !content_type.eq_ignore_ascii_case("application/json") {
        return Err(INVALID_RESPONSE.into());
    }

    let mut received = 0;
    let mut pending = Vec::new();
    let mut event = Vec::<u8>::new();
    while let Some(chunk) = response.chunk().await.map_err(http_error)? {
        received += chunk.len();
        if received > MAX_RESPONSE_BYTES {
            return Err(TOO_LARGE.into());
        }
        if !is_sse {
            pending.extend_from_slice(&chunk);
            continue;
        }
        for part in chunk.split_inclusive(|byte| *byte == b'\n') {
            pending.extend_from_slice(part);
            if let Some(line) = pending.strip_suffix(b"\n") {
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                if line.is_empty() {
                    if event.iter().any(|byte| !byte.is_ascii_whitespace()) {
                        if let Some(peer) = initialize_reply(&event)? {
                            return Ok(peer);
                        }
                    }
                    event.clear();
                } else if let Some(data) = line.strip_prefix(b"data:") {
                    event.extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
                    event.push(b'\n');
                }
                pending.clear();
            }
        }
    }
    if is_sse {
        Err(INVALID_RESPONSE.into())
    } else {
        initialize_reply(&pending)?.ok_or_else(|| INVALID_RESPONSE.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::{TcpListener, TcpStream};

    const GOOD_REPLY: &str = r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{},"serverInfo":{"name":"probe fixture","version":"1.0"}}}"#;

    fn run<T>(future: impl std::future::Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    async fn request(listener: &TcpListener) -> (TcpStream, String, HeaderMap, Value) {
        let (stream, _) = listener.accept().await.unwrap();
        let mut stream = BufReader::new(stream);
        let mut method = String::new();
        stream.read_line(&mut method).await.unwrap();
        let mut headers = HeaderMap::new();
        loop {
            let mut line = String::new();
            stream.read_line(&mut line).await.unwrap();
            if line == "\r\n" {
                break;
            }
            let (name, value) = line.split_once(':').unwrap();
            headers.insert(
                HeaderName::from_bytes(name.as_bytes()).unwrap(),
                HeaderValue::from_str(value.trim()).unwrap(),
            );
        }
        let size = headers
            .get("content-length")
            .map_or(0, |value| value.to_str().unwrap().parse().unwrap());
        let mut body = vec![0; size];
        stream.read_exact(&mut body).await.unwrap();
        let body = serde_json::from_slice(&body).unwrap_or(Value::Null);
        (stream.into_inner(), method, headers, body)
    }

    async fn http_handshake(sse: bool) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
        let address = listener.local_addr().unwrap();
        let fixture = tokio::spawn(async move {
            let (mut connection, method, headers, body) = request(&listener).await;
            assert!(method.starts_with("POST /mcp "));
            assert_eq!(headers["authorization"], "Bearer fixture");
            assert_eq!(headers["accept"], "application/json, text/event-stream");
            assert_eq!(body["method"], "initialize");
            assert_eq!(body["id"], 1);
            if sse {
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nMcp-Session-Id: fixture-session\r\nConnection: close\r\n\r\n\
                     : waiting\r\nid: marker\r\ndata:\r\n\r\ndata: {GOOD_REPLY}\r\n\r\n"
                );
                connection.write_all(reply.as_bytes()).await.unwrap();
                // Keep the event stream open until the client starts its next request.
            } else {
                let reply = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: fixture-session\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{GOOD_REPLY}",
                    GOOD_REPLY.len()
                );
                connection.write_all(reply.as_bytes()).await.unwrap();
            }
            let (mut notification, method, headers, body) = request(&listener).await;
            drop(connection);
            assert!(method.starts_with("POST /mcp "));
            assert_eq!(headers["authorization"], "Bearer fixture");
            assert_eq!(headers[SESSION_HEADER], "fixture-session");
            assert_eq!(headers[VERSION_HEADER], "2025-06-18");
            assert_eq!(body["method"], "notifications/initialized");
            notification
                .write_all(b"HTTP/1.1 202 Accepted\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            let (mut delete, method, headers, _) = request(&listener).await;
            assert!(method.starts_with("DELETE /mcp "));
            assert_eq!(headers[SESSION_HEADER], "fixture-session");
            delete
                .write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
        });
        let name = test(Server {
            name: "http-fixture".into(),
            url: format!("http://{address}/mcp"),
            headers: [("Authorization".into(), "Bearer fixture".into())].into(),
            ..Server::default()
        })
        .await
        .unwrap();
        assert_eq!(name, "probe fixture");
        timeout(Duration::from_secs(1), fixture)
            .await
            .unwrap()
            .unwrap();
    }

    #[test]
    fn streamable_http_json_initializes_with_configured_headers_and_negotiates_session() {
        run(http_handshake(false));
    }

    #[test]
    fn streamable_http_sse_initializes_without_waiting_for_stream_close() {
        run(http_handshake(true));
    }

    #[cfg(unix)]
    #[test]
    fn stdio_passes_args_and_environment_and_sends_initialized_notification() {
        let dir = tempfile::tempdir().unwrap();
        let notification_path = dir.path().join("notification");
        let server = Server {
            name: "stdio-fixture".into(),
            command: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                [
                    r#"IFS= read -r request"#.to_owned(),
                    r#"case "$request" in *'"method":"initialize"'*) ;; *) exit 2 ;; esac"#.into(),
                    r#"[ "$FIXTURE_TOKEN" = "$1" ] || exit 3"#.into(),
                    format!(r#"printf '%s\n' '{GOOD_REPLY}'"#),
                    r#"IFS= read -r notification"#.into(),
                    r#"printf '%s\n' "$notification" > "$MARKER""#.into(),
                ]
                .join("; "),
                "fixture".into(),
                "argument with spaces".into(),
            ],
            env: [
                ("FIXTURE_TOKEN".into(), "argument with spaces".into()),
                ("MARKER".into(), notification_path.display().to_string()),
            ]
            .into(),
            ..Server::default()
        };
        assert_eq!(run(test(server)).unwrap(), "probe fixture");
        let notification: Value =
            serde_json::from_slice(&std::fs::read(notification_path).unwrap()).unwrap();
        assert_eq!(notification["method"], "notifications/initialized");
    }

    #[cfg(unix)]
    #[test]
    fn stdio_timeout_reaps_hung_process() {
        let dir = tempfile::tempdir().unwrap();
        let pid_path = dir.path().join("pid");
        let server = Server {
            command: "/bin/sh".into(),
            args: vec![
                "-c".into(),
                r#"printf '%s\n' "$$" > "$MARKER"; read -r request; exec sleep 60"#.into(),
            ],
            env: [("MARKER".into(), pid_path.display().to_string())].into(),
            ..Server::default()
        };
        assert_eq!(
            run(stdio(&server, Duration::from_millis(500))).unwrap_err(),
            TIMED_OUT
        );
        let pid = std::fs::read_to_string(pid_path)
            .unwrap()
            .trim()
            .parse::<i32>()
            .unwrap();
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
    }
}
