use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::{
    ambient_authority,
    fs::{Dir, File, Metadata, OpenOptions},
};
use cap_tempfile::{TempDir, TempFile};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    env, io,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::OnceLock,
    time::UNIX_EPOCH,
};

const MAX_TEXT: usize = 256 * 1024;
const MAX_PATHS: usize = 4_000;
const MAX_INDEX_ENTRIES: usize = 20_000;
const PROJECT_INDEX: [&str; 3] = ["--cached", "--others", "--exclude-standard"];
const NEED_AUTHORIZATION: &str = "项目目录未获访问授权";
const GIT_ROOT_REQUIRED: &str = "请选择 Git 项目根目录";
const HEAD_CHANGED: &str = "Git HEAD 已变化，请重新打开文件并核对改动";
const FILE_CHANGED: &str = "磁盘文件已变化，请保留草稿并重新打开文件";

#[derive(Debug, Serialize)]
pub struct Listing {
    pub folder: bool,
    pub root: String,
    pub name: String,
    pub branch: String,
    pub head: String,
    pub paths: Vec<String>,
    pub directories: Vec<String>,
    pub changes: Vec<GitChange>,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChange {
    path: String,
    index: char,
    worktree: char,
    #[serde(skip_serializing_if = "Option::is_none")]
    original_path: Option<String>,
}

impl GitChange {
    fn deleted(&self) -> bool {
        self.index == 'D' || self.worktree == 'D'
    }
}

#[derive(Debug, Serialize)]
pub struct Source {
    pub path: String,
    pub text: String,
    pub base: String,
    pub branch: String,
    pub head: String,
}

#[derive(Debug, Serialize)]
pub struct SearchFile {
    pub path: String,
    pub text: String,
}

#[derive(Debug, Serialize)]
pub struct SearchPaths {
    pub paths: Vec<String>,
    pub truncated: bool,
}

#[derive(Deserialize)]
pub struct FileChange {
    pub path: String,
    pub expected: String,
    pub head: String,
    pub text: String,
}

#[derive(Deserialize)]
pub struct FileSnapshot {
    pub text: String,
    pub head: String,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct ProjectAuthorization {
    pub(crate) root: String,
    directory: FileIdentity,
    git: Option<GitIdentity>,
    #[serde(default)]
    folder_only: bool,
}

impl ProjectAuthorization {
    pub(crate) fn from_legacy(root: &str, folder: bool) -> Result<Self, String> {
        if folder {
            return Err(GIT_ROOT_REQUIRED.into());
        }
        let path = Path::new(root);
        if !path.is_absolute() || dunce::canonicalize(path).map_err(io_error)? != path {
            return Err("项目目录位置已变化".into());
        }
        let dir = Dir::open_ambient_dir(path, ambient_authority()).map_err(io_error)?;
        let git = git_identity(&dir)?;
        if git.is_none() {
            return Err(GIT_ROOT_REQUIRED.into());
        }
        Ok(Self {
            root: root.to_owned(),
            directory: FileIdentity::from_metadata(&dir.dir_metadata().map_err(io_error)?),
            git,
            folder_only: false,
        })
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
struct FileIdentity {
    device: u64,
    inode: u64,
    created: Option<(u64, u32)>,
}

impl FileIdentity {
    fn from_metadata(metadata: &Metadata) -> Self {
        let created = metadata
            .created()
            .ok()
            .and_then(|time| time.into_std().duration_since(UNIX_EPOCH).ok())
            .map(|duration| (duration.as_secs(), duration.subsec_nanos()));
        Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            created,
        }
    }
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
enum GitIdentity {
    Directory(FileIdentity),
    WorktreeFile(FileIdentity, String),
}

fn git_identity(dir: &Dir) -> Result<Option<GitIdentity>, String> {
    let metadata = match dir.symlink_metadata(".git") {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_error(error)),
    };
    if is_link(&metadata) {
        return Err("Git 元数据目录包含符号链接".into());
    }
    if metadata.is_dir() {
        return Ok(Some(GitIdentity::Directory(FileIdentity::from_metadata(
            &metadata,
        ))));
    }
    let (_, metadata, location) = read_text(dir, ".git", false)?;
    Ok(Some(GitIdentity::WorktreeFile(
        FileIdentity::from_metadata(&metadata),
        location,
    )))
}

fn open_authorized_directory(
    root: &Path,
    authorization: &ProjectAuthorization,
) -> Result<Dir, String> {
    let access_error = |error: io::Error| match error.kind() {
        io::ErrorKind::NotFound => format!("项目目录不存在：{}", root.display()),
        io::ErrorKind::PermissionDenied => format!("项目目录访问权限不足：{}", root.display()),
        _ => format!("无法访问项目目录 {}：{error}", root.display()),
    };
    if !root.is_absolute() || dunce::canonicalize(root).map_err(access_error)? != root {
        return Err(format!("项目目录位置已变化：{}", root.display()));
    }
    let dir = Dir::open_ambient_dir(root, ambient_authority()).map_err(access_error)?;
    let metadata = dir.dir_metadata().map_err(access_error)?;
    if FileIdentity::from_metadata(&metadata) != authorization.directory {
        return Err(format!("项目目录身份已变化：{}", root.display()));
    }
    let current_git = git_identity(&dir)
        .map_err(|error| format!("无法验证项目目录 {} 的 Git 元数据：{error}", root.display()))?;
    if current_git != authorization.git {
        return Err(format!(
            "项目目录的类型或 Git 元数据已变化：{}",
            root.display()
        ));
    }
    Ok(dir)
}

struct AuthorizedProject {
    authorization: ProjectAuthorization,
    opened: OnceLock<Project>,
}

#[derive(Default)]
pub struct Projects {
    authorized: HashMap<String, AuthorizedProject>,
    pending: Option<(String, Project)>,
}

impl Projects {
    pub fn with_authorizations(authorizations: Vec<ProjectAuthorization>) -> Self {
        Self {
            authorized: authorizations
                .into_iter()
                .map(|authorization| {
                    (
                        authorization.root.clone(),
                        AuthorizedProject {
                            authorization,
                            opened: OnceLock::new(),
                        },
                    )
                })
                .collect(),
            pending: None,
        }
    }

    /// Publish a batch of newly created worktrees only after all checks and
    /// the single catalog transaction succeed. A picker preview stays separate.
    pub fn register_worktrees(
        &mut self,
        prepared: &crate::git_flow::Prepared,
        persist: impl FnOnce(&[ProjectAuthorization]) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut staged = Self::default();
        let mut records = Vec::new();
        for workspace in &prepared.workspaces {
            if workspace.mode != crate::git_flow::Mode::Worktree {
                return Err("只能登记新建的 Git 工作树".into());
            }
            self.authorized_root(workspace.project_root.to_str().ok_or("项目路径无效")?)?;
            let listing = staged.preview(&workspace.workspace_root)?;
            if Path::new(&listing.root) != workspace.workspace_root
                || listing.branch != workspace.branch
            {
                return Err("新建工作树的路径或分支已变化".into());
            }
            staged.finish_with(&listing.root, true, |record| {
                records.push(record.clone());
                Ok(())
            })?;
        }
        persist(&records)?;
        self.authorized.extend(staged.authorized);
        Ok(())
    }

    pub fn verify_worktree_removal(&mut self, root: &str) -> Result<(), String> {
        let path = Path::new(root);
        match std::fs::symlink_metadata(path) {
            Ok(_) => {
                let saved = self.authorized.get_mut(root).ok_or(NEED_AUTHORIZATION)?;
                if !matches!(saved.authorization.git, Some(GitIdentity::WorktreeFile(..))) {
                    return Err("需求工作树与已授权的项目目录不符".into());
                }
                // Drop cached directory handles before Git removes the worktree.
                saved.opened.take();
                Project::restore(&saved.authorization)?;
                Ok(())
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!("无法访问需求工作树 {}：{error}", path.display())),
        }
    }

    pub fn forget_worktrees(&mut self, roots: &[String]) {
        for root in roots {
            self.authorized.remove(root);
            if self.pending.as_ref().is_some_and(|(key, _)| key == root) {
                self.pending = None;
            }
        }
    }

    /// Only call with a project root explicitly selected in the native dialog.
    pub fn authorize(&mut self, selected: &Path) -> Result<Listing, String> {
        let listing = self.preview(selected)?;
        self.finish(&listing.root, true)?;
        Ok(listing)
    }

    /// Inspect a picker selection without enabling task I/O until confirmation.
    pub fn preview(&mut self, selected: &Path) -> Result<Listing, String> {
        self.pending = None;
        let root = dunce::canonicalize(selected).map_err(io_error)?;
        let key = root.to_str().ok_or("项目路径必须是 UTF-8")?.to_owned();
        let dir = Dir::open_ambient_dir(&root, ambient_authority()).map_err(io_error)?;
        let git_identity = git_identity(&dir)?;
        if git_identity.is_none() {
            return Err(GIT_ROOT_REQUIRED.into());
        }
        let git = git_program()?;
        let authorization = ProjectAuthorization {
            root: key.clone(),
            directory: FileIdentity::from_metadata(&dir.dir_metadata().map_err(io_error)?),
            git: git_identity,
            folder_only: false,
        };
        let project = Project {
            root,
            dir,
            git,
            authorization,
        };
        let listing = project.list(&key)?;
        self.pending = Some((key, project));
        Ok(listing)
    }

    pub fn finish(&mut self, root: &str, accept: bool) -> Result<(), String> {
        self.finish_with(root, accept, |_| Ok(()))
    }

    pub fn finish_with(
        &mut self,
        root: &str,
        accept: bool,
        persist: impl FnOnce(&ProjectAuthorization) -> Result<(), String>,
    ) -> Result<(), String> {
        if self.pending.as_ref().map(|(key, _)| key.as_str()) != Some(root) {
            return Err("待确认的项目目录已变化".into());
        }
        if let Some((_, project)) = self.pending.as_ref().filter(|_| accept) {
            project.check_root()?;
            project.check_git_worktree()?;
            persist(&project.authorization)?;
        }
        if let Some((key, project)) = self.pending.take().filter(|_| accept) {
            self.authorized.insert(
                key,
                AuthorizedProject {
                    authorization: project.authorization.clone(),
                    opened: OnceLock::from(project),
                },
            );
        }
        Ok(())
    }

    pub fn authorized_root(&self, root: &str) -> Result<PathBuf, String> {
        let project = self.project(root)?;
        project.check_git_worktree()?;
        Ok(project.root.clone())
    }

    pub fn authorized_directory(&self, root: &str) -> Result<PathBuf, String> {
        self.authorized_root(root)
    }

    pub fn verify_branch(&self, root: &str, expected: &str) -> Result<(), String> {
        let project = self.project(root)?;
        project.check_git_worktree()?;
        project.check_branch(expected)
    }

    pub fn list(&self, root: &str) -> Result<Listing, String> {
        self.project(root)?.list(root)
    }

    pub fn read(&self, root: &str, path: &str) -> Result<Source, String> {
        self.project(root)?.read(path)
    }

    pub fn search_files(&self, root: &str, paths: Vec<String>) -> Result<Vec<SearchFile>, String> {
        let project = self.project(root)?;
        let files = project.search_files(paths)?;
        project.check_root()?;
        Ok(files)
    }

    pub fn search_paths(&self, root: &str) -> Result<SearchPaths, String> {
        let project = self.project(root)?;
        let (paths, truncated) = project.index(MAX_INDEX_ENTRIES)?;
        project.check_root()?;
        Ok(SearchPaths { paths, truncated })
    }

    pub fn create_entry(
        &self,
        root: &str,
        path: &str,
        directory: bool,
        branch: Option<&str>,
    ) -> Result<(), String> {
        self.project(root)?.create_entry(path, directory, branch)
    }

    pub fn read_plan(&self, root: &str, path: &str) -> Result<Option<Source>, String> {
        self.project(root)?.read_plan(path)
    }

    pub fn write_plan(
        &self,
        root: &str,
        path: &str,
        text: &str,
        expected: Option<&FileSnapshot>,
        branch: Option<&str>,
    ) -> Result<Source, String> {
        self.project(root)?.write_plan(path, text, expected, branch)
    }

    pub fn read_diff(&self, root: &str, path: &str) -> Result<Source, String> {
        self.project(root)?.read_diff(path)
    }

    pub fn write(
        &self,
        root: &str,
        path: &str,
        expected: &str,
        text: &str,
        head: &str,
    ) -> Result<(), String> {
        self.project(root)?.write(path, expected, text, head)
    }

    pub fn verify(&self, root: &str, path: &str, expected: &str, head: &str) -> Result<(), String> {
        self.project(root)?.verify(path, expected, head)
    }

    pub fn verify_files(&self, root: &str, files: &[FileChange]) -> Result<(), String> {
        let project = self.project(root)?;
        project.check_files(files).map(|_| ())
    }

    pub fn write_files(&self, root: &str, files: &[FileChange]) -> Result<(), String> {
        self.project(root)?.write_files(files)
    }

    fn project(&self, root: &str) -> Result<&Project, String> {
        let saved = self.authorized.get(root).ok_or(NEED_AUTHORIZATION)?;
        if let Some(project) = saved.opened.get() {
            project.check_root()?;
            return Ok(project);
        }
        let project = Project::restore(&saved.authorization)?;
        Ok(saved.opened.get_or_init(|| project))
    }
}

struct Project {
    root: PathBuf,
    dir: Dir,
    git: PathBuf,
    authorization: ProjectAuthorization,
}

struct CheckedFile<'a> {
    change: &'a FileChange,
    parent: Dir,
    name: &'a str,
    original: Metadata,
}

struct StagedWrite<'a> {
    file: &'a CheckedFile<'a>,
    replacement: TempFile<'a>,
    replacement_metadata: Metadata,
    backup: TempFile<'a>,
}

impl Project {
    fn restore(authorization: &ProjectAuthorization) -> Result<Self, String> {
        if authorization.folder_only || authorization.git.is_none() {
            return Err(GIT_ROOT_REQUIRED.into());
        }
        let root = PathBuf::from(&authorization.root);
        let dir = open_authorized_directory(&root, authorization)?;
        let git = git_program()?;
        let project = Self {
            root,
            dir,
            git,
            authorization: authorization.clone(),
        };
        project.check_root()?;
        project.check_git_worktree()?;
        Ok(project)
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.git);
        command
            .current_dir(&self.root)
            .stdin(Stdio::null())
            .args([
                "--no-replace-objects",
                "--literal-pathspecs",
                "-c",
                "core.fsmonitor=false",
            ])
            .args(args);
        for (name, _) in env::vars_os() {
            if name
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("GIT_")
            {
                command.env_remove(name);
            }
        }
        command.envs([
            ("GIT_OPTIONAL_LOCKS", "0"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GIT_NO_LAZY_FETCH", "1"),
        ]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        command
    }

    fn git(&self, args: &[&str]) -> Result<Vec<u8>, String> {
        let output = self.command(args).output().map_err(io_error)?;
        if !output.status.success() {
            return Err(git_error(&output.stderr));
        }
        Ok(output.stdout)
    }

    fn check_root(&self) -> Result<(), String> {
        let current = open_authorized_directory(&self.root, &self.authorization)?;
        let metadata = current.dir_metadata().map_err(io_error)?;
        if !same_file(&metadata, &self.dir.dir_metadata().map_err(io_error)?) {
            return Err(format!("项目目录身份已变化：{}", self.root.display()));
        }
        Ok(())
    }

    fn head(&self) -> Result<String, String> {
        let output = self
            .command(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
            .output()
            .map_err(io_error)?;
        match output.status.code() {
            Some(0) => object_id(&output.stdout),
            Some(1) if output.stderr.is_empty() => Ok(String::new()),
            _ => Err(git_error(&output.stderr)),
        }
    }

    fn branch(&self) -> Result<String, String> {
        let output = self
            .command(&["symbolic-ref", "--quiet", "--short", "HEAD"])
            .output()
            .map_err(io_error)?;
        match output.status.code() {
            Some(0) => {
                utf8(&output.stdout).map(|value| value.trim_end_matches(['\r', '\n']).to_owned())
            }
            Some(1) => Ok("HEAD".into()),
            _ => Err(git_error(&output.stderr)),
        }
    }

    fn check_head(&self, expected: &str) -> Result<(), String> {
        self.check_root()?;
        if self.head()? != expected {
            return Err(HEAD_CHANGED.into());
        }
        Ok(())
    }

    fn check_branch(&self, expected: &str) -> Result<(), String> {
        if self.branch()? != expected {
            return Err(format!(
                "Git 分支已切换，请在项目 {} 切回分支 {expected}",
                self.root.display()
            ));
        }
        Ok(())
    }

    fn list(&self, key: &str) -> Result<Listing, String> {
        self.check_root()?;
        self.check_git_worktree()?;
        let mut listing = Listing {
            folder: false,
            root: key.to_owned(),
            name: self
                .root
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or(key)
                .to_owned(),
            branch: String::new(),
            head: String::new(),
            paths: Vec::new(),
            directories: Vec::new(),
            changes: Vec::new(),
            truncated: false,
        };
        listing.head = self.head()?;
        listing.branch = self.branch()?;
        (listing.paths, listing.truncated) = self.index(MAX_PATHS)?;
        let (directories, directories_truncated) = self.directories()?;
        listing.directories = directories;
        listing.truncated |= directories_truncated;
        let (changes, truncated) = self.status()?;
        listing.changes = changes
            .into_iter()
            .filter(|change| listing.paths.binary_search(&change.path).is_ok() || change.deleted())
            .collect();
        listing.truncated |= truncated || listing.changes.len() > MAX_PATHS;
        listing.changes.truncate(MAX_PATHS);
        self.check_head(&listing.head)?;
        Ok(listing)
    }

    fn status(&self) -> Result<(Vec<GitChange>, bool), String> {
        let mut child = self
            .command(&[
                "status",
                "--porcelain=v1",
                "-z",
                "--untracked-files=all",
                "--ignore-submodules=all",
                "--renames",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(io_error)?;
        let mut output = BufReader::new(child.stdout.take().ok_or("无法读取 Git 状态")?);
        let result = read_status(&mut output);
        if !matches!(&result, Ok((_, false))) {
            let _ = child.kill();
        }
        drop(output);
        let status = child.wait().map_err(io_error)?;
        let (changes, truncated) = result?;
        if !truncated && !status.success() {
            return Err("无法读取 Git 状态".into());
        }
        Ok((changes, truncated))
    }

    fn check_git_worktree(&self) -> Result<(), String> {
        if !utf8(&self.git(&["rev-parse", "--show-prefix"])?)?
            .trim_end_matches(['\r', '\n'])
            .is_empty()
            || utf8(&self.git(&["rev-parse", "--is-inside-work-tree"])?)?
                .trim_end_matches(['\r', '\n'])
                != "true"
        {
            return Err(GIT_ROOT_REQUIRED.into());
        }
        Ok(())
    }

    fn index(&self, limit: usize) -> Result<(Vec<String>, bool), String> {
        let mut paths = BTreeSet::new();
        let truncated = self.visit_index(&PROJECT_INDEX, |path| {
            self.resolve_file(path).is_ok() && paths.insert(path.to_owned()) && paths.len() > limit
        })?;
        Ok((paths.into_iter().take(limit).collect(), truncated))
    }

    fn directories(&self) -> Result<(Vec<String>, bool), String> {
        let mut pending = Vec::new();
        // Git includes empty untracked directories but collapses each untracked tree.
        let mut truncated =
            self.visit_index(&["--others", "--directory", "--exclude-standard"], |path| {
                if let Some(directory) = path.strip_suffix('/') {
                    pending.push(directory.to_owned());
                }
                pending.len() > MAX_PATHS
            })?;
        let mut directories = Vec::new();
        'levels: while !pending.is_empty() {
            let mut children = Vec::new();
            for path in pending {
                if directories.len() == MAX_PATHS {
                    truncated = true;
                    break 'levels;
                }
                let Ok((parent, name)) = self.resolve(&path) else {
                    continue;
                };
                let Ok(dir) = parent.open_dir_nofollow(name) else {
                    continue;
                };
                if dir.symlink_metadata(".git").is_ok() {
                    continue;
                }
                if let Ok(entries) = dir.entries() {
                    for entry in entries.filter_map(Result::ok) {
                        if children.len() == MAX_INDEX_ENTRIES {
                            truncated = true;
                            break;
                        }
                        let name = entry.file_name();
                        if let Some(name) = name.to_str().filter(|name| safe_component(name)) {
                            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                                children.push(format!("{path}/{name}"));
                            }
                        }
                    }
                }
                directories.push(path);
            }
            self.remove_ignored_directories(&mut children)?;
            pending = children;
        }
        directories.sort_unstable();
        Ok((directories, truncated))
    }

    fn remove_ignored_directories(&self, paths: &mut Vec<String>) -> Result<(), String> {
        if paths.is_empty() {
            return Ok(());
        }
        let mut child = self
            .command(&["--no-literal-pathspecs", "check-ignore", "-z", "--stdin"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(io_error)?;
        let mut stdin = child.stdin.take().ok_or("无法检查 Git 忽略规则")?;
        let ignored = std::thread::scope(|scope| {
            let paths = &*paths;
            let writer = scope.spawn(move || -> io::Result<()> {
                for path in paths {
                    stdin.write_all(path.as_bytes())?;
                    stdin.write_all(b"/\0")?;
                }
                Ok(())
            });
            let output = child.wait_with_output().map_err(io_error)?;
            if !matches!(output.status.code(), Some(0 | 1)) {
                return Err(git_error(&output.stderr));
            }
            writer
                .join()
                .expect("Git ignore input writer")
                .map_err(io_error)?;
            Ok(output.stdout)
        })?;
        let ignored: HashSet<_> = ignored
            .split(|byte| *byte == 0)
            .filter_map(|path| path.strip_suffix(b"/"))
            .collect();
        paths.retain(|path| !ignored.contains(path.as_bytes()));
        Ok(())
    }

    fn visit_index(
        &self,
        args: &[&str],
        mut visit: impl FnMut(&str) -> bool,
    ) -> Result<bool, String> {
        let mut child = self
            .command(&["ls-files", "-z"])
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(io_error)?;
        let mut output = BufReader::new(child.stdout.take().ok_or("无法读取 Git 文件索引")?);
        let mut entry = Vec::new();
        let result: Result<bool, String> = (|| {
            for number in 0..=MAX_INDEX_ENTRIES {
                entry.clear();
                if output.read_until(0, &mut entry).map_err(io_error)? == 0 {
                    return Ok(false);
                }
                if number == MAX_INDEX_ENTRIES {
                    return Ok(true);
                }
                let Some(bytes) = entry.strip_suffix(&[0]) else {
                    return Err("Git 文件索引不完整".into());
                };
                if utf8(bytes).is_ok_and(&mut visit) {
                    return Ok(true);
                }
            }
            Ok(false)
        })();
        if !matches!(&result, Ok(false)) {
            let _ = child.kill();
        }
        drop(output);
        let status = child.wait().map_err(io_error)?;
        let truncated = result?;
        if !truncated && !status.success() {
            return Err("无法读取 Git 文件索引".into());
        }
        Ok(truncated)
    }

    fn resolve<'a>(&self, path: &'a str) -> Result<(Dir, &'a str), String> {
        self.resolve_parent(path, false).map_err(io_error)
    }

    fn resolve_parent<'a>(&self, path: &'a str, create: bool) -> io::Result<(Dir, &'a str)> {
        if path.split('/').any(|part| !safe_component(part)) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "文件路径无效"));
        }
        let mut dir = self.dir.try_clone()?;
        let mut components = path.rsplitn(2, '/');
        let name = components.next().unwrap_or_default();
        if let Some(parent) = components.next() {
            for component in parent.split('/') {
                let metadata = match dir.symlink_metadata(component) {
                    Err(error) if create && error.kind() == io::ErrorKind::NotFound => {
                        match dir.create_dir(component) {
                            Ok(()) => (),
                            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
                            Err(error) => return Err(error),
                        }
                        dir.symlink_metadata(component)?
                    }
                    result => result?,
                };
                if !metadata.is_dir() || is_link(&metadata) {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidInput,
                        "无法打开符号链接或非项目目录",
                    ));
                }
                dir = dir.open_dir_nofollow(component)?;
            }
        }
        Ok((dir, name))
    }

    fn resolve_file<'a>(&self, path: &'a str) -> Result<(Dir, &'a str), String> {
        let resolved = self.resolve(path)?;
        let metadata = resolved.0.symlink_metadata(resolved.1).map_err(io_error)?;
        if !usable_file(&metadata) {
            return Err("只支持 256 KiB 以内的普通文本文件".into());
        }
        Ok(resolved)
    }

    fn files_matching_paths(&self, paths: &[&str]) -> Result<Vec<u8>, String> {
        // Keep each Windows process invocation within the command-line length limit.
        if cfg!(windows)
            && paths.len() > 1
            && paths.iter().map(|path| path.len() + 3).sum::<usize>() > 28_000
        {
            let (first, second) = paths.split_at(paths.len() / 2);
            let mut indexed = self.files_matching_paths(first)?;
            indexed.extend(self.files_matching_paths(second)?);
            return Ok(indexed);
        }
        let mut args = vec!["ls-files", "-z"];
        args.extend(PROJECT_INDEX);
        args.push("--");
        args.extend_from_slice(paths);
        self.git(&args)
    }

    fn resolve_indexed<'a>(&self, path: &'a str) -> Result<(Dir, &'a str), String> {
        let resolved = self.resolve_file(path)?;
        let indexed = self.files_matching_paths(&[path])?;
        if !indexed
            .split(|byte| *byte == 0)
            .any(|entry| entry == path.as_bytes())
        {
            return Err("此文件不在 Git 项目文件索引中".into());
        }
        Ok(resolved)
    }

    fn read(&self, path: &str) -> Result<Source, String> {
        let (parent, name) = self.resolve_indexed(path)?;
        self.read_source(path, &parent, name)
    }

    fn search_files(&self, paths: Vec<String>) -> Result<Vec<SearchFile>, String> {
        let resolved: Vec<_> = paths
            .iter()
            .filter_map(|path| {
                let (parent, name) = self.resolve_file(path).ok()?;
                Some((path, parent, name))
            })
            .collect();
        if resolved.is_empty() {
            return Ok(Vec::new());
        }
        let candidates: Vec<_> = resolved.iter().map(|(path, _, _)| path.as_str()).collect();
        let indexed = self.files_matching_paths(&candidates)?;
        let mut indexed: HashSet<_> = indexed.split(|byte| *byte == 0).collect();
        Ok(resolved
            .into_iter()
            .filter_map(|(path, parent, name)| {
                if !indexed.remove(path.as_bytes()) {
                    return None;
                }
                let (_, _, text) = read_text(&parent, name, false).ok()?;
                Some(SearchFile {
                    path: path.clone(),
                    text,
                })
            })
            .collect())
    }

    fn create_entry(
        &self,
        path: &str,
        directory: bool,
        branch: Option<&str>,
    ) -> Result<(), String> {
        if path.split('/').any(|part| !safe_component(part)) {
            return Err("文件路径无效".into());
        }
        self.check_git_worktree()?;
        if let Some(branch) = branch {
            self.check_branch(branch)?;
        }
        let target = if directory {
            format!("{path}/")
        } else {
            path.to_owned()
        };
        let output = self
            .command(&[
                "--no-literal-pathspecs",
                "check-ignore",
                "-q",
                "--",
                &target,
            ])
            .output()
            .map_err(io_error)?;
        match output.status.code() {
            Some(0) => return Err("该路径被 Git 忽略，无法在项目文件列表中创建".into()),
            Some(1) => (),
            _ => return Err(git_error(&output.stderr)),
        }
        let (parent, name) = self.resolve_parent(path, true).map_err(io_error)?;
        self.check_parent(path, &parent)?;
        let created = if directory {
            parent.create_dir(name)
        } else {
            let mut options = OpenOptions::new();
            options
                .write(true)
                .create_new(true)
                .follow(FollowSymlinks::No);
            parent.open_with(name, &options).map(drop)
        };
        created.map_err(|error| {
            if error.kind() == io::ErrorKind::AlreadyExists {
                "该名称已存在".into()
            } else {
                io_error(error)
            }
        })
    }

    fn read_plan(&self, path: &str) -> Result<Option<Source>, String> {
        validate_plan_path(path)?;
        let entry = self.resolve_parent(path, false).and_then(|(parent, name)| {
            parent.symlink_metadata(name)?;
            Ok((parent, name))
        });
        match entry {
            Ok((parent, name)) => self.read_source(path, &parent, name).map(Some),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(io_error(error)),
        }
    }

    fn read_source(&self, path: &str, parent: &Dir, name: &str) -> Result<Source, String> {
        let head = self.head()?;
        let branch = self.branch()?;
        let (_, _, text) = read_text(parent, name, false)?;
        let base = self.base(path, &head)?;
        self.check_head(&head)?;
        Ok(Source {
            path: path.to_owned(),
            text,
            base,
            branch,
            head,
        })
    }

    fn read_diff(&self, path: &str) -> Result<Source, String> {
        if path.split('/').any(|part| !safe_component(part)) {
            return Err("文件路径无效".into());
        }
        let head = self.head()?;
        let branch = self.branch()?;
        let (changes, _) = self.status()?;
        let change = changes.iter().find(|entry| entry.path == path);
        let base_path = change
            .and_then(|entry| entry.original_path.as_deref())
            .unwrap_or(path);
        // A staged deletion may have been recreated on disk. Compare HEAD with
        // that working copy, including files kept after a delete/modify conflict.
        let missing = || match self
            .resolve_parent(path, false)
            .and_then(|(dir, name)| dir.symlink_metadata(name))
        {
            Err(error) => error.kind() == io::ErrorKind::NotFound,
            Ok(_) => false,
        };
        let text = if change.is_some_and(GitChange::deleted) && missing() {
            String::new()
        } else {
            let (parent, name) = self.resolve_indexed(path)?;
            read_text(&parent, name, false)?.2
        };
        let base = self.base(base_path, &head)?;
        self.check_head(&head)?;
        Ok(Source {
            path: path.to_owned(),
            text,
            base,
            branch,
            head,
        })
    }

    fn base(&self, path: &str, head: &str) -> Result<String, String> {
        if head.is_empty() {
            return Ok(String::new());
        }
        let tree = self.git(&["ls-tree", "-z", head, "--", path])?;
        if tree.is_empty() {
            return Ok(String::new());
        }
        let tree = utf8(&tree)?;
        let (header, name) = tree
            .strip_suffix('\0')
            .and_then(|line| line.split_once('\t'))
            .ok_or("Git 基线文件记录无效")?;
        let [mode, "blob", id] = header.split(' ').collect::<Vec<_>>()[..] else {
            return Err("Git 基线必须是普通文件".into());
        };
        if !matches!(mode, "100644" | "100755") || name != path {
            return Err("Git 基线必须是普通文件".into());
        }
        let id = object_id(id.as_bytes())?;
        let size = self.git(&["cat-file", "-s", &id])?;
        if utf8(&size)?
            .trim()
            .parse::<usize>()
            .map_err(|_| "Git 基线文件大小无效")?
            > MAX_TEXT
        {
            return Err("Git 基线超过 256 KiB".into());
        }
        checked_text(self.git(&["cat-file", "blob", &id])?)
    }

    fn checked_file<'a>(
        &self,
        path: &'a str,
        expected: &str,
        head: &str,
    ) -> Result<(Dir, &'a str, Metadata), String> {
        let (parent, name) = self.resolve_indexed(path)?;
        self.check_head(head)?;
        let (_, original, current) = read_text(&parent, name, false)?;
        if current != expected {
            return Err(FILE_CHANGED.into());
        }
        self.check_head(head)?;
        Ok((parent, name, original))
    }

    fn verify(&self, path: &str, expected: &str, head: &str) -> Result<(), String> {
        self.checked_file(path, expected, head).map(|_| ())
    }

    fn write(&self, path: &str, expected: &str, text: &str, head: &str) -> Result<(), String> {
        validate_text(text.as_bytes())?;
        let (parent, name, original) = self.checked_file(path, expected, head)?;
        if expected == text {
            return Ok(());
        }
        let replacement = stage_replacement(&parent, &original, text)?;
        let _guard = self.guard_replacement(path, head, &parent, name, &original, expected)?;
        replacement.replace(name).map_err(io_error)
    }

    fn write_plan(
        &self,
        path: &str,
        text: &str,
        expected: Option<&FileSnapshot>,
        branch: Option<&str>,
    ) -> Result<Source, String> {
        validate_plan_path(path)?;
        validate_text(text.as_bytes())?;
        self.check_git_worktree()?;
        let branch = match branch {
            Some(branch) => {
                self.check_branch(branch)?;
                branch.to_owned()
            }
            None => self.branch()?,
        };
        let head = self.head()?;
        if expected.is_some_and(|file| file.head != head) {
            return Err(HEAD_CHANGED.into());
        }
        let (parent, name) = self
            .resolve_parent(path, expected.is_none())
            .map_err(|error| {
                if expected.is_some() && error.kind() == io::ErrorKind::NotFound {
                    FILE_CHANGED.into()
                } else {
                    io_error(error)
                }
            })?;
        let base = self.base(path, &head)?;
        match expected {
            Some(expected) => {
                let (_, original, current) = read_text(&parent, name, false)?;
                if current != expected.text {
                    return Err(FILE_CHANGED.into());
                }
                if current != text {
                    let replacement = stage_replacement(&parent, &original, text)?;
                    self.check_branch(&branch)?;
                    let _guard =
                        self.guard_replacement(path, &head, &parent, name, &original, &current)?;
                    replacement.replace(name).map_err(io_error)?;
                } else {
                    self.check_branch(&branch)?;
                    self.check_head(&head)?;
                }
            }
            None => {
                let staging = TempDir::new_in(&parent).map_err(io_error)?;
                let mut file = staging.create("plan").map_err(io_error)?;
                file.write_all(text.as_bytes()).map_err(io_error)?;
                file.sync_all().map_err(io_error)?;
                drop(file);
                self.check_branch(&branch)?;
                self.check_head(&head)?;
                self.check_parent(path, &parent)?;
                staging.hard_link("plan", &parent, name).map_err(|error| {
                    if error.kind() == io::ErrorKind::AlreadyExists {
                        FILE_CHANGED.into()
                    } else {
                        io_error(error)
                    }
                })?;
            }
        }
        Ok(Source {
            path: path.to_owned(),
            text: text.to_owned(),
            base,
            branch,
            head,
        })
    }

    fn guard_replacement(
        &self,
        path: &str,
        head: &str,
        parent: &Dir,
        name: &str,
        original: &Metadata,
        expected: &str,
    ) -> Result<File, String> {
        self.check_head(head)?;
        self.check_parent(path, parent)?;
        let (guard, metadata, latest) = read_text(parent, name, true)?;
        if latest != expected
            || !same_file(original, &metadata)
            || original.permissions() != metadata.permissions()
        {
            return Err(FILE_CHANGED.into());
        }
        Ok(guard)
    }

    fn check_parent(&self, path: &str, parent: &Dir) -> Result<(), String> {
        let (current_parent, _) = self.resolve(path)?;
        if !same_file(
            &parent.dir_metadata().map_err(io_error)?,
            &current_parent.dir_metadata().map_err(io_error)?,
        ) {
            return Err(FILE_CHANGED.into());
        }
        Ok(())
    }

    fn check_files<'a>(&self, files: &'a [FileChange]) -> Result<Vec<CheckedFile<'a>>, String> {
        if files.is_empty() {
            return Err("请选择要操作的项目文件".into());
        }
        let mut paths = HashSet::new();
        for file in files {
            if !paths.insert(file.path.as_str()) {
                return Err(format!("项目文件路径重复：{}", file.path));
            }
        }
        let mut checked: Vec<CheckedFile<'_>> = Vec::with_capacity(files.len());
        for change in files {
            let (parent, name, original) = self
                .checked_file(&change.path, &change.expected, &change.head)
                .map_err(|error| format!("{}：{error}", change.path))?;
            if checked
                .iter()
                .any(|file| same_file(&file.original, &original))
            {
                return Err(format!("项目文件路径指向同一文件：{}", change.path));
            }
            checked.push(CheckedFile {
                change,
                parent,
                name,
                original,
            });
        }
        Ok(checked)
    }

    fn write_files(&self, files: &[FileChange]) -> Result<(), String> {
        let checked = self.check_files(files)?;
        let mut staged = Vec::new();
        for file in &checked {
            let change = file.change;
            if change.expected == change.text {
                continue;
            }
            validate_text(change.text.as_bytes())
                .map_err(|error| format!("{}：{error}", change.path))?;
            staged.push(
                file.stage()
                    .map_err(|error| format!("{}：{error}", change.path))?,
            );
        }
        self.apply_writes(staged, &checked)
    }

    fn apply_writes(
        &self,
        staged: Vec<StagedWrite<'_>>,
        checked: &[CheckedFile<'_>],
    ) -> Result<(), String> {
        let mut applied = Vec::new();
        let result = (|| {
            for StagedWrite {
                file,
                replacement,
                replacement_metadata,
                backup,
            } in staged
            {
                let change = file.change;
                let _guard = self
                    .guard_replacement(
                        &change.path,
                        &change.head,
                        &file.parent,
                        file.name,
                        &file.original,
                        &change.expected,
                    )
                    .map_err(|error| format!("{}：{error}", change.path))?;
                replacement
                    .replace(file.name)
                    .map_err(|error| format!("{}：{error}", change.path))?;
                applied.push((file, replacement_metadata, backup));
            }
            for file in checked {
                let change = file.change;
                self.verify(&change.path, &change.text, &change.head)
                    .map_err(|error| format!("{}：{error}", change.path))?;
            }
            Ok(())
        })();
        let Err(error) = result else {
            return Ok(());
        };
        let mut remaining = Vec::new();
        for (file, metadata, backup) in applied.into_iter().rev() {
            let change = file.change;
            let rollback = (|| {
                let _guard = self.guard_replacement(
                    &change.path,
                    &change.head,
                    &file.parent,
                    file.name,
                    &metadata,
                    &change.text,
                )?;
                backup.replace(file.name).map_err(io_error)
            })();
            if let Err(reason) = rollback {
                remaining.push(format!("{}：{reason}", change.path));
            }
        }
        if remaining.is_empty() {
            return Err(error);
        }
        Err(format!(
            "{error}\n以下文件未能回滚，请同步磁盘并核对：\n{}",
            remaining.join("\n")
        ))
    }
}

impl CheckedFile<'_> {
    fn stage(&self) -> Result<StagedWrite<'_>, String> {
        let replacement = stage_replacement(&self.parent, &self.original, &self.change.text)?;
        let replacement_metadata = replacement.as_file().metadata().map_err(io_error)?;
        let backup = stage_replacement(&self.parent, &self.original, &self.change.expected)?;
        Ok(StagedWrite {
            file: self,
            replacement,
            replacement_metadata,
            backup,
        })
    }
}

fn stage_replacement<'a>(
    parent: &'a Dir,
    original: &Metadata,
    text: &str,
) -> Result<TempFile<'a>, String> {
    if original.permissions().readonly() {
        return Err("磁盘文件为只读".into());
    }
    let mut file = TempFile::new(parent).map_err(io_error)?;
    file.write_all(text.as_bytes()).map_err(io_error)?;
    file.as_file()
        .set_permissions(original.permissions())
        .map_err(io_error)?;
    file.as_file().sync_all().map_err(io_error)?;
    Ok(file)
}

pub(crate) fn git_program() -> Result<PathBuf, String> {
    let git = if cfg!(windows) { "git.exe" } else { "git" };
    env::var_os("PATH")
        .into_iter()
        .flat_map(|path| env::split_paths(&path).collect::<Vec<_>>())
        .filter(|directory| directory.is_absolute())
        .map(|directory| directory.join(git))
        .find(|file| file.is_file())
        .ok_or_else(|| "请安装 Git，并将其加入应用可访问的 PATH".into())
}

pub(crate) fn safe_component(part: &str) -> bool {
    !(part.is_empty()
        || matches!(part, "." | "..")
        || part.eq_ignore_ascii_case(".git")
        || part.contains(['\\', ':', '\0'])
        || cfg!(windows) && part.ends_with(['.', ' ']))
}

fn validate_plan_path(path: &str) -> Result<(), String> {
    let mut parts = path.split('/');
    if parts.next() == Some(".ply2")
        && parts.next() == Some("requirements")
        && parts.next().is_some_and(safe_component)
        && matches!(parts.next(), Some("product.md" | "technical.md"))
        && parts.next().is_none()
    {
        Ok(())
    } else {
        Err("方案文件路径无效".into())
    }
}

fn read_status(output: &mut impl BufRead) -> Result<(Vec<GitChange>, bool), String> {
    let mut changes = Vec::new();
    let mut record = Vec::new();
    let mut original = Vec::new();
    for number in 0..=MAX_INDEX_ENTRIES {
        record.clear();
        if output.read_until(0, &mut record).map_err(io_error)? == 0 {
            return Ok((changes, false));
        }
        if number == MAX_INDEX_ENTRIES {
            return Ok((changes, true));
        }
        let Some([index, worktree, b' ', path @ .., 0]) = record.get(..) else {
            return Err("Git 状态记录不完整".into());
        };
        let mut original_path = None;
        if matches!(index, b'R' | b'C') || matches!(worktree, b'R' | b'C') {
            original.clear();
            output.read_until(0, &mut original).map_err(io_error)?;
            let Some(bytes) = original.strip_suffix(&[0]) else {
                return Err("Git 重命名记录不完整".into());
            };
            original_path = utf8(bytes)
                .ok()
                .filter(|path| path.split('/').all(safe_component))
                .map(str::to_owned);
        }
        if let Ok(path) = utf8(path) {
            if path.split('/').all(safe_component) {
                changes.push(GitChange {
                    path: path.to_owned(),
                    index: char::from(*index),
                    worktree: char::from(*worktree),
                    original_path,
                });
            }
        }
    }
    Ok((changes, false))
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use cap_fs_ext::OsMetadataExt;
        // Includes Windows junctions and other file-system reparse points.
        metadata.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    metadata.is_symlink()
}

fn usable_file(metadata: &Metadata) -> bool {
    metadata.is_file() && !is_link(metadata) && metadata.len() <= MAX_TEXT as u64
}

fn same_file(a: &Metadata, b: &Metadata) -> bool {
    a.dev() == b.dev() && a.ino() == b.ino()
}

fn read_text(
    parent: &Dir,
    name: &str,
    guard_writes: bool,
) -> Result<(File, Metadata, String), String> {
    let entry = parent.symlink_metadata(name).map_err(io_error)?;
    if !usable_file(&entry) {
        return Err("只支持 256 KiB 以内的普通文本文件".into());
    }
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_fs_ext::OpenOptionsSyncExt;
        options.nonblock(true);
        let _ = guard_writes;
    }
    #[cfg(windows)]
    {
        use cap_fs_ext::OpenOptionsExt;
        if guard_writes {
            options.share_mode(0x1 | 0x4);
        } // FILE_SHARE_READ | FILE_SHARE_DELETE
    }
    let mut file = parent.open_with(name, &options).map_err(io_error)?;
    let metadata = file.metadata().map_err(io_error)?;
    if !usable_file(&metadata) || metadata.nlink() != 1 {
        return Err("仅可编辑项目中的普通文件，且文件不能有硬链接".into());
    }
    let mut contents = Vec::with_capacity(metadata.len() as usize);
    (&mut file)
        .take((MAX_TEXT + 1) as u64)
        .read_to_end(&mut contents)
        .map_err(io_error)?;
    Ok((file, metadata, checked_text(contents)?))
}

fn validate_text(bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_TEXT {
        return Err("文本文件不能超过 256 KiB".into());
    }
    if bytes.contains(&0) {
        return Err("不支持二进制文件".into());
    }
    Ok(())
}

fn checked_text(bytes: Vec<u8>) -> Result<String, String> {
    validate_text(&bytes)?;
    String::from_utf8(bytes).map_err(|_| "只支持 UTF-8 文本".into())
}

fn utf8(bytes: &[u8]) -> Result<&str, String> {
    std::str::from_utf8(bytes).map_err(|_| "Git 路径和输出必须是 UTF-8".into())
}

fn object_id(bytes: &[u8]) -> Result<String, String> {
    let id = utf8(bytes)?.trim_end_matches(['\r', '\n']);
    if !matches!(id.len(), 40 | 64) || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Git 对象标识无效".into());
    }
    Ok(id.to_owned())
}

fn git_error(stderr: &[u8]) -> String {
    let detail = String::from_utf8_lossy(stderr);
    format!(
        "Git 操作失败。如需排查，请核对项目目录和 Git 配置。{}",
        detail.trim()
    )
}

fn io_error(error: io::Error) -> String {
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::{tempdir, TempDir};

    fn run_git(directory: &Path, args: &[&str]) {
        let output = Command::new(git_program().unwrap())
            .current_dir(directory)
            .args(args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "git {args:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn repo() -> TempDir {
        let directory = tempdir().unwrap();
        run_git(directory.path(), &["init", "-b", "main"]);
        run_git(directory.path(), &["config", "user.name", "Ply2 test"]);
        run_git(
            directory.path(),
            &["config", "user.email", "test@example.invalid"],
        );
        run_git(directory.path(), &["config", "commit.gpgsign", "false"]);
        run_git(directory.path(), &["config", "core.autocrlf", "false"]);
        directory
    }

    #[test]
    fn legacy_plan_files_are_readable_without_rewriting_the_project() {
        let directory = repo();
        let path = ".ply2/requirements/c9bd374c-0076-4ae1-a099-59322fb00076/product.md";
        let file = directory.path().join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "原版方案").unwrap();
        let mut projects = Projects::default();
        let listing = projects.preview(directory.path()).unwrap();
        assert!(projects.read(&listing.root, path).is_err());
        projects.finish(&listing.root, true).unwrap();
        assert_eq!(projects.read(&listing.root, path).unwrap().text, "原版方案");
        assert_eq!(fs::read_to_string(file).unwrap(), "原版方案");
    }

    #[test]
    fn creates_and_updates_nested_plan_files_with_branch_and_snapshot_checks() {
        let directory = repo();
        let path = ".ply2/requirements/requirement-1/product.md";
        let other = ".ply2/requirements/requirement-2/product.md";
        let file = directory.path().join(path);
        fs::write(directory.path().join(".gitignore"), ".ply2/\n").unwrap();
        let mut projects = Projects::default();
        let listing = projects.preview(directory.path()).unwrap();
        let root = &listing.root;
        projects.finish(root, true).unwrap();

        assert!(projects.read_plan(root, ".gitignore").is_err());
        assert!(projects
            .write_plan(root, ".ply2/unrelated.md", "方案", None, None)
            .is_err());
        assert!(projects.read_plan(root, path).unwrap().is_none());
        assert!(projects
            .write_plan(root, path, "方案", None, Some("other"))
            .is_err());
        assert!(!directory.path().join(".ply2").exists());
        let plan = projects
            .write_plan(root, path, "方案", None, Some("main"))
            .unwrap();
        assert_eq!(plan.text, "方案");
        assert_eq!(plan.base, "");
        assert_eq!(plan.branch, "main");
        assert_eq!(
            projects.read_plan(root, path).unwrap().unwrap().text,
            "方案"
        );
        assert!(projects.read(root, path).is_err());

        projects
            .write_plan(root, other, "另一个需求", None, Some("main"))
            .unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "方案");
        assert_eq!(
            projects
                .write_plan(root, path, "重建", None, Some("main"))
                .unwrap_err(),
            FILE_CHANGED
        );
        let expected = FileSnapshot {
            text: plan.text,
            head: plan.head,
        };
        projects
            .write_plan(root, path, "修改", Some(&expected), Some("main"))
            .unwrap();
        assert_eq!(
            projects
                .write_plan(root, path, "覆盖", Some(&expected), Some("main"))
                .unwrap_err(),
            FILE_CHANGED
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "修改");
        assert_eq!(
            projects.read_plan(root, other).unwrap().unwrap().text,
            "另一个需求"
        );

        run_git(directory.path(), &["add", ".gitignore"]);
        run_git(
            directory.path(),
            &["commit", "-m", "Ignore generated plans"],
        );
        let expected = FileSnapshot {
            text: "修改".into(),
            head: expected.head,
        };
        assert_eq!(
            projects
                .write_plan(root, path, "旧版本", Some(&expected), Some("main"))
                .unwrap_err(),
            HEAD_CHANGED
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "修改");
    }

    #[test]
    fn creates_files_and_directories_and_lists_nested_empty_directories() {
        let directory = repo();
        fs::write(
            directory.path().join(".gitignore"),
            "node_modules/\n*.log\n",
        )
        .unwrap();
        fs::create_dir_all(directory.path().join("tracked")).unwrap();
        fs::write(directory.path().join("tracked/keep.txt"), "keep").unwrap();
        run_git(directory.path(), &["add", "tracked/keep.txt"]);
        let mut projects = Projects::default();
        let listing = projects.preview(directory.path()).unwrap();
        let root = &listing.root;
        assert!(projects.create_entry(root, "denied", true, None).is_err());
        projects.finish(root, true).unwrap();

        assert!(projects
            .create_entry(root, "wrong/branch", true, Some("other"))
            .is_err());
        assert!(!directory.path().join("wrong").exists());
        for (path, is_directory) in [("hidden/build.log", false), ("hidden/node_modules", true)] {
            let error = projects
                .create_entry(root, path, is_directory, None)
                .unwrap_err();
            assert!(error.contains("被 Git 忽略"), "{error}");
        }
        assert!(!directory.path().join("hidden").exists());
        projects
            .create_entry(root, "新模块/empty/nested", true, Some("main"))
            .unwrap();
        projects
            .create_entry(root, "新模块/source/main.ts", false, Some("main"))
            .unwrap();
        projects
            .create_entry(root, "tracked/empty", true, None)
            .unwrap();
        assert_eq!(
            projects.read(root, "新模块/source/main.ts").unwrap().text,
            ""
        );
        assert!(projects
            .create_entry(root, "tracked/keep.txt", false, None)
            .is_err());
        assert!(projects
            .create_entry(root, "tracked/empty", true, None)
            .is_err());
        assert!(projects
            .create_entry(root, "tracked/empty", false, None)
            .is_err());
        assert!(projects
            .create_entry(root, "tracked/keep.txt", true, None)
            .is_err());
        assert!(projects
            .create_entry(root, ".git/forbidden", false, None)
            .is_err());
        assert!(projects
            .create_entry(root, "../outside", false, None)
            .is_err());
        assert_eq!(
            projects.read(root, "tracked/keep.txt").unwrap().text,
            "keep"
        );

        fs::create_dir_all(directory.path().join("新模块/node_modules/ignored")).unwrap();
        fs::create_dir_all(directory.path().join("node_modules/ignored")).unwrap();
        let listing = projects.list(root).unwrap();
        assert!(listing.paths.contains(&"新模块/source/main.ts".to_owned()));
        assert_eq!(
            listing.directories,
            [
                "tracked/empty",
                "新模块",
                "新模块/empty",
                "新模块/empty/nested",
                "新模块/source"
            ]
        );
    }

    #[test]
    fn rejects_plain_and_nested_directories_without_authorizing_them() {
        let plain = tempdir().unwrap();
        let repository = repo();
        let nested = repository.path().join("nested");
        fs::create_dir(&nested).unwrap();
        let mut projects = Projects::default();
        let pending = projects.preview(repository.path()).unwrap();
        for root in [plain.path(), nested.as_path()] {
            let key = dunce::canonicalize(root).unwrap();
            let key = key.to_str().unwrap();
            assert_eq!(projects.preview(root).unwrap_err(), GIT_ROOT_REQUIRED);
            assert!(projects.finish(key, true).is_err());
            assert!(projects.authorized_directory(key).is_err());
        }
        assert!(projects.finish(&pending.root, true).is_err());
    }

    #[test]
    fn stored_folder_authorization_cannot_be_reused_for_a_git_project() {
        let directory = repo();
        let root = dunce::canonicalize(directory.path()).unwrap();
        let key = root.to_str().unwrap();
        let dir = Dir::open_ambient_dir(&root, ambient_authority()).unwrap();
        let record = ProjectAuthorization {
            root: key.into(),
            directory: FileIdentity::from_metadata(&dir.dir_metadata().unwrap()),
            git: git_identity(&dir).unwrap(),
            folder_only: true,
        };
        let mut projects = Projects::with_authorizations(vec![record]);
        assert_eq!(projects.list(key).unwrap_err(), GIT_ROOT_REQUIRED);
        assert_eq!(
            projects.authorized_directory(key).unwrap_err(),
            GIT_ROOT_REQUIRED
        );
        assert!(projects.read(key, "readme.txt").is_err());
        projects.authorize(&root).unwrap();
        assert!(projects.authorized_directory(key).is_ok());
    }
    #[test]
    fn preview_does_not_authorize_task_access() {
        let repo = repo();
        let mut projects = Projects::default();
        let listing = projects.preview(repo.path()).unwrap();
        assert!(projects.list(&listing.root).is_err());
        assert!(projects.finish("other", true).is_err());
        projects.finish(&listing.root, false).unwrap();
        assert!(projects.finish(&listing.root, true).is_err());
        projects.preview(repo.path()).unwrap();
        projects.finish(&listing.root, true).unwrap();
        assert!(projects.list(&listing.root).is_ok());
    }

    #[test]
    fn upgrade_restores_git_without_picker_and_preserves_workspace_data() {
        let git = repo();
        let folder = tempdir().unwrap();
        let app = tempdir().unwrap();
        let path = app.path().join("old.sqlite3");
        let root = dunce::canonicalize(git.path())
            .unwrap()
            .display()
            .to_string();
        let copy = dunce::canonicalize(folder.path())
            .unwrap()
            .display()
            .to_string();
        fs::write(git.path().join("sample.txt"), "initial").unwrap();
        fs::write(folder.path().join("notes.txt"), "notes").unwrap();
        let state = serde_json::json!({
            "mode":"local", "schema":1, "requests":[{"primaryRoot":root}],
            "projects":[{"root":root,"name":"git"},{"root":copy,"name":"docs","folder":true}],
            "chats":[{"project":{"root":copy}}]
        })
        .to_string();
        let old = rusqlite::Connection::open(&path).unwrap();
        old.execute_batch(
            "CREATE TABLE workspaces(name TEXT PRIMARY KEY, revision INTEGER, data TEXT);",
        )
        .unwrap();
        old.execute("INSERT INTO workspaces VALUES('local',7,?1)", [&state])
            .unwrap();
        drop(old);
        for _ in 0..2 {
            let db = crate::Store::open(&path).unwrap();
            let snapshot = db.load("local").unwrap().unwrap();
            assert_eq!(snapshot.data, state);
            assert_eq!(snapshot.revision, 7);
            let records = db.project_authorizations().unwrap();
            assert_eq!(records.len(), 1);
            let restored = Projects::with_authorizations(records);
            let directories: crate::agent::SessionDirectories =
                serde_json::from_value(serde_json::json!({"cwd": root, "related":[copy]})).unwrap();
            assert!(directories.authorize(&restored).is_err());
            assert!(!restored.list(&root).unwrap().folder);
            assert!(restored.list(&copy).is_err());
            assert_eq!(restored.read(&root, "sample.txt").unwrap().text, "initial");
            assert!(restored.read(&copy, "notes.txt").is_err());
            assert_eq!(
                fs::read_to_string(folder.path().join("notes.txt")).unwrap(),
                "notes"
            );
        }
    }

    #[test]
    fn restores_only_native_confirmations_after_reopening_the_database() {
        let directory = repo();
        fs::write(directory.path().join("sample.txt"), "initial").unwrap();
        let unconfirmed = repo();
        let app = tempdir().unwrap();
        let db_path = app.path().join("ply2.sqlite3");
        let mut db = crate::Store::open(&db_path).unwrap();
        let mut projects = Projects::default();

        let unconfirmed_listing = projects.preview(unconfirmed.path()).unwrap();
        let claimed = serde_json::json!({
            "schema": 1, "mode": "local", "requests": [],
            "projects": [{"root": unconfirmed_listing.root, "name": "unconfirmed"}],
        });
        db.save("local", 0, &claimed.to_string()).unwrap();
        projects
            .finish_with(&unconfirmed_listing.root, false, |_| {
                panic!("discarded preview")
            })
            .unwrap();
        assert!(db.project_authorizations().unwrap().is_empty());

        let listing = projects.preview(directory.path()).unwrap();
        assert!(projects
            .finish_with(&listing.root, true, |_| Err("write failed".into()))
            .is_err());
        assert!(projects.authorized_directory(&listing.root).is_err());
        projects
            .finish_with(&listing.root, true, |authorization| {
                db.remember_project(authorization)
            })
            .unwrap();
        drop(projects);
        drop(db);

        let db = crate::Store::open(&db_path).unwrap();
        let restored = Projects::with_authorizations(db.project_authorizations().unwrap());
        let directories: crate::agent::SessionDirectories =
            serde_json::from_value(serde_json::json!({"cwd": listing.root})).unwrap();
        assert!(directories.authorize(&restored).is_ok());
        assert!(restored
            .authorized_directory(&unconfirmed_listing.root)
            .is_err());
        restored
            .write(
                &listing.root,
                "sample.txt",
                "initial",
                "updated",
                &listing.head,
            )
            .unwrap();
        assert_eq!(
            restored.read(&listing.root, "sample.txt").unwrap().text,
            "updated"
        );
    }

    #[test]
    fn restored_authorization_rejects_replacement_and_type_changes() {
        let workspace = tempdir().unwrap();
        let root = workspace.path().join("project");
        fs::create_dir(&root).unwrap();
        run_git(&root, &["init", "-q"]);
        let db = crate::Store::open(":memory:").unwrap();
        let mut projects = Projects::default();
        let listing = projects.preview(&root).unwrap();
        projects
            .finish_with(&listing.root, true, |authorization| {
                db.remember_project(authorization)
            })
            .unwrap();
        drop(projects);

        let restored = Projects::with_authorizations(db.project_authorizations().unwrap());
        assert!(!restored.list(&listing.root).unwrap().folder);
        drop(restored);
        fs::rename(root.join(".git"), workspace.path().join("metadata")).unwrap();
        let restored = Projects::with_authorizations(db.project_authorizations().unwrap());
        assert!(restored
            .list(&listing.root)
            .unwrap_err()
            .contains("类型或 Git 元数据已变化"));

        fs::rename(&root, workspace.path().join("renamed")).unwrap();
        assert!(restored.list(&listing.root).unwrap_err().contains("不存在"));
        fs::create_dir(&root).unwrap();
        assert!(restored
            .list(&listing.root)
            .unwrap_err()
            .contains("身份已变化"));
    }

    #[test]
    fn indexes_worktree_and_reads_its_head_baseline() {
        let directory = repo();
        let root = directory.path();
        let path = "源代码/[订单].txt";
        fs::create_dir(root.join("源代码")).unwrap();
        fs::write(root.join(path), "baseline\n").unwrap();
        fs::write(root.join(".gitignore"), "secret.txt\n").unwrap();
        fs::write(root.join("secret.txt"), "secret").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "initial"]);
        fs::write(root.join(path), "working\r\n").unwrap();
        fs::write(root.join("untracked.txt"), "new file").unwrap();

        let mut projects = Projects::default();
        assert!(projects.authorize(&root.join("源代码")).is_err());
        let listing = projects.authorize(root).unwrap();
        assert_eq!(listing.paths, [".gitignore", "untracked.txt", path]);
        assert_eq!(listing.branch, "main");
        assert!(!listing.head.is_empty());
        assert!(!listing.truncated);
        assert_eq!(
            projects.authorized_root(&listing.root).unwrap(),
            dunce::canonicalize(root).unwrap()
        );
        assert_eq!(projects.list(&listing.root).unwrap().paths, listing.paths);
        assert_eq!(
            Projects::default().read(&listing.root, path).unwrap_err(),
            NEED_AUTHORIZATION
        );
        let source = projects.read(&listing.root, path).unwrap();
        assert_eq!(source.base, "baseline\n");
        assert_eq!(source.text, "working\r\n");
        assert_eq!(source.head, listing.head);
        assert_eq!(
            projects.read(&listing.root, "untracked.txt").unwrap().base,
            ""
        );
        assert!(projects.read(&listing.root, "secret.txt").is_err());
    }

    #[test]
    fn search_reads_current_text_for_git_project_files() {
        let directory = repo();
        let root = directory.path();
        let tracked = "tracked.txt";
        let untracked = "src/新增 [项目].ts";
        fs::create_dir(root.join("src")).unwrap();
        fs::write(root.join(tracked), "staged").unwrap();
        run_git(root, &["add", "--", tracked]);
        fs::write(root.join(tracked), "working\r\n").unwrap();
        fs::write(root.join(untracked), "const 项目 = 1\n").unwrap();
        fs::write(root.join(".gitignore"), "ignored.txt\ntracked.txt\n").unwrap();
        fs::write(root.join("ignored.txt"), "ignored").unwrap();
        fs::write(root.join("binary.txt"), b"a\0b").unwrap();
        fs::write(root.join("invalid.txt"), [255]).unwrap();
        fs::write(root.join("too-big.txt"), vec![b'x'; MAX_TEXT + 1]).unwrap();
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("outside.txt"), "outside").unwrap();
        fs::hard_link(
            outside.path().join("outside.txt"),
            root.join("hardlink.txt"),
        )
        .unwrap();
        link_directory(outside.path(), &root.join("linked"));

        let paths = [
            untracked,
            "ignored.txt",
            tracked,
            "missing.txt",
            "binary.txt",
            "invalid.txt",
            "too-big.txt",
            "hardlink.txt",
            "linked/outside.txt",
            "../outside.txt",
            ".git/HEAD",
            untracked,
        ];
        let paths = || paths.map(str::to_owned).into();
        let mut projects = Projects::default();
        let listing = projects.preview(root).unwrap();
        assert_eq!(
            projects.search_files(&listing.root, paths()).unwrap_err(),
            NEED_AUTHORIZATION
        );
        assert_eq!(
            projects.search_paths(&listing.root).unwrap_err(),
            NEED_AUTHORIZATION
        );
        projects.finish(&listing.root, true).unwrap();
        let files = projects.search_files(&listing.root, paths()).unwrap();
        let results: Vec<_> = files
            .iter()
            .map(|file| (file.path.as_str(), file.text.as_str()))
            .collect();
        assert_eq!(
            results,
            [(untracked, "const 项目 = 1\n"), (tracked, "working\r\n")]
        );
        let search_paths = projects.search_paths(&listing.root).unwrap();
        assert_eq!(search_paths.paths, listing.paths);
        assert!(!search_paths.truncated);
    }

    #[test]
    fn search_lists_files_beyond_the_project_tree_limit() {
        let directory = repo();
        for number in 0..=MAX_PATHS {
            fs::write(directory.path().join(format!("file-{number:04}.rs")), "").unwrap();
        }
        let mut projects = Projects::default();
        let listing = projects.authorize(directory.path()).unwrap();
        assert!(listing.truncated);
        assert_eq!(listing.paths.len(), MAX_PATHS);
        let search_paths = projects.search_paths(&listing.root).unwrap();
        assert_eq!(search_paths.paths.len(), MAX_PATHS + 1);
        assert!(search_paths.paths.starts_with(&listing.paths));
        assert!(!search_paths.truncated);
    }

    #[test]
    fn lists_git_changes_and_reads_renamed_and_deleted_diffs() {
        let directory = repo();
        let root = directory.path();
        let original = "src/改名 [旧].txt";
        let renamed = "src/改名 [新].txt";
        let untracked = "src/新增 空格.js";
        fs::create_dir(root.join("src")).unwrap();
        for path in [original, "modified.txt", "removed.txt"] {
            fs::write(root.join(path), "baseline\n").unwrap();
        }
        fs::write(root.join(".gitignore"), "ignored.txt\n").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "initial"]);
        run_git(root, &["mv", original, renamed]);
        fs::write(root.join(renamed), "renamed and edited\n").unwrap();
        fs::write(root.join("modified.txt"), "staged\n").unwrap();
        run_git(root, &["add", "modified.txt"]);
        fs::write(root.join("modified.txt"), "working\n").unwrap();
        fs::remove_file(root.join("removed.txt")).unwrap();
        fs::write(root.join(untracked), "new\n").unwrap();
        fs::write(root.join("ignored.txt"), "ignored\n").unwrap();

        let mut projects = Projects::default();
        let listing = projects.authorize(root).unwrap();
        let key = &listing.root;
        let change = |path| {
            listing
                .changes
                .iter()
                .find(|entry| entry.path == path)
                .unwrap()
        };
        let codes = |path| (change(path).index, change(path).worktree);
        assert_eq!(listing.changes.len(), 4);
        assert_eq!(codes(renamed), ('R', 'M'));
        assert_eq!(change(renamed).original_path.as_deref(), Some(original));
        assert_eq!(codes("modified.txt"), ('M', 'M'));
        assert_eq!(codes("removed.txt"), (' ', 'D'));
        assert_eq!(codes(untracked), ('?', '?'));
        assert!(listing.paths.contains(&untracked.to_owned()));
        assert!(!listing.paths.contains(&"removed.txt".to_owned()));

        let diff = projects.read_diff(key, renamed).unwrap();
        assert_eq!(diff.base, "baseline\n");
        assert_eq!(diff.text, "renamed and edited\n");
        let diff = projects.read_diff(key, "removed.txt").unwrap();
        assert_eq!(diff.base, "baseline\n");
        assert_eq!(diff.text, "");
        assert!(projects.read_diff(key, "ignored.txt").is_err());

        run_git(root, &["add", "-u", "removed.txt"]);
        fs::write(root.join("removed.txt"), "recreated\n").unwrap();
        let diff = projects.read_diff(key, "removed.txt").unwrap();
        assert_eq!(diff.text, "recreated\n");
        assert_eq!(diff.base, "baseline\n");

        run_git(root, &["add", "-A"]);
        run_git(root, &["commit", "-m", "clean"]);
        assert!(projects.list(key).unwrap().changes.is_empty());
    }

    #[test]
    fn authorizes_linked_git_worktrees_independently() {
        let directory = repo();
        let root = directory.path();
        fs::write(root.join("sample.txt"), "shared baseline").unwrap();
        run_git(root, &["add", "."]);
        run_git(root, &["commit", "-m", "initial"]);
        let linked_directory = tempdir().unwrap();
        let linked = linked_directory.path().join("linked workspace");
        run_git(
            root,
            &["worktree", "add", "-b", "feature", linked.to_str().unwrap()],
        );

        let mut projects = Projects::default();
        let original = projects.authorize(root).unwrap();
        let worktree = projects.authorize(&linked).unwrap();
        assert_eq!(original.head, worktree.head);
        assert_eq!(worktree.branch, "feature");
        projects.verify_branch(&original.root, "main").unwrap();
        projects.verify_branch(&worktree.root, "feature").unwrap();
        assert!(projects.verify_branch(&worktree.root, "main").is_err());
        projects
            .write(
                &worktree.root,
                "sample.txt",
                "shared baseline",
                "updated",
                &worktree.head,
            )
            .unwrap();
        assert_eq!(
            fs::read_to_string(linked.join("sample.txt")).unwrap(),
            "updated"
        );
        assert_eq!(
            fs::read_to_string(root.join("sample.txt")).unwrap(),
            "shared baseline"
        );
    }

    #[test]
    fn rejects_stale_writes_and_verifications_and_preserves_newlines() {
        let directory = repo();
        let file = directory.path().join("sample.txt");
        fs::write(&file, "initial\r\n").unwrap();
        let mut projects = Projects::default();
        let listing = projects.authorize(directory.path()).unwrap();
        assert_eq!(listing.head, "");
        assert_eq!(listing.branch, "main");
        let root = &listing.root;
        let path = "sample.txt";
        let source = projects.read(root, path).unwrap();
        assert!(source.base.is_empty());

        fs::write(&file, "external\n").unwrap();
        assert_eq!(
            projects
                .write(root, path, &source.text, "draft", "")
                .unwrap_err(),
            FILE_CHANGED
        );
        assert_eq!(
            projects.verify(root, path, &source.text, "").unwrap_err(),
            FILE_CHANGED
        );
        assert_eq!(fs::read_to_string(&file).unwrap(), "external\n");
        projects
            .write(root, path, "external\n", "saved\r\n", "")
            .unwrap();
        projects.verify(root, path, "saved\r\n", "").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"saved\r\n");
        assert!(!projects
            .list(root)
            .unwrap()
            .paths
            .iter()
            .any(|entry| entry != path));

        run_git(directory.path(), &["add", "."]);
        run_git(directory.path(), &["commit", "-m", "first commit"]);
        assert_eq!(
            projects
                .write(root, path, "saved\r\n", "draft", "")
                .unwrap_err(),
            HEAD_CHANGED
        );
        assert_eq!(
            projects.verify(root, path, "saved\r\n", "").unwrap_err(),
            HEAD_CHANGED
        );
        assert_eq!(fs::read(&file).unwrap(), b"saved\r\n");
    }

    #[test]
    fn batch_checks_every_baseline_before_writing_and_rejects_duplicates() {
        let directory = repo();
        for path in ["a.txt", "b.txt"] {
            fs::write(directory.path().join(path), "initial\r\n").unwrap();
        }
        let mut projects = Projects::default();
        let listing = projects.authorize(directory.path()).unwrap();
        let root = &listing.root;
        let edit = |path: &str, expected: &str| FileChange {
            path: path.into(),
            expected: expected.into(),
            head: listing.head.clone(),
            text: "updated\r\n".into(),
        };

        let stale = [edit("a.txt", "initial\r\n"), edit("b.txt", "stale")];
        assert!(projects
            .write_files(root, &stale)
            .unwrap_err()
            .contains("b.txt"));
        assert!(projects
            .verify_files(root, &stale)
            .unwrap_err()
            .contains("b.txt"));
        for path in ["a.txt", "b.txt"] {
            assert_eq!(
                fs::read(directory.path().join(path)).unwrap(),
                b"initial\r\n"
            );
        }

        let same = [edit("a.txt", "initial\r\n"), edit("a.txt", "initial\r\n")];
        assert!(projects
            .write_files(root, &same)
            .unwrap_err()
            .contains("重复"));
        assert!(projects
            .verify_files(root, &same)
            .unwrap_err()
            .contains("重复"));

        let current = [edit("a.txt", "initial\r\n"), edit("b.txt", "initial\r\n")];
        projects.write_files(root, &current).unwrap();
        let updated = [edit("a.txt", "updated\r\n"), edit("b.txt", "updated\r\n")];
        projects.verify_files(root, &updated).unwrap();
    }

    #[test]
    fn batch_restores_its_writes_when_a_later_file_changes_after_preflight() {
        let directory = repo();
        for path in ["a.txt", "b.txt"] {
            fs::write(directory.path().join(path), "initial").unwrap();
        }
        let mut projects = Projects::default();
        let listing = projects.authorize(directory.path()).unwrap();
        let project = projects.project(&listing.root).unwrap();
        let changes = ["a.txt", "b.txt"].map(|path| FileChange {
            path: path.into(),
            head: listing.head.clone(),
            text: "updated".into(),
            expected: "initial".into(),
        });
        let checked = project.check_files(&changes).unwrap();
        let staged = checked.iter().map(|file| file.stage().unwrap()).collect();
        fs::write(directory.path().join("b.txt"), "external").unwrap();
        let error = project.apply_writes(staged, &checked).unwrap_err();
        assert!(error.starts_with("b.txt"));
        assert!(!error.contains("未能回滚"), "{error}");
        assert_eq!(
            fs::read(directory.path().join("a.txt")).unwrap(),
            b"initial"
        );
        assert_eq!(
            fs::read(directory.path().join("b.txt")).unwrap(),
            b"external"
        );
        assert_eq!(
            projects.list(&listing.root).unwrap().paths,
            ["a.txt", "b.txt"]
        );
    }

    #[test]
    fn denies_paths_outside_the_project_and_non_text_files() {
        let directory = repo();
        let outside = tempdir().unwrap();
        let outside_file = outside.path().join("outside.txt");
        fs::write(&outside_file, "outside").unwrap();
        fs::hard_link(&outside_file, directory.path().join("hardlink.txt")).unwrap();
        fs::write(directory.path().join("binary.txt"), [0, 255]).unwrap();
        fs::write(
            directory.path().join("too-big.txt"),
            vec![b'x'; MAX_TEXT + 1],
        )
        .unwrap();
        let mut projects = Projects::default();
        let listing = projects.authorize(directory.path()).unwrap();
        assert!(!listing.paths.iter().any(|entry| entry == "too-big.txt"));
        let absolute = outside_file.to_str().unwrap();
        for path in [
            absolute,
            "../outside.txt",
            ".git/HEAD",
            ".GIT/HEAD",
            "hardlink.txt",
            "binary.txt",
            "too-big.txt",
        ] {
            assert!(projects.read(&listing.root, path).is_err(), "read {path}");
            assert!(
                projects
                    .write(&listing.root, path, "outside", "draft", "")
                    .is_err(),
                "write {path}"
            );
        }
        assert_eq!(fs::read_to_string(&outside_file).unwrap(), "outside");
    }

    fn link_directory(outside: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside, link).unwrap();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let command = Command::new("cmd.exe")
                .creation_flags(0x08000000)
                .args(["/d", "/c", "mklink", "/J"])
                .arg(link)
                .arg(outside)
                .output()
                .unwrap();
            assert!(command.status.success());
        }
    }

    #[test]
    fn rejects_plan_directories_linked_outside_the_project() {
        let directory = repo();
        let outside = tempdir().unwrap();
        let path = ".ply2/requirements/other/product.md";
        link_directory(outside.path(), &directory.path().join(".ply2"));
        let mut projects = Projects::default();
        let listing = projects.authorize(directory.path()).unwrap();
        assert!(projects.read(&listing.root, path).is_err());
        assert!(projects.read_plan(&listing.root, path).is_err());
        assert!(projects
            .write_plan(&listing.root, path, "方案", None, Some("main"))
            .is_err());
        assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
    }

    #[test]
    fn directory_links_are_excluded_from_the_index() {
        let directory = repo();
        let outside = tempdir().unwrap();
        let outside_file = outside.path().join("outside.txt");
        fs::write(&outside_file, "outside").unwrap();
        link_directory(outside.path(), &directory.path().join("linked"));
        let mut projects = Projects::default();
        let listing = projects.authorize(directory.path()).unwrap();
        assert!(listing.paths.is_empty());
        assert!(projects.read(&listing.root, "linked/outside.txt").is_err());
        assert!(projects
            .write(&listing.root, "linked/outside.txt", "outside", "draft", "")
            .is_err());
        assert_eq!(fs::read_to_string(&outside_file).unwrap(), "outside");
    }
}
