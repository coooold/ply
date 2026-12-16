#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use ply_store::{
    extensions::{ExtensionSnapshot, Extensions, Server},
    git, repository, Snapshot, Store,
};
use std::collections::{hash_map::Entry, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{ipc::JavaScriptChannelId, Manager, State, Webview};

mod browser;
mod checkpoints;
mod language_tools;
mod pstack;
mod requirement_link;
mod skill_repository;
mod skill_repository_git;
mod storage;
mod workflow;
use requirement_link::read_requirement_link;
use skill_repository::{RefreshMode, RefreshOutcome};

type Database = Arc<Mutex<Store>>;
type Repositories = Arc<Mutex<repository::Projects>>;
type AgentRuns = Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>;

#[derive(serde::Serialize)]
#[serde(untagged)]
enum AskReply {
    Plain(String),
    Live {
        result: Result<String, String>,
        events: Vec<(usize, serde_json::Value)>,
    },
}

struct AgentRun {
    id: String,
    cancelled: Arc<AtomicBool>,
    runs: AgentRuns,
}

impl AgentRun {
    fn register(runs: &AgentRuns, id: String) -> Result<Self, String> {
        let cancelled = Arc::new(AtomicBool::new(false));
        let mut active = runs.lock().map_err(|e| e.to_string())?;
        match active.entry(id.clone()) {
            Entry::Occupied(_) => return Err("该会话请求正在运行".into()),
            Entry::Vacant(entry) => entry.insert(Arc::clone(&cancelled)),
        };
        Ok(Self {
            id,
            cancelled,
            runs: Arc::clone(runs),
        })
    }
}

impl Drop for AgentRun {
    fn drop(&mut self) {
        if let Ok(mut active) = self.runs.lock() {
            active.remove(&self.id);
        }
    }
}

#[tauri::command]
async fn ask(
    state: State<'_, Repositories>,
    db: State<'_, Database>,
    runs: State<'_, AgentRuns>,
    skills: State<'_, skill_repository::Repository>,
    webview: Webview,
    agent: String,
    prompt: String,
    model: Option<String>,
    effort: Option<String>,
    fast: Option<bool>,
    pstack: Option<pstack::Stage>,
    directories: Option<ply_store::agent::SessionDirectories>,
    session_id: Option<String>,
    images: Option<Vec<String>>,
    run_id: Option<String>,
    events: Option<JavaScriptChannelId>,
) -> Result<AskReply, String> {
    let live = if let Some((id, events)) = run_id.zip(events) {
        let run = AgentRun::register(runs.inner(), id)?;
        let channel = events.channel_on(webview);
        channel
            .send(serde_json::json!({ "type": "ready" }))
            .map_err(|e| e.to_string())?;
        Some((run, channel))
    } else {
        None
    };
    let skills = skills.inner().clone();
    let (extensions, images) = {
        let db = db.lock().map_err(|e| e.to_string())?;
        let extensions = db.load_extensions()?.config;
        (
            extensions,
            db.chat_images(images.as_deref().unwrap_or_default())?,
        )
    };
    let repositories = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let directories = directories
            .map(|directories| {
                let projects = repositories.lock().map_err(|e| e.to_string())?;
                directories.authorize(&projects)
            })
            .transpose()?;
        let review = matches!(pstack, Some(pstack::Stage::Review | pstack::Stage::Meeting));
        let options = ply_store::agent::QuestionOptions {
            images: &images,
            session: session_id.as_deref(),
            model: model.as_deref(),
            effort: effort.as_deref(),
            fast,
            review,
        };
        let cached_skills = skills.for_source(&extensions.skill_repository);
        let prompt = skill_repository::agent_prompt(&cached_skills, pstack, prompt);
        if let Some((run, channel)) = live {
            let mut events = Vec::new();
            let mut latest_text = None;
            let mut index = 0;
            let result = ply_store::agent::ask_with_progress(
                &agent,
                &prompt,
                options,
                directories,
                &extensions,
                |event| {
                    let _ = channel.send(event.clone());
                    if event["type"] == "text" {
                        latest_text = Some((index, event));
                    } else {
                        events.push((index, event));
                    }
                    index += 1;
                },
                || run.cancelled.load(Ordering::Relaxed),
            );
            if let Some(text) = latest_text {
                events.insert(events.partition_point(|(index, _)| *index < text.0), text);
            }
            Ok(AskReply::Live { result, events })
        } else {
            ply_store::agent::ask_with_extensions(
                &agent,
                &prompt,
                options,
                directories,
                &extensions,
            )
            .map(AskReply::Plain)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_ask(runs: State<'_, AgentRuns>, run_id: String) -> Result<(), String> {
    let active = runs.lock().map_err(|e| e.to_string())?;
    if let Some(cancelled) = active.get(&run_id) {
        cancelled.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
fn save_chat_image(
    db: State<'_, Database>,
    id: String,
    media_type: String,
    data: String,
) -> Result<(), String> {
    db.lock()
        .map_err(|e| e.to_string())?
        .save_chat_image(&id, media_type, &data)
}

#[tauri::command]
fn read_chat_image(db: State<'_, Database>, id: String) -> Result<String, String> {
    db.lock().map_err(|e| e.to_string())?.read_chat_image(&id)
}

#[tauri::command]
fn load_extensions(db: State<'_, Database>) -> Result<ExtensionSnapshot, String> {
    db.lock().map_err(|e| e.to_string())?.load_extensions()
}

#[tauri::command]
async fn test_mcp_server(server: Server) -> Result<String, String> {
    ply_store::mcp_probe::test(server).await
}

#[derive(serde::Serialize)]
struct SkillCatalog {
    builtin: Vec<pstack::SkillEntry>,
    custom: Vec<pstack::SkillEntry>,
}

#[tauri::command]
async fn skill_catalog(
    db: State<'_, Database>,
    skills: State<'_, skill_repository::Repository>,
) -> Result<SkillCatalog, String> {
    let source = load_extensions(db)?.config.skill_repository;
    let skills = skills.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let custom = skill_repository::catalog(&skills.for_source(&source));
        SkillCatalog {
            builtin: pstack::catalog(),
            custom,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn save_extensions(
    db: State<'_, Database>,
    skills: State<'_, skill_repository::Repository>,
    expected: i64,
    mut config: Extensions,
) -> Result<i64, String> {
    config.skill_repository = skill_repository_git::normalize_url(&config.skill_repository)?;
    let (revision, refresh) = {
        let mut db = db.lock().map_err(|e| e.to_string())?;
        let revision = db.save_extensions(expected, &config)?;
        let refresh = skills.register(config.skill_repository, RefreshMode::IfChanged);
        (revision, refresh)
    };
    skills.schedule(refresh);
    Ok(revision)
}

#[derive(serde::Serialize)]
struct SkillRepositorySync {
    snapshot: ExtensionSnapshot,
    outcome: RefreshOutcome,
}

#[tauri::command]
async fn sync_skill_repository(
    db: State<'_, Database>,
    skills: State<'_, skill_repository::Repository>,
    expected: i64,
    address: String,
) -> Result<SkillRepositorySync, String> {
    let address = skill_repository_git::normalize_url(&address)?;
    if address.is_empty() {
        return Err("请输入 Skill 仓库地址。".into());
    }
    let (snapshot, refresh) = {
        let mut db = db.lock().map_err(|e| e.to_string())?;
        let snapshot = db.save_skill_repository(expected, address)?;
        // Register in the same order as settings writes; Git runs outside the lock.
        let refresh = skills.register(
            snapshot.config.skill_repository.clone(),
            RefreshMode::Always,
        );
        (snapshot, refresh)
    };
    let outcome = match refresh {
        Some(refresh) => skills.refresh(refresh).await,
        None => RefreshOutcome::Failed {
            message: "无法访问 Skill 仓库缓存".into(),
        },
    };
    Ok(SkillRepositorySync { snapshot, outcome })
}

#[tauri::command]
fn agent_availability() -> std::collections::BTreeMap<&'static str, bool> {
    ["Codex", "Claude"]
        .into_iter()
        .map(|agent| (agent, ply_store::agent::is_available(agent)))
        .collect()
}

#[tauri::command]
fn load(db: State<'_, Database>, name: String) -> Result<Option<Snapshot>, String> {
    db.lock().map_err(|e| e.to_string())?.load(&name)
}

#[tauri::command]
fn save(db: State<'_, Database>, name: String, expected: i64, data: String) -> Result<i64, String> {
    db.lock()
        .map_err(|e| e.to_string())?
        .save(&name, expected, &data)
}

#[tauri::command]
async fn import_file() -> Result<Option<git::Source>, String> {
    let file = rfd::AsyncFileDialog::new()
        .set_title("选择 Git 已跟踪的文本文件")
        .pick_file()
        .await;
    file.map(|file| git::snapshot(file.path())).transpose()
}

async fn with_projects<T: Send + 'static>(
    state: &State<'_, Repositories>,
    operation: impl FnOnce(&mut repository::Projects) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let repositories = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let mut projects = repositories.lock().map_err(|e| e.to_string())?;
        operation(&mut projects)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn choose_project(
    state: State<'_, Repositories>,
) -> Result<Option<repository::Listing>, String> {
    let directory = rfd::AsyncFileDialog::new()
        .set_title("选择 Git 仓库的根目录")
        .pick_folder()
        .await;
    let Some(directory) = directory else {
        return Ok(None);
    };
    let selected = directory.path().to_owned();
    with_projects(&state, move |projects| {
        projects.preview(&selected).map(Some)
    })
    .await
}

#[tauri::command]
async fn finish_project(
    state: State<'_, Repositories>,
    db: State<'_, Database>,
    root: String,
    accept: bool,
) -> Result<(), String> {
    let db = Arc::clone(db.inner());
    with_projects(&state, move |projects| {
        projects.finish_with(&root, accept, |authorization| {
            db.lock()
                .map_err(|error| error.to_string())?
                .remember_project(authorization)
        })
    })
    .await
}

#[tauri::command]
async fn list_project(
    state: State<'_, Repositories>,
    root: String,
) -> Result<repository::Listing, String> {
    with_projects(&state, move |projects| projects.list(&root)).await
}

#[tauri::command]
async fn create_project_entry(
    state: State<'_, Repositories>,
    root: String,
    path: String,
    directory: bool,
    branch: Option<String>,
) -> Result<(), String> {
    with_projects(&state, move |projects| {
        projects.create_entry(&root, &path, directory, branch.as_deref())
    })
    .await
}

#[tauri::command]
async fn rename_project_entry(
    state: State<'_, Repositories>,
    root: String,
    path: String,
    name: String,
    branch: Option<String>,
) -> Result<String, String> {
    with_projects(&state, move |projects| {
        projects.rename_entry(&root, &path, &name, branch.as_deref())
    })
    .await
}

#[tauri::command]
async fn delete_project_entry(
    state: State<'_, Repositories>,
    root: String,
    path: String,
    branch: Option<String>,
) -> Result<(), String> {
    with_projects(&state, move |projects| {
        projects.trash_entry(&root, &path, branch.as_deref(), |file| {
            let context = trash::TrashContext::new();
            #[cfg(target_os = "macos")]
            let context = {
                use trash::macos::{DeleteMethod, TrashContextExtMacos};
                let mut context = context;
                context.set_delete_method(DeleteMethod::NsFileManager);
                context
            };
            context
                .delete(file)
                .map_err(|e| format!("移入废纸篓失败：{e}"))
        })
    })
    .await
}

#[tauri::command]
async fn reveal_project_entry(
    state: State<'_, Repositories>,
    root: String,
    path: String,
) -> Result<(), String> {
    let file = with_projects(&state, move |projects| projects.reveal_entry(&root, &path)).await?;
    use std::process::Command;
    #[cfg(target_os = "macos")]
    let result = Command::new("/usr/bin/open").arg("-R").arg(file).spawn();
    #[cfg(windows)]
    let result = Command::new("explorer.exe")
        .arg("/select,")
        .arg(dunce::simplified(&file))
        .spawn();
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let result = Command::new("xdg-open")
        .arg(file.parent().unwrap_or(&file))
        .spawn();
    result
        .map(drop)
        .map_err(|e| format!("无法打开文件管理器：{e}"))
}

#[tauri::command]
async fn read_project(
    state: State<'_, Repositories>,
    root: String,
    path: String,
) -> Result<repository::Source, String> {
    with_projects(&state, move |projects| projects.read(&root, &path)).await
}

#[tauri::command]
async fn open_project_html(
    state: State<'_, Repositories>,
    root: String,
    path: String,
) -> Result<(), String> {
    let url = with_projects(&state, move |projects| projects.html_file_url(&root, &path)).await?;
    tauri::async_runtime::spawn_blocking(move || browser::open(url.as_str()))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn search_project_files(
    state: State<'_, Repositories>,
    root: String,
    paths: Vec<String>,
) -> Result<Vec<repository::SearchFile>, String> {
    with_projects(&state, move |projects| projects.search_files(&root, paths)).await
}

#[tauri::command]
async fn search_project_paths(
    state: State<'_, Repositories>,
    root: String,
) -> Result<repository::SearchPaths, String> {
    with_projects(&state, move |projects| projects.search_paths(&root)).await
}

#[tauri::command]
async fn read_plan_file(
    state: State<'_, Repositories>,
    root: String,
    path: String,
) -> Result<Option<repository::Source>, String> {
    with_projects(&state, move |projects| projects.read_plan(&root, &path)).await
}

#[tauri::command]
async fn write_plan_file(
    state: State<'_, Repositories>,
    root: String,
    path: String,
    text: String,
    expected: Option<repository::FileSnapshot>,
    branch: Option<String>,
) -> Result<repository::Source, String> {
    with_projects(&state, move |projects| {
        projects.write_plan(&root, &path, &text, expected.as_ref(), branch.as_deref())
    })
    .await
}

#[tauri::command]
async fn read_project_diff(
    state: State<'_, Repositories>,
    root: String,
    path: String,
) -> Result<repository::Source, String> {
    with_projects(&state, move |projects| projects.read_diff(&root, &path)).await
}

#[tauri::command]
async fn write_project(
    state: State<'_, Repositories>,
    root: String,
    path: String,
    expected: String,
    text: String,
    head: String,
    branch: Option<String>,
) -> Result<(), String> {
    with_projects(&state, move |projects| {
        if let Some(branch) = branch {
            projects.verify_branch(&root, &branch)?;
        }
        projects.write(&root, &path, &expected, &text, &head)
    })
    .await
}

#[tauri::command]
async fn verify_project(
    state: State<'_, Repositories>,
    root: String,
    path: String,
    expected: String,
    head: String,
) -> Result<(), String> {
    with_projects(&state, move |projects| {
        projects.verify(&root, &path, &expected, &head)
    })
    .await
}

#[tauri::command]
async fn write_project_files(
    state: State<'_, Repositories>,
    root: String,
    files: Vec<repository::FileChange>,
) -> Result<(), String> {
    with_projects(&state, move |projects| projects.write_files(&root, &files)).await
}

#[tauri::command]
async fn verify_project_files(
    state: State<'_, Repositories>,
    root: String,
    files: Vec<repository::FileChange>,
) -> Result<(), String> {
    with_projects(&state, move |projects| projects.verify_files(&root, &files)).await
}

#[tauri::command]
async fn run_tests(
    state: State<'_, Repositories>,
    root: String,
    runner: String,
) -> Result<ply_store::runner::Report, String> {
    let directory = with_projects(&state, move |projects| projects.authorized_root(&root)).await?;
    tauri::async_runtime::spawn_blocking(move || ply_store::runner::run(&directory, &runner))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn export_file(text: String) -> Result<bool, String> {
    if let Some(file) = rfd::AsyncFileDialog::new()
        .set_title("将当前内容另存为")
        .save_file()
        .await
    {
        file.write(text.as_bytes())
            .await
            .map_err(|e| e.to_string())?;
        return Ok(true);
    }
    Ok(false)
}

fn main() {
    let context = tauri::generate_context!();
    let context = {
        let mut context = context;
        let config = context.config_mut();
        if config.identifier == storage::TEST_ID {
            for window in &mut config.app.windows {
                window.title.push_str(" · 测试");
            }
        }
        #[cfg(target_os = "macos")]
        if config.identifier.starts_with("app.ply.dev") {
            use sha2::Digest;
            // Set the WKWebView profile at runtime, outside Tauri's config code generation.
            let hash = sha2::Sha256::digest(config.identifier.as_bytes());
            let mut profile = [0; 16];
            profile.copy_from_slice(&hash[..16]);
            for window in &mut config.app.windows {
                window.profile_identifier = Some(profile);
            }
        }
        context
    };
    tauri::Builder::default()
        .manage(AgentRuns::default())
        .on_window_event(|window, event| {
            if !matches!(event, tauri::WindowEvent::CloseRequested { .. }) {
                return;
            }
            let runs = window.state::<AgentRuns>();
            if let Ok(active) = runs.lock() {
                for cancelled in active.values() {
                    cancelled.store(true, Ordering::Relaxed);
                }
            }
            // Give the CLI poller time to terminate the child process tree before
            // the desktop runtime exits. The persisted checkpoint remains resumable.
            for _ in 0..100 {
                if runs.lock().map_or(true, |active| active.is_empty()) {
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        })
        .setup(|app| {
            let path = app.path().app_data_dir()?;
            let identifier = &app.config().identifier;
            // Existing installations keep the locator, lock and installed resources.
            let path = if !storage::is_isolated(identifier) {
                let previous = path.with_file_name("app.ply2.desktop");
                if previous.is_dir() {
                    previous
                } else {
                    path
                }
            } else {
                path
            };
            pstack::prepare_resources(&path);
            app.manage(Arc::new(language_tools::Tools::new(
                path.join("language-servers"),
            )));
            let storage = storage::Storage::open(&app.path().home_dir()?, &path, identifier)
                .map_err(std::io::Error::other)?;
            let db = Store::open(storage.database_path()).map_err(std::io::Error::other)?;
            let skill_source = db
                .load_extensions()
                .unwrap_or_default()
                .config
                .skill_repository;
            let skills = skill_repository::Repository::open(
                path.join("skill-repository.json"),
                skill_source.clone(),
            );
            skills.schedule(skills.register(skill_source, RefreshMode::Always));
            app.manage(skills);
            app.manage(storage);
            let authorizations = db.project_authorizations().map_err(std::io::Error::other)?;
            app.manage(Database::new(Mutex::new(db)));
            app.manage(Repositories::new(Mutex::new(
                repository::Projects::with_authorizations(authorizations),
            )));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            workflow::storage_info,
            workflow::choose_storage_root,
            workflow::configure_storage,
            workflow::git_workspace_status,
            workflow::prepare_git_flow,
            workflow::verify_git_flow,
            workflow::activate_git_flow,
            workflow::finish_git_flow,
            workflow::delete_requirement,
            workflow::auto_merge_git_flow,
            checkpoints::restore_task_checkpoint,
            workflow::snapshot_task_changes,
            workflow::commit_task_changes,
            workflow::run_auto_tests,
            ask,
            cancel_ask,
            save_chat_image,
            read_chat_image,
            skill_catalog,
            load_extensions,
            save_extensions,
            test_mcp_server,
            sync_skill_repository,
            agent_availability,
            read_requirement_link,
            load,
            save,
            import_file,
            export_file,
            choose_project,
            finish_project,
            list_project,
            create_project_entry,
            rename_project_entry,
            delete_project_entry,
            reveal_project_entry,
            read_project,
            open_project_html,
            search_project_files,
            search_project_paths,
            read_plan_file,
            write_plan_file,
            read_project_diff,
            language_tools::lsp_status,
            language_tools::install_lsp,
            language_tools::lsp_request,
            write_project,
            verify_project,
            write_project_files,
            verify_project_files,
            run_tests
        ])
        .run(context)
        .expect("Ply 启动失败");
}
