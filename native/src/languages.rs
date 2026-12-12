use serde::Serialize;
use std::{
    collections::BTreeMap,
    env, fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};

const INSTALLING: &str = ".installing";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageStatus {
    installed: bool,
    can_install: bool,
    requirement: &'static str,
}

#[derive(Clone, Copy)]
enum Language {
    JavaScript,
    Go,
    Php,
}

impl Language {
    const ALL: [Self; 3] = [Self::JavaScript, Self::Go, Self::Php];

    fn parse(language: &str) -> Result<Self, String> {
        Self::ALL
            .into_iter()
            .find(|item| item.id() == language)
            .ok_or_else(|| "不支持此语言服务器".into())
    }

    fn id(self) -> &'static str {
        match self {
            Self::JavaScript => "js",
            Self::Go => "go",
            Self::Php => "php",
        }
    }

    fn program(self) -> &'static str {
        match self {
            Self::JavaScript => "typescript-language-server",
            Self::Go => "gopls",
            Self::Php => "intelephense",
        }
    }

    fn requirement(self) -> &'static str {
        match self {
            Self::JavaScript => "安装需要 Node.js 22.22.2 或更新版本及 npm",
            Self::Go => "安装需要 Go 工具链",
            Self::Php => "安装需要 Node.js 和 npm",
        }
    }

    fn node_entry(self) -> &'static str {
        match self {
            Self::JavaScript => "typescript-language-server/lib/cli.mjs",
            Self::Php => "intelephense/lib/intelephense.js",
            Self::Go => unreachable!(),
        }
    }

    fn lock(self) -> &'static Mutex<()> {
        static JS: Mutex<()> = Mutex::new(());
        static GO: Mutex<()> = Mutex::new(());
        static PHP: Mutex<()> = Mutex::new(());
        match self {
            Self::JavaScript => &JS,
            Self::Go => &GO,
            Self::Php => &PHP,
        }
    }
}

struct Tools {
    directories: Vec<PathBuf>,
}

impl Tools {
    fn find() -> Self {
        let mut directories: Vec<_> = env::var_os("PATH")
            .as_ref()
            .map(|value| env::split_paths(value).collect())
            .unwrap_or_default();
        if let Some(home) = env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
            let home = PathBuf::from(home);
            directories.extend([
                home.join(".local/bin"),
                home.join(".volta/bin"),
                home.join("go/bin"),
            ]);
        }
        if let Some(bin) = env::var_os("GOBIN").filter(|value| !value.is_empty()) {
            directories.push(PathBuf::from(bin));
        }
        if let Some(paths) = env::var_os("GOPATH") {
            directories.extend(env::split_paths(&paths).map(|path| path.join("bin")));
        }
        if let Some(prefix) = env::var_os("NPM_CONFIG_PREFIX") {
            let prefix = PathBuf::from(prefix);
            directories.push(if cfg!(windows) {
                prefix
            } else {
                prefix.join("bin")
            });
        }
        #[cfg(windows)]
        {
            if let Some(app_data) = env::var_os("APPDATA") {
                directories.push(PathBuf::from(app_data).join("npm"));
            }
            if let Some(program_files) = env::var_os("ProgramFiles") {
                let root = PathBuf::from(program_files);
                directories.extend([root.join("nodejs"), root.join("Go/bin")]);
            }
        }
        #[cfg(unix)]
        directories.extend([
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/local/go/bin"),
        ]);
        directories.retain(|path| path.is_absolute());
        Self { directories }
    }

    fn executable(&self, name: &str) -> Option<PathBuf> {
        self.directories
            .iter()
            .find_map(|directory| executable(directory, name))
    }

    fn command(&self, program: PathBuf) -> Command {
        let mut command = Command::new(program);
        if let Ok(path) = env::join_paths(&self.directories) {
            command.env("PATH", path);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        command
    }

    fn installer(&self, language: Language) -> Option<Command> {
        if matches!(language, Language::Go) {
            return self.executable("go").map(|go| self.command(go));
        }
        #[cfg(windows)]
        {
            // Use npm's Node entry instead of executing its batch wrapper.
            let node = self.executable("node")?;
            let entry = self
                .directories
                .iter()
                .map(|directory| directory.join("node_modules/npm/bin/npm-cli.js"))
                .find(|path| path.is_file())?;
            let mut command = self.command(node);
            command.arg(entry);
            Some(command)
        }
        #[cfg(unix)]
        {
            self.executable("node")?;
            self.executable("npm").map(|npm| self.command(npm))
        }
    }

    fn server(&self, install_root: &Path, language: Language) -> Option<Command> {
        let local = install_root.join(language.id());
        let installation_finished = !local.join(INSTALLING).is_file();
        if matches!(language, Language::Go) {
            return installation_finished
                .then(|| executable(&local, language.program()))
                .flatten()
                .or_else(|| self.executable(language.program()))
                .map(|program| self.command(program));
        }

        let node = self.executable("node")?;
        let local_modules = local.join("node_modules");
        let entry = local_modules.join(language.node_entry());
        if installation_finished
            && entry.is_file()
            && (!matches!(language, Language::JavaScript)
                || local_modules.join("typescript/lib/tsserver.js").is_file())
        {
            let mut command = self.command(node);
            command.arg(entry).arg("--stdio");
            return Some(command);
        }

        for directory in &self.directories {
            if let Some(program) = executable(directory, language.program()) {
                let mut command = self.command(program);
                command.arg("--stdio");
                return Some(command);
            }
            #[cfg(windows)]
            {
                let entry = directory.join("node_modules").join(language.node_entry());
                if entry.is_file() {
                    let mut command = self.command(node);
                    command.arg(entry).arg("--stdio");
                    return Some(command);
                }
            }
        }
        None
    }

    fn status(&self, root: &Path, language: Language) -> LanguageStatus {
        LanguageStatus {
            installed: self.server(root, language).is_some(),
            can_install: self.installer(language).is_some(),
            requirement: language.requirement(),
        }
    }
}

fn executable(directory: &Path, name: &str) -> Option<PathBuf> {
    let path = directory.join(format!("{name}{}", env::consts::EXE_SUFFIX));
    let info = path.metadata().ok()?;
    if !info.is_file() {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if info.permissions().mode() & 0o111 == 0 {
            return None;
        }
    }
    Some(path)
}

pub fn statuses(install_root: &Path) -> BTreeMap<&'static str, LanguageStatus> {
    let tools = Tools::find();
    Language::ALL
        .into_iter()
        .map(|language| (language.id(), tools.status(install_root, language)))
        .collect()
}

pub fn server_command(install_root: &Path, language: &str) -> Result<Command, String> {
    let language = Language::parse(language)?;
    Tools::find().server(install_root, language).ok_or_else(|| {
        format!(
            "未找到 {}，请在设置的 LSP 语言支持中安装",
            language.program()
        )
    })
}

pub fn install(install_root: &Path, language: &str) -> Result<LanguageStatus, String> {
    let language = Language::parse(language)?;
    let _install = language.lock().lock().map_err(|error| error.to_string())?;
    let tools = Tools::find();
    let status = tools.status(install_root, language);
    if status.installed {
        return Ok(status);
    }
    let mut command = tools
        .installer(language)
        .ok_or_else(|| language.requirement().to_string())?;
    let destination = install_root.join(language.id());
    fs::create_dir_all(&destination).map_err(|error| format!("无法创建安装目录。{error}"))?;
    let destination = dunce::canonicalize(destination).map_err(|error| error.to_string())?;
    let installing = destination.join(INSTALLING);
    fs::write(&installing, []).map_err(|error| format!("无法暂存安装状态。{error}"))?;
    command.current_dir(&destination).stdin(Stdio::null());
    match language {
        Language::Go => {
            command
                .env("GOBIN", &destination)
                .args(["install", "golang.org/x/tools/gopls@latest"]);
        }
        Language::JavaScript | Language::Php => {
            command
                .args([
                    "install",
                    "--no-audit",
                    "--no-fund",
                    "--engine-strict",
                    "--prefix",
                ])
                .arg(&destination)
                .arg(language.program());
            if matches!(language, Language::JavaScript) {
                command.arg("typescript@6");
            }
        }
    }
    let output = command
        .output()
        .map_err(|error| format!("无法启动 {} 安装。{error}", language.program()))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        let lines: Vec<_> = detail.lines().collect();
        return Err(format!(
            "{} 安装失败。{}",
            language.program(),
            lines[lines.len().saturating_sub(10)..].join("\n")
        ));
    }
    fs::remove_file(installing).map_err(|error| format!("无法保存安装状态。{error}"))?;
    let status = tools.status(install_root, language);
    if !status.installed {
        return Err(format!("安装后未找到 {}", language.program()));
    }
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incomplete_install_uses_system_server_until_install_finishes() {
        let root = tempfile::tempdir().unwrap();
        let local = root.path().join("go");
        let system = root.path().join("system");
        let tools = Tools {
            directories: vec![system.clone()],
        };
        for directory in [&local, &system] {
            fs::create_dir(directory).unwrap();
            let binary = directory.join(format!("gopls{}", env::consts::EXE_SUFFIX));
            fs::write(&binary, []).unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&binary, fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        fs::write(local.join(INSTALLING), []).unwrap();
        assert!(Path::new(
            tools
                .server(root.path(), Language::Go)
                .unwrap()
                .get_program()
        )
        .starts_with(&system));
        fs::remove_file(local.join(INSTALLING)).unwrap();
        assert!(Path::new(
            tools
                .server(root.path(), Language::Go)
                .unwrap()
                .get_program()
        )
        .starts_with(&local));
    }
}
