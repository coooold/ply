//! Run a conversation turn in the linked workspaces.
use crate::extensions::{Extensions, Server};
use crate::repository::Projects;
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    env,
    fs::{self, DirBuilder, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    process::Command,
};

pub(crate) mod images;
mod progress;
mod review;
pub use images::ImageAttachment;

#[derive(Deserialize)]
pub struct SessionDirectories {
    cwd: Option<String>,
    #[serde(default)]
    related: Vec<String>,
    review: Option<(String, String)>,
}

pub struct AuthorizedDirectories {
    cwd: Option<PathBuf>,
    related: Vec<PathBuf>,
}

#[derive(Default)]
pub struct QuestionOptions<'a> {
    pub images: &'a [ImageAttachment],
    /// None for one-off calls, empty for a new persistent session.
    pub session: Option<&'a str>,
    pub model: Option<&'a str>,
    pub effort: Option<&'a str>,
    pub fast: Option<bool>,
    pub review: bool,
}

impl SessionDirectories {
    pub fn authorize(self, projects: &Projects) -> Result<AuthorizedDirectories, String> {
        let cwd = self
            .cwd
            .map(|root| projects.authorized_directory(&root))
            .transpose()?;
        let mut related = Vec::new();
        for root in self.related {
            let path = projects.authorized_directory(&root)?;
            if cwd.as_ref() != Some(&path) && !related.contains(&path) {
                related.push(path);
            }
        }
        if let Some((root, path)) = self.review {
            related.push(projects.review_directory(&root, &path)?);
        }
        Ok(AuthorizedDirectories { cwd, related })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Runtime {
    process_local: Vec<String>,
    codex_sandbox: String,
    codex_macos_fallback_dir: PathBuf,
}

fn runtime() -> Runtime {
    serde_json::from_str(include_str!("agent/runtime.json")).expect("bundled agent runtime")
}

fn spec(agent: &str) -> Result<(&'static str, &'static [&'static str]), String> {
    match agent {
        "Codex" => Ok((
            "codex",
            &[
                "exec",
                "--ephemeral",
                "--skip-git-repo-check",
                "--color",
                "never",
                "--json",
            ],
        )),
        "Claude" => Ok((
            "claude",
            &[
                "-p",
                "--permission-mode",
                "acceptEdits",
                "--no-session-persistence",
                "--output-format",
                "stream-json",
                "--verbose",
                "--include-partial-messages",
            ],
        )),
        _ => Err("仅支持 Codex 或 Claude".into()),
    }
}
pub fn ask(agent: &str, prompt: &str) -> Result<String, String> {
    ask_with_model(agent, prompt, None)
}

pub fn ask_with_model(agent: &str, prompt: &str, model: Option<&str>) -> Result<String, String> {
    ask_question(
        agent,
        prompt,
        QuestionOptions {
            model,
            ..QuestionOptions::default()
        },
        None,
    )
}

pub fn ask_in_project(
    agent: &str,
    prompt: &str,
    model: Option<&str>,
    directories: AuthorizedDirectories,
) -> Result<String, String> {
    ask_question(
        agent,
        prompt,
        QuestionOptions {
            model,
            ..QuestionOptions::default()
        },
        Some(directories),
    )
}

pub fn ask_question(
    agent: &str,
    prompt: &str,
    options: QuestionOptions<'_>,
    directories: Option<AuthorizedDirectories>,
) -> Result<String, String> {
    ask_with_extensions(agent, prompt, options, directories, &Extensions::default())
}

pub fn ask_with_extensions(
    agent: &str,
    prompt: &str,
    options: QuestionOptions<'_>,
    directories: Option<AuthorizedDirectories>,
    extensions: &Extensions,
) -> Result<String, String> {
    ask_with_progress(
        agent,
        prompt,
        options,
        directories,
        extensions,
        |_| {},
        || false,
    )
}

pub fn ask_with_progress(
    agent: &str,
    prompt: &str,
    options: QuestionOptions<'_>,
    directories: Option<AuthorizedDirectories>,
    extensions: &Extensions,
    progress: impl FnMut(serde_json::Value),
    cancelled: impl Fn() -> bool,
) -> Result<String, String> {
    if prompt.trim().is_empty() {
        return Err("消息为空".into());
    }
    extensions.validate()?;
    let options = options.with_review_model(agent);
    let cwd = directories.as_ref().and_then(|paths| paths.cwd.as_deref());
    let servers: Vec<_> = extensions
        .servers
        .iter()
        .filter(|server| server.enabled)
        .collect();
    let use_claude_mcp = agent == "Claude" && !servers.is_empty();
    let use_codex_reviewer = agent == "Codex" && options.review;
    let mut command = question_command(agent, &options, directories.as_ref())?;
    let use_codex_images = agent == "Codex" && !options.images.is_empty();
    let mut temporary = (cwd.is_none() || use_claude_mcp || use_codex_images || use_codex_reviewer)
        .then(QuestionDirectory::new)
        .transpose()?;
    if let Some(temporary) = temporary.as_ref().filter(|_| cwd.is_none()) {
        command.current_dir(&temporary.path);
    }
    let config = if use_claude_mcp {
        Some(temporary.as_mut().unwrap().write_mcp_config(&servers)?)
    } else {
        None
    };
    configure_mcp(&mut command, agent, &servers, config);
    review::configure(&mut command, agent, options.review, temporary.as_mut())?;
    resume_session(&mut command, agent, options.session)?;
    let mut message = question_message(prompt, directories.as_ref());
    if agent == "Codex" {
        if use_codex_images {
            let temporary = temporary.as_mut().expect("created for Codex images");
            attach_codex_images(&mut command, temporary, options.images)?;
        }
        command.arg("-");
    } else if !options.images.is_empty() {
        command.args(["--input-format", "stream-json"]);
        message = images::claude_message(message, options.images, options.session);
    }
    progress::run(command, message, agent, &options, progress, cancelled)
}

fn attach_codex_images(
    command: &mut Command,
    temporary: &mut QuestionDirectory,
    images: &[ImageAttachment],
) -> Result<(), String> {
    for (index, image) in images.iter().enumerate() {
        command
            .arg("--image")
            .arg(temporary.write_image(index, image)?);
    }
    Ok(())
}

struct QuestionDirectory {
    path: PathBuf,
    files: Vec<PathBuf>,
}

impl QuestionDirectory {
    fn new() -> Result<Self, String> {
        let path = env::temp_dir().join(format!(
            "ply-question-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|e| e.to_string())?
                .as_nanos()
        ));
        let mut directory = DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            directory.mode(0o700);
        }
        directory
            .recursive(false)
            .create(&path)
            .map_err(|e| e.to_string())?;
        Ok(Self {
            path,
            files: Vec::new(),
        })
    }

    fn create_file(&mut self, name: &str) -> std::io::Result<(File, &Path)> {
        let path = self.path.join(name);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        self.files.push(path);
        Ok((file, self.files.last().unwrap()))
    }

    fn write_mcp_config(&mut self, servers: &[&Server]) -> Result<&Path, String> {
        let (mut file, path) = self
            .create_file("mcp.json")
            .map_err(|e| format!("无法创建临时 MCP 配置。{e}"))?;
        serde_json::to_writer(&mut file, &claude_mcp_config(servers))
            .map_err(|e| format!("无法写入临时 MCP 配置。{e}"))?;
        Ok(path)
    }

    fn write_codex_reviewer(&mut self) -> Result<&Path, String> {
        let (mut file, path) = self
            .create_file("ply-cr-reviewer.toml")
            .map_err(|e| format!("无法创建代码评审 Agent 配置。{e}"))?;
        file.write_all(review::CODEX_REVIEWER.as_bytes())
            .map_err(|e| format!("无法写入代码评审 Agent 配置。{e}"))?;
        Ok(path)
    }

    fn write_image(&mut self, index: usize, image: &ImageAttachment) -> Result<&Path, String> {
        let name = format!("attachment-{index}.{}", image.extension());
        let (mut file, path) = self
            .create_file(&name)
            .map_err(|e| format!("无法创建临时图片。{e}"))?;
        file.write_all(image.bytes())
            .map_err(|e| format!("无法写入临时图片。{e}"))?;
        Ok(path)
    }
}

impl Drop for QuestionDirectory {
    fn drop(&mut self) {
        for path in &self.files {
            let _ = fs::remove_file(path);
        }
        let _ = fs::remove_dir(&self.path);
    }
}

fn absolute_search_path() -> Vec<PathBuf> {
    env::var_os("PATH")
        .into_iter()
        .flat_map(|path| env::split_paths(&path).collect::<Vec<_>>())
        .filter(|directory| directory.is_absolute())
        .collect()
}

pub fn is_available(agent: &str) -> bool {
    spec(agent).ok().is_some_and(|(program, _)| {
        let home = env::var_os("HOME");
        resolve_command(
            program,
            &absolute_search_path(),
            home.as_deref().map(Path::new),
        )
        .is_some()
    })
}

fn is_executable(path: &Path) -> bool {
    path.metadata().is_ok_and(|info| {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            info.is_file() && info.permissions().mode() & 0o111 != 0
        }
        #[cfg(not(unix))]
        {
            info.is_file()
        }
    })
}

fn resolve_command(program: &str, search_path: &[PathBuf], home: Option<&Path>) -> Option<Command> {
    let executable = format!("{program}{}", env::consts::EXE_SUFFIX);
    for directory in search_path {
        let path = directory.join(&executable);
        if is_executable(&path) {
            return Some(Command::new(path));
        }
        #[cfg(windows)]
        if directory.join(format!("{program}.cmd")).is_file() {
            if let Some(command) = npm_command(program, directory, search_path) {
                return Some(command);
            }
        }
    }
    if !cfg!(target_os = "macos") || program != "codex" {
        return None;
    }
    let home = home.filter(|path| path.is_absolute())?;
    let path = home
        .join(runtime().codex_macos_fallback_dir)
        .join(executable);
    is_executable(&path).then(|| Command::new(path))
}

#[cfg(windows)]
fn npm_command(program: &str, directory: &Path, search_path: &[PathBuf]) -> Option<Command> {
    // npm shims are batch scripts. Invoke the installed binaries or entry points directly so
    // neither CLI arguments nor its working directory pass through shell parsing.
    let modules = directory.join("node_modules");
    let entry = match program {
        "codex" => {
            let package = modules.join("@openai/codex");
            let (arch, target) = match env::consts::ARCH {
                "x86_64" => ("x64", "x86_64-pc-windows-msvc"),
                "aarch64" => ("arm64", "aarch64-pc-windows-msvc"),
                _ => return None,
            };
            let candidates = [
                package.join(format!("node_modules/@openai/codex-win32-{arch}/vendor")),
                modules.join(format!("@openai/codex-win32-{arch}/vendor")),
                package.join("vendor"),
            ];
            if let Some(binary) = candidates
                .into_iter()
                .map(|vendor| vendor.join(target).join("bin/codex.exe"))
                .find(|path| path.is_file())
            {
                return Some(Command::new(binary));
            }
            package.join("bin/codex.js")
        }
        "claude" => {
            let package = modules.join("@anthropic-ai/claude-code");
            let binary = package.join("bin/claude.exe");
            if binary.is_file() {
                return Some(Command::new(binary));
            }
            package.join("cli.js")
        }
        _ => return None,
    };
    if !entry.is_file() {
        return None;
    }
    let node = std::iter::once(directory)
        .chain(search_path.iter().map(PathBuf::as_path))
        .map(|path| path.join("node.exe"))
        .find(|path| path.is_file())?;
    let mut command = Command::new(node);
    command.arg(entry);
    Some(command)
}

impl AuthorizedDirectories {
    fn apply(&self, command: &mut Command) {
        if let Some(cwd) = &self.cwd {
            command.current_dir(cwd);
        }
        for path in &self.related {
            command.arg("--add-dir").arg(path);
        }
    }
}

fn question_command(
    agent: &str,
    options: &QuestionOptions<'_>,
    directories: Option<&AuthorizedDirectories>,
) -> Result<Command, String> {
    let (program, args) = spec(agent)?;
    let option_args = question_options(agent, options)?;
    // Resolve the executable before changing cwd and exclude relative PATH entries.
    let search_path = absolute_search_path();
    let home = env::var_os("HOME");
    let mut command = resolve_command(program, &search_path, home.as_deref().map(Path::new))
        .ok_or_else(|| format!("找不到本机 {agent} CLI，请检查安装及 PATH。"))?;
    // Same contract as scripts/autopilot/agent.mjs. A standalone CLI cannot
    // inherit the desktop parent's connection to its provisioning service.
    let runtime = runtime();
    for key in runtime.process_local {
        command.env_remove(key);
    }
    command.env(
        "PATH",
        env::join_paths(search_path).map_err(|e| e.to_string())?,
    );
    command
        .args(args.iter().filter(|arg| {
            match **arg {
                // Codex native delegation reads its parent's saved rollout.
                "--ephemeral" => options.session.is_none() && !options.review,
                "--no-session-persistence" => options.session.is_none(),
                _ => true,
            }
        }))
        .args(option_args);
    if agent == "Codex" {
        command.arg("--sandbox").arg(runtime.codex_sandbox);
    }
    if let Some(paths) = directories {
        paths.apply(&mut command);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.env("NoDefaultCurrentDirectoryInExePath", "1");
        command.creation_flags(0x08000000);
    }
    Ok(command)
}

fn resume_session(command: &mut Command, agent: &str, session: Option<&str>) -> Result<(), String> {
    if let Some(id) = session.filter(|s| !s.is_empty()) {
        if !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
            || id.starts_with('-')
        {
            return Err("会话标识无效".into());
        }
        command
            .arg(if agent == "Codex" {
                "resume"
            } else {
                "--resume"
            })
            .arg(id);
    }
    Ok(())
}

fn configure_mcp(command: &mut Command, agent: &str, servers: &[&Server], config: Option<&Path>) {
    if servers.is_empty() {
        return;
    }
    if agent == "Codex" {
        command.args(["-c", &codex_mcp_override(servers)]);
    } else if let Some(config) = config {
        command
            .arg("--mcp-config")
            .arg(config)
            .arg("--allowedTools")
            .args(
                servers
                    .iter()
                    .map(|server| format!("mcp__{}__*", server.name)),
            );
    }
}

fn codex_mcp_override(servers: &[&Server]) -> String {
    // A TOML basic string also accepts JSON string escaping, except for raw DEL.
    let quote = |value: &str| {
        serde_json::json!(value)
            .to_string()
            .replace('\u{7f}', "\\u007f")
    };
    let table = |key, values: &BTreeMap<String, String>| {
        if values.is_empty() {
            return String::new();
        }
        let pairs: Vec<_> = values
            .iter()
            .map(|(name, value)| format!("{} = {}", quote(name), quote(value)))
            .collect();
        format!(", {key} = {{ {} }}", pairs.join(", "))
    };
    let entries: Vec<_> = servers
        .iter()
        .map(|server| {
            let name = quote(&server.name);
            if server.url.is_empty() {
                let args: Vec<_> = server.args.iter().map(|arg| quote(arg)).collect();
                format!(
                    r#"{name} = {{ command = {}, args = [{}]{} }}"#,
                    quote(&server.command),
                    args.join(", "),
                    table("env", &server.env)
                )
            } else {
                format!(
                    r#"{name} = {{ url = {}{} }}"#,
                    quote(&server.url),
                    table("http_headers", &server.headers)
                )
            }
        })
        .collect();
    format!("mcp_servers={{{}}}", entries.join(", "))
}

fn claude_mcp_config(servers: &[&Server]) -> serde_json::Value {
    let entries: BTreeMap<_, _> = servers
        .iter()
        .map(|server| {
            let mut transport = if server.url.is_empty() {
                serde_json::json!({"type": "stdio", "command": server.command, "args": server.args})
            } else {
                serde_json::json!({"type": "http", "url": server.url})
            };
            if server.url.is_empty() && !server.env.is_empty() {
                transport["env"] = serde_json::json!(server.env);
            } else if !server.url.is_empty() && !server.headers.is_empty() {
                transport["headers"] = serde_json::json!(server.headers);
            }
            (server.name.as_str(), transport)
        })
        .collect();
    serde_json::json!({"mcpServers": entries})
}

fn question_options(agent: &str, options: &QuestionOptions<'_>) -> Result<Vec<String>, String> {
    let mut args = Vec::new();
    if let Some(model) = options.model.filter(|model| !model.is_empty()) {
        if model.len() > 100
            || model.starts_with('-')
            || !model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
        {
            return Err("模型名称无效".into());
        }
        args.extend(["--model".into(), model.into()]);
    }
    if let Some(effort) = options.effort {
        if !match agent {
            "Codex" => matches!(
                effort,
                "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
            ),
            "Claude" => matches!(
                effort,
                "low" | "medium" | "high" | "xhigh" | "max" | "ultracode"
            ),
            _ => false,
        } {
            return Err(format!("{agent} 不支持所选推理强度。"));
        }
        if agent == "Codex" {
            args.extend(["-c".into(), format!("model_reasoning_effort=\"{effort}\"")]);
        } else {
            args.extend(["--effort".into(), effort.into()]);
        }
    }
    if let Some(fast) = options.fast {
        if agent == "Codex" {
            let tier = if fast { "fast" } else { "default" };
            args.extend(["-c".into(), format!("service_tier=\"{tier}\"")]);
        } else {
            args.extend(["--settings".into(), format!(r#"{{"fastMode":{fast}}}"#)]);
        }
    }
    Ok(args)
}

fn question_message(prompt: &str, directories: Option<&AuthorizedDirectories>) -> String {
    if let Some(directories) = directories {
        let context = serde_json::json!({"cwd": directories.cwd, "related": directories.related});
        format!("当前会话的项目目录（JSON）：{context}\n\n{prompt}")
    } else {
        prompt.into()
    }
}

fn cli_failure(
    agent: &str,
    options: &QuestionOptions<'_>,
    stderr: &[u8],
    stdout: &[u8],
    context_full: bool,
) -> String {
    // Classify locally. Diagnostics can include prompts, paths and provider response bodies.
    let detail = format!(
        "{}\n{}",
        String::from_utf8_lossy(stderr),
        String::from_utf8_lossy(stdout)
    )
    .to_ascii_lowercase();
    let has = |terms: &[&str]| terms.iter().any(|term| detail.contains(term));
    if context_full
        || String::from_utf8_lossy(stderr).lines().any(|line| {
            let line = line.trim();
            ["ERROR:", "Error:", "API Error:"]
                .into_iter()
                .any(|prefix| {
                    line.strip_prefix(prefix)
                        .is_some_and(progress::context_limit_message)
                })
        })
    {
        if options.session.is_some_and(|id| !id.is_empty()) {
            format!("{agent} 原生会话上下文已满，继续执行时将使用本地对话记录。")
        } else {
            format!("{agent} 的输入超过模型上下文上限，请缩短消息后重试。")
        }
    } else if options.session.is_some_and(|id| !id.is_empty())
        && has(&[
            "no conversation found",
            "no saved rollout",
            "no saved session found with id",
            "no thread with id:",
            "session not found",
            "no session found",
            "failed to resume session",
            "could not find session",
            "thread not found",
        ])
    {
        format!("{agent} 原生会话不可用，继续执行时将使用本地对话记录。")
    } else if has(&[
        "model_not_found",
        "model not found",
        "invalid model",
        "not supported when using codex",
        "does not have access to model",
        "there's an issue with the selected model",
    ]) {
        let model = options.model.unwrap_or("默认模型");
        format!("{agent} 当前账号无法使用模型 {model}，请选择可用模型。")
    } else if has(&[
        "invalid_api_key",
        "unauthorized",
        "not logged in",
        "please run /login",
        "authentication_error",
        "error: login required",
    ]) {
        format!("{agent} 账户验证失败，请检查本机 CLI 登录状态。")
    } else if has(&[
        "rate_limit_exceeded",
        "rate_limit_error",
        "insufficient_quota",
        "usage limit",
        "credit balance",
        "status 429",
    ]) {
        format!("{agent} 当前请求受到账户额度或速率限制。")
    } else if has(&[
        "unexpected argument",
        "unknown option",
        "invalid value",
        "invalid type",
    ]) {
        format!("{agent} CLI 无法识别所选设置，请检查 CLI 版本、模型和推理强度。")
    } else if options.fast == Some(true) && has(&["service_tier", "fast mode"]) {
        format!("{agent} 当前模型或账号无法使用 Fast，请关闭 Fast 后重试。")
    } else {
        format!("{agent} CLI 未正常完成，请检查登录状态、版本、所选模型和网络。")
    }
}

#[test]
fn mcp_options_use_each_cli_transport_keys_and_preserve_values() {
    let local = Server {
        name: "local".into(),
        command: "node".into(),
        env: [("MCP.TOKEN".into(), "a=b\n\"c\"".into())].into(),
        ..Default::default()
    };
    let remote = Server {
        name: "remote".into(),
        url: "https://example.com/mcp".into(),
        headers: [("X.Auth".into(), "Bearer a=b".into())].into(),
        ..Default::default()
    };
    let servers = [&local, &remote];
    assert_eq!(
        codex_mcp_override(&servers),
        concat!(
            r#"mcp_servers={"local" = { command = "node", args = [], env = { "MCP.TOKEN" = "a=b\n\"c\"" } }, "#,
            r#""remote" = { url = "https://example.com/mcp", http_headers = { "X.Auth" = "Bearer a=b" } }}"#,
        )
    );
    assert_eq!(
        claude_mcp_config(&servers),
        serde_json::json!({
            "mcpServers": {
                "local": {"type": "stdio", "command": "node", "args": [], "env": {"MCP.TOKEN": "a=b\n\"c\""}},
                "remote": {"type": "http", "url": "https://example.com/mcp", "headers": {"X.Auth": "Bearer a=b"}}
            }
        })
    );
}

#[cfg(target_os = "macos")]
#[test]
fn codex_falls_back_to_executable_in_home() {
    use std::os::unix::fs::{symlink, PermissionsExt};

    let home = tempfile::tempdir().unwrap();
    let bin = home.path().join(".local/bin");
    fs::create_dir_all(&bin).unwrap();
    let installed = home.path().join("codex-installed");
    fs::write(&installed, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&installed, fs::Permissions::from_mode(0o755)).unwrap();
    let linked = bin.join("codex");
    symlink(&installed, &linked).unwrap();

    let mut command = resolve_command("codex", &[], Some(home.path()))
        .expect("macOS should find Codex under HOME when PATH has no candidate");
    assert_eq!(command.get_program(), linked.as_os_str());
    assert!(command.status().unwrap().success());
}

#[cfg(target_os = "macos")]
#[test]
fn macos_codex_prefers_first_executable_on_path() {
    use std::os::unix::fs::PermissionsExt;

    let home = tempfile::tempdir().unwrap();
    for (directory, mode) in [
        ("not-executable", 0o644),
        ("first", 0o755),
        ("second", 0o755),
        (".local/bin", 0o755),
    ] {
        let directory = home.path().join(directory);
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("codex");
        fs::write(&path, "#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
    }
    let search_path = ["not-executable", "first", "second"].map(|name| home.path().join(name));
    let command = resolve_command("codex", &search_path, Some(home.path())).unwrap();
    assert_eq!(
        command.get_program(),
        home.path().join("first/codex").as_os_str()
    );
}

#[cfg(target_os = "macos")]
#[test]
fn macos_codex_rejects_unusable_home_candidates() {
    use std::os::unix::fs::{symlink, PermissionsExt};

    let root = tempfile::tempdir().unwrap();
    for case in ["missing", "broken-link", "directory", "not-executable"] {
        let home = root.path().join(case);
        let bin = home.join(".local/bin");
        fs::create_dir_all(&bin).unwrap();
        let path = bin.join("codex");
        match case {
            "broken-link" => symlink(bin.join("missing"), &path).unwrap(),
            "directory" => fs::create_dir(&path).unwrap(),
            "not-executable" => {
                fs::write(&path, b"").unwrap();
                fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            }
            _ => {}
        }
        assert!(
            resolve_command("codex", &[], Some(&home)).is_none(),
            "{case}"
        );
    }
}

#[cfg(target_os = "macos")]
#[test]
fn macos_home_fallback_does_not_apply_to_claude() {
    use std::os::unix::fs::PermissionsExt;

    let home = tempfile::tempdir().unwrap();
    let bin = home.path().join(".local/bin");
    fs::create_dir_all(&bin).unwrap();
    let path = bin.join("claude");
    fs::write(&path, "#!/bin/sh\nexit 0\n").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();

    assert!(resolve_command("claude", &[], Some(home.path())).is_none());
    let command = resolve_command("claude", &[bin], Some(home.path())).unwrap();
    assert_eq!(command.get_program(), path.as_os_str());
}

#[test]
#[ignore = "live CLI round trip, requires a signed-in provider"]
fn live_agent_channel() {
    let agent = env::var("PLY_LIVE_AGENT").unwrap_or_else(|_| "Codex".into());
    let root = tempfile::Builder::new()
        .prefix("ply chat ")
        .tempdir()
        .unwrap();
    let channel = root.path().join(".ply/requirements/panels");
    fs::create_dir_all(&channel).unwrap();
    let marker = tempfile::NamedTempFile::new().unwrap();
    let token = marker
        .path()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    fs::write(
        channel.join("product.md"),
        format!("侧边栏和对话栏可拖宽。验收标记 {token}"),
    )
    .unwrap();
    let dirs = AuthorizedDirectories {
        cwd: Some(root.path().to_owned()),
        related: vec![],
    };
    let mut events = Vec::new();
    let result = ask_with_progress(
        &agent,
        "Ply 分栏验收。请实际执行 node -e \"require('fs').copyFileSync('.ply/requirements/panels/product.md','.ply/requirements/panels/next.md')\" 传递方案，然后在 Chat 回复已完成的操作。",
        QuestionOptions {model:(agent=="Codex").then_some("gpt-6.2-sol"),effort:Some("medium"),..Default::default()},
        Some(dirs), &Extensions::default(), |event| events.push(event), ||false,
    ).unwrap();
    let commands: Vec<_> = events.iter().filter(|e| e["title"] == "执行命令").collect();
    println!("{} {}", agent, serde_json::to_string(&commands).unwrap());
    assert!(commands.iter().any(|e| e["status"] == "running"));
    assert!(commands.iter().any(|e| e["status"] == "done"));
    assert_eq!(
        fs::read(channel.join("product.md")).unwrap(),
        fs::read(channel.join("next.md")).unwrap(),
        "{result}"
    );
    let result = ask_with_progress(
        &agent,
        "请通过命令执行 node -p \"require('fs').readFileSync('.ply/requirements/panels/next.md','utf8')\"，将交接文件中的验收标记原样回复到 Chat。",
        QuestionOptions {model:(agent=="Codex").then_some("gpt-6.2-sol"),effort:Some("medium"),..Default::default()},
        Some(AuthorizedDirectories {cwd: Some(root.path().to_owned()), related: vec![]}),
        &Extensions::default(), |event| if event["title"]=="执行命令" {println!("{event}")}, ||false,
    ).unwrap();
    assert!(result.contains(&token), "{result}");
    println!("Chat confirmed {token}");
}
