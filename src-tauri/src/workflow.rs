use crate::{storage::Storage, with_projects, Database, Repositories};
use ply_store::{
    git_flow::{self, Mode, ProjectInput, ProjectWorkspace, SwitchBlocker},
    repository::Projects,
    task_changes::{self, FileChange},
};
use std::{collections::HashMap, path::PathBuf, sync::Arc};
use tauri::State;

#[tauri::command]
pub async fn snapshot_task_changes(
    state: State<'_, Repositories>,
    root: String,
) -> Result<Vec<FileChange>, String> {
    with_projects(&state, move |projects| {
        let directory = projects.authorized_root(&root)?;
        task_changes::snapshot(&directory, &root)
    })
    .await
}

#[tauri::command]
pub async fn commit_task_changes(
    state: State<'_, Repositories>,
    root: String,
    message: String,
    files: Vec<FileChange>,
) -> Result<String, String> {
    with_projects(&state, move |projects| {
        let directory = projects.authorized_root(&root)?;
        task_changes::commit_files(&directory, &root, &message, &files)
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
        .set_title("选择 Ply2 主工作目录")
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
) -> Result<(), String> {
    with_projects(&state, move |projects| {
        authorize(projects, &workspaces)?;
        git_flow::finish(&id, &workspaces, merge)
    })
    .await
}
