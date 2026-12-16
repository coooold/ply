use crate::{storage::Storage, with_projects, Database, Repositories};
use ply_store::{
    auto_tests,
    git_flow::{self, Mode, ProjectInput, ProjectWorkspace, SwitchBlocker},
    repository::{GitWorkspaceStatus, Projects},
    task_changes::{self, FileChange},
};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::State;

#[tauri::command]
pub async fn git_workspace_status(
    state: State<'_, Repositories>,
    root: String,
) -> Result<GitWorkspaceStatus, String> {
    with_projects(&state, move |projects| projects.git_workspace_status(&root)).await
}

#[tauri::command]
pub async fn run_auto_tests(
    state: State<'_, Repositories>,
    roots: Vec<String>,
    go_tests: Option<Vec<Vec<String>>>,
    task_paths: Option<HashMap<String, Vec<String>>>,
) -> Result<auto_tests::Report, String> {
    let (directories, scoped_paths) = with_projects(&state, move |projects| {
        let mut directories = Vec::new();
        let mut scoped_paths = HashMap::new();
        for root in roots {
            let directory = projects.authorized_root(&root)?;
            if let Some(paths) = task_paths.as_ref().and_then(|paths| paths.get(&root)) {
                scoped_paths
                    .entry(directory.clone())
                    .or_insert_with(Vec::new)
                    .extend(paths.clone());
            }
            directories.push(directory);
        }
        Ok((directories, scoped_paths))
    })
    .await?;
    tauri::async_runtime::spawn_blocking(move || {
        auto_tests::run_scoped(&directories, go_tests.as_deref(), Some(&scoped_paths))
    })
    .await
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn snapshot_task_changes(
    state: State<'_, Repositories>,
    root: String,
    checkpoint: Option<bool>,
) -> Result<Vec<FileChange>, String> {
    with_projects(&state, move |projects| {
        let directory = projects.authorized_root(&root)?;
        if checkpoint.unwrap_or(false) {
            task_changes::capture(&directory, &root, true)
        } else {
            task_changes::snapshot(&directory, &root)
        }
    })
    .await
}

#[tauri::command]
pub async fn commit_task_changes(
    state: State<'_, Repositories>,
    root: String,
    message: String,
    files: Vec<FileChange>,
    delivery: Option<bool>,
) -> Result<String, String> {
    with_projects(&state, move |projects| {
        let directory = projects.authorized_root(&root)?;
        if delivery.unwrap_or(false) {
            task_changes::commit_delivery_files(&directory, &root, &message, &files)
        } else {
            task_changes::commit_files(&directory, &root, &message, &files)
        }
    })
    .await
}

#[tauri::command]
pub fn storage_info(
    storage: State<'_, Storage>,
) -> Result<(PathBuf, PathBuf, Option<String>), String> {
    Ok((
        storage.root().to_owned(),
        storage.configured_root()?,
        storage.migration_error().map(str::to_owned),
    ))
}

#[tauri::command]
pub async fn choose_storage_root() -> Option<PathBuf> {
    rfd::AsyncFileDialog::new()
        .set_title("选择 Ply 主工作目录")
        .pick_folder()
        .await
        .map(|d| d.path().to_owned())
}

#[tauri::command]
pub fn configure_storage(storage: State<'_, Storage>, root: PathBuf) -> Result<PathBuf, String> {
    storage.configure_root(&root)
}

#[tauri::command]
pub async fn prepare_git_flow(
    state: State<'_, Repositories>,
    db: State<'_, Database>,
    storage: State<'_, Storage>,
    id: String,
    mode: Mode,
    roots: Vec<String>,
    switch_blockers: Option<HashMap<String, SwitchBlocker>>,
) -> Result<Vec<ProjectWorkspace>, String> {
    let storage = storage.root().to_owned();
    let db = Arc::clone(db.inner());
    with_projects(&state, move |projects| {
        let inputs = roots
            .iter()
            .enumerate()
            .map(|(i, selected_root)| {
                projects
                    .authorized_root(selected_root)
                    .map(|root| ProjectInput {
                        id: format!("p{}", i + 1),
                        root,
                        switch_blocker: switch_blockers
                            .as_ref()
                            .and_then(|roots| roots.get(selected_root).copied()),
                    })
            })
            .collect::<Result<Vec<_>, _>>()?;
        let prepared = git_flow::prepare(&storage, &id, mode, &inputs)?;
        if mode == Mode::Worktree {
            let authorized = projects.register_worktrees(&prepared, |records| {
                db.lock()
                    .map_err(|e| e.to_string())?
                    .remember_worktrees(records)
            });
            if let Err(error) = authorized {
                return Err(match prepared.rollback() {
                    Ok(()) => error,
                    Err(undo) => format!("{error}\n{undo}"),
                });
            }
        }
        Ok(prepared.workspaces)
    })
    .await
}

fn authorize(projects: &Projects, workspaces: &[ProjectWorkspace]) -> Result<(), String> {
    for workspace in workspaces {
        for path in [&workspace.project_root, &workspace.workspace_root] {
            projects.authorized_root(path.to_str().ok_or("无效的 Git 项目路径")?)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn verify_git_flow(
    state: State<'_, Repositories>,
    workspaces: Vec<ProjectWorkspace>,
) -> Result<(), String> {
    with_projects(&state, move |projects| {
        for workspace in workspaces {
            projects.verify_branch(
                workspace
                    .workspace_root
                    .to_str()
                    .ok_or("无效的 Git 工作区路径")?,
                &workspace.branch,
            )?;
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn activate_git_flow(
    state: State<'_, Repositories>,
    id: String,
    workspaces: Vec<ProjectWorkspace>,
) -> Result<(), String> {
    with_projects(&state, move |projects| {
        authorize(projects, &workspaces)?;
        git_flow::activate(&id, &workspaces)
    })
    .await
}

#[tauri::command]
pub async fn finish_git_flow(
    state: State<'_, Repositories>,
    id: String,
    workspaces: Vec<ProjectWorkspace>,
    merge: bool,
    expected_heads: Option<Vec<String>>,
) -> Result<(), String> {
    with_projects(&state, move |projects| {
        authorize(projects, &workspaces)?;
        git_flow::finish(&id, &workspaces, merge, expected_heads.as_deref())
    })
    .await
}

fn entries(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn shared_projects<'a>(workspace: &'a Value, other_requests: &'a [&'a Value]) -> HashSet<&'a Path> {
    let mut roots = HashSet::new();
    let mut add = |value: &'a Value| {
        if let Some(root) = value.as_str() {
            roots.insert(Path::new(root));
        }
    };
    for project in entries(&workspace["projects"])
        .chain(entries(&workspace["chats"]).flat_map(|chat| entries(&chat["projects"])))
    {
        add(&project["root"]);
    }
    for request in other_requests {
        add(&request["primaryRoot"]);
        for root in entries(&request["projectRoots"]) {
            add(root);
        }
        for task in entries(&request["tasks"]) {
            add(&task["root"]);
            add(&task["copyFrom"]);
        }
        for flow in entries(&request["gitFlow"]["workspaces"]) {
            add(&flow["projectRoot"]);
            add(&flow["workspaceRoot"]);
        }
    }
    roots
}

#[tauri::command]
pub async fn delete_requirement(
    state: State<'_, Repositories>,
    db: State<'_, Database>,
    request_id: String,
) -> Result<Vec<String>, String> {
    let db = Arc::clone(db.inner());
    with_projects(&state, move |projects| {
        delete_saved_requirement(projects, &db, &request_id)
    })
    .await
}

fn delete_saved_requirement(
    projects: &mut Projects,
    db: &Database,
    request_id: &str,
) -> Result<Vec<String>, String> {
    let snapshot = db
        .lock()
        .map_err(|error| error.to_string())?
        .load("local")?
        .ok_or("找不到要删除的需求")?;
    let workspace: Value =
        serde_json::from_str(&snapshot.data).map_err(|error| error.to_string())?;
    let (matching, others): (Vec<_>, Vec<_>) = entries(&workspace["requests"])
        .partition(|request| request["id"].as_str() == Some(request_id));
    let [request] = matching.as_slice() else {
        return Err("无法唯一确定要删除的需求".into());
    };
    let flow = &request["gitFlow"];
    if flow.is_null() {
        return Ok(Vec::new());
    }
    if flow["id"].as_str() != Some(request_id) {
        return Err("需求与 Git 工作区的标识不一致".into());
    }
    let workspaces: Vec<ProjectWorkspace> =
        serde_json::from_value(flow["workspaces"].clone()).map_err(|error| error.to_string())?;
    let shared = shared_projects(&workspace, &others);
    let workspaces: Vec<_> = workspaces
        .into_iter()
        .filter(|flow| {
            flow.mode != Mode::Default
                && (flow.mode != Mode::Worktree || !shared.contains(flow.workspace_root.as_path()))
                && !others.iter().any(|request| {
                    entries(&request["gitFlow"]["workspaces"]).any(|other| {
                        other["projectRoot"].as_str().map(Path::new)
                            == Some(flow.project_root.as_path())
                            && [&other["branch"], &other["defaultBranch"]]
                                .iter()
                                .any(|branch| branch.as_str() == Some(flow.branch.as_str()))
                    })
                })
        })
        .collect();
    let mut removed_roots = Vec::new();
    for flow in &workspaces {
        projects.authorized_root(flow.project_root.to_str().ok_or("无效的 Git 项目路径")?)?;
        if flow.mode == Mode::Worktree {
            let root = flow
                .workspace_root
                .to_str()
                .ok_or("无效的 Git 工作树路径")?;
            projects.verify_worktree_removal(root)?;
            removed_roots.push(root.to_owned());
        }
    }
    if !workspaces.is_empty() {
        git_flow::delete(request_id, &workspaces)?;
    }
    if !removed_roots.is_empty() {
        db.lock()
            .map_err(|error| error.to_string())?
            .forget_worktrees(&removed_roots)?;
        projects.forget_worktrees(&removed_roots);
    }
    Ok(removed_roots)
}

#[tauri::command]
pub async fn auto_merge_git_flow(
    state: State<'_, Repositories>,
    id: String,
    workspaces: Vec<ProjectWorkspace>,
    expected_heads: Option<Vec<String>>,
) -> Result<git_flow::MergeResult, String> {
    with_projects(&state, move |projects| {
        authorize(projects, &workspaces)?;
        git_flow::auto_merge(&id, &workspaces, expected_heads.as_deref())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use ply_store::Store;
    use serde_json::json;
    use std::{fs, process::Command, sync::Mutex};

    fn git(root: &Path, args: &[&str]) -> std::process::Output {
        Command::new("git")
            .current_dir(root)
            .args(args)
            .output()
            .unwrap()
    }

    #[test]
    fn deletes_owned_worktree_and_authorization_and_preserves_shared_worktree() {
        let temp = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(temp.path()).unwrap();
        let database = root.join("workspace.sqlite3");
        let db = Arc::new(Mutex::new(Store::open(&database).unwrap()));
        let mut projects = Projects::default();
        let inputs: Vec<_> = (1..=2)
            .map(|index| {
                let path = root.join(format!("repo{index}"));
                fs::create_dir(&path).unwrap();
                assert!(git(&path, &["init", "-q", "-b", "main"]).status.success());
                let commit = git(
                    &path,
                    &[
                        "-c",
                        "user.name=Ply Test",
                        "-c",
                        "user.email=ply@example.test",
                        "-c",
                        "commit.gpgSign=false",
                        "commit",
                        "-qm",
                        "Initial",
                        "--allow-empty",
                    ],
                );
                assert!(commit.status.success(), "{:?}", commit);
                let listing = projects.preview(&path).unwrap();
                projects
                    .finish_with(&listing.root, true, |record| {
                        db.lock().unwrap().remember_project(record)
                    })
                    .unwrap();
                ProjectInput {
                    id: format!("p{index}"),
                    root: PathBuf::from(listing.root),
                    switch_blocker: None,
                }
            })
            .collect();
        let request_id = "8ea12461-c641-8aa9-b59a-9260102a0bc9";
        let prepared = git_flow::prepare(&root, request_id, Mode::Worktree, &inputs).unwrap();
        projects
            .register_worktrees(&prepared, |records| {
                db.lock().unwrap().remember_worktrees(records)
            })
            .unwrap();
        let [owned, shared] = prepared.workspaces.as_slice() else {
            panic!("expected two prepared worktrees")
        };
        let owned_root = owned.workspace_root.to_str().unwrap().to_owned();
        let shared_root = shared.workspace_root.to_str().unwrap();
        let snapshot = json!({
            "schema": 1,
            "mode": "local",
            "requests": [{
                "id": request_id,
                "gitFlow": {"id": request_id, "workspaces": prepared.workspaces},
                "projectRoots": [owned_root, shared_root],
            }],
            "chats": [{"projects": [{"root": shared_root}]}],
        });
        db.lock()
            .unwrap()
            .save("local", 0, &snapshot.to_string())
            .unwrap();
        assert_eq!(
            delete_saved_requirement(&mut projects, &db, request_id).unwrap(),
            [owned_root.clone()]
        );
        assert!(!owned.workspace_root.exists());
        assert!(shared.workspace_root.is_dir());
        for (flow, expected) in [(owned, false), (shared, true)] {
            let reference = format!("refs/heads/{}", flow.branch);
            assert_eq!(
                git(
                    &flow.project_root,
                    &["show-ref", "--verify", "--quiet", &reference]
                )
                .status
                .success(),
                expected
            );
        }
        assert_eq!(
            delete_saved_requirement(&mut projects, &db, request_id).unwrap(),
            [owned_root.clone()]
        );
        assert!(projects.authorized_root(&owned_root).is_err());
        assert!(projects.authorized_root(shared_root).is_ok());

        drop(db);
        let reopened = Store::open(database).unwrap();
        let authorizations = reopened.project_authorizations().unwrap();
        assert_eq!(authorizations.len(), 3);
        let projects = Projects::with_authorizations(authorizations);
        assert!(projects.authorized_root(&owned_root).is_err());
        assert!(projects.authorized_root(shared_root).is_ok());
    }
}
