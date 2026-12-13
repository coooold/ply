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

impl Entry<'_> {
    fn version(&self) -> String {
        if self.mode == "000000" {
            return String::new();
        }
        format!("{}:{}", self.mode, self.oid)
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
        if matches!(self.mode, "000000" | "160000") {
            return Ok((self.before(git)?, self.version()));
        }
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
        Ok((bytes, format!("{}:{raw_oid}", self.version())))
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
    let captured = collect_changes(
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
    for file in files {
        if current.get(file.path.as_str()) != Some(&file) {
            return Err(format!("文件内容已变化，请重新查看：{}", file.path));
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
                    "{} 的暂存内容与已验收改动不一致，请先核对。",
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
            "commit: Ply2",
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
                ("user.name", "Ply2 Test"),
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
    fn commit_runs_hooks_on_selected_index() {
        let repo = Repo::new();
        repo.git(&["config", "core.hooksPath", ".git/hooks"]);
        repo.write("selected", "a");
        repo.write("other", "b");
        repo.git(&["add", "other"]);
        let selected: Vec<_> = repo
            .changes()
            .into_iter()
            .filter(|f| f.path == "selected")
            .collect();
        let hook = |name: &str, script: &str| {
            let path = format!(".git/hooks/{name}");
            repo.write(&path, format!("#!/bin/sh\n{script}\n"));
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(repo.root.join(path), fs::Permissions::from_mode(0o755))
                    .unwrap();
            }
        };
        hook("pre-commit", "echo blocking >&2; exit 1");
        assert!(repo.commit(&selected).unwrap_err().contains("blocking"));
        hook("pre-commit", r#"test "$(git ls-files)" = selected"#);
        hook("commit-msg", r#"echo accepted >> "$1""#);
        hook("post-commit", "touch .git/hook-ran");
        repo.commit(&selected).unwrap();
        assert!(repo.git(&["log", "-1", "--pretty=%B"]).contains("accepted"));
        assert!(repo.root.join(".git/hook-ran").exists());
        assert_eq!(repo.git(&["diff", "--cached", "--name-only"]), "other");
    }

    #[test]
    fn snapshots_working_files_and_commits_only_the_selected_entries() {
        let repo = Repo::new();
        repo.write("selected.txt", "original\n");
        repo.write("删除.txt", "remove me\n");
        repo.write("other.txt", "original other\n");
        repo.write(".gitignore", "*.ignored\n");
        repo.git(&["add", "."]);
        repo.git(&["commit", "-m", "initial"]);

        repo.write("other.txt", "staged other\n");
        repo.write("selected.txt", "old staged version\n");
        repo.git(&["add", "other.txt", "selected.txt"]);
        repo.write("other.txt", "unstaged other\n");
        repo.write("selected.txt", "working version\n");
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
                    (Status::Modified, "original\n", "working version\n")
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
    }

    #[test]
    fn delivery_keeps_staged_content_that_differs_from_the_accepted_file() {
        let repo = Repo::new();
        repo.write("selected.txt", "base\n");
        repo.git(&["add", "selected.txt"]);
        repo.git(&["commit", "-m", "initial"]);
        let head = repo.git(&["rev-parse", "HEAD"]);

        repo.write("selected.txt", "staged by user\n");
        repo.git(&["add", "selected.txt"]);
        repo.write("selected.txt", "accepted by task\n");
        let files = repo.changes();
        let error = commit_delivery_files(&repo.root, "my root", "delivery", &files).unwrap_err();
        assert!(error.contains("暂存内容与已验收改动不一致"), "{error}");
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), head);
        assert_eq!(repo.git(&["show", ":selected.txt"]), "staged by user");
        assert_eq!(repo.git(&["status", "--porcelain"]), "MM selected.txt");

        repo.git(&["add", "selected.txt"]);
        let commit = commit_delivery_files(&repo.root, "my root", "delivery", &files).unwrap();
        assert_eq!(repo.git(&["rev-parse", "HEAD"]), commit);
        assert_eq!(repo.git(&["show", "HEAD:selected.txt"]), "accepted by task");
        assert!(repo.git(&["status", "--porcelain"]).is_empty());
    }

    #[test]
    fn first_commit_keeps_other_staged_files_and_rejects_stale_binary_contents() {
        let repo = Repo::new();
        repo.write("other.txt", "staged\n");
        repo.git(&["add", "other.txt"]);
        repo.write("payload.bin", [1, 0, 2]);
        let selected = || {
            repo.changes()
                .into_iter()
                .filter(|file| file.path == "payload.bin")
                .collect::<Vec<_>>()
        };
        let before = selected();
        assert_eq!(before[0].status, Status::Added);
        assert!(before[0].binary);
        assert!(before[0].head.is_empty());
        assert!(!before[0].after_version.is_empty());
        repo.write("payload.bin", [1, 0, 3]);
        assert!(repo.commit(&before).unwrap_err().contains("文件内容已变化"));
        assert!(commit_head(&repo.root, "HEAD").unwrap().is_none());
        let commit = repo.commit(&selected()).unwrap();
        assert_eq!(repo.git(&["rev-list", "--count", "HEAD"]), "1");
        assert_eq!(
            repo.git(&["ls-tree", "--name-only", &commit]),
            "payload.bin"
        );
        assert_eq!(repo.git(&["show", ":other.txt"]), "staged");
        assert_eq!(repo.git(&["status", "--porcelain"]), "A  other.txt");
    }

    #[test]
    fn rejects_branch_or_index_conflicts_without_committing() {
        let repo = Repo::new();
        repo.write("base", "original");
        repo.git(&["add", "base"]);
        repo.git(&["commit", "-m", "initial"]);
        repo.write("base", "changed");
        let selection = repo.changes();
        repo.git(&["switch", "-c", "new-branch"]);
        assert!(repo.commit(&selection).unwrap_err().contains("HEAD 已变化"));
        let current = repo.changes();
        let index = git_path(&repo.root, "--git-path", Some("index")).unwrap();
        let lock = IndexLock::acquire(&index).unwrap();
        assert!(repo.commit(&current).unwrap_err().contains("无法锁定"));
        drop(lock);
        assert_eq!(repo.git(&["rev-list", "--count", "HEAD"]), "1");
        assert!(repo.commit(&current).is_ok());
    }

    #[test]
    fn snapshots_actual_line_endings_and_ignores_staged_only_changes() {
        let repo = Repo::new();
        repo.write(".gitattributes", "*.txt text eol=crlf\n");
        repo.write("normalized.txt", "base\r\n");
        repo.write("staged.txt", "base\r\n");
        repo.git(&["add", "."]);
        repo.git(&["commit", "-m", "initial"]);
        repo.write("staged.txt", "staged\r\n");
        repo.git(&["add", "staged.txt"]);
        repo.write("staged.txt", "base\r\n");
        repo.write("normalized.txt", "updated\r\n");
        let selected = repo.changes();
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0].after, "updated\r\n");
        repo.commit(&selected).unwrap();
        assert_eq!(repo.git(&["show", "HEAD:normalized.txt"]), "updated");
        assert_eq!(repo.git(&["show", ":staged.txt"]), "staged");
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

    #[test]
    fn commits_linked_worktrees_without_touching_the_original_checkout() {
        let repo = Repo::new();
        repo.write("base", "original");
        repo.git(&["add", "base"]);
        repo.git(&["commit", "-m", "initial"]);
        let worktrees = tempfile::tempdir().unwrap();
        let root = worktrees.path().join("linked worktree");
        repo.git(&["worktree", "add", "-b", "task", root.to_str().unwrap()]);
        let root = dunce::canonicalize(root).unwrap();
        fs::write(root.join("base"), "updated in worktree").unwrap();
        let files = snapshot(&root, "linked").unwrap();
        assert_eq!(files.len(), 1);
        let commit = commit_files(&root, "linked", "task commit", &files).unwrap();
        assert_eq!(repo.git(&["rev-parse", "task"]), commit);
        assert_eq!(repo.git(&["show", "main:base"]), "original");
        assert_eq!(repo.git(&["show", "task:base"]), "updated in worktree");
        assert_eq!(git(&root, ["status", "--porcelain"]).unwrap(), "");
    }

    #[test]
    fn groups_file_and_directory_replacements_without_picking_up_ignored_children() {
        let repo = Repo::new();
        repo.write("file", "previous file");
        repo.write(".gitignore", "*.ignore\n");
        repo.git(&["add", "."]);
        repo.git(&["commit", "-m", "initial"]);
        fs::remove_file(repo.root.join("file")).unwrap();
        fs::create_dir(repo.root.join("file")).unwrap();
        repo.write("file/new", "new file");
        repo.write("file/temp.ignore", "user local file");
        let files = repo.changes();
        assert_eq!(
            files
                .iter()
                .map(|change| change.path.as_str())
                .collect::<Vec<_>>(),
            ["file", "file/new"]
        );
        assert!(repo.commit(&files[1..]).is_err());
        repo.commit(&files).unwrap();
        assert_eq!(
            repo.git(&["ls-tree", "-r", "--name-only", "HEAD"]),
            ".gitignore\nfile/new"
        );
        assert_eq!(
            fs::read_to_string(repo.root.join("file/temp.ignore")).unwrap(),
            "user local file"
        );
        let ignored = repo.git(&["hash-object", "file/temp.ignore"]);
        assert!(git(&repo.root, ["cat-file", "-e", &ignored]).is_err());
    }
}
