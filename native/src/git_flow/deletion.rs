use super::*;

struct GitWorktree {
    root: PathBuf,
    branch: Option<String>,
}

fn git_worktrees(root: &Path) -> Result<Vec<GitWorktree>, String> {
    let entries = git(root, ["worktree", "list", "--porcelain", "-z"])?;
    entries
        .split("\0\0")
        .filter(|entry| !entry.is_empty())
        .map(|entry| {
            let (path, fields) = entry.split_once('\0').ok_or("Git 工作树记录无效")?;
            let path = path.strip_prefix("worktree ").ok_or("Git 工作树路径无效")?;
            let branch = fields
                .split('\0')
                .find_map(|field| field.strip_prefix("branch "));
            Ok(GitWorktree {
                root: PathBuf::from(path),
                branch: branch.map(str::to_owned),
            })
        })
        .collect()
}

struct Deletion<'a> {
    workspace: &'a ProjectWorkspace,
    worktree_repository: Option<PathBuf>,
    switch_to: Option<String>,
}

fn verify_worktree_path(path: &Path, repository: Option<&Path>) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(_) => {
            if repository.is_none() || canonical(path)? != path {
                return Err(format!("{}：需求工作树路径已变化", path.display()));
            }
            check_root(path)?;
            if Some(common_dir(path)?.as_path()) != repository {
                return Err(format!("{}：需求工作树不属于原项目", path.display()));
            }
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => return Err(format!("{}：{error}", path.display())),
    }
    Ok(())
}

impl<'a> Deletion<'a> {
    fn plan(
        requirement_id: &str,
        feature: &str,
        workspace: &'a ProjectWorkspace,
        repositories: &mut HashSet<PathBuf>,
    ) -> Result<Self, String> {
        let root = &workspace.project_root;
        let path = &workspace.workspace_root;
        if !valid_id(&workspace.project_id) || canonical(root)? != *root {
            return Err("需求项目标识或路径无效".into());
        }
        check_root(root)?;
        let repository = common_dir(root)?;
        if !repositories.insert(repository.clone()) {
            return Err("需求工作区存在重复的 Git 仓库".into());
        }
        if workspace.branch != feature {
            return Err("保存的需求分支无效".into());
        }

        let entries = git_worktrees(root)?;
        let feature_ref = branch_ref(feature);
        if let Some(other) = entries
            .iter()
            .find(|entry| entry.branch.as_deref() == Some(&feature_ref) && entry.root != *path)
        {
            return Err(format!(
                "{}：需求分支已在其他工作树中检出",
                other.root.display()
            ));
        }
        let mut plan = Self {
            workspace,
            worktree_repository: None,
            switch_to: None,
        };
        if workspace.mode == Mode::Worktree {
            if path == root
                || !path.is_absolute()
                || !path.ends_with(
                    Path::new("worktrees")
                        .join(requirement_id)
                        .join(&workspace.project_id),
                )
            {
                return Err("需求工作树路径无效".into());
            }
            // Git lists the main worktree first. Only a linked worktree can be removed.
            plan.worktree_repository = entries
                .iter()
                .skip(1)
                .any(|entry| entry.root == *path)
                .then_some(repository);
            verify_worktree_path(path, plan.worktree_repository.as_deref())?;
        } else {
            if path != root {
                return Err("需求工作区路径与项目路径不一致".into());
            }
            if symbolic_ref(root, "HEAD")?.as_deref() == Some(&feature_ref) {
                check_idle(root)?;
                let default = default_branch(root)?;
                let default_ref = branch_ref(&default);
                if default == feature
                    || branch_head(root, &default)?.is_none()
                    || entries
                        .iter()
                        .any(|entry| entry.branch.as_deref() == Some(&default_ref))
                {
                    return Err(format!("{}：无法切回默认分支 {default}", root.display()));
                }
                plan.switch_to = Some(default);
            }
        }
        Ok(plan)
    }

    fn apply(self) -> Result<(), String> {
        let workspace = self.workspace;
        let root = &workspace.project_root;
        let path = &workspace.workspace_root;
        if let Some(default) = self.switch_to {
            if symbolic_ref(root, "HEAD")?.as_deref() == Some(&branch_ref(&workspace.branch)) {
                check_idle(root)?;
                switch(root, &default)?;
            }
        }
        if let Some(repository) = &self.worktree_repository {
            verify_worktree_path(path, Some(repository))?;
            // A confirmed removal also clears an owned worktree with an explicit Git lock.
            git(
                root,
                [
                    OsStr::new("worktree"),
                    OsStr::new("remove"),
                    OsStr::new("--force"),
                    OsStr::new("--force"),
                    OsStr::new("--"),
                    path.as_os_str(),
                ],
            )?;
        }
        if branch_head(root, &workspace.branch)?.is_some() {
            git(
                root,
                ["branch", "--delete", "--force", "--", &workspace.branch],
            )?;
        }
        if workspace.mode == Mode::Worktree {
            if let Some(parent) = path
                .parent()
                .filter(|parent| canonical(parent).is_ok_and(|resolved| resolved == *parent))
            {
                let _ = fs::remove_dir(parent);
            }
        }
        Ok(())
    }
}

/// Delete requirement-owned Git resources after the caller authorizes their saved project paths.
pub fn delete(requirement_id: &str, workspaces: &[ProjectWorkspace]) -> Result<(), String> {
    let feature = feature_branch(requirement_id)?;
    let mut repositories = HashSet::new();
    let plans = workspaces
        .iter()
        .filter(|workspace| workspace.mode != Mode::Default)
        .map(|workspace| Deletion::plan(requirement_id, &feature, workspace, &mut repositories))
        .collect::<Result<Vec<_>, _>>()?;
    for plan in plans {
        plan.apply()?;
    }
    Ok(())
}
