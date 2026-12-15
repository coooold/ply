use super::{cli_failure, QuestionOptions};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    io::{BufRead, BufReader, Read, Write},
    process::{Child, Command, Stdio},
    sync::mpsc::{self, RecvTimeoutError},
    thread,
    time::{Duration, Instant},
};

const CANCELLED: &str = "已停止生成";
const POLL_INTERVAL: Duration = Duration::from_millis(50);
const DRAIN_TIMEOUT: Duration = Duration::from_secs(2);
const DIAGNOSTIC_LIMIT: usize = 16 * 1024;

pub(super) fn run(
    mut command: Command,
    message: String,
    agent: &str,
    options: &QuestionOptions<'_>,
    mut progress: impl FnMut(Value),
    cancelled: impl Fn() -> bool,
) -> Result<String, String> {
    if cancelled() {
        return Err(CANCELLED.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::ArgumentListTooLong
                || (cfg!(windows) && error.raw_os_error() == Some(206))
            {
                format!("{agent} CLI 的启动参数过长，请缩短 MCP 配置后重试。")
            } else {
                format!("无法启动本机 {agent} CLI，请检查安装及 PATH。")
            }
        })?;
    #[cfg(windows)]
    let job = WindowsJob::assign(&child);
    progress(json!({"type": "phase", "phase": "started"}));
    let mut stdin = child.stdin.take().expect("piped stdin");
    thread::spawn(move || {
        let _ = stdin.write_all(message.as_bytes());
    });
    let mut stdout = BufReader::new(child.stdout.take().expect("piped stdout"));
    let (line_tx, lines) = mpsc::sync_channel(32);
    thread::spawn(move || {
        let mut line = Vec::new();
        while stdout.read_until(b'\n', &mut line).is_ok_and(|n| n > 0) {
            if line_tx.send(std::mem::take(&mut line)).is_err() {
                break;
            }
        }
    });
    let mut stderr = child.stderr.take().expect("piped stderr");
    let (diagnostic_tx, diagnostic_rx) = mpsc::channel();
    thread::spawn(move || {
        let mut collected = Vec::new();
        let mut buffer = [0; 4096];
        while let Ok(count) = stderr.read(&mut buffer) {
            if count == 0 {
                break;
            }
            append_diagnostic(&mut collected, &buffer[..count]);
        }
        let _ = diagnostic_tx.send(collected);
    });
    let mut stream = TurnStream::default();
    let mut stdout_closed = false;
    let mut exited = None;
    let mut stderr_output = None;
    let status = loop {
        if cancelled() {
            #[cfg(windows)]
            if let Some(job) = &job {
                job.terminate();
            } else {
                kill_tree(&child);
            }
            #[cfg(not(windows))]
            kill_tree(&child);
            let _ = child.kill();
            let _ = child.wait();
            stream.finish_actions("failed", &mut progress);
            return Err(CANCELLED.into());
        }
        if !stdout_closed {
            match lines.recv_timeout(POLL_INTERVAL) {
                Ok(line) => {
                    stream.line(agent, &line, &mut progress);
                    if let Some((_, time)) = &mut exited {
                        *time = Instant::now();
                    }
                }
                Err(RecvTimeoutError::Disconnected) => stdout_closed = true,
                Err(RecvTimeoutError::Timeout) => {}
            }
        } else {
            thread::sleep(POLL_INTERVAL);
        }
        if stderr_output.is_none() {
            stderr_output = diagnostic_rx.try_recv().ok();
        }
        if exited.is_none() {
            exited = child
                .try_wait()
                .map_err(|error| error.to_string())?
                .map(|status| (status, Instant::now()));
        }
        if let Some((status, time)) = exited {
            if (stdout_closed && stderr_output.is_some()) || time.elapsed() >= DRAIN_TIMEOUT {
                break status;
            }
        }
    };
    let success = status.success()
        && !stream.failed
        && (!stream.context_full || !stream.latest.trim().is_empty());
    stream.finish_actions(if success { "done" } else { "failed" }, &mut progress);
    if !success {
        return Err(cli_failure(
            agent,
            options,
            &stderr_output.unwrap_or_default(),
            &stream.diagnostics,
            stream.context_full,
        ));
    }
    let reply = stream.latest.trim();
    if reply.is_empty() {
        return Err(format!("{agent} 未返回内容"));
    }
    Ok(reply.to_owned())
}

fn append_diagnostic(collected: &mut Vec<u8>, bytes: &[u8]) {
    collected.extend(
        bytes
            .iter()
            .take(DIAGNOSTIC_LIMIT.saturating_sub(collected.len())),
    );
}

fn kill_tree(child: &Child) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill.exe")
            .creation_flags(0x08000000)
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .output();
    }
    #[cfg(unix)]
    let _ = Command::new("/bin/kill")
        .args(["-KILL", "--", &format!("-{}", child.id())])
        .output();
}

#[cfg(windows)]
struct WindowsJob(std::os::windows::io::OwnedHandle);

#[cfg(windows)]
impl WindowsJob {
    fn assign(child: &Child) -> Option<Self> {
        use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
        use windows_sys::Win32::System::JobObjects::*;

        // Retain the job so Stop can terminate its descendants even if the CLI has exited.
        let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if raw.is_null() {
            return None;
        }
        let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
        if unsafe { AssignProcessToJobObject(raw, child.as_raw_handle()) } == 0 {
            return None;
        }
        Some(Self(handle))
    }

    fn terminate(&self) {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
    }
}

#[derive(Default)]
struct TurnStream {
    latest: String,
    claude_blocks: BTreeMap<u64, String>,
    actions: HashMap<String, Value>,
    processing: bool,
    failed: bool,
    context_full: bool,
    diagnostics: Vec<u8>,
}

impl TurnStream {
    fn line(&mut self, agent: &str, line: &[u8], progress: &mut impl FnMut(Value)) {
        let Ok(event) = serde_json::from_slice::<Value>(line) else {
            append_diagnostic(&mut self.diagnostics, line);
            return;
        };
        let session = match (agent, event["type"].as_str()) {
            ("Codex", Some("thread.started")) => event["thread_id"].as_str(),
            ("Claude", Some("system")) if event["subtype"] == "init" => {
                event["session_id"].as_str()
            }
            _ => None,
        };
        if let Some(id) = session {
            progress(json!({"type":"session", "id":id}));
        }
        if agent == "Codex" {
            self.codex(&event, line, progress);
        } else {
            self.claude(&event, line, progress);
        }
    }

    fn text(&mut self, text: &str, progress: &mut impl FnMut(Value)) {
        if !text.trim().is_empty() && self.latest != text {
            self.latest = text.to_owned();
            progress(json!({"type": "text", "text": text}));
        }
    }

    fn start_processing(&mut self, progress: &mut impl FnMut(Value)) {
        if !self.processing {
            self.processing = true;
            progress(json!({"type": "phase", "phase": "processing"}));
        }
    }

    fn failure(&mut self, line: &[u8]) {
        self.failed = true;
        append_diagnostic(&mut self.diagnostics, line);
    }

    fn action(
        &mut self,
        id: &str,
        title: &str,
        detail: Option<&str>,
        status: &str,
        progress: &mut impl FnMut(Value),
    ) {
        let previous = self.actions.get(id);
        if status == "running" && previous.is_some_and(|action| action["status"] != "running") {
            return;
        }
        let mut action = json!({"id": id, "title": title, "status": status});
        let detail = detail.map(short_detail).filter(|text| !text.is_empty());
        if let Some(text) = detail
            .as_deref()
            .or_else(|| previous.and_then(|action| action["detail"].as_str()))
        {
            action["detail"] = json!(text);
        }
        if previous != Some(&action) {
            progress(action.clone());
            self.actions.insert(id.to_owned(), action);
        }
    }

    fn close_action(&mut self, id: &str, status: &str, progress: &mut impl FnMut(Value)) {
        if let Some(action) = self.actions.get_mut(id) {
            if action["status"] == "running" {
                action["status"] = json!(status);
                progress(action.clone());
            }
        }
    }

    fn finish_actions(&mut self, status: &str, progress: &mut impl FnMut(Value)) {
        for action in self
            .actions
            .values_mut()
            .filter(|action| action["status"] == "running")
        {
            action["status"] = json!(status);
            progress(action.clone());
        }
    }

    fn codex(&mut self, event: &Value, line: &[u8], progress: &mut impl FnMut(Value)) {
        let kind = event["type"].as_str().unwrap_or_default();
        match kind {
            "turn.started" => self.start_processing(progress),
            "turn.completed" => emit_usage(event, false, progress),
            "turn.failed" | "error" => {
                self.context_full |= context_limit_error(event);
                if kind == "turn.failed" {
                    self.failure(line);
                } else {
                    append_diagnostic(&mut self.diagnostics, line);
                }
            }
            "item.started" | "item.updated" | "item.completed" => {
                let item = &event["item"];
                if item["type"] == "agent_message" {
                    if let Some(text) = item["text"].as_str() {
                        self.text(text, progress);
                    }
                    return;
                }
                let Some(id) = item["id"].as_str() else {
                    return;
                };
                let status = if kind != "item.completed" {
                    "running"
                } else if matches!(item["status"].as_str(), Some("failed" | "declined"))
                    || item["exit_code"].as_i64().is_some_and(|code| code != 0)
                    || !item["error"].is_null()
                {
                    "failed"
                } else {
                    "done"
                };
                let label = match item["type"].as_str() {
                    Some("command_execution") => {
                        let command = item["command"]
                            .as_str()
                            .or_else(|| self.actions.get(id)?.get("detail")?.as_str())
                            .unwrap_or_default();
                        let display = command
                            .split_once(" -Command ")
                            .filter(|(prefix, _)| {
                                prefix.ends_with("pwsh.exe\"")
                                    || prefix.ends_with("powershell.exe\"")
                            })
                            .map_or(command, |(_, body)| body);
                        let detail = if item["aggregated_output"].as_str().is_some_and(|s| {
                            s.starts_with("Failed to create unified exec process:")
                        }) {
                            let cause = if item["aggregated_output"].as_str().is_some_and(|s| {
                                s.contains("app runtime provisioning service is unavailable")
                            }) {
                                "命令未启动，应用运行环境服务不可用"
                            } else {
                                "命令未启动，无法创建执行进程"
                            };
                            match item["exit_code"].as_i64() {
                                Some(code) => format!("{cause} · 退出码 {code} · {display}"),
                                None => format!("{cause} · {display}"),
                            }
                        } else if let Some(code) = item["exit_code"].as_i64() {
                            format!("退出码 {code} · {display}")
                        } else {
                            display.to_owned()
                        };
                        self.action(id, "执行命令", Some(&detail), status, progress);
                        return;
                    }
                    Some("file_change") => {
                        let paths = item["changes"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|change| change["path"].as_str())
                            .take(3)
                            .collect::<Vec<_>>()
                            .join("、");
                        self.action(id, "更改文件", Some(&paths), status, progress);
                        return;
                    }
                    Some("mcp_tool_call") => ("调用工具", item["tool"].as_str()),
                    Some("collab_tool_call") => ("管理子任务", item["tool"].as_str()),
                    Some("web_search") => ("搜索网页", item["query"].as_str()),
                    Some("todo_list") => ("更新计划", None),
                    _ => return,
                };
                self.action(id, label.0, label.1, status, progress);
            }
            _ => {}
        }
    }

    fn claude(&mut self, event: &Value, line: &[u8], progress: &mut impl FnMut(Value)) {
        let main = event["parent_tool_use_id"].is_null();
        match event["type"].as_str() {
            Some("result") if main => {
                emit_usage(event, true, progress);
                if event["is_error"] == true
                    || matches!(event["subtype"].as_str(), Some(subtype) if subtype.starts_with("error"))
                {
                    self.context_full |= context_limit_error(event)
                        || context_limit_error(&event["result"])
                        || context_limit_error(&event["errors"]);
                    self.failure(line);
                } else if let Some(text) = event["result"].as_str() {
                    self.text(text, progress);
                }
            }
            Some("assistant") => {
                let blocks = event["message"]["content"].as_array().into_iter().flatten();
                if main
                    && !event["error"].is_null()
                    && (context_limit_error(&event["error"])
                        || blocks.clone().any(|block| {
                            block["type"] == "text" && context_limit_error(&block["text"])
                        }))
                {
                    self.context_full = true;
                    return;
                }
                let mut text = Vec::new();
                for block in blocks {
                    match block["type"].as_str() {
                        Some("tool_use") => self.claude_tool(block, progress),
                        Some("text") if main => text.extend(block["text"].as_str()),
                        _ => {}
                    }
                }
                self.text(&text.join("\n"), progress);
            }
            Some("error") if main => {
                self.context_full |= context_limit_error(event);
                append_diagnostic(&mut self.diagnostics, line);
            }
            Some("user") => {
                for block in event["message"]["content"].as_array().into_iter().flatten() {
                    if block["type"] == "tool_result" {
                        if let Some(id) = block["tool_use_id"].as_str() {
                            let status = if block["is_error"] == true {
                                "failed"
                            } else {
                                "done"
                            };
                            self.close_action(id, status, progress);
                        }
                    }
                }
            }
            Some("stream_event") => self.claude_partial(&event["event"], main, progress),
            _ => {}
        }
    }

    fn claude_partial(&mut self, event: &Value, main: bool, progress: &mut impl FnMut(Value)) {
        match event["type"].as_str() {
            Some("message_start") if main => {
                self.start_processing(progress);
                self.claude_blocks.clear();
            }
            Some("content_block_start") if event["content_block"]["type"] == "tool_use" => {
                self.claude_tool(&event["content_block"], progress);
            }
            Some("content_block_delta") if main && event["delta"]["type"] == "text_delta" => {
                if let (Some(index), Some(text)) =
                    (event["index"].as_u64(), event["delta"]["text"].as_str())
                {
                    self.claude_blocks.entry(index).or_default().push_str(text);
                    let text = self
                        .claude_blocks
                        .values()
                        .map(String::as_str)
                        .collect::<Vec<_>>()
                        .join("\n");
                    self.text(&text, progress);
                }
            }
            _ => {}
        }
    }

    fn claude_tool(&mut self, block: &Value, progress: &mut impl FnMut(Value)) {
        let (Some(id), Some(name)) = (block["id"].as_str(), block["name"].as_str()) else {
            return;
        };
        let input = &block["input"];
        let file = input["file_path"].as_str();
        let (title, detail) = match name {
            "Read" => ("读取文件", file),
            "Write" => ("写入文件", file),
            "Edit" | "MultiEdit" | "NotebookEdit" => {
                ("编辑文件", file.or_else(|| input["notebook_path"].as_str()))
            }
            "Glob" => ("查找文件", input["pattern"].as_str()),
            "Grep" => ("搜索内容", input["pattern"].as_str()),
            "Bash" | "PowerShell" => (
                "执行命令",
                input["description"]
                    .as_str()
                    .or_else(|| input["command"].as_str()),
            ),
            "WebSearch" => ("搜索网页", input["query"].as_str()),
            "WebFetch" => ("打开网页", input["url"].as_str()),
            "TodoWrite" | "TaskCreate" | "TaskUpdate" => ("更新计划", None),
            "Agent" | "Task" => ("委派子任务", input["description"].as_str()),
            _ => ("调用工具", Some(name)),
        };
        self.action(id, title, detail, "running", progress);
    }
}

pub(super) fn context_limit_message(message: &str) -> bool {
    let message = message.trim();
    let message = message.strip_prefix("API Error:").unwrap_or(message).trim();
    let message = message.strip_prefix("400 ").unwrap_or(message).trim();
    if message.starts_with('{') {
        return serde_json::from_str::<Value>(message)
            .is_ok_and(|error| context_limit_error(&error));
    }
    let message = message.to_ascii_lowercase();
    [
        "prompt is too long",
        "your input exceeds the context window",
        "codex ran out of room in the model's context window",
        "this model's maximum context length is",
        "context length exceeded",
        "context window exceeded",
    ]
    .into_iter()
    .any(|prefix| message.starts_with(prefix))
}

fn context_limit_error(value: &Value) -> bool {
    match value {
        Value::String(message) => {
            context_limit_message(message)
                || matches!(
                    message.as_str(),
                    "context_length_exceeded" | "context_window_exceeded"
                )
        }
        Value::Array(errors) => errors.iter().any(context_limit_error),
        Value::Object(fields) => ["message", "error", "code", "type"]
            .into_iter()
            .filter_map(|key| fields.get(key))
            .any(context_limit_error),
        _ => false,
    }
}

fn emit_usage(event: &Value, claude: bool, progress: &mut impl FnMut(Value)) {
    let source = &event["usage"];
    let (read_key, write_key) = if claude {
        ("cache_read_input_tokens", "cache_creation_input_tokens")
    } else {
        ("cached_input_tokens", "cache_write_input_tokens")
    };
    let cache_read = source[read_key].as_u64();
    let cache_write = source[write_key].as_u64();
    let input = source["input_tokens"].as_u64().map(|input| {
        if claude {
            input
                .saturating_add(cache_read.unwrap_or(0))
                .saturating_add(cache_write.unwrap_or(0))
        } else {
            input
        }
    });
    let mut usage = serde_json::Map::new();
    for (key, count) in [
        ("inputTokens", input),
        ("outputTokens", source["output_tokens"].as_u64()),
        ("cacheReadTokens", cache_read),
        ("cacheWriteTokens", cache_write),
        (
            "reasoningTokens",
            source["reasoning_output_tokens"].as_u64(),
        ),
    ] {
        if let Some(count) = count {
            usage.insert(key.into(), json!(count));
        }
    }
    if claude {
        if let Some(cost) = event["total_cost_usd"].as_f64().filter(|cost| *cost >= 0.0) {
            usage.insert("costUsd".into(), json!(cost));
        }
    }
    if !usage.is_empty() {
        progress(json!({"type":"usage", "usage":usage}));
    }
}

fn short_detail(text: &str) -> String {
    let first_line = text
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or_default();
    let mut chars = first_line.trim().chars().filter(|c| !c.is_control());
    let mut detail: String = chars.by_ref().take(180).collect();
    if chars.next().is_some() || text.lines().filter(|line| !line.trim().is_empty()).count() > 1 {
        detail.push('…');
    }
    detail
}

#[cfg(test)]
mod tests;
