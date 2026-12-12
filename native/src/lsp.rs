use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{self, BufRead, BufReader, Read, Write},
    path::{Component, Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use url::Url;

const INITIALIZE_TIMEOUT: Duration = Duration::from_secs(15);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(6);
const DEFINITION: &str = "textDocument/definition";
const DECLARATION: &str = "textDocument/declaration";

type ServerSlot = Arc<Mutex<Option<Server>>>;

#[derive(Default)]
pub struct LanguageServers {
    servers: Mutex<HashMap<(PathBuf, &'static str), ServerSlot>>,
}

impl LanguageServers {
    pub fn request(
        &self,
        install_root: &Path,
        root: &Path,
        path: &str,
        text: &str,
        line: u32,
        character: u32,
        kind: &str,
    ) -> Result<Value, String> {
        let (method, provider) = match kind {
            "definition" => (DEFINITION, None),
            "declaration" => (DECLARATION, Some("declarationProvider")),
            "typeDefinition" => (
                "textDocument/typeDefinition",
                Some("typeDefinitionProvider"),
            ),
            "implementation" => (
                "textDocument/implementation",
                Some("implementationProvider"),
            ),
            "references" => ("textDocument/references", Some("referencesProvider")),
            "completion" => ("textDocument/completion", None),
            _ => return Err("未知的语言服务操作".into()),
        };
        let path = Path::new(path);
        let Some((language, language_id)) = document_language(path) else {
            return Ok(Value::Null);
        };
        if !path
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            return Err("语言服务需要项目内的相对文件路径".into());
        }
        let root = dunce::canonicalize(root).map_err(|error| error.to_string())?;
        let file = dunce::canonicalize(root.join(path)).map_err(|error| error.to_string())?;
        if !file.starts_with(&root) || !file.is_file() {
            return Err("语言服务需要项目内的文件".into());
        }
        let uri = file_uri(&file)?;
        let slot = self
            .servers
            .lock()
            .map_err(|error| error.to_string())?
            .entry((root.clone(), language))
            .or_default()
            .clone();
        let mut slot = slot.lock().map_err(|error| error.to_string())?;
        if let Some(server) = slot.as_mut() {
            if !matches!(server.process.child.try_wait(), Ok(None)) {
                *slot = None;
            }
        }
        if slot.is_none() {
            let command = crate::languages::server_command(install_root, language)?;
            *slot = Some(Server::start(command, &root, language)?);
        }
        let server = slot.as_mut().expect("initialized language server");
        let mut params = json!({
            "textDocument": { "uri": uri },
            "position": { "line": line, "character": character },
        });
        if kind == "references" {
            params["context"] = json!({ "includeDeclaration": true });
        }
        let response = server
            .sync(&uri, language_id, text)
            .and_then(|()| server.request(method, provider, params));
        match response {
            Ok(value) if kind != "completion" => Ok(navigation_locations(&root, &value)),
            Ok(value) => Ok(value),
            Err(RpcError::Request { message, .. }) => Err(message),
            Err(RpcError::Connection(message)) => {
                *slot = None;
                Err(message)
            }
        }
    }

    pub fn clear_language(&self, language: &str) {
        let Ok(mut servers) = self.servers.lock() else {
            return;
        };
        servers.retain(|(_, name), slot| {
            if *name != language {
                return true;
            }
            if let Ok(mut server) = slot.lock() {
                *server = None;
            }
            false
        });
    }
}

fn document_language(path: &Path) -> Option<(&'static str, &'static str)> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "js" | "mjs" | "cjs" => Some(("js", "javascript")),
        "jsx" => Some(("js", "javascriptreact")),
        "ts" | "mts" | "cts" => Some(("js", "typescript")),
        "tsx" => Some(("js", "typescriptreact")),
        "go" => Some(("go", "go")),
        "php" | "phtml" => Some(("php", "php")),
        _ => None,
    }
}

fn file_uri(path: &Path) -> Result<String, String> {
    Url::from_file_path(path)
        .map(Into::into)
        .map_err(|()| "无法转换语言服务文件路径".into())
}

fn navigation_locations(root: &Path, response: &Value) -> Value {
    let locations = match response.as_array() {
        Some(locations) => locations,
        None => std::slice::from_ref(response),
    };
    let mut paths = HashMap::new();
    let mut seen = HashSet::new();
    Value::Array(
        locations
            .iter()
            .filter_map(|location| {
                let (uri, range) = if let Some(uri) = location["targetUri"].as_str() {
                    let range = location
                        .get("targetSelectionRange")
                        .unwrap_or(&location["targetRange"]);
                    (uri, range)
                } else {
                    (location["uri"].as_str()?, &location["range"])
                };
                let line = range["start"]["line"].as_u64()?;
                let character = range["start"]["character"].as_u64()?;
                let path = paths.entry(uri).or_insert_with(|| relative_file(root, uri));
                let relative = path.as_deref()?;
                if !seen.insert((relative.to_owned(), line, character)) {
                    return None;
                }
                Some(json!({
                    "path": relative,
                    "line": line,
                    "character": character,
                }))
            })
            .collect(),
    )
}

fn relative_file(root: &Path, uri: &str) -> Option<String> {
    let path = Url::parse(uri).ok()?.to_file_path().ok()?;
    let path = dunce::canonicalize(path).ok()?;
    let relative = path.strip_prefix(root).ok()?;
    if !path.is_file() {
        return None;
    }
    Some(
        relative
            .iter()
            .map(|part| part.to_str())
            .collect::<Option<Vec<_>>>()?
            .join("/"),
    )
}

struct Server {
    process: Process,
    capabilities: Value,
    document: Option<Document>,
    incremental: bool,
}

struct Document {
    uri: String,
    version: u64,
    text: String,
}

impl Server {
    fn start(mut command: Command, root: &Path, language: &str) -> Result<Self, String> {
        let uri = file_uri(root)?;
        let name = root
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or(&uri);
        let folders = json!([{ "uri": uri, "name": name }]);
        if cfg!(windows) && language == "js" && std::env::var_os("TSC_WATCHFILE").is_none() {
            // Avoid native file watcher crashes in the Windows Node.js process.
            command.env("TSC_WATCHFILE", "DynamicPriorityPolling");
        }
        let mut process = Process::spawn(command, root, folders.clone())?;
        let mut params = json!({
            "processId": std::process::id(),
            "rootUri": uri,
            "workspaceFolders": folders,
            "capabilities": {
                "general": { "positionEncodings": ["utf-16"] },
                "textDocument": {
                    "definition": { "linkSupport": true },
                    "declaration": { "linkSupport": true },
                    "typeDefinition": { "linkSupport": true },
                    "implementation": { "linkSupport": true },
                },
                "workspace": { "configuration": true, "workspaceFolders": true },
            },
        });
        if language == "js" {
            // The syntax server can return only the import alias while the project is loading.
            params["initializationOptions"] = json!({ "tsserver": { "useSyntaxServer": "never" } });
        }
        let mut result = process
            .request("initialize", &params, INITIALIZE_TIMEOUT)
            .map_err(RpcError::message)?;
        let capabilities = result["capabilities"].take();
        if capabilities["positionEncoding"]
            .as_str()
            .is_some_and(|value| value != "utf-16")
        {
            return Err("语言服务不支持 UTF-16 位置编码".into());
        }
        let sync = &capabilities["textDocumentSync"];
        let incremental = sync.as_u64().or_else(|| sync["change"].as_u64()) == Some(2);
        process
            .notify("initialized", json!({}))
            .map_err(RpcError::message)?;
        Ok(Self {
            process,
            capabilities,
            document: None,
            incremental,
        })
    }

    fn request(
        &mut self,
        method: &str,
        provider: Option<&str>,
        params: Value,
    ) -> Result<Value, RpcError> {
        if provider.is_none_or(|provider| {
            let capability = &self.capabilities[provider];
            capability == true || capability.is_object()
        }) {
            match self.process.request(method, &params, REQUEST_TIMEOUT) {
                Err(RpcError::Request {
                    code: Some(-32601), ..
                }) if provider.is_some() => {}
                result => return result,
            }
        }
        if method == DECLARATION {
            // Some servers expose symbol declarations through definition only.
            return self.process.request(DEFINITION, &params, REQUEST_TIMEOUT);
        }
        Ok(Value::Null)
    }

    fn sync(&mut self, uri: &str, language_id: &str, text: &str) -> Result<(), RpcError> {
        if self
            .document
            .as_ref()
            .is_some_and(|document| document.uri != uri)
        {
            let document = self.document.take().expect("open language server document");
            self.process.notify(
                "textDocument/didClose",
                json!({
                    "textDocument": { "uri": document.uri },
                }),
            )?;
        }
        match self.document.as_mut() {
            Some(document) if document.text == text => {}
            Some(document) => {
                let changes = if self.incremental {
                    json!([{
                        "range": {
                            "start": { "line": 0, "character": 0 },
                            "end": end_position(&document.text),
                        },
                        "text": text,
                    }])
                } else {
                    json!([{ "text": text }])
                };
                document.version += 1;
                self.process.notify(
                    "textDocument/didChange",
                    json!({
                        "textDocument": { "uri": uri, "version": document.version },
                        "contentChanges": changes,
                    }),
                )?;
                text.clone_into(&mut document.text);
            }
            None => {
                self.process.notify(
                    "textDocument/didOpen",
                    json!({
                        "textDocument": {
                            "uri": uri, "languageId": language_id, "version": 1, "text": text,
                        },
                    }),
                )?;
                self.document = Some(Document {
                    uri: uri.into(),
                    version: 1,
                    text: text.into(),
                });
            }
        }
        Ok(())
    }
}

fn end_position(text: &str) -> Value {
    let mut line = 0;
    let mut character = 0;
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                line += 1;
                character = 0;
            }
            '\n' => {
                line += 1;
                character = 0;
            }
            _ => character += ch.len_utf16(),
        }
    }
    json!({ "line": line, "character": character })
}

enum RpcError {
    Request { message: String, code: Option<i64> },
    Connection(String),
}

impl RpcError {
    fn message(self) -> String {
        match self {
            Self::Request { message, .. } | Self::Connection(message) => message,
        }
    }
}

struct Process {
    child: Child,
    outgoing: mpsc::Sender<Value>,
    incoming: mpsc::Receiver<Result<Value, String>>,
    next_id: u64,
}

impl Process {
    fn spawn(mut command: Command, root: &Path, folders: Value) -> Result<Self, String> {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .current_dir(root)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("无法启动语言服务：{error}"))?;
        let stdin = child.stdin.take().expect("piped language server stdin");
        let stdout = child.stdout.take().expect("piped language server stdout");
        let (outgoing, requests) = mpsc::channel();
        let (responses, incoming) = mpsc::channel();
        let process = Self {
            child,
            outgoing,
            incoming,
            next_id: 0,
        };
        let write_errors = responses.clone();
        thread::Builder::new()
            .name("ply2-lsp-write".into())
            .spawn(move || {
                let mut stdin = stdin;
                while let Ok(message) = requests.recv() {
                    if let Err(error) = write_message(&mut stdin, &message) {
                        let _ = write_errors.send(Err(error.to_string()));
                        break;
                    }
                }
            })
            .map_err(|error| error.to_string())?;
        let outgoing = process.outgoing.clone();
        thread::Builder::new()
            .name("ply2-lsp-read".into())
            .spawn(move || {
                let mut stdout = BufReader::new(stdout);
                loop {
                    match read_message(&mut stdout) {
                        Ok(message) if message.get("method").is_some() => {
                            if let Some(reply) = server_request(&message, &folders) {
                                if outgoing.send(reply).is_err() {
                                    break;
                                }
                            }
                        }
                        Ok(message) if message.get("id").is_some() => {
                            if responses.send(Ok(message)).is_err() {
                                break;
                            }
                        }
                        Ok(_) => {}
                        Err(error) => {
                            let _ = responses.send(Err(error.to_string()));
                            break;
                        }
                    }
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(process)
    }

    fn send(&self, message: Value) -> Result<(), RpcError> {
        self.outgoing
            .send(message)
            .map_err(|_| RpcError::Connection("语言服务连接已关闭".into()))
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), RpcError> {
        self.send(json!({ "jsonrpc": "2.0", "method": method, "params": params }))
    }

    fn request(
        &mut self,
        method: &str,
        params: &Value,
        timeout: Duration,
    ) -> Result<Value, RpcError> {
        self.next_id += 1;
        let id = self.next_id;
        let deadline = Instant::now() + timeout;
        self.send(json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            let response = match self.incoming.recv_timeout(remaining) {
                Ok(Ok(response)) => response,
                Ok(Err(error)) => {
                    return Err(RpcError::Connection(format!("语言服务通信失败：{error}")))
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(RpcError::Connection("语言服务连接已关闭".into()));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    self.notify("$/cancelRequest", json!({ "id": id }))?;
                    return Err(RpcError::Request {
                        message: "语言服务请求超时".into(),
                        code: None,
                    });
                }
            };
            if response["id"].as_u64() != Some(id) {
                continue;
            }
            if let Some(error) = response.get("error") {
                return Err(RpcError::Request {
                    message: error["message"]
                        .as_str()
                        .unwrap_or("语言服务请求失败")
                        .into(),
                    code: error["code"].as_i64(),
                });
            }
            return Ok(response["result"].clone());
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn server_request(message: &Value, folders: &Value) -> Option<Value> {
    let id = message.get("id")?;
    let result = match message["method"].as_str()? {
        "workspace/configuration" => {
            let count = message["params"]["items"].as_array().map_or(0, Vec::len);
            Value::Array(vec![Value::Null; count])
        }
        "workspace/workspaceFolders" => folders.clone(),
        "window/workDoneProgress/create" => Value::Null,
        "window/showMessageRequest" => Value::Null,
        _ => {
            return Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": "Method not found" },
            }))
        }
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

fn write_message(mut stream: impl Write, message: &Value) -> io::Result<()> {
    let message = serde_json::to_vec(message)?;
    write!(stream, "Content-Length: {}\r\n\r\n", message.len())?;
    stream.write_all(&message)?;
    stream.flush()
}

fn read_message(mut stream: impl BufRead) -> io::Result<Value> {
    let mut header = String::new();
    let mut length = None;
    loop {
        header.clear();
        if stream.read_line(&mut header)? == 0 {
            return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
        }
        if header.trim_end().is_empty() {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let length = length.ok_or_else(|| {
        io::Error::new(io::ErrorKind::InvalidData, "无效的语言服务 Content-Length")
    })?;
    let mut message = Vec::new();
    stream.take(length as u64).read_to_end(&mut message)?;
    if message.len() != length {
        return Err(io::Error::from(io::ErrorKind::UnexpectedEof));
    }
    Ok(serde_json::from_slice(&message)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, io::Cursor};

    #[test]
    fn message_frames_support_multiple_unicode_payloads_in_one_stream() {
        let first = json!({ "id": 1, "result": "⌘ 语言服务 🚀" });
        let second = json!({ "id": 2, "result": null });
        let mut stream = Vec::new();
        write_message(&mut stream, &first).unwrap();
        write_message(&mut stream, &second).unwrap();
        let mut stream = Cursor::new(stream);
        assert_eq!(read_message(&mut stream).unwrap(), first);
        assert_eq!(read_message(&mut stream).unwrap(), second);
        assert_eq!(
            read_message(&mut stream).unwrap_err().kind(),
            io::ErrorKind::UnexpectedEof
        );
        assert_eq!(
            read_message(&b"Content-Length: 5\r\n\r\n{}"[..])
                .unwrap_err()
                .kind(),
            io::ErrorKind::UnexpectedEof,
        );
    }

    #[test]
    fn handles_workspace_requests_without_sending_replies_to_notifications() {
        let folders = json!([{ "uri": "file:///workspace", "name": "workspace" }]);
        assert_eq!(
            server_request(
                &json!({ "method": "workspace/workspaceFolders", "id": "server-1" }),
                &folders
            ),
            Some(json!({ "jsonrpc": "2.0", "id": "server-1", "result": folders })),
        );
        assert_eq!(
            server_request(
                &json!({
                    "method": "workspace/configuration", "id": 2, "params": { "items": [{}, {}] },
                }),
                &folders
            ),
            Some(json!({ "jsonrpc": "2.0", "id": 2, "result": [null, null] })),
        );
        assert_eq!(
            server_request(&json!({ "method": "window/logMessage" }), &folders),
            None
        );
    }

    #[test]
    fn navigation_preserves_unique_project_locations_and_link_selection() {
        let project = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(project.path()).unwrap();
        let directory = root.join("源码");
        let file = directory.join("a # b.ts");
        let second_file = root.join("other.ts");
        fs::create_dir(directory).unwrap();
        fs::write(&file, "").unwrap();
        fs::write(&second_file, "").unwrap();
        let uri = file_uri(&file).unwrap();
        let start = json!({ "line": 2, "character": 6 });
        let expected = json!([{ "path": "源码/a # b.ts", "line": 2, "character": 6 }]);
        assert_eq!(
            navigation_locations(&root, &json!({ "uri": uri, "range": { "start": start } })),
            expected
        );
        let external = tempfile::NamedTempFile::new().unwrap();
        assert_eq!(
            navigation_locations(
                &root,
                &json!([
                    {
                        "targetUri": uri,
                        "targetRange": { "start": { "line": 2, "character": 0 } },
                        "targetSelectionRange": { "start": start },
                    },
                    { "uri": uri, "range": { "start": start } },
                    { "uri": uri, "range": { "start": { "line": 2, "character": 7 } } },
                    { "uri": file_uri(&second_file).unwrap(), "range": { "start": start } },
                    { "uri": file_uri(external.path()).unwrap(), "range": { "start": start } },
                ])
            ),
            json!([
                { "path": "源码/a # b.ts", "line": 2, "character": 6 },
                { "path": "源码/a # b.ts", "line": 2, "character": 7 },
                { "path": "other.ts", "line": 2, "character": 6 },
            ])
        );
        assert_eq!(navigation_locations(&root, &Value::Null), json!([]));
    }

    #[test]
    fn incremental_replacement_ends_at_utf16_position_of_previous_text() {
        assert_eq!(end_position(""), json!({ "line": 0, "character": 0 }));
        assert_eq!(
            end_position("x\r\ny\rz\n🦀é"),
            json!({ "line": 3, "character": 3 })
        );
        assert_eq!(end_position("x\r\n"), json!({ "line": 1, "character": 0 }));
    }
}
