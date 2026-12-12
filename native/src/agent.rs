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
pub use images::ImageAttachment;

#[derive(Deserialize)]
pub struct SessionDirectories {
    cwd: Option<String>,
    #[serde(default)]
    related: Vec<String>,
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
        Ok(AuthorizedDirectories { cwd, related })
    }
}

// The Windows CLI can run without the packaged sandbox provisioning service.
const CODEX_SANDBOX: &str = if cfg!(windows) {
    "danger-full-access"
} else {
    "workspace-write"
};

fn spec(agent: &str) -> Result<(&'static str, &'static [&'static str]), String> {
    match agent {
        "Codex" => Ok((
            "codex",
            &[
                "exec",
                "--ephemeral",
                "--sandbox",
                CODEX_SANDBOX,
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
    let cwd = directories.as_ref().and_then(|paths| paths.cwd.as_deref());
    let servers: Vec<_> = extensions
        .servers
        .iter()
        .filter(|server| server.enabled)
        .collect();
    let use_claude_mcp = agent == "Claude" && !servers.is_empty();
    let mut command = question_command(agent, &options, directories.as_ref())?;
    let use_codex_images = agent == "Codex" && !options.images.is_empty();
    let mut temporary = (cwd.is_none() || use_claude_mcp || use_codex_images)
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
    resume_session(&mut command, agent, options.session)?;
    let mut message = question_message(prompt, directories.as_ref(), extensions);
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

#[test]
fn codex_uses_an_image_file_and_cleans_it_after_the_turn() {
    let mut temporary = QuestionDirectory::new().unwrap();
    let mut command = Command::new("codex");
    let image = ImageAttachment::from_base64("image/png".into(), "iVBORw0KGgo=").unwrap();
    let expected = image.bytes().to_vec();
    attach_codex_images(&mut command, &mut temporary, &[image]).unwrap();
    let args: Vec<_> = command.get_args().collect();
    assert_eq!(args[0], "--image");
    let path = PathBuf::from(args[1]);
    assert_eq!(path.extension().unwrap(), "png");
    assert_eq!(fs::read(&path).unwrap(), expected);
    drop(temporary);
    assert!(!path.exists());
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
    spec(agent)
        .ok()
        .is_some_and(|(program, _)| resolve_command(program, &absolute_search_path()).is_some())
}

fn resolve_command(program: &str, search_path: &[PathBuf]) -> Option<Command> {
    let executable = format!("{program}{}", env::consts::EXE_SUFFIX);
    for directory in search_path {
        let path = directory.join(&executable);
        if path.is_file() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if !path
                    .metadata()
                    .is_ok_and(|info| info.permissions().mode() & 0o111 != 0)
                {
                    continue;
                }
            }
            return Some(Command::new(path));
        }
        #[cfg(windows)]
        if directory.join(format!("{program}.cmd")).is_file() {
            if let Some(command) = npm_command(program, directory, search_path) {
                return Some(command);
            }
        }
    }
    None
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
    let mut command = resolve_command(program, &search_path)
        .ok_or_else(|| format!("找不到本机 {agent} CLI，请检查安装及 PATH。"))?;
    command.env(
        "PATH",
        env::join_paths(search_path).map_err(|e| e.to_string())?,
    );
    command
        .args(args.iter().filter(|arg| {
            options.session.is_none()
                || !matches!(**arg, "--ephemeral" | "--no-session-persistence")
        }))
        .args(option_args);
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

#[test]
fn resume_selects_one_provider_thread() {
    for (agent, flag) in [("Claude", "--resume"), ("Codex", "resume")] {
        let mut cmd = Command::new("test");
        resume_session(&mut cmd, agent, Some("")).unwrap();
        assert_eq!(cmd.get_args().count(), 0);
        resume_session(&mut cmd, agent, Some("abc-123")).unwrap();
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), [flag, "abc-123"]);
    }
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
    let entries: Vec<_> = servers
        .iter()
        .map(|server| {
            let name = quote(&server.name);
            if server.url.is_empty() {
                let args: Vec<_> = server.args.iter().map(|arg| quote(arg)).collect();
                format!(
                    r#"{name} = {{ command = {}, args = [{}] }}"#,
                    quote(&server.command),
                    args.join(", ")
                )
            } else {
                format!(r#"{name} = {{ url = {} }}"#, quote(&server.url))
            }
        })
        .collect();
    format!("mcp_servers={{{}}}", entries.join(", "))
}

fn claude_mcp_config(servers: &[&Server]) -> serde_json::Value {
    let entries: BTreeMap<_, _> = servers
        .iter()
        .map(|server| {
            let transport = if server.url.is_empty() {
                serde_json::json!({"type": "stdio", "command": server.command, "args": server.args})
            } else {
                serde_json::json!({"type": "http", "url": server.url})
            };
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

fn question_message(
    prompt: &str,
    directories: Option<&AuthorizedDirectories>,
    extensions: &Extensions,
) -> String {
    let mut message = String::new();
    if let Some(directories) = directories {
        let context = serde_json::json!({"cwd": directories.cwd, "related": directories.related});
        message.push_str(&format!("当前会话的项目目录（JSON）：{context}\n\n"));
    }
    let skills: Vec<_> = extensions
        .skills
        .iter()
        .filter(|skill| skill.enabled)
        .map(|skill| serde_json::json!({"name": skill.name, "content": skill.content}))
        .collect();
    if !skills.is_empty() {
        let skills = serde_json::json!(skills);
        message.push_str(&format!("Ply2 全局 Skill（JSON）：{skills}\n\n"));
    }
    message.push_str(prompt);
    message
}

fn cli_failure(agent: &str, options: &QuestionOptions<'_>, stderr: &[u8], stdout: &[u8]) -> String {
    // Classify locally. Diagnostics can include prompts, paths and provider response bodies.
    let detail = format!(
        "{}\n{}",
        String::from_utf8_lossy(stderr),
        String::from_utf8_lossy(stdout)
    )
    .to_ascii_lowercase();
    let has = |terms: &[&str]| terms.iter().any(|term| detail.contains(term));
    if options.session.is_some_and(|id| !id.is_empty()) && has(&[
        "no conversation found", "no saved rollout", "session not found", "no session found",
        "failed to resume session", "could not find session", "thread not found",
    ]) {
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
fn only_explicit_agents() {
    assert!(spec("other").is_err());
    assert!(spec("Codex")
        .unwrap()
        .1
        .windows(2)
        .any(|a| a == ["--sandbox", CODEX_SANDBOX]));
    assert!(matches!(
        CODEX_SANDBOX,
        "workspace-write" | "danger-full-access"
    ));
    let claude = spec("Claude").unwrap().1;
    assert!(claude
        .windows(2)
        .any(|a| a == ["--permission-mode", "acceptEdits"]));
    assert!(!claude.contains(&"--tools"));
    assert!(ask("Claude", "").is_err());
    assert!(ask_with_model("Claude", "hello", Some("--tools")).is_err());
    assert!(ask_with_model("Codex", "hello", Some("a b")).is_err());
}

#[test]
fn options_map_to_each_provider_without_shell_escaping() {
    let options = QuestionOptions {
        model: Some("gpt-6.3-astra"),
        effort: Some("medium"),
        fast: Some(true),
        ..QuestionOptions::default()
    };
    assert_eq!(
        question_options("Codex", &options).unwrap(),
        [
            "--model",
            "gpt-6.3-astra",
            "-c",
            r#"model_reasoning_effort="medium""#,
            "-c",
            r#"service_tier="fast""#
        ]
    );
    let options = QuestionOptions {
        model: Some("claude-opus-5-5"),
        effort: Some("high"),
        fast: Some(false),
        ..QuestionOptions::default()
    };
    assert_eq!(
        question_options("Claude", &options).unwrap(),
        [
            "--model",
            "claude-opus-5-5",
            "--effort",
            "high",
            "--settings",
            r#"{"fastMode":false}"#
        ]
    );
    for effort in ["--tools", "xhigh\n", "unexpected"] {
        let options = QuestionOptions {
            effort: Some(effort),
            ..QuestionOptions::default()
        };
        assert!(question_options("Codex", &options).is_err());
        assert!(question_options("Claude", &options).is_err());
    }
}

#[test]
fn skills_are_named_and_framed_in_stdin() {
    use crate::extensions::Skill;

    let content = "# 审查\r\n本行含 \"引号\"";
    let mut extensions = Extensions {
        skills: vec![
            Skill {
                name: "审查".into(),
                content: content.into(),
                enabled: true,
            },
            Skill {
                name: "已禁用".into(),
                content: "禁用正文".into(),
                enabled: false,
            },
        ],
        ..Extensions::default()
    };
    let message = question_message("检查方案", None, &extensions);
    let (_, skills) = message.lines().next().unwrap().split_once('：').unwrap();
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(skills).unwrap(),
        serde_json::json!([{"name": "审查", "content": content}])
    );
    assert!(message.ends_with("\n\n检查方案"));
    extensions.skills[0].enabled = false;
    let message = question_message("检查方案", None, &extensions);
    assert_eq!(message, "检查方案");
}

#[test]
fn mcp_transports_are_serialized_without_config_injection() {
    let stdio = Server {
        name: "stdio-server".into(),
        command: r#"C:\Tools and apps\probe.exe"#.into(),
        args: vec![
            r#"a" }, unexpected = { command = "ignored"#.into(),
            "".into(),
        ],
        enabled: true,
        ..Server::default()
    };
    let http = Server {
        name: "http-server".into(),
        url: "https://example.com/mcp?name=a%20b".into(),
        enabled: true,
        ..Server::default()
    };
    let servers = [&stdio, &http];
    let codex = codex_mcp_override(&servers);
    assert_eq!(
        codex,
        r#"mcp_servers={"stdio-server" = { command = "C:\\Tools and apps\\probe.exe", args = ["a\" }, unexpected = { command = \"ignored", ""] }, "http-server" = { url = "https://example.com/mcp?name=a%20b" }}"#
    );
    let mut command = Command::new("claude");
    let mut temporary = QuestionDirectory::new().unwrap();
    let config_path = temporary.write_mcp_config(&servers).unwrap().to_owned();
    configure_mcp(&mut command, "Claude", &servers, Some(&config_path));
    let args: Vec<_> = command.get_args().collect();
    assert!(args.windows(3).any(|args| args
        == [
            "--allowedTools",
            "mcp__stdio-server__*",
            "mcp__http-server__*"
        ]));
    assert_eq!(args[0], "--mcp-config");
    assert_eq!(args[1], config_path.as_os_str());
    assert_eq!(
        serde_json::from_reader::<_, serde_json::Value>(fs::File::open(&config_path).unwrap())
            .unwrap(),
        serde_json::json!({"mcpServers": {
            "stdio-server": {"type": "stdio", "command": stdio.command, "args": stdio.args},
            "http-server": {"type": "http", "url": http.url},
        }})
    );
    drop(temporary);
    assert!(!config_path.exists());
}

#[test]
fn sessions_without_enabled_servers_use_cli_defaults() {
    for agent in ["Codex", "Claude"] {
        let mut command = Command::new(agent);
        configure_mcp(&mut command, agent, &[], None);
        assert_eq!(command.get_args().count(), 0);
    }
}

#[test]
fn failure_reports_do_not_return_raw_diagnostics() {
    let options = QuestionOptions {
        model: Some("gpt-6.3-astra"),
        ..QuestionOptions::default()
    };
    let error = cli_failure("Codex", &options, b"model_not_found: secret", b"");
    assert!(error.contains("gpt-6.3-astra"));
    assert!(!error.contains("secret"));
}

#[test]
fn session_paths_require_confirmed_projects() {
    let primary = tempfile::tempdir().unwrap();
    let secondary = tempfile::tempdir().unwrap();
    let mut projects = Projects::default();
    assert!(projects.preview(primary.path()).is_err());
    for directory in [&primary, &secondary] {
        assert!(Command::new(crate::repository::git_program().unwrap())
            .current_dir(directory.path())
            .args(["init", "-q", "-b", "main"])
            .status()
            .unwrap()
            .success());
    }
    let cwd = projects.preview(primary.path()).unwrap().root;
    let binding = |related| SessionDirectories {
        cwd: Some(cwd.clone()),
        related,
    };

    assert!(binding(vec![]).authorize(&projects).is_err());
    projects.finish(&cwd, true).unwrap();
    let related = projects.preview(secondary.path()).unwrap().root;
    assert!(binding(vec![related.clone()]).authorize(&projects).is_err());
    projects.finish(&related, true).unwrap();

    let directories = binding(vec![related.clone(), cwd.clone(), related.clone()])
        .authorize(&projects)
        .unwrap();
    let mut command = Command::new("agent");
    directories.apply(&mut command);
    assert_eq!(command.get_current_dir(), Some(Path::new(&cwd)));
    assert!(command.get_args().eq(["--add-dir", related.as_str()]));
    let message = question_message("检查方案", Some(&directories), &Extensions::default());
    let context: serde_json::Value =
        serde_json::from_str(message.lines().next().unwrap().split_once('：').unwrap().1).unwrap();
    assert_eq!(
        context,
        serde_json::json!({"cwd": cwd, "related": [related]})
    );
    assert!(message.ends_with("\n\n检查方案"));

    let paths = SessionDirectories {
        cwd: None,
        related: vec![related],
    }
    .authorize(&projects)
    .unwrap();
    assert!(paths.cwd.is_none());
    assert_eq!(paths.related.len(), 1);
}
