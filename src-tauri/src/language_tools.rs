use crate::Repositories;
use ply_store::{
    languages::{self, LanguageStatus},
    lsp::LanguageServers,
};
use std::{collections::BTreeMap, path::PathBuf, sync::Arc};
use tauri::{async_runtime::spawn_blocking, State};

pub struct Tools {
    directory: PathBuf,
    servers: LanguageServers,
}

impl Tools {
    pub fn new(directory: PathBuf) -> Self {
        Self {
            directory,
            servers: LanguageServers::default(),
        }
    }
}

#[tauri::command]
pub async fn lsp_status(
    tools: State<'_, Arc<Tools>>,
) -> Result<BTreeMap<&'static str, LanguageStatus>, String> {
    let tools = Arc::clone(tools.inner());
    spawn_blocking(move || languages::statuses(&tools.directory))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_lsp(
    tools: State<'_, Arc<Tools>>,
    language: String,
) -> Result<LanguageStatus, String> {
    let tools = Arc::clone(tools.inner());
    spawn_blocking(move || {
        tools.servers.clear_language(&language);
        languages::install(&tools.directory, &language)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lsp_request(
    state: State<'_, Repositories>,
    tools: State<'_, Arc<Tools>>,
    root: String,
    path: String,
    text: String,
    line: u32,
    character: u32,
    kind: String,
) -> Result<serde_json::Value, String> {
    let projects = Arc::clone(state.inner());
    let tools = Arc::clone(tools.inner());
    spawn_blocking(move || {
        // Indexing and protocol traffic must not hold the repository lock.
        let root = projects
            .lock()
            .map_err(|e| e.to_string())?
            .authorized_root(&root)?;
        tools.servers.request(
            &tools.directory,
            &root,
            &path,
            &text,
            line,
            character,
            &kind,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}
