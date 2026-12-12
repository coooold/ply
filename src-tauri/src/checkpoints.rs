use crate::{with_projects, Repositories};
use ply_store::task_changes::{self, RestoreFile};
use std::collections::BTreeMap;
use tauri::State;

#[tauri::command]
pub async fn restore_task_checkpoint(
    state: State<'_, Repositories>,
    files: Vec<RestoreFile>,
) -> Result<(), String> {
    with_projects(&state, move |projects| {
        let mut roots = BTreeMap::new();
        for file in &files {
            if !roots.contains_key(&file.root) {
                roots.insert(file.root.clone(), projects.authorized_root(&file.root)?);
            }
        }
        task_changes::restore(&roots, &files)
    })
    .await
}
