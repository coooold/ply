use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    env,
    ffi::OsStr,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::{Command, Output, Stdio},
};

use crate::repository;

mod deletion;
pub use deletion::delete;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Default,
    Branch,
    Worktree,
}

pub struct ProjectInput {
    pub id: String,
    pub root: PathBuf,
    pub switch_blocker: Option<SwitchBlocker>,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SwitchBlocker {
    Agent,
    Draft,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectWorkspace {
    pub project_id: String,
    pub project_root: PathBuf,
    pub workspace_root: PathBuf,
    pub default_branch: String,
    pub branch: String,
    pub mode: Mode,
}

#[derive(Debug, Serialize)]
pub struct MergeConflict {
    workspace: ProjectWorkspace,
    files: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum MergeResult {
    Merged,
    Conflict { conflicts: Vec<MergeConflict> },
}

pub struct Prepared {
    pub workspaces: Vec<ProjectWorkspace>,
    undo: Vec<Undo>,
}

impl Prepared {
    pub fn rollback(self) -> Result<(), String> {
        rollback(self.undo)
    }
}

struct Checkout {
    branch: Option<String>,
    head: String,
}

struct Undo {
    workspace: ProjectWorkspace,
    original: Option<Checkout>,
    base: String,
    created_branch: bool,
    created_worktree: bool,
    created_parent: Option<PathBuf>,
    switch_attempted: bool,
}

pub(crate) fn git_command(root: &Path) -> Result<Command, String> {
    let mut command = Command::new(repository::git_program()?);
    for (name, _) in env::vars_os() {
        if name
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            command.env_remove(name);
        }
    }
    command
        .current_dir(root)
        .stdin(Stdio::null())
        .envs([("GIT_TERMINAL_PROMPT", "0"), ("GIT_NO_LAZY_FETCH", "1")])
        .args([
            "--no-replace-objects",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "submodule.recurse=false",
        ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    Ok(command)
}

fn git_output<I, S>(root: &Path, args: I) -> Result<Output, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    git_command(root)?
        .args(args)
        .output()
        .map_err(|error| format!("{}：{error}", root.display()))
}

fn git_error(root: &Path, output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr);
    format!("{}：{}", root.display(), stderr.trim())
}

pub(crate) fn git<I, S>(root: &Path, args: I) -> Result<String, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let output = git_output(root, args)?;
    if !output.status.success() {
        return Err(git_error(root, &output));
    }
    String::from_utf8(output.stdout)
        .map(|value| value.trim_end_matches(['\r', '\n']).to_owned())
        .map_err(|_| format!("{}：Git 输出不是 UTF-8", root.display()))
}

pub(crate) fn symbolic_ref(root: &Path, reference: &str) -> Result<Option<String>, String> {
    let output = git_output(root, ["symbolic-ref", "--quiet", reference])?;
    match output.status.code() {
        Some(0) => String::from_utf8(output.stdout)
            .map(|value| Some(value.trim_end_matches(['\r', '\n']).to_owned()))
            .map_err(|_| format!("{}：Git 引用不是 UTF-8", root.display())),
        Some(1) => Ok(None),
        _ => Err(git_error(root, &output)),
    }
}

fn branch_ref(branch: &str) -> String {
    format!("refs/heads/{branch}")
}

fn branch_head(root: &Path, branch: &str) -> Result<Option<String>, String> {
    commit_head(root, &branch_ref(branch))
}

pub(crate) fn commit_head(root: &Path, reference: &str) -> Result<Option<String>, String> {
    let reference = format!("{reference}^{{commit}}");
    let output = git_output(root, ["rev-parse", "--verify", "--quiet", &reference])?;
    match output.status.code() {
        Some(0) => Ok(Some(
            String::from_utf8_lossy(&output.stdout).trim().to_owned(),
        )),
        Some(1) => Ok(None),
        _ => Err(git_error(root, &output)),
    }
}

fn default_branch(root: &Path) -> Result<String, String> {
    if let Some(reference) = symbolic_ref(root, "refs/remotes/origin/HEAD")?.and_then(|reference| {
        reference
            .strip_prefix("refs/remotes/origin/")
            .map(str::to_owned)
    }) {
        return branch_head(root, &reference)?
            .map(|_| reference)
            .ok_or_else(|| format!("{}：远程默认分支在本地没有对应分支", root.display()));
    }
    for candidate in ["main", "master"] {
        if branch_head(root, candidate)?.is_some() {
            return Ok(candidate.into());
        }
    }
    let branches = git(root, ["for-each-ref", "--format=%(refname)", "refs/heads"])?;
    let mut branches = branches
        .lines()
        .filter_map(|branch| branch.strip_prefix("refs/heads/"))
        .filter(|branch| !branch.starts_with("ply2/"));
    match (branches.next(), branches.next()) {
        (Some(branch), None) => Ok(branch.into()),
        (None, None) if commit_head(root, "HEAD")?.is_none() => symbolic_ref(root, "HEAD")?
            .and_then(|reference| reference.strip_prefix("refs/heads/").map(str::to_owned))
            .ok_or_else(|| format!("{}：无法识别本地默认分支", root.display())),
        _ => Err(format!("{}：无法识别本地默认分支", root.display())),
    }
}

fn checkout(root: &Path) -> Result<Checkout, String> {
    Ok(Checkout {
        branch: symbolic_ref(root, "HEAD")?
            .and_then(|reference| reference.strip_prefix("refs/heads/").map(str::to_owned)),
        head: commit_head(root, "HEAD")?.unwrap_or_default(),
    })
}

fn same_checkout(root: &Path, expected: &Checkout) -> Result<bool, String> {
    let current = checkout(root)?;
    Ok(current.head == expected.head && current.branch == expected.branch)
}

fn switch(root: &Path, branch: &str) -> Result<(), String> {
    git(
        root,
        [
            "switch",
            "--no-guess",
            "--no-overwrite-ignore",
            "--",
            branch,
        ],
    )
    .map(|_| ())
}

fn restore(root: &Path, checkout: &Checkout) -> Result<(), String> {
    if let Some(branch) = &checkout.branch {
        switch(root, branch)
    } else {
        git(
            root,
            [
                "switch",
                "--detach",
                "--no-overwrite-ignore",
                &checkout.head,
            ],
        )
        .map(|_| ())
    }
}

fn canonical(path: &Path) -> Result<PathBuf, String> {
    dunce::canonicalize(path).map_err(|error| format!("{}：{error}", path.display()))
}

pub(crate) fn git_path(root: &Path, arg: &str, value: Option<&str>) -> Result<PathBuf, String> {
    let path = git(
        root,
        ["rev-parse", "--path-format=absolute", arg]
            .into_iter()
            .chain(value),
    )?;
    Ok(PathBuf::from(path))
}

fn common_dir(root: &Path) -> Result<PathBuf, String> {
    canonical(&git_path(root, "--git-common-dir", None)?)
}

pub(crate) fn check_root(root: &Path) -> Result<(), String> {
    if canonical(&git_path(root, "--show-toplevel", None)?)? != root {
        return Err(format!("{}：请选择 Git 工作区根目录", root.display()));
    }
    Ok(())
}

pub(crate) fn check_idle(root: &Path) -> Result<(), String> {
    for operation in [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
        "BISECT_START",
    ] {
        if git_path(root, "--git-path", Some(operation))?
            .try_exists()
            .map_err(|error| error.to_string())?
        {
            let action = if operation == "MERGE_HEAD" {
                "合并"
            } else {
                "操作"
            };
            return Err(format!(
                "{}：请先结束正在进行的 Git {action}",
                root.display()
            ));
        }
    }
    Ok(())
}

fn check_clean(root: &Path) -> Result<(), String> {
    check_idle(root)?;
    let status = git_output(
        root,
        [
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )?;
    if !status.status.success() {
        return Err(git_error(root, &status));
    }
    if !status.stdout.is_empty() {
        return Err(format!("{}：请先处理未提交或未跟踪的文件", root.display()));
    }
    Ok(())
}

fn valid_id(id: &str) -> bool {
    let upper = id.to_ascii_uppercase();
    let device = matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || upper
            .strip_prefix("COM")
            .or_else(|| upper.strip_prefix("LPT"))
            .is_some_and(|number| number.len() == 1 && number.as_bytes()[0].is_ascii_digit());
    !device
        && !id.is_empty()
        && id.len() <= 64
        && !id.starts_with('-')
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn feature_branch(requirement_id: &str) -> Result<String, String> {
    if !valid_id(requirement_id) {
        return Err("需求标识无效".into());
    }
    Ok(format!("ply2/{requirement_id}"))
}

fn missing_path(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("{}：{error}", path.display())),
        Ok(_) => Err(format!("{}：工作树路径已被占用", path.display())),
    }
}

fn make_directory(path: &Path) -> Result<bool, String> {
    let created = match fs::create_dir(path) {
        Ok(()) => true,
        Err(error) if error.kind() == ErrorKind::AlreadyExists => false,
        Err(error) => return Err(format!("{}：{error}", path.display())),
    };
    if canonical(path)? != path || !path.is_dir() {
        return Err(format!("{}：工作树父目录已被替换", path.display()));
    }
    Ok(created)
}

fn branch_worktree(root: &Path, branch: &str) -> Result<Option<PathBuf>, String> {
    let reference = branch_ref(branch);
    let branches = git(
        root,
        [
            "for-each-ref",
            "--format=%(refname)%00%(worktreepath)",
            &reference,
        ],
    )?;
    for line in branches.lines() {
        if let Some((name, path)) = line.split_once('\0') {
            if name == reference && !path.is_empty() {
                return canonical(Path::new(path)).map(Some);
            }
        }
    }
    Ok(None)
}

/// The source project paths must come from the native authorization catalog.
pub fn prepare(
    storage: &Path,
    requirement_id: &str,
    mode: Mode,
    projects: &[ProjectInput],
) -> Result<Prepared, String> {
    let feature = feature_branch(requirement_id)?;
    if projects.is_empty() {
        return Err("请选择至少一个 Git 项目".into());
    }
    let worktrees = if mode == Mode::Worktree {
        fs::create_dir_all(storage).map_err(|error| format!("{}：{error}", storage.display()))?;
        Some(canonical(storage)?.join("worktrees"))
    } else {
        None
    };
    let mut ids = HashSet::new();
    let mut repositories = HashSet::new();
    let mut plans = Vec::new();
    for project in projects {
        if !valid_id(&project.id) || !ids.insert(project.id.to_ascii_lowercase()) {
            return Err("项目标识无效或重复".into());
        }
        let root = canonical(&project.root)?;
        check_root(&root)?;
        if !repositories.insert(common_dir(&root)?) {
            return Err(format!(
                "{}：同一个 Git 仓库在需求中只能选择一次",
                root.display()
            ));
        }
        let default = default_branch(&root)?;
        let base = branch_head(&root, &default)?.unwrap_or_default();
        if mode != Mode::Default && base.is_empty() {
            return Err(format!("{}：默认分支没有可用提交", root.display()));
        }
        if mode != Mode::Default && branch_head(&root, &feature)?.is_some() {
            return Err(format!("{}：需求分支 {feature} 已存在", root.display()));
        }
        let workspace_root = if let Some(worktrees) = &worktrees {
            let path = worktrees.join(requirement_id).join(&project.id);
            missing_path(&path)?;
            path
        } else {
            root.clone()
        };
        let original = if mode == Mode::Worktree {
            None
        } else {
            let original = checkout(&root)?;
            if mode == Mode::Default && original.branch.as_deref() == Some(&default) {
                check_idle(&root)?;
            } else {
                match project.switch_blocker {
                    Some(SwitchBlocker::Agent) => {
                        return Err(format!(
                            "{}：该项目有 Agent 正在运行，请稍后重试或使用独立 Worktree。",
                            root.display()
                        ));
                    }
                    Some(SwitchBlocker::Draft) => {
                        return Err(format!(
                            "{}：项目中还有未保存的修改，请先保存或关闭相关草稿。",
                            root.display()
                        ));
                    }
                    None => {}
                }
                check_clean(&root)?;
                if original.head.is_empty() {
                    return Err(format!(
                        "{}：当前分支没有提交，无法安全切换分支",
                        root.display()
                    ));
                }
                if mode == Mode::Default && branch_worktree(&root, &default)?.is_some() {
                    return Err(format!(
                        "{}：默认分支 {default} 已在其他工作树中检出",
                        root.display()
                    ));
                }
            }
            Some(original)
        };
        plans.push(Undo {
            workspace: ProjectWorkspace {
                project_id: project.id.clone(),
                project_root: root,
                workspace_root,
                branch: if mode == Mode::Default {
                    default.clone()
                } else {
                    feature.clone()
                },
                default_branch: default,
                mode,
            },
            original,
            base,
            created_branch: false,
            created_worktree: false,
            created_parent: None,
            switch_attempted: false,
        });
    }

    apply_plans(plans, apply)
}

fn apply_plans(
    plans: Vec<Undo>,
    apply: impl Fn(&mut Undo) -> Result<(), String>,
) -> Result<Prepared, String> {
    let mut undo = Vec::new();
    for mut plan in plans {
        let result = apply(&mut plan);
        undo.push(plan);
        if let Err(error) = result {
            return Err(match rollback(undo) {
                Ok(()) => error,
                Err(undo_error) => format!("{error}\n{undo_error}"),
            });
        }
    }
    Ok(Prepared {
        workspaces: undo.iter().map(|plan| plan.workspace.clone()).collect(),
        undo,
    })
}

fn apply(plan: &mut Undo) -> Result<(), String> {
    let workspace = &plan.workspace;
    let root = &workspace.project_root;
    if workspace.mode == Mode::Default
        && plan
            .original
            .as_ref()
            .and_then(|original| original.branch.as_deref())
            == Some(&workspace.branch)
    {
        if checkout(root)?.branch.as_deref() != Some(&workspace.branch) {
            return Err(format!("{}：当前分支已经变化，请重试", root.display()));
        }
        return check_idle(root);
    }
    if branch_head(root, &workspace.default_branch)?.unwrap_or_default() != plan.base {
        return Err(format!("{}：默认分支已经更新，请重试", root.display()));
    }
    if let Some(original) = &plan.original {
        if !same_checkout(root, original)? {
            return Err(format!(
                "{}：当前分支或版本已经变化，请重试",
                root.display()
            ));
        }
        check_clean(root)?;
    }
    if workspace.mode == Mode::Default {
        plan.switch_attempted = true;
        return switch(root, &workspace.branch);
    }

    git(
        root,
        ["branch", "--no-track", &workspace.branch, &plan.base],
    )?;
    plan.created_branch = true;
    if workspace.mode == Mode::Branch {
        plan.switch_attempted = true;
        return switch(root, &workspace.branch);
    }

    let parent = workspace.workspace_root.parent().ok_or("工作树路径无效")?;
    let worktrees = parent.parent().ok_or("工作树路径无效")?;
    make_directory(worktrees)?;
    if make_directory(parent)? {
        plan.created_parent = Some(parent.to_owned());
    }
    missing_path(&workspace.workspace_root)?;
    let result = git(
        root,
        [
            OsStr::new("worktree"),
            OsStr::new("add"),
            OsStr::new("--"),
            workspace.workspace_root.as_os_str(),
            OsStr::new(&workspace.branch),
        ],
    );
    plan.created_worktree = result.is_ok()
        || branch_worktree(root, &workspace.branch)
            .is_ok_and(|path| path.as_ref() == Some(&workspace.workspace_root));
    result.map(|_| ())
}

fn rollback(plans: Vec<Undo>) -> Result<(), String> {
    let errors = plans
        .into_iter()
        .rev()
        .filter_map(|plan| undo(plan).err())
        .collect::<Vec<_>>();
    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!("工作区撤回未完成。{}", errors.join("\n")))
    }
}

fn undo(plan: Undo) -> Result<(), String> {
    let workspace = &plan.workspace;
    let root = &workspace.project_root;
    if let Some(original) = plan.original.as_ref().filter(|_| plan.switch_attempted) {
        let current = checkout(root)?;
        if current.branch.as_deref() == Some(&workspace.branch) && !same_checkout(root, original)? {
            if current.head != plan.base {
                return Err(format!("{}：工作区已有新提交", root.display()));
            }
            check_clean(root)?;
            restore(root, original)?;
        }
    }
    if plan.created_worktree {
        let path = &workspace.workspace_root;
        verify_worktree(workspace)?;
        if checkout(path)?.head != plan.base {
            return Err(format!("{}：工作树已有新提交", path.display()));
        }
        check_clean(path)?;
        if !git(
            path,
            [
                "ls-files",
                "--others",
                "--ignored",
                "--exclude-standard",
                "-z",
            ],
        )?
        .is_empty()
        {
            return Err(format!(
                "{}：工作树包含 Git 忽略的文件，已保留",
                path.display()
            ));
        }
        git(
            root,
            [
                OsStr::new("worktree"),
                OsStr::new("remove"),
                OsStr::new("--"),
                path.as_os_str(),
            ],
        )?;
    }
    if plan.created_branch {
        if branch_worktree(root, &workspace.branch)?.is_some() {
            return Err(format!("{}：需求分支仍被检出", root.display()));
        }
        git(
            root,
            [
                "update-ref",
                "-d",
                &branch_ref(&workspace.branch),
                &plan.base,
            ],
        )?;
    }
    if let Some(parent) = plan.created_parent {
        let _ = fs::remove_dir(parent);
    }
    Ok(())
}

fn verify_worktree(workspace: &ProjectWorkspace) -> Result<(), String> {
    let root = &workspace.workspace_root;
    if canonical(root)? != *root || root == &workspace.project_root {
        return Err(format!("{}：需求工作树路径已变化", root.display()));
    }
    check_root(root)?;
    if common_dir(root)? != common_dir(&workspace.project_root)? {
        return Err(format!("{}：需求工作树不属于原项目", root.display()));
    }
    if checkout(root)?.branch.as_deref() != Some(&workspace.branch) {
        return Err(format!(
            "{}：当前分支已变化，请切回 {}",
            root.display(),
            workspace.branch
        ));
    }
    Ok(())
}

fn verify_workspace(
    requirement_id: &str,
    feature: &str,
    workspace: &ProjectWorkspace,
    repositories: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    let root = &workspace.project_root;
    let path = &workspace.workspace_root;
    if !valid_id(&workspace.project_id) || canonical(root)? != *root {
        return Err("需求项目标识或路径无效".into());
    }
    check_root(root)?;
    if !repositories.insert(common_dir(root)?) {
        return Err("需求工作区存在重复的 Git 仓库".into());
    }
    let default = default_branch(root)?;
    let expected = if workspace.mode == Mode::Default {
        &default
    } else {
        feature
    };
    if workspace.default_branch != default || workspace.branch != expected {
        return Err(format!(
            "{}：保存的需求分支或默认分支已变化",
            root.display()
        ));
    }
    if workspace.mode == Mode::Worktree {
        if !path.ends_with(
            Path::new("worktrees")
                .join(requirement_id)
                .join(&workspace.project_id),
        ) {
            return Err("需求工作树路径无效".into());
        }
        verify_worktree(workspace)?;
    } else if path != root {
        return Err("需求工作区路径与项目路径不一致".into());
    }
    Ok(())
}

/// Switch existing in-place workspaces back to their saved requirement branches.
pub fn activate(requirement_id: &str, workspaces: &[ProjectWorkspace]) -> Result<(), String> {
    let feature = feature_branch(requirement_id)?;
    if workspaces.is_empty() {
        return Err("找不到需求对应的 Git 工作区".into());
    }
    let mut repositories = HashSet::new();
    let mut plans = Vec::new();
    for workspace in workspaces {
        verify_workspace(requirement_id, &feature, workspace, &mut repositories)?;
        let root = &workspace.workspace_root;
        let original = checkout(root)?;
        check_idle(root)?;
        if original.branch.as_deref() == Some(&workspace.branch) {
            continue;
        }
        check_clean(root)?;
        if original.head.is_empty() {
            return Err(format!(
                "{}：当前分支没有提交，无法安全切换分支",
                root.display()
            ));
        }
        let target = branch_head(root, &workspace.branch)?
            .ok_or_else(|| format!("{}：需求分支 {} 不存在", root.display(), workspace.branch))?;
        if branch_worktree(root, &workspace.branch)?.is_some() {
            return Err(format!(
                "{}：分支 {} 已在其他工作树中检出",
                root.display(),
                workspace.branch
            ));
        }
        plans.push(Undo {
            workspace: workspace.clone(),
            original: Some(original),
            base: target,
            created_branch: false,
            created_worktree: false,
            created_parent: None,
            switch_attempted: false,
        });
    }
    apply_plans(plans, |plan| {
        let root = &plan.workspace.workspace_root;
        check_clean(root)?;
        if !same_checkout(root, plan.original.as_ref().ok_or("缺少原工作区版本")?)?
            || branch_head(root, &plan.workspace.branch)?.as_deref() != Some(&plan.base)
        {
            return Err(format!(
                "{}：当前分支或版本已经变化，请重试",
                root.display()
            ));
        }
        plan.switch_attempted = true;
        switch(root, &plan.workspace.branch)
    })?;
    Ok(())
}

struct Merge<'a> {
    workspace: &'a ProjectWorkspace,
    target: PathBuf,
    source: Checkout,
    base: String,
    needs_switch: bool,
}

fn is_ancestor(root: &Path, old: &str, new: &str) -> Result<bool, String> {
    let output = git_output(root, ["merge-base", "--is-ancestor", old, new])?;
    match output.status.code() {
        Some(0) => Ok(true),
        Some(1) => Ok(false),
        _ => Err(git_error(root, &output)),
    }
}

/// The caller must verify that source and workspace roots are both authorized.
pub fn finish(
    requirement_id: &str,
    workspaces: &[ProjectWorkspace],
    merge_to_default: bool,
) -> Result<(), String> {
    match finish_workspaces(requirement_id, workspaces, merge_to_default, None)? {
        MergeResult::Merged => Ok(()),
        MergeResult::Conflict { conflicts } => Err(conflicts
            .iter()
            .map(|conflict| {
                format!(
                    "{}：合并到 {} 会产生冲突，请先处理冲突",
                    conflict.workspace.project_root.display(),
                    conflict.workspace.default_branch
                )
            })
            .collect::<Vec<_>>()
            .join("\n")),
    }
}

pub fn auto_merge(
    requirement_id: &str,
    workspaces: &[ProjectWorkspace],
    expected_heads: Option<&[String]>,
) -> Result<MergeResult, String> {
    if workspaces
        .iter()
        .any(|workspace| workspace.mode != Mode::Branch)
    {
        return Err("自动合并仅适用于独立分支".into());
    }
    finish_workspaces(requirement_id, workspaces, true, expected_heads)
}

fn finish_workspaces(
    requirement_id: &str,
    workspaces: &[ProjectWorkspace],
    merge_to_default: bool,
    expected_heads: Option<&[String]>,
) -> Result<MergeResult, String> {
    let feature = feature_branch(requirement_id)?;
    if workspaces.is_empty() {
        return Err("找不到需求对应的 Git 工作区".into());
    }
    if expected_heads.is_some_and(|heads| heads.len() != workspaces.len()) {
        return Err("缺少需求分支的交付版本".into());
    }
    let mut repositories = HashSet::new();
    let mut merges = Vec::new();
    let mut conflicts = Vec::new();
    for (index, workspace) in workspaces.iter().enumerate() {
        verify_workspace(requirement_id, &feature, workspace, &mut repositories)?;
        let root = &workspace.project_root;
        let path = &workspace.workspace_root;
        let default = &workspace.default_branch;
        let expected = &workspace.branch;
        let source = checkout(path)?;
        if source.branch.as_deref() != Some(expected) {
            return Err(format!(
                "{}：当前分支已变化，请切回 {expected}",
                path.display()
            ));
        }
        if expected_heads.is_some_and(|heads| heads[index] != source.head) {
            return Err(format!(
                "{}：需求分支版本已变化，请重新核对交付",
                path.display()
            ));
        }
        check_idle(path)?;
        if !merge_to_default || workspace.mode == Mode::Default {
            continue;
        }
        check_clean(path)?;
        let base = branch_head(root, default)?.ok_or("默认分支没有可用提交")?;
        if is_ancestor(root, &source.head, &base)? {
            continue;
        }
        let (target, needs_switch) = match branch_worktree(root, default)? {
            Some(target) if &target == root => (target, false),
            None => (path.clone(), true),
            Some(_) => {
                return Err(format!(
                    "{}：默认分支 {default} 已在其他工作树中检出",
                    root.display()
                ))
            }
        };
        if !needs_switch {
            check_clean(&target)?;
        }
        if !is_ancestor(root, &base, &source.head)? {
            let output = git_output(
                root,
                [
                    "merge-tree",
                    "--write-tree",
                    "--name-only",
                    "--no-messages",
                    "-z",
                    &base,
                    &source.head,
                ],
            )?;
            if output.status.code() == Some(1) {
                let files = output
                    .stdout
                    .split(|byte| *byte == 0)
                    .skip(1)
                    .filter(|entry| !entry.is_empty())
                    .map(|entry| String::from_utf8_lossy(entry).into_owned())
                    .collect();
                conflicts.push(MergeConflict {
                    workspace: workspace.clone(),
                    files,
                });
                continue;
            }
            if !output.status.success() {
                return Err(git_error(root, &output));
            }
        }
        merges.push(Merge {
            workspace,
            target,
            source,
            base,
            needs_switch,
        });
    }

    if !conflicts.is_empty() {
        return Ok(MergeResult::Conflict { conflicts });
    }

    let mut merged = Vec::new();
    for merge in merges {
        if let Err(error) = merge.apply() {
            return Err(if merged.is_empty() {
                error
            } else {
                format!("{error}\n此前已合并的项目：{}", merged.join("、"))
            });
        }
        merged.push(merge.workspace.project_root.display().to_string());
    }
    Ok(MergeResult::Merged)
}

impl Merge<'_> {
    fn apply(&self) -> Result<(), String> {
        let workspace = self.workspace;
        let source_root = &workspace.workspace_root;
        let target = &self.target;
        check_clean(source_root)?;
        if !same_checkout(source_root, &self.source)?
            || branch_head(target, &workspace.default_branch)?.as_deref() != Some(&self.base)
        {
            return Err(format!("{}：分支版本已变化，请重试", target.display()));
        }
        if source_root != target {
            check_clean(target)?;
        }
        let mut merge_started = false;
        let result = (|| {
            if self.needs_switch {
                switch(target, &workspace.default_branch)?;
            }
            let current = checkout(target)?;
            if current.branch.as_deref() != Some(&workspace.default_branch)
                || current.head != self.base
            {
                return Err(format!(
                    "{}：默认分支检出状态已变化，请重试",
                    target.display()
                ));
            }
            merge_started = true;
            git(
                target,
                [
                    "-c",
                    "rerere.enabled=false",
                    "merge",
                    "--ff",
                    "--commit",
                    "--no-squash",
                    "--no-edit",
                    "--no-autostash",
                    "--no-overwrite-ignore",
                    &self.source.head,
                ],
            )?;
            let merged = checkout(target)?;
            if merged.branch.as_deref() != Some(&workspace.default_branch)
                || !is_ancestor(target, &self.source.head, &merged.head)?
            {
                return Err(format!("{}：未能确认合并结果", target.display()));
            }
            Ok(())
        })();
        let cleanup = (|| {
            if merge_started && result.is_err() {
                let merge_head = git_path(target, "--git-path", Some("MERGE_HEAD"))?;
                match fs::read_to_string(merge_head) {
                    Ok(head) if head.trim_end() == self.source.head => {
                        git(target, ["merge", "--abort"])?;
                    }
                    Ok(_) => return Err("检测到另一项 Git 合并操作，已保留其状态".into()),
                    Err(error) if error.kind() == ErrorKind::NotFound => {}
                    Err(error) => return Err(error.to_string()),
                }
            }
            if self.needs_switch && !same_checkout(target, &self.source)? {
                if checkout(target)?.branch.as_deref() != Some(&workspace.default_branch) {
                    return Err(format!("{}：工作区分支已变化", target.display()));
                }
                check_clean(target)?;
                restore(target, &self.source)?;
            }
            Ok::<(), String>(())
        })();
        match (result, cleanup) {
            (Err(error), Err(cleanup)) => Err(format!("{error}\n恢复工作区时失败。{cleanup}")),
            (Ok(()), Err(cleanup)) => Err(format!("默认分支已合并，恢复需求分支时失败。{cleanup}")),
            (result, Ok(())) => result,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(dir: &Path, id: &str) -> ProjectInput {
        let root = dir.join(id);
        fs::create_dir(&root).unwrap();
        let root = canonical(&root).unwrap();
        git(&root, ["init", "-b", "main"]).unwrap();
        git(&root, ["config", "user.name", "Ply2 test"]).unwrap();
        git(&root, ["config", "user.email", "ply2@example.invalid"]).unwrap();
        git(&root, ["config", "commit.gpgsign", "false"]).unwrap();
        commit(&root, "base.txt", "base");
        ProjectInput {
            id: id.into(),
            root,
            switch_blocker: None,
        }
    }

    fn commit(root: &Path, path: &str, contents: &str) {
        fs::write(root.join(path), contents).unwrap();
        git(root, ["add", "--", path]).unwrap();
        git(root, ["commit", "-m", path]).unwrap();
    }

    #[test]
    fn default_mode_works_on_unborn_branch_without_touching_drafts() {
        let dir = tempfile::tempdir().unwrap();
        let root = canonical(dir.path()).unwrap();
        git(&root, ["init", "-b", "trunk"]).unwrap();
        fs::write(root.join("staged.txt"), "staged data").unwrap();
        git(&root, ["add", "--", "staged.txt"]).unwrap();
        fs::write(root.join("draft.txt"), "untracked data").unwrap();
        let projects = [ProjectInput {
            id: "one".into(),
            root: root.clone(),
            switch_blocker: None,
        }];
        let prepared = prepare(dir.path(), "req-1", Mode::Default, &projects).unwrap();
        assert_eq!(prepared.workspaces[0].branch, "trunk");
        assert!(checkout(&root).unwrap().head.is_empty());
        activate("req-1", &prepared.workspaces).unwrap();
        finish("req-1", &prepared.workspaces, false).unwrap();
        prepared.rollback().unwrap();
        assert_eq!(git(&root, ["show", ":staged.txt"]).unwrap(), "staged data");
        assert_eq!(
            fs::read_to_string(root.join("draft.txt")).unwrap(),
            "untracked data"
        );
        assert!(prepare(dir.path(), "req-1", Mode::Branch, &projects).is_err());
        assert!(prepare(dir.path(), "req-1", Mode::Worktree, &projects).is_err());
    }

    #[test]
    fn default_mode_can_reuse_a_dirty_default_branch() {
        let dir = tempfile::tempdir().unwrap();
        let projects = [repo(dir.path(), "one")];
        let root = &projects[0].root;
        let original = checkout(root).unwrap();
        fs::write(root.join("base.txt"), "dirty data").unwrap();
        let prepared = prepare(dir.path(), "req-1", Mode::Default, &projects).unwrap();
        assert!(same_checkout(root, &original).unwrap());
        finish("req-1", &prepared.workspaces, false).unwrap();
        prepared.rollback().unwrap();
        assert_eq!(
            fs::read_to_string(root.join("base.txt")).unwrap(),
            "dirty data"
        );
        assert!(prepare(dir.path(), "req-1", Mode::Branch, &projects).is_err());
    }

    #[test]
    fn requirements_reuse_default_checkout_with_an_agent_or_editor_draft() {
        let dir = tempfile::tempdir().unwrap();
        let mut projects = [repo(dir.path(), "one")];
        let root = projects[0].root.clone();
        let original = checkout(&root).unwrap();
        let first = prepare(dir.path(), "req-1", Mode::Default, &projects).unwrap();
        for (id, blocker) in [
            ("req-2", SwitchBlocker::Agent),
            ("req-3", SwitchBlocker::Draft),
        ] {
            projects[0].switch_blocker = Some(blocker);
            let next = prepare(dir.path(), id, Mode::Default, &projects).unwrap();
            assert_eq!(
                next.workspaces[0].workspace_root,
                first.workspaces[0].workspace_root
            );
            assert_eq!(next.workspaces[0].branch, first.workspaces[0].branch);
        }
        assert!(same_checkout(&root, &original).unwrap());
    }

    #[test]
    fn active_work_blocks_checkout_changes_and_allows_independent_worktrees() {
        let dir = tempfile::tempdir().unwrap();
        let mut projects = [repo(dir.path(), "one"), repo(dir.path(), "two")];
        let first = projects[0].root.clone();
        let second = projects[1].root.clone();
        git(&second, ["switch", "-c", "existing"]).unwrap();
        projects[0].switch_blocker = Some(SwitchBlocker::Agent);
        projects[1].switch_blocker = Some(SwitchBlocker::Draft);
        let fail = |mode| prepare(dir.path(), "req-4", mode, &projects).err().unwrap();
        assert!(fail(Mode::Default).contains("草稿"));
        assert!(fail(Mode::Branch).contains("Agent"));
        assert!(branch_head(&first, "ply2/req-4").unwrap().is_none());
        let prepared = prepare(dir.path(), "req-4", Mode::Worktree, &projects).unwrap();
        assert_eq!(prepared.workspaces.len(), 2);
        assert_eq!(checkout(&first).unwrap().branch.as_deref(), Some("main"));
        assert_eq!(
            checkout(&second).unwrap().branch.as_deref(),
            Some("existing")
        );
        prepared.rollback().unwrap();
    }

    #[test]
    fn worktree_authorizations_survive_database_migration_as_one_batch() {
        use crate::{repository::Projects, Store};
        let dir = tempfile::tempdir().unwrap();
        let projects = [repo(dir.path(), "one"), repo(dir.path(), "two")];
        let home = dir.path().join("Ply2 工作区");
        let db_path = dir.path().join("old.sqlite3");
        let db = Store::open(&db_path).unwrap();
        let mut catalog = Projects::default();
        for project in &projects {
            let listing = catalog.preview(&project.root).unwrap();
            catalog
                .finish_with(&listing.root, true, |record| db.remember_project(record))
                .unwrap();
        }
        let prepared = prepare(&home, "req-1", Mode::Worktree, &projects).unwrap();
        let ws = &prepared.workspaces[0];
        let path = ws.workspace_root.to_str().unwrap();
        assert!(catalog
            .register_worktrees(&prepared, |_| Err("存储不可写".into()))
            .is_err());
        assert!(catalog.authorized_root(path).is_err());
        catalog
            .register_worktrees(&prepared, |records| db.remember_worktrees(records))
            .unwrap();
        drop(catalog);
        let migrated = home.join("ply2.sqlite3");
        Store::copy_database(&db_path, &migrated).unwrap();
        let records = Store::open(&migrated)
            .unwrap()
            .project_authorizations()
            .unwrap();
        assert_eq!(records.len(), 4);
        let restored = Projects::with_authorizations(records);
        restored.verify_branch(path, &ws.branch).unwrap();
        let file = restored.read(path, "base.txt").unwrap();
        restored
            .write(path, "base.txt", &file.text, "new", &file.head)
            .unwrap();
        assert_eq!(
            fs::read_to_string(projects[0].root.join("base.txt")).unwrap(),
            "base"
        );
        assert_eq!(
            fs::read_to_string(ws.workspace_root.join("base.txt")).unwrap(),
            "new"
        );
    }

    #[test]
    fn prepares_in_place_from_default_and_rolls_back() {
        let dir = tempfile::tempdir().unwrap();
        let projects = [repo(dir.path(), "one"), repo(dir.path(), "two")];
        for project in &projects {
            git(&project.root, ["switch", "-c", "other"]).unwrap();
            commit(&project.root, "other.txt", "existing work");
        }
        let prepared = prepare(dir.path(), "req-1", Mode::Branch, &projects).unwrap();
        for workspace in &prepared.workspaces {
            let root = &workspace.workspace_root;
            assert_eq!(workspace.workspace_root, workspace.project_root);
            assert_eq!(
                checkout(root).unwrap().branch.as_deref(),
                Some("ply2/req-1")
            );
            assert!(!root.join("other.txt").exists());
        }
        prepared.rollback().unwrap();
        for project in &projects {
            assert_eq!(
                checkout(&project.root).unwrap().branch.as_deref(),
                Some("other")
            );
            assert!(project.root.join("other.txt").exists());
            assert!(branch_head(&project.root, "ply2/req-1").unwrap().is_none());
        }
    }

    #[test]
    fn rolls_back_earlier_checkout_when_protected_ignored_file_blocks_switch() {
        let dir = tempfile::tempdir().unwrap();
        let projects = [repo(dir.path(), "one"), repo(dir.path(), "two")];
        switch(&projects[0].root, "main").unwrap();
        git(&projects[0].root, ["switch", "-c", "other"]).unwrap();
        let second = &projects[1].root;
        git(second, ["switch", "-c", "other"]).unwrap();
        git(second, ["rm", "base.txt"]).unwrap();
        commit(second, ".gitignore", "base.txt\n");
        fs::write(second.join("base.txt"), "ignored user data").unwrap();
        assert!(prepare(dir.path(), "req-1", Mode::Default, &projects).is_err());
        for project in &projects {
            assert_eq!(
                checkout(&project.root).unwrap().branch.as_deref(),
                Some("other")
            );
        }
        assert_eq!(
            fs::read_to_string(second.join("base.txt")).unwrap(),
            "ignored user data"
        );
    }

    #[test]
    fn worktree_uses_default_ref_and_merges_locally_without_removing_the_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let project = repo(dir.path(), "one");
        let root = project.root.clone();
        fs::write(root.join("untracked"), "original work").unwrap();
        let prepared = prepare(dir.path(), "req-1", Mode::Worktree, &[project]).unwrap();
        let workspace = &prepared.workspaces[0];
        assert!(workspace
            .workspace_root
            .ends_with(Path::new("worktrees").join("req-1").join("one")));
        let worktree = &workspace.workspace_root;
        commit(worktree, "feature.txt", "feature");
        assert!(finish("req-1", &prepared.workspaces, true).is_err());
        finish("req-1", &prepared.workspaces, false).unwrap();
        assert!(!root.join("feature.txt").exists());
        assert_eq!(
            fs::read_to_string(root.join("untracked")).unwrap(),
            "original work"
        );
        fs::remove_file(root.join("untracked")).unwrap();
        finish("req-1", &prepared.workspaces, true).unwrap();
        assert_eq!(checkout(&root).unwrap().branch.as_deref(), Some("main"));
        assert_eq!(
            checkout(worktree).unwrap().branch.as_deref(),
            Some("ply2/req-1")
        );
        assert_eq!(
            checkout(&root).unwrap().head,
            checkout(worktree).unwrap().head
        );
        finish("req-1", &prepared.workspaces, true).unwrap();
    }

    #[test]
    fn deletes_only_the_demand_worktree_and_branch() {
        let dir = tempfile::tempdir().unwrap();
        let project = repo(dir.path(), "one");
        let prepared = prepare(
            dir.path(),
            "req-1",
            Mode::Worktree,
            std::slice::from_ref(&project),
        )
        .unwrap();
        let other = prepare(
            dir.path(),
            "req-2",
            Mode::Worktree,
            std::slice::from_ref(&project),
        )
        .unwrap();
        let worktree = &prepared.workspaces[0].workspace_root;
        let other_worktree = &other.workspaces[0].workspace_root;
        commit(worktree, "feature.txt", "feature");
        fs::write(worktree.join("untracked.txt"), "discarded").unwrap();
        fs::write(other_worktree.join("untracked.txt"), "retained").unwrap();
        fs::write(project.root.join("untracked.txt"), "retained").unwrap();
        let initial_default = branch_head(&project.root, "main").unwrap();

        delete("req-1", &prepared.workspaces).unwrap();
        delete("req-1", &prepared.workspaces).unwrap();
        assert!(!worktree.exists());
        assert!(!worktree.parent().unwrap().exists());
        assert!(branch_head(&project.root, "ply2/req-1").unwrap().is_none());
        assert_eq!(branch_head(&project.root, "main").unwrap(), initial_default);
        for root in [&project.root, other_worktree] {
            assert_eq!(
                fs::read_to_string(root.join("untracked.txt")).unwrap(),
                "retained"
            );
        }
        assert!(branch_head(&project.root, "ply2/req-2").unwrap().is_some());
    }

    #[test]
    fn clears_the_git_registration_of_an_already_missing_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let project = repo(dir.path(), "one");
        let prepared = prepare(
            dir.path(),
            "req-1",
            Mode::Worktree,
            std::slice::from_ref(&project),
        )
        .unwrap();
        let missing = &prepared.workspaces[0].workspace_root;
        let preserved = dir.path().join("preserved");
        fs::rename(missing, &preserved).unwrap();

        delete("req-1", &prepared.workspaces).unwrap();
        assert!(!missing.exists());
        assert!(preserved.join("base.txt").exists());
        assert!(branch_head(&project.root, "ply2/req-1").unwrap().is_none());
    }

    #[test]
    fn protects_shared_in_place_files_and_leaves_default_checkouts_alone() {
        let dir = tempfile::tempdir().unwrap();
        let project = repo(dir.path(), "one");
        let prepared = prepare(
            dir.path(),
            "req-1",
            Mode::Branch,
            std::slice::from_ref(&project),
        )
        .unwrap();
        commit(&project.root, "feature.txt", "feature");
        let draft = project.root.join("draft.txt");
        fs::write(&draft, "shared draft").unwrap();
        let conflicting = project.root.join("feature.txt");
        fs::write(&conflicting, "uncommitted edit").unwrap();
        assert!(delete("req-1", &prepared.workspaces).is_err());
        assert_eq!(
            checkout(&project.root).unwrap().branch.as_deref(),
            Some("ply2/req-1")
        );
        assert_eq!(fs::read_to_string(&draft).unwrap(), "shared draft");
        assert_eq!(
            fs::read_to_string(&conflicting).unwrap(),
            "uncommitted edit"
        );

        fs::write(&conflicting, "feature").unwrap();
        delete("req-1", &prepared.workspaces).unwrap();
        assert_eq!(
            checkout(&project.root).unwrap().branch.as_deref(),
            Some("main")
        );
        assert!(branch_head(&project.root, "ply2/req-1").unwrap().is_none());
        assert!(!conflicting.exists());
        assert_eq!(fs::read_to_string(&draft).unwrap(), "shared draft");

        let default = prepare(
            dir.path(),
            "req-2",
            Mode::Default,
            std::slice::from_ref(&project),
        )
        .unwrap();
        fs::write(&draft, "retained").unwrap();
        delete("req-2", &default.workspaces).unwrap();
        assert_eq!(
            checkout(&project.root).unwrap().branch.as_deref(),
            Some("main")
        );
        assert_eq!(fs::read_to_string(&draft).unwrap(), "retained");
    }

    #[test]
    fn leaves_an_external_checkout_of_the_requirement_branch_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let project = repo(dir.path(), "one");
        let prepared = prepare(
            dir.path(),
            "req-1",
            Mode::Branch,
            std::slice::from_ref(&project),
        )
        .unwrap();
        switch(&project.root, "main").unwrap();
        let elsewhere = dir.path().join("elsewhere");
        git(
            &project.root,
            [
                OsStr::new("worktree"),
                OsStr::new("add"),
                elsewhere.as_os_str(),
                OsStr::new("ply2/req-1"),
            ],
        )
        .unwrap();

        assert!(delete("req-1", &prepared.workspaces)
            .unwrap_err()
            .contains("其他工作树"));
        assert!(elsewhere.join("base.txt").exists());
        assert!(branch_head(&project.root, "ply2/req-1").unwrap().is_some());
        assert_eq!(
            checkout(&project.root).unwrap().branch.as_deref(),
            Some("main")
        );
    }

    #[test]
    fn preflights_all_worktree_paths_before_deleting_any() {
        let dir = tempfile::tempdir().unwrap();
        let projects = [repo(dir.path(), "one"), repo(dir.path(), "two")];
        let prepared = prepare(dir.path(), "req-1", Mode::Worktree, &projects).unwrap();
        let first = &prepared.workspaces[0].workspace_root;
        let replaced = &prepared.workspaces[1].workspace_root;
        fs::rename(replaced, dir.path().join("moved")).unwrap();
        fs::create_dir(replaced).unwrap();
        let data = replaced.join("unrelated.txt");
        fs::write(&data, "retained").unwrap();

        assert!(delete("req-1", &prepared.workspaces).is_err());
        assert!(first.join("base.txt").exists());
        assert_eq!(fs::read_to_string(data).unwrap(), "retained");
        for project in &projects {
            assert!(branch_head(&project.root, "ply2/req-1").unwrap().is_some());
        }
    }

    #[test]
    fn rollback_removes_unused_worktrees_and_preserves_ignored_files() {
        let dir = tempfile::tempdir().unwrap();
        let projects = [repo(dir.path(), "one"), repo(dir.path(), "two")];
        commit(&projects[1].root, ".gitignore", "ignored.txt\n");
        let prepared = prepare(dir.path(), "req-1", Mode::Worktree, &projects).unwrap();
        let unused = prepared.workspaces[0].workspace_root.clone();
        let used = prepared.workspaces[1].workspace_root.clone();
        fs::write(used.join("ignored.txt"), "user data").unwrap();
        assert!(prepared.rollback().is_err());
        assert!(!unused.exists());
        assert!(branch_head(&projects[0].root, "ply2/req-1")
            .unwrap()
            .is_none());
        assert_eq!(
            fs::read_to_string(used.join("ignored.txt")).unwrap(),
            "user data"
        );
        assert!(branch_head(&projects[1].root, "ply2/req-1")
            .unwrap()
            .is_some());
    }

    #[test]
    fn activation_and_merge_check_branch_and_preserve_in_place_checkout() {
        let dir = tempfile::tempdir().unwrap();
        let project = repo(dir.path(), "one");
        let root = project.root.clone();
        let prepared = prepare(dir.path(), "req-1", Mode::Branch, &[project]).unwrap();
        commit(&root, "feature.txt", "feature");
        switch(&root, "main").unwrap();
        commit(&root, "default.txt", "default");
        assert!(finish("req-1", &prepared.workspaces, false).is_err());
        fs::write(root.join("untracked"), "draft").unwrap();
        assert!(activate("req-1", &prepared.workspaces).is_err());
        fs::remove_file(root.join("untracked")).unwrap();
        activate("req-1", &prepared.workspaces).unwrap();
        finish("req-1", &prepared.workspaces, true).unwrap();
        assert_eq!(
            checkout(&root).unwrap().branch.as_deref(),
            Some("ply2/req-1")
        );
        assert_eq!(git(&root, ["show", "main:feature.txt"]).unwrap(), "feature");
        assert_eq!(git(&root, ["show", "main:default.txt"]).unwrap(), "default");
    }

    #[test]
    fn conflict_preflight_keeps_every_default_branch_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let projects = [repo(dir.path(), "one"), repo(dir.path(), "two")];
        let prepared = prepare(dir.path(), "req-1", Mode::Worktree, &projects).unwrap();
        commit(
            &prepared.workspaces[0].workspace_root,
            "feature.txt",
            "feature",
        );
        commit(
            &prepared.workspaces[1].workspace_root,
            "base.txt",
            "feature",
        );
        commit(&projects[1].root, "base.txt", "default");
        let old_heads = projects
            .each_ref()
            .map(|project| checkout(&project.root).unwrap().head);
        let error = finish("req-1", &prepared.workspaces, true).unwrap_err();
        assert!(error.contains("冲突"), "{error}");
        for (project, old_head) in projects.iter().zip(old_heads) {
            assert_eq!(checkout(&project.root).unwrap().head, old_head);
            check_clean(&project.root).unwrap();
        }
    }

    #[test]
    fn automatic_branch_merge_waits_for_resolved_and_committed_conflicts() {
        let dir = tempfile::tempdir().unwrap();
        let projects = [repo(dir.path(), "one"), repo(dir.path(), "two")];
        let prepared = prepare(dir.path(), "req-1", Mode::Branch, &projects).unwrap();
        let [first, second] = projects.each_ref().map(|project| &project.root);
        let conflicting_file = "合并 冲突.txt";
        commit(first, "feature.txt", "first project feature");
        commit(second, conflicting_file, "feature version");
        switch(second, "main").unwrap();
        commit(second, conflicting_file, "default version");
        activate("req-1", &prepared.workspaces).unwrap();
        let initial_default = branch_head(first, "main").unwrap();

        fs::write(second.join("draft.txt"), "uncommitted work").unwrap();
        let dirty = auto_merge("req-1", &prepared.workspaces, None).unwrap_err();
        assert!(dirty.contains("未提交"), "{dirty}");
        fs::remove_file(second.join("draft.txt")).unwrap();
        let MergeResult::Conflict { conflicts } =
            auto_merge("req-1", &prepared.workspaces, None).unwrap()
        else {
            panic!("expected a merge conflict");
        };
        assert_eq!(conflicts.len(), 1);
        assert_eq!(conflicts[0].workspace.project_root, *second);
        assert_eq!(conflicts[0].workspace.branch, "ply2/req-1");
        assert_eq!(conflicts[0].files, [conflicting_file]);
        assert_eq!(branch_head(first, "main").unwrap(), initial_default);
        check_clean(second).unwrap();

        assert!(git(second, ["merge", "--no-commit", "--no-ff", "main"]).is_err());
        fs::write(second.join(conflicting_file), "combined version").unwrap();
        git(second, ["add", "--", conflicting_file]).unwrap();
        assert!(auto_merge("req-1", &prepared.workspaces, None)
            .unwrap_err()
            .contains("正在进行的 Git 合并"));
        git(second, ["commit", "--no-edit"]).unwrap();

        let expected_heads = [first, second].map(|root| checkout(root).unwrap().head);
        let changed_heads = [initial_default.clone().unwrap(), expected_heads[1].clone()];
        assert!(
            auto_merge("req-1", &prepared.workspaces, Some(&changed_heads))
                .unwrap_err()
                .contains("需求分支版本已变化")
        );
        assert_eq!(branch_head(first, "main").unwrap(), initial_default);
        assert!(matches!(
            auto_merge("req-1", &prepared.workspaces, Some(&expected_heads)).unwrap(),
            MergeResult::Merged
        ));
        assert_eq!(
            git(first, ["show", "main:feature.txt"]).unwrap(),
            "first project feature"
        );
        assert_eq!(
            git(second, ["show", &format!("main:{conflicting_file}")]).unwrap(),
            "combined version"
        );
        for root in [first, second] {
            assert_eq!(
                checkout(root).unwrap().branch.as_deref(),
                Some("ply2/req-1")
            );
        }
    }
}
