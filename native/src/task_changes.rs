use crate::git_flow::{
    check_idle, check_root, commit_head, git, git_command, git_path, symbolic_ref,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{ambient_authority, fs::Dir};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    process::Stdio,
};

mod checkpoints;
mod submodules;
pub use checkpoints::{restore, RestoreFile};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Added,
    Modified,
    Deleted,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub root: String,
    pub path: String,
    before: String,
    after: String,
    status: Status,
    head: String,
    branch: String,
    binary: bool,
    before_version: String,
    after_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    after_bytes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    commit_content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    commit_version: Option<String>,
}

#[derive(Eq, PartialEq)]
struct Checkout {
    branch: String,
    head: String,
}

impl Checkout {
    fn read(root: &Path) -> Result<Self, String> {
        Ok(Self {
            branch: symbolic_ref(root, "HEAD")?.unwrap_or_else(|| "HEAD".into()),
            head: commit_head(root, "HEAD")?.unwrap_or_default(),
        })
    }

    fn verify(&self, root: &Path) -> Result<(), String> {
        if *self != Self::read(root)? {
            return Err("Git 分支或 HEAD 已变化，请重新查看代码变更".into());
        }
        Ok(())
    }
}

struct Git<'a> {
    root: &'a Path,
    index: Option<&'a Path>,
    objects: Option<&'a Path>,
}

impl Git<'_> {
    fn run(&self, args: &[&str], input: Option<&[u8]>) -> Result<Vec<u8>, String> {
        let mut command = git_command(self.root)?;
        command.args(["--no-optional-locks", "--literal-pathspecs"]);
        if let Some(index) = self.index {
            command.env("GIT_INDEX_FILE", index);
        }
        if let Some(objects) = self.objects {
            command.env("GIT_OBJECT_DIRECTORY", objects);
        }
        command
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let output = if let Some(input) = input {
            let mut child = command.stdin(Stdio::piped()).spawn().map_err(io_error)?;
            let mut stdin = child.stdin.take().expect("piped Git stdin");
            // Git may write output while it is still consuming paths or file content.
            std::thread::scope(|scope| {
                let writer = scope.spawn(move || stdin.write_all(input));
                let output = child.wait_with_output().map_err(io_error)?;
                let wrote = writer.join().map_err(|_| "无法写入 Git 命令")?;
                if output.status.success() {
                    wrote.map_err(io_error)?;
                }
                Ok::<_, String>(output)
            })?
        } else {
            command.output().map_err(io_error)?
        };
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("{}：{}", args[0], stderr.trim()));
        }
        Ok(output.stdout)
    }

    fn text(&self, args: &[&str], input: Option<&[u8]>) -> Result<String, String> {
        Ok(utf8(&self.run(args, input)?)?
            .trim_end_matches(['\r', '\n'])
            .into())
    }
}

fn io_error(error: io::Error) -> String {
    error.to_string()
}

fn utf8(bytes: &[u8]) -> Result<&str, String> {
    std::str::from_utf8(bytes).map_err(|_| "Git 文件路径编码不是 UTF-8".into())
}

fn nul_entries(bytes: &[u8]) -> impl Iterator<Item = &[u8]> {
    bytes.split(|b| *b == 0).filter(|entry| !entry.is_empty())
}

fn staging(git: &Git<'_>) -> Result<BTreeMap<Vec<u8>, Vec<Vec<u8>>>, String> {
    let items = git.run(&["ls-files", "--stage", "-z"], None)?;
    let mut by_path: BTreeMap<Vec<u8>, Vec<Vec<u8>>> = BTreeMap::new();
    for item in nul_entries(&items) {
        let separator = item
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or("无法读取 Git 暂存区")?;
        by_path
            .entry(item[separator + 1..].to_vec())
            .or_default()
            .push(item[..separator].to_vec());
    }
    Ok(by_path)
}

fn paths(git: &Git<'_>) -> Result<BTreeSet<String>, String> {
    let status = git.run(
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--no-renames",
            "--ignore-submodules=none",
        ],
        None,
    )?;
    nul_entries(&status)
        .map(|item| {
            let path = utf8(item.get(3..).ok_or("无法读取 Git 文件状态")?)?;
            Ok(path.trim_end_matches('/').to_owned())
        })
        .collect()
}

fn relative_path(path: &str) -> Result<&Path, String> {
    let relative = Path::new(path);
    if path.is_empty()
        || relative
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
    {
        return Err(format!("无效的 Git 文件路径：{path}"));
    }
    Ok(relative)
}

fn exists_at(directory: &Dir, path: &str) -> Result<bool, String> {
    match directory.symlink_metadata(relative_path(path)?) {
        Ok(_) => Ok(true),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(false)
        }
        Err(error) => Err(format!("{path}：{error}")),
    }
}

struct Entry<'a> {
    mode: &'a str,
    oid: &'a str,
}

impl<'a> Entry<'a> {
    fn version(&self) -> String {
        if self.mode == "000000" {
            return String::new();
        }
        format!("{}:{}", self.mode, self.oid)
    }

    fn version_with_raw(&self, raw_oid: &str) -> String {
        format!("{}:{raw_oid}", self.version())
    }

    fn before(&self, git: &Git<'_>) -> Result<Vec<u8>, String> {
        match self.mode {
            "000000" => Ok(Vec::new()),
            "160000" => Ok(self.oid.as_bytes().to_vec()),
            _ => git.run(&["cat-file", "blob", self.oid], None),
        }
    }

    fn after(
        &self,
        git: &Git<'_>,
        directory: &Dir,
        path: &str,
    ) -> Result<(Vec<u8>, String), String> {
        if self.mode == "000000" {
            return Ok((self.before(git)?, self.version()));
        }
        if self.mode == "160000" {
            let fingerprint = submodules::fingerprint(git.root, directory, path, self.oid)?
                .ok_or_else(|| format!("子模块工作区已变化或未初始化，请重新查看：{path}"))?;
            return Ok((self.before(git)?, self.version_with_raw(&fingerprint)));
        }
        let bytes = Self::worktree_bytes(directory, path)?;
        let raw_oid = git.text(&["hash-object", "--stdin"], Some(&bytes))?;
        let clean_oid = if raw_oid != self.oid && self.mode != "120000" {
            git.text(
                &["hash-object", "--stdin", &format!("--path={path}")],
                Some(&bytes),
            )?
        } else {
            raw_oid.clone()
        };
        if clean_oid != self.oid {
            return Err(format!("文件内容已变化，请重新查看：{path}"));
        }
        Ok((bytes, self.version_with_raw(&raw_oid)))
    }

    fn worktree_bytes(directory: &Dir, path: &str) -> Result<Vec<u8>, String> {
        let relative = relative_path(path)?;
        let metadata = directory.symlink_metadata(relative).map_err(io_error)?;
        let bytes = if metadata.file_type().is_symlink() {
            directory
                .read_link_contents(relative)
                .map_err(io_error)?
                .as_os_str()
                .as_encoded_bytes()
                .to_vec()
        } else {
            let mut options = cap_std::fs::OpenOptions::new();
            options.read(true).follow(FollowSymlinks::No);
            #[cfg(unix)]
            {
                use cap_fs_ext::OpenOptionsSyncExt;
                options.nonblock(true);
            }
            let mut file = directory.open_with(relative, &options).map_err(io_error)?;
            if !file.metadata().map_err(io_error)?.is_file() {
                return Err(format!("文件类型已变化，请重新查看：{path}"));
            }
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).map_err(io_error)?;
            bytes
        };
        Ok(bytes)
    }

    fn from_staging(entry: &'a [u8]) -> Result<Self, String> {
        let mut fields = utf8(entry)?.split(' ');
        match (fields.next(), fields.next(), fields.next(), fields.next()) {
            (Some(mode), Some(oid), Some("0"), None) => Ok(Self { mode, oid }),
            _ => Err("无法读取已提交的 Git 条目".into()),
        }
    }

}

fn text(bytes: &[u8]) -> Option<&str> {
    std::str::from_utf8(bytes)
        .ok()
        .filter(|value| !value.contains('\0'))
}

struct Captured {
    file: FileChange,
    mode: String,
    oid: String,
}

fn collect_changes(
    working: &Git<'_>,
    scratch: &Git<'_>,
    checkout: &Checkout,
    root_label: &str,
    selected: Option<&BTreeSet<String>>,
    checkpoint: bool,
) -> Result<Vec<Captured>, String> {
    let candidates = paths(working)?;
    let candidates = candidates
        .into_iter()
        .filter(|path| selected.is_none_or(|set| set.contains(path)))
        .collect::<BTreeSet<_>>();
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    let directory = Dir::open_ambient_dir(working.root, ambient_authority()).map_err(io_error)?;

    let initial_tree;
    let base = if checkout.head.is_empty() {
        initial_tree = scratch.text(&["mktree"], Some(&[]))?;
        initial_tree.as_str()
    } else {
        checkout.head.as_str()
    };
    scratch.run(&["read-tree", "--reset", base], None)?;
    let tracked = staging(scratch)?;
    let mut pathspec = Vec::new();
    for path in &candidates {
        if tracked.contains_key(path.as_bytes()) || exists_at(&directory, path)? {
            pathspec.extend_from_slice(path.as_bytes());
            pathspec.push(0);
        }
    }
    if pathspec.is_empty() {
        return Ok(Vec::new());
    }
    scratch.run(
        &[
            "add",
            "--all",
            "--force",
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
        ],
        Some(&pathspec),
    )?;
    let diff = scratch.run(
        &[
            "diff",
            "--cached",
            "--raw",
            "--no-abbrev",
            "--no-renames",
            "-z",
            base,
        ],
        None,
    )?;
    let mut fields = nul_entries(&diff);
    let mut files = Vec::new();
    while let Some(raw) = fields.next() {
        let path = utf8(fields.next().ok_or("无法读取 Git 变更路径")?)?;
        if !candidates.contains(path) {
            continue;
        }
        let header = utf8(raw)?
            .strip_prefix(':')
            .ok_or("无法读取 Git 变更状态")?;
        let parts = header.split_ascii_whitespace().collect::<Vec<_>>();
        let [old_mode, mode, old_oid, oid, code] = parts.as_slice() else {
            return Err("无法读取 Git 变更信息".into());
        };
        let status = match *code {
            "A" => Status::Added,
            "D" => Status::Deleted,
            _ => Status::Modified,
        };
        let before = Entry {
            mode: old_mode,
            oid: old_oid,
        };
        let after = Entry { mode, oid };
        let before_version = before.version();
        let before = before.before(scratch)?;
        let (after, after_version) = after.after(scratch, &directory, path)?;
        let after_bytes = (checkpoint
            && matches!(*mode, "100644" | "100755")
            && (text(&before).is_none() || text(&after).is_none() || *old_mode == "160000"))
            .then(|| STANDARD.encode(&after));
        let (before, after, binary) = match (text(&before), text(&after)) {
            (Some(before), Some(after)) if ![old_mode, mode].contains(&&"160000") => {
                (before.to_owned(), after.to_owned(), false)
            }
            _ => (String::new(), String::new(), true),
        };
        files.push(Captured {
            file: FileChange {
                root: root_label.to_owned(),
                path: path.to_owned(),
                before,
                after,
                status,
                head: checkout.head.clone(),
                branch: checkout.branch.clone(),
                binary,
                before_version,
                after_version,
                after_bytes,
                commit_content: None,
                commit_version: None,
            },
            mode: (*mode).to_owned(),
            oid: (*oid).to_owned(),
        });
    }
    checkout.verify(working.root)?;
    Ok(files)
}

fn isolated_objects(root: &Path, directory: &Path) -> Result<PathBuf, String> {
    let objects = directory.join("objects");
    let object_info = objects.join("info");
    fs::create_dir_all(&object_info).map_err(io_error)?;
    let repository_objects = git_path(root, "--git-path", Some("objects"))?;
    fs::write(
        object_info.join("alternates"),
        format!("{}\n", repository_objects.display()),
    )
    .map_err(io_error)?;
    Ok(objects)
}

pub fn snapshot(root: &Path, root_label: &str) -> Result<Vec<FileChange>, String> {
    capture(root, root_label, false)
}

fn tree(git: &Git<'_>, commit: &str) -> Result<Vec<u8>, String> {
    git.run(
        &[
            "ls-tree",
            "-r",
            "-z",
            "--format=%(objectmode) %(objectname) 0%x09%(path)",
            commit,
        ],
        None,
    )
}

fn tree_entries(tree: &[u8]) -> impl Iterator<Item = Result<(&[u8], &[u8]), String>> {
    nul_entries(tree).map(|entry| {
        let separator = entry
            .iter()
            .position(|byte| *byte == b'\t')
            .ok_or("无法读取 Git 树")?;
        Ok((&entry[separator + 1..], &entry[..separator]))
    })
}

pub fn capture(root: &Path, root_label: &str, checkpoint: bool) -> Result<Vec<FileChange>, String> {
    check_root(root)?;
    let checkout = Checkout::read(root)?;
    let scratch_dir = tempfile::tempdir().map_err(io_error)?;
    let index = scratch_dir.path().join("index");
    let objects = isolated_objects(root, scratch_dir.path())?;
    let working = Git {
        root,
        index: None,
        objects: None,
    };
    let scratch = Git {
        root,
        index: Some(&index),
        objects: Some(&objects),
    };
    Ok(
        collect_changes(&working, &scratch, &checkout, root_label, None, checkpoint)?
            .into_iter()
            .map(|entry| entry.file)
            .collect(),
    )
}

struct IndexLock {
    path: PathBuf,
    file: Option<File>,
    installed: bool,
}

impl IndexLock {
    fn acquire(index: &Path) -> Result<Self, String> {
        let mut name = index.as_os_str().to_owned();
        name.push(".lock");
        let path = PathBuf::from(name);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| format!("无法锁定 Git 暂存区：{e}"))?;
        Ok(Self {
            path,
            file: Some(file),
            installed: false,
        })
    }

    fn prepare(&mut self, replacement: &Path) -> Result<(), String> {
        let mut file = self.file.take().expect("open Git index lock");
        io::copy(&mut File::open(replacement).map_err(io_error)?, &mut file).map_err(io_error)?;
        file.sync_all().map_err(io_error)
    }

    fn install(&mut self, index: &Path) -> Result<(), String> {
        fs::rename(&self.path, index).map_err(io_error)?;
        self.installed = true;
        Ok(())
    }
}

impl Drop for IndexLock {
    fn drop(&mut self) {
        drop(self.file.take());
        if !self.installed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn apply_entries(git: &Git<'_>, entries: &[Captured]) -> Result<(), String> {
    let mut data = Vec::new();
    for entry in entries {
        let missing = "0".repeat(entry.oid.len());
        write!(&mut data, "0 {missing}\t{}\0", entry.file.path).map_err(io_error)?;
    }
    for entry in entries.iter().filter(|entry| entry.mode != "000000") {
        write!(
            &mut data,
            "{} {}\t{}\0",
            entry.mode, entry.oid, entry.file.path
        )
        .map_err(io_error)?;
    }
    git.run(&["update-index", "-z", "--index-info"], Some(&data))?;
    Ok(())
}

pub fn commit_files(
    root: &Path,
    root_label: &str,
    message: &str,
    files: &[FileChange],
) -> Result<String, String> {
    commit_selected(root, root_label, message, files, false)
}

pub fn commit_delivery_files(
    root: &Path,
    root_label: &str,
    message: &str,
    files: &[FileChange],
) -> Result<String, String> {
    commit_selected(root, root_label, message, files, true)
}

fn commit_selected(
    root: &Path,
    root_label: &str,
    message: &str,
    files: &[FileChange],
    delivery: bool,
) -> Result<String, String> {
    if files.is_empty() || message.trim().is_empty() {
        return Err("请选择要提交的文件并填写提交说明".into());
    }
    check_root(root)?;
    let index = git_path(root, "--git-path", Some("index"))?;
    let mut lock = IndexLock::acquire(&index)?;
    check_idle(root)?;
    let checkout = Checkout::read(root)?;
    let selected = files
        .iter()
        .map(|file| file.path.clone())
        .collect::<BTreeSet<_>>();
    if selected.len() != files.len()
        || files.iter().any(|file| {
            file.root != root_label || file.head != checkout.head || file.branch != checkout.branch
        })
    {
        return Err("所选文件的工作区、分支或 HEAD 已变化，请重新查看代码变更".into());
    }

    let scratch_dir =
        tempfile::tempdir_in(index.parent().ok_or("无效的 Git 暂存区路径")?).map_err(io_error)?;
    let working = Git {
        root,
        index: None,
        objects: None,
    };
    if !working
        .run(&["ls-files", "--unmerged", "-z"], None)?
        .is_empty()
    {
        return Err("请先解决 Git 暂存区中的冲突".into());
    }
    let scan_index = scratch_dir.path().join("scan-index");
    let objects = isolated_objects(root, scratch_dir.path())?;
    let scan = Git {
        root,
        index: Some(&scan_index),
        objects: Some(&objects),
    };
    let mut captured = collect_changes(
        &working,
        &scan,
        &checkout,
        root_label,
        Some(&selected),
        false,
    )?;
    let current = captured
        .iter()
        .map(|entry| (entry.file.path.as_str(), &entry.file))
        .collect::<BTreeMap<_, _>>();
    let mut overrides = BTreeMap::new();
    for file in files {
        let expected = match (&file.commit_content, &file.commit_version) {
            (Some(content), Some(version)) => {
                let mut live = file.clone();
                live.commit_content = None;
                live.commit_version = None;
                overrides.insert(file.path.as_str(), (content.as_str(), version.as_str()));
                Some(live)
            }
            (None, None) => None,
            _ => return Err(format!("{} 的任务内容和版本必须一起提供。", file.path)),
        };
        if current.get(file.path.as_str()).copied() != Some(expected.as_ref().unwrap_or(file)) {
            return Err(format!("文件内容已变化，请重新查看：{}", file.path));
        }
    }
    if !overrides.is_empty() {
        let staged = staging(&working)?;
        for entry in &mut captured {
            let path = &entry.file.path;
            let Some(&(content, version)) = overrides.get(path.as_str()) else {
                continue;
            };
            let (mode, before_oid) = entry
                .file
                .before_version
                .split_once(':')
                .unwrap_or_default();
            let expected = format!("{mode} {before_oid} 0");
            if delivery
                || entry.file.status != Status::Modified
                || entry.file.binary
                || !matches!(mode, "100644" | "100755")
                || entry.mode != mode
                || text(content.as_bytes()).is_none()
                || !staged
                    .get(path.as_bytes())
                    .is_some_and(|items| items.len() == 1 && items[0] == expected.as_bytes())
            {
                return Err(format!(
                    "{path} 不是未暂存的普通文本修改，无法单独提交任务版本。"
                ));
            }
            // Apply the same clean filters as git add without touching the working copy.
            let oid = scan.text(
                &["hash-object", "-w", "--stdin", &format!("--path={path}")],
                Some(content.as_bytes()),
            )?;
            let raw_oid = scan.text(&["hash-object", "--stdin"], Some(content.as_bytes()))?;
            if version != (Entry { mode, oid: &oid }).version_with_raw(&raw_oid) {
                return Err(format!("{path} 的任务内容与记录版本不符。"));
            }
            if oid == before_oid || oid == entry.oid {
                return Err(format!("{path} 的任务版本与提交前或工作区内容相同。"));
            }
            entry.oid = oid;
        }
    }
    // Store only blobs belonging to the selected paths in the repository object database.
    let blobs = captured
        .iter()
        .filter(|entry| !matches!(entry.mode.as_str(), "000000" | "160000"));
    for entry in blobs {
        let bytes = scan.run(&["cat-file", "blob", &entry.oid], None)?;
        let oid = working.text(&["hash-object", "-w", "--stdin"], Some(&bytes))?;
        if oid != entry.oid {
            return Err(format!("无法写入 Git 对象：{}", entry.file.path));
        }
    }

    // Rebuild both indices from exact path entries. A file/directory replacement may
    // make an otherwise unselected path incompatible with the proposed index.
    let proposed = scratch_dir.path().join("proposed");
    let scratch = Git {
        root,
        index: Some(&proposed),
        objects: None,
    };
    if checkout.head.is_empty() {
        scratch.run(&["read-tree", "--empty"], None)?;
    } else {
        scratch.run(&["read-tree", "--reset", &checkout.head], None)?;
    }
    let original_tree = scratch.text(&["write-tree"], None)?;
    apply_entries(&scratch, &captured)?;
    let tree = scratch.text(&["write-tree"], None)?;
    let changed = scratch.run(
        &[
            "diff-tree",
            "--no-commit-id",
            "--name-only",
            "--no-renames",
            "-r",
            "-z",
            &original_tree,
            &tree,
        ],
        None,
    )?;
    if nul_entries(&changed).collect::<BTreeSet<_>>()
        != selected.iter().map(|path| path.as_bytes()).collect()
    {
        return Err("文件与目录的替换涉及其他路径，请一起选中相关文件".into());
    }

    let replacement = scratch_dir.path().join("replacement");
    let real = Git {
        root,
        index: Some(&replacement),
        objects: None,
    };
    match fs::copy(&index, &replacement) {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            real.run(&["read-tree", "--empty"], None)?;
        }
        Err(error) => return Err(io_error(error)),
    }
    let mut original_stage = staging(&real)?;
    if delivery {
        let staged = working.run(
            &["diff", "--cached", "--name-only", "--no-renames", "-z"],
            None,
        )?;
        for path in nul_entries(&staged) {
            if !selected.contains(utf8(path)?) {
                continue;
            }
            let file = captured
                .iter()
                .find(|entry| entry.file.path.as_bytes() == path);
            let matches = file.is_some_and(|entry| {
                let actual = original_stage.get(path);
                if entry.mode == "000000" {
                    actual.is_none()
                } else {
                    let expected = format!("{} {} 0", entry.mode, entry.oid);
                    actual.is_some_and(|items| items.len() == 1 && items[0] == expected.as_bytes())
                }
            });
            if !matches {
                return Err(format!(
                    "{} 的暂存内容与工作区不同，请先处理暂存改动。",
                    utf8(path)?
                ));
            }
        }
    }
    apply_entries(&real, &captured)?;
    let mut updated_stage = staging(&real)?;
    for path in &selected {
        original_stage.remove(path.as_bytes());
        updated_stage.remove(path.as_bytes());
    }
    if original_stage != updated_stage {
        return Err("所选文件与其他已暂存的路径冲突".into());
    }
    lock.prepare(&replacement)?;

    // Hooks see exactly the selected index, including for initial commits.
    let message_file = scratch_dir.path().join("COMMIT_EDITMSG");
    fs::write(&message_file, format!("{}\n", message.trim_end())).map_err(io_error)?;
    let name = message_file.to_str().ok_or("提交说明路径不可用")?;
    scratch.run(&["hook", "run", "--ignore-missing", "pre-commit"], None)?;
    scratch.run(
        &[
            "hook",
            "run",
            "--ignore-missing",
            "prepare-commit-msg",
            "--",
            name,
            "message",
        ],
        None,
    )?;
    scratch.run(
        &["hook", "run", "--ignore-missing", "commit-msg", "--", name],
        None,
    )?;
    if scratch.text(&["write-tree"], None)? != tree {
        return Err("提交钩子修改了待提交内容，请重新检查变更".into());
    }
    let prepared = fs::read(&message_file).map_err(io_error)?;
    if prepared.iter().all(u8::is_ascii_whitespace) {
        return Err("提交说明不能为空".into());
    }
    let mut args = vec!["commit-tree", &tree];
    if !checkout.head.is_empty() {
        args.extend(["-p", checkout.head.as_str()]);
    }
    if git(root, ["config", "--type=bool", "--get", "commit.gpgSign"]).as_deref() == Ok("true") {
        args.push("-S");
    }
    let commit = working.text(&args, Some(&prepared))?;
    checkout.verify(root)?;
    let oldest = if checkout.head.is_empty() {
        "0".repeat(commit.len())
    } else {
        checkout.head.clone()
    };
    working.run(
        &[
            "update-ref",
            "-m",
            "commit: Ply",
            &checkout.branch,
            &commit,
            &oldest,
        ],
        None,
    )?;
    if let Err(error) = lock.install(&index) {
        let rollback = if checkout.head.is_empty() {
            working.run(&["update-ref", "-d", &checkout.branch, &commit], None)
        } else {
            working.run(
                &["update-ref", &checkout.branch, &checkout.head, &commit],
                None,
            )
        };
        return Err(match rollback {
            Ok(_) => format!("无法更新 Git 暂存区，已撤回提交：{error}"),
            Err(rollback) => format!("已创建提交 {commit}，但更新暂存区失败：{error}\n{rollback}"),
        });
    }
    // Like git commit, a post-commit hook cannot veto an existing commit.
    let _ = working.run(&["hook", "run", "--ignore-missing", "post-commit"], None);
    Ok(commit)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Repo {
        _dir: tempfile::TempDir,
        root: PathBuf,
    }

    impl Repo {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let root = dunce::canonicalize(dir.path()).unwrap();
            let repo = Self { _dir: dir, root };
            repo.git(&["init", "-b", "main"]);
            for (key, value) in [
                ("user.name", "Ply Test"),
                ("user.email", "test@example.invalid"),
                ("commit.gpgSign", "false"),
                ("core.autocrlf", "false"),
            ] {
                repo.git(&["config", key, value]);
            }
            repo
        }

        fn git(&self, args: &[&str]) -> String {
            git(&self.root, args.iter().copied()).unwrap()
        }

        fn write(&self, path: &str, data: impl AsRef<[u8]>) {
            fs::write(self.root.join(path), data).unwrap();
        }

        fn changes(&self) -> Vec<FileChange> {
            snapshot(&self.root, "my root").unwrap()
        }

        fn commit(&self, files: &[FileChange]) -> Result<String, String> {
            commit_files(&self.root, "my root", "任务提交\n\n详细说明", files)
        }
    }

    #[test]
    fn snapshots_working_files_and_commits_only_the_selected_entries() {
        let repo = Repo::new();
        repo.write("selected.txt", "original\n");
        repo.write(".gitattributes", "selected.txt text eol=crlf\n");
        repo.write("删除.txt", "remove me\n");
        repo.write("other.txt", "original other\n");
        repo.write(".gitignore", "*.ignored\n");
        repo.git(&["add", "."]);
        repo.git(&["commit", "-m", "initial"]);

        repo.write("other.txt", "staged other\n");
        repo.write("selected.txt", "old staged version\n");
        repo.git(&["add", "other.txt", "selected.txt"]);
        repo.write("other.txt", "unstaged other\n");
        repo.write("selected.txt", "working version\r\n");
        repo.write("new file.txt", "untracked contents\n");
        repo.write("skip.ignored", "ignored\n");
        fs::remove_file(repo.root.join("删除.txt")).unwrap();
        let changes = repo.changes();
        assert_eq!(changes.len(), 4);
        let selected = changes
            .into_iter()
            .filter(|file| file.path != "other.txt")
            .collect::<Vec<_>>();
        for change in &selected {
            match change.path.as_str() {
                "new file.txt" => assert_eq!(
                    (change.status.clone(), change.after.as_str()),
                    (Status::Added, "untracked contents\n")
                ),
                "删除.txt" => assert_eq!(
                    (change.status.clone(), change.before.as_str()),
                    (Status::Deleted, "remove me\n")
                ),
                "selected.txt" => assert_eq!(
                    (
                        change.status.clone(),
                        change.before.as_str(),
                        change.after.as_str()
                    ),
                    (Status::Modified, "original\n", "working version\r\n")
                ),
                path => panic!("unexpected snapshot path {path}"),
            }
        }
        let commit = repo.commit(&selected).unwrap();
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), commit);
        assert_eq!(repo.git(&["show", "HEAD:selected.txt"]), "working version");
        assert_eq!(
            repo.git(&["show", "HEAD:new file.txt"]),
            "untracked contents"
        );
        assert_eq!(repo.git(&["show", "HEAD:other.txt"]), "original other");
        assert_eq!(repo.git(&["show", ":other.txt"]), "staged other");
        assert_eq!(repo.git(&["status", "--porcelain"]), "MM other.txt");
        assert_eq!(
            repo.git(&["log", "-1", "--format=%B"]),
            "任务提交\n\n详细说明"
        );

        repo.write("selected.txt", "delivery version\r\n");
        let delivery = repo
            .changes()
            .into_iter()
            .filter(|file| file.path == "selected.txt")
            .collect::<Vec<_>>();
        let hash = commit_delivery_files(&repo.root, "my root", "交付", &delivery).unwrap();
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), hash);
        assert_eq!(repo.git(&["show", "HEAD:selected.txt"]), "delivery version");
        assert_eq!(repo.git(&["show", ":other.txt"]), "staged other");
        assert_eq!(repo.git(&["status", "--porcelain"]), "MM other.txt");
    }

    #[test]
    fn commits_the_earlier_task_text_without_consuming_the_later_working_copy() {
        let repo = Repo::new();
        repo.write(".gitattributes", "shared.txt text eol=crlf\n");
        repo.write("shared.txt", "base\n");
        repo.write("other.txt", "original\n");
        repo.git(&["add", "."]);
        repo.git(&["commit", "-m", "initial"]);
        repo.write("other.txt", "staged elsewhere\n");
        repo.git(&["add", "other.txt"]);
        repo.write("shared.txt", "T8\r\n");
        let version = repo
            .changes()
            .into_iter()
            .find(|file| file.path == "shared.txt")
            .unwrap()
            .after_version;
        repo.write("shared.txt", "T8 and T10\r\n");
        let live = repo
            .changes()
            .into_iter()
            .find(|file| file.path == "shared.txt")
            .unwrap();
        let mut payload = serde_json::to_value(live).unwrap();
        payload["commitContent"] = "T8\r\n".into();
        payload["commitVersion"] = version.into();
        let earlier: FileChange = serde_json::from_value(payload).unwrap();

        let first = repo.commit(&[earlier]).unwrap();
        assert_eq!(repo.git(&["show", "HEAD:shared.txt"]), "T8");
        assert_eq!(repo.git(&["show", ":shared.txt"]), "T8");
        assert_eq!(
            fs::read(repo.root.join("shared.txt")).unwrap(),
            b"T8 and T10\r\n"
        );
        assert_eq!(repo.git(&["show", ":other.txt"]), "staged elsewhere");

        let later = repo
            .changes()
            .into_iter()
            .find(|file| file.path == "shared.txt")
            .unwrap();
        let second = repo.commit(&[later]).unwrap();
        assert_eq!(repo.git(&["rev-parse", &format!("{second}^")]), first);
        assert_eq!(repo.git(&["show", "HEAD:shared.txt"]), "T8 and T10");
        assert_eq!(repo.git(&["status", "--porcelain"]), "M  other.txt");
    }

    #[test]
    fn refuses_partial_commit_of_a_staged_path_or_stale_snapshot() {
        let repo = Repo::new();
        repo.write("shared.txt", "base\n");
        repo.git(&["add", "."]);
        repo.git(&["commit", "-m", "initial"]);
        let head = repo.git(&["rev-parse", "HEAD"]);
        repo.write("shared.txt", "staged\n");
        repo.git(&["add", "shared.txt"]);
        repo.write("shared.txt", "T8 and T10\n");
        let mut live = repo.changes().remove(0);
        live.commit_content = Some("T8\n".into());
        live.commit_version = Some(live.after_version.clone());

        assert!(repo
            .commit(std::slice::from_ref(&live))
            .unwrap_err()
            .contains("未暂存"));
        repo.git(&["reset", "--", "shared.txt"]);
        assert!(repo
            .commit(std::slice::from_ref(&live))
            .unwrap_err()
            .contains("与记录版本不符"));
        repo.write("shared.txt", "changed since capture\n");
        assert!(repo.commit(&[live]).unwrap_err().contains("文件内容已变化"));
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), head);
        assert_eq!(repo.git(&["show", ":shared.txt"]), "base");
    }

    #[test]
    fn restores_only_round_files_and_preserves_preexisting_work_and_index() {
        use serde_json::json;

        let repo = Repo::new();
        repo.write(".gitattributes", "*.txt text eol=crlf\n");
        repo.write("tracked.txt", "original\r\n");
        fs::create_dir(repo.root.join("nested")).unwrap();
        repo.write("nested/deleted.txt", "restore me\r\n");
        repo.write("binary.bin", [0, 1, 2]);
        repo.write("other", "original");
        repo.git(&["add", "."]);
        repo.git(&["commit", "-m", "initial"]);
        repo.write("binary.bin", [0, 1, 3]);
        repo.write("other", "staged");
        repo.git(&["add", "other"]);
        let earlier = capture(&repo.root, "my root", true).unwrap();

        repo.write("tracked.txt", "changed\r\n");
        repo.write("binary.bin", [0, 1, 4]);
        repo.write("untracked", "discard me");
        fs::remove_file(repo.root.join("nested/deleted.txt")).unwrap();
        fs::remove_dir(repo.root.join("nested")).unwrap();
        let later = capture(&repo.root, "my root", true).unwrap();
        let files = later
            .iter()
            .filter(|file| file.path != "other")
            .map(|after| {
                let previous = earlier.iter().find(|file| file.path == after.path);
                let before = match previous {
                    Some(file) => json!({
                        "present": file.status != Status::Deleted, "text": file.after,
                        "version": file.after_version, "bytes": file.after_bytes,
                    }),
                    None => json!({
                        "present": after.status != Status::Added, "text": after.before,
                        "version": after.before_version, "fromHead": true,
                    }),
                };
                serde_json::from_value(json!({
                "root": after.root, "path": after.path, "branch": after.branch, "head": after.head,
                "restore": before, "expected": {
                    "present": after.status != Status::Deleted, "text": after.after,
                    "version": after.after_version, "bytes": after.after_bytes,
                },
            })).unwrap()
            })
            .collect::<Vec<RestoreFile>>();
        let roots = BTreeMap::from([("my root".to_owned(), repo.root.clone())]);
        repo.write("tracked.txt", "external edit\r\n");
        assert!(restore(&roots, &files).unwrap_err().contains("tracked.txt"));
        assert_eq!(fs::read(repo.root.join("binary.bin")).unwrap(), [0, 1, 4]);
        assert_eq!(
            fs::read_to_string(repo.root.join("tracked.txt")).unwrap(),
            "external edit\r\n"
        );
        assert!(!repo.root.join("nested").exists());

        repo.write("tracked.txt", "changed\r\n");
        restore(&roots, &files).unwrap();
        assert_eq!(fs::read(repo.root.join("binary.bin")).unwrap(), [0, 1, 3]);
        assert_eq!(
            fs::read_to_string(repo.root.join("tracked.txt")).unwrap(),
            "original\r\n"
        );
        assert_eq!(
            fs::read_to_string(repo.root.join("nested/deleted.txt")).unwrap(),
            "restore me\r\n"
        );
        assert!(!repo.root.join("untracked").exists());
        assert_eq!(repo.git(&["show", ":other"]), "staged");
        assert_eq!(repo.git(&["rev-list", "--count", "HEAD"]), "1");
    }
}
