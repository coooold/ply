use ply_store::Store;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tempfile::{Builder, NamedTempFile};

pub const TEST_ID: &str = "app.ply.devtest";
const DATABASE: &str = "ply.sqlite3";
const LEGACY_DATABASE: &str = "ply2.sqlite3";
const SIDECAR_SUFFIXES: [&str; 3] = ["-wal", "-shm", "-journal"];
const LOCATOR: &str = "storage-root.json";

#[derive(Clone, Deserialize, Serialize)]
struct Config {
    active: PathBuf,
    pending: Option<Pending>,
    #[serde(default)]
    retired: BTreeMap<PathBuf, DatabaseDigest>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Pending {
    path: PathBuf,
    #[serde(default)]
    create_default: bool,
    // The digest lets a later launch recognize its copy if the app stopped
    // after publishing the database but before committing the configuration.
    candidate_digest: Option<DatabaseDigest>,
}

type DatabaseDigest = [u8; 32];

pub struct Storage {
    locator: PathBuf,
    root: PathBuf,
    config: Mutex<Config>,
    migration_error: Option<String>,
    _lock: File,
}

pub fn is_isolated(identifier: &str) -> bool {
    identifier.starts_with("app.ply.smoke") || identifier.starts_with("app.ply.dev")
}

impl Storage {
    pub fn open(home: &Path, app_data: &Path, identifier: &str) -> Result<Self, String> {
        if identifier == TEST_ID {
            Self::open_inner(app_data, &home.join("ply-test"), None)
        } else if is_isolated(identifier) {
            Self::open_inner(app_data, app_data, None)
        } else {
            Self::open_inner(app_data, &home.join("ply"), Some(&home.join("ply2")))
        }
    }

    fn open_inner(
        legacy: &Path,
        default_root: &Path,
        old_default: Option<&Path>,
    ) -> Result<Self, String> {
        let legacy = ensure_directory(legacy)?;
        let lock_path = legacy.join("storage.lock");
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(&lock_path)
            .map_err(|error| path_error(&lock_path, error))?;
        lock.try_lock()
            .map_err(|error| format!("无法锁定 Ply 存储配置，请关闭其他 Ply 进程。{error}"))?;

        let locator = legacy.join(LOCATOR);
        let mut config = match fs::read(&locator) {
            Ok(bytes) => {
                let config: Config =
                    serde_json::from_slice(&bytes).map_err(|error| path_error(&locator, error))?;
                if !has_database(&config.active)? {
                    return Err(format!(
                        "找不到当前 Ply 数据库：{}",
                        config.active.display()
                    ));
                }
                config
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let target = ensure_directory(default_root);
                let prior = if target.as_ref().ok() != Some(&legacy) && has_database(&legacy)? {
                    Some(legacy)
                } else if !has_database(default_root)? && !has_sidecars(default_root)? {
                    match old_default {
                        Some(old) if has_database(old)? => {
                            Some(dunce::canonicalize(old).map_err(|error| path_error(old, error))?)
                        }
                        _ => None,
                    }
                } else {
                    None
                };
                let (target, create_default) = match target {
                    Ok(target) => (target, false),
                    Err(_) if prior.is_some() => (default_root.to_owned(), true),
                    Err(error) => return Err(error),
                };
                let mut config = Config {
                    active: target.clone(),
                    pending: None,
                    retired: BTreeMap::new(),
                };
                if let Some(prior) = prior {
                    config.active = prior;
                    config.pending = Some(Pending {
                        path: target,
                        create_default,
                        candidate_digest: None,
                    });
                    write_config(&locator, &config)?;
                } else if !has_database(&target)? && has_sidecars(&target)? {
                    return Err(format!(
                        "存储目录缺少数据库，但存在恢复文件：{}",
                        target.display()
                    ));
                }
                config
            }
            Err(error) => return Err(path_error(&locator, error)),
        };

        let worktrees = config.active.join("worktrees");
        ensure_worktrees(&worktrees)?;
        let migration_error = config
            .pending
            .clone()
            .and_then(|pending| migrate(&locator, &mut config, pending).err());
        Ok(Self {
            locator,
            root: config.active.clone(),
            config: Mutex::new(config),
            migration_error,
            _lock: lock,
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn database_path(&self) -> PathBuf {
        database_path(&self.root)
    }

    #[cfg(test)]
    pub fn worktrees_path(&self) -> PathBuf {
        self.root.join("worktrees")
    }

    pub fn configured_root(&self) -> Result<PathBuf, String> {
        let config = self.config.lock().map_err(|error| error.to_string())?;
        Ok(config
            .pending
            .as_ref()
            .map_or(&config.active, |pending| &pending.path)
            .clone())
    }

    pub fn migration_error(&self) -> Option<&str> {
        self.migration_error.as_deref()
    }

    pub fn configure_root(&self, path: &Path) -> Result<PathBuf, String> {
        let mut config = self.config.lock().map_err(|error| error.to_string())?;
        let target = ensure_directory(path)?;
        let pending = if target == config.active {
            None
        } else {
            if target.starts_with(config.active.join("worktrees"))
                || config.active.starts_with(target.join("worktrees"))
            {
                return Err("请选择工作树目录之外的位置".into());
            }
            let pending = config
                .pending
                .as_ref()
                .filter(|pending| pending.path == target)
                .cloned()
                .unwrap_or_else(|| Pending {
                    path: target.clone(),
                    create_default: false,
                    candidate_digest: None,
                });
            check_destination(&config, &pending)?;
            ensure_worktrees(&target.join("worktrees"))?;
            // Verify we can write here now, before asking for a restart.
            NamedTempFile::new_in(&target).map_err(|error| path_error(&target, error))?;
            Some(pending)
        };
        let mut next = config.clone();
        next.pending = pending;
        write_config(&self.locator, &next)?;
        *config = next;
        Ok(target)
    }
}

fn migrate(locator: &Path, config: &mut Config, mut pending: Pending) -> Result<(), String> {
    if pending.create_default {
        pending.path = ensure_directory(&pending.path)?;
    }
    let target = &pending.path;
    if dunce::canonicalize(target).map_err(|error| path_error(target, error))? != *target {
        return Err(format!(
            "已配置的存储目录位置发生变化：{}",
            target.display()
        ));
    }
    check_destination(config, &pending)?;
    ensure_worktrees(&target.join("worktrees"))?;

    let source = database_path(&config.active);
    let temp = NamedTempFile::new_in(target).map_err(|error| path_error(target, error))?;
    let temp = temp.into_temp_path();
    Store::copy_database(&source, &temp).map_err(|error| path_error(&source, error))?;
    File::options()
        .write(true)
        .open(&temp)
        .and_then(|copy| copy.sync_all())
        .map_err(|error| path_error(&temp, error))?;

    let mut next = config.clone();
    if !has_sidecars(&config.active)? {
        next.retired.insert(config.active.clone(), digest(&source)?);
    }

    if check_destination(config, &pending)? {
        // A directory created by tempfile guarantees that the archive name is vacant.
        let archive = Builder::new()
            .prefix(".ply-backup-")
            .tempdir_in(target)
            .map_err(|error| path_error(target, error))?;
        let destination = database_path(target);
        fs::rename(
            &destination,
            archive.path().join(destination.file_name().unwrap()),
        )
        .map_err(|error| path_error(&destination, error))?;
        let _ = archive.keep();
    }

    let mut in_progress = config.clone();
    in_progress.pending = Some(Pending {
        path: target.clone(),
        create_default: false,
        candidate_digest: Some(digest(&temp)?),
    });
    write_config(locator, &in_progress)?;
    *config = in_progress;

    let destination = target.join(DATABASE);
    temp.persist_noclobber(&destination)
        .map_err(|error| path_error(&destination, error.error))?;
    next.active = target.clone();
    next.pending = None;
    next.retired.remove(target);
    write_config(locator, &next)?;
    *config = next;
    Ok(())
}

fn write_config(path: &Path, config: &Config) -> Result<(), String> {
    let directory = path.parent().expect("storage locator has a parent");
    let mut temp = NamedTempFile::new_in(directory).map_err(|error| path_error(path, error))?;
    serde_json::to_writer(&mut temp, config).map_err(|error| path_error(path, error))?;
    temp.flush()
        .and_then(|()| temp.as_file().sync_all())
        .map_err(|error| path_error(path, error))?;
    temp.persist(path)
        .map_err(|error| path_error(path, error.error))?;
    Ok(())
}

fn ensure_directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("Ply 存储目录必须使用绝对路径".into());
    }
    fs::create_dir_all(path).map_err(|error| path_error(path, error))?;
    dunce::canonicalize(path).map_err(|error| path_error(path, error))
}

fn ensure_worktrees(path: &Path) -> Result<(), String> {
    let resolved = ensure_directory(path)?;
    let metadata = fs::symlink_metadata(path).map_err(|error| path_error(path, error))?;
    let is_worktrees = resolved
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("worktrees"));
    if metadata.file_type().is_symlink() || resolved.parent() != path.parent() || !is_worktrees {
        return Err(format!("工作树目录指向了其他位置：{}", path.display()));
    }
    Ok(())
}

fn database_path(root: &Path) -> PathBuf {
    let new = root.join(DATABASE);
    let old = root.join(LEGACY_DATABASE);
    if fs::symlink_metadata(&new).is_err_and(|error| error.kind() == io::ErrorKind::NotFound)
        && fs::symlink_metadata(&old).is_ok()
    {
        old
    } else {
        new
    }
}

fn has_database(root: &Path) -> Result<bool, String> {
    let path = database_path(root);
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.is_file() => Ok(true),
        Ok(_) => Err(format!("Ply 数据库路径有其他用途：{}", path.display())),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(path_error(&path, error)),
    }
}

fn has_sidecars(root: &Path) -> Result<bool, String> {
    for (database, suffix) in [DATABASE, LEGACY_DATABASE]
        .into_iter()
        .flat_map(|name| SIDECAR_SUFFIXES.map(|suffix| (name, suffix)))
    {
        let path = root.join(format!("{database}{suffix}"));
        match fs::symlink_metadata(&path) {
            Ok(_) => return Ok(true),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(path_error(&path, error)),
        }
    }
    Ok(false)
}

fn check_destination(config: &Config, pending: &Pending) -> Result<bool, String> {
    let target = &pending.path;
    let existing = has_database(target)?;
    if !has_sidecars(target)? {
        if !existing {
            return Ok(false);
        }
        if config.retired.contains_key(target) || pending.candidate_digest.is_some() {
            let existing = digest(&database_path(target))?;
            if config.retired.get(target) == Some(&existing)
                || pending.candidate_digest.as_ref() == Some(&existing)
            {
                return Ok(true);
            }
        }
    }
    Err(format!(
        "目标目录已有其他 Ply 数据库或恢复文件，请选择其他位置：{}",
        target.display()
    ))
}

fn digest(path: &Path) -> Result<DatabaseDigest, String> {
    let mut file = File::open(path).map_err(|error| path_error(path, error))?;
    let mut sha = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| path_error(path, error))?;
        if count == 0 {
            return Ok(sha.finalize().into());
        }
        sha.update(&buffer[..count]);
    }
}

fn path_error(path: &Path, error: impl std::fmt::Display) -> String {
    format!("{}：{error}", path.display())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SNAPSHOT: &str = r#"{"schema":1,"mode":"local","requests":[]}"#;

    #[test]
    fn test_desktop_can_run_beside_production_without_importing_its_data() {
        let temp = tempfile::tempdir().unwrap();
        let home = dunce::canonicalize(temp.path()).unwrap();
        let open = |config: &str| {
            let json: serde_json::Value = serde_json::from_str(config).unwrap();
            let id = json["identifier"].as_str().unwrap();
            Storage::open(&home, &home.join("apps").join(id), id).unwrap()
        };
        let production = open(include_str!("../tauri.conf.json"));
        let mut db = Store::open(production.database_path()).unwrap();
        db.save("local", 0, SNAPSHOT).unwrap();
        let test = open(include_str!("../tauri.test.json"));
        assert_eq!(test.root(), home.join("ply-test"));
        assert_ne!(test.worktrees_path(), production.worktrees_path());
        let mut test_db = Store::open(test.database_path()).unwrap();
        assert!(test_db.load("local").unwrap().is_none());
        test_db.save("local", 0, SNAPSHOT).unwrap();
        drop(test_db);
        drop(test);
        let restarted = open(include_str!("../tauri.test.json"));
        let restored = Store::open(restarted.database_path()).unwrap();
        assert_eq!(restored.load("local").unwrap().unwrap().revision, 1);
        assert_eq!(db.load("local").unwrap().unwrap().revision, 1);
    }

    #[test]
    fn migrates_the_default_then_applies_configuration_only_at_startup() {
        let temp = tempfile::tempdir().unwrap();
        let home = dunce::canonicalize(temp.path()).unwrap();
        let home = home.as_path();
        let legacy = ensure_directory(&home.join("legacy")).unwrap();
        let default = home.join("ply");
        let custom = home.join("custom");
        let old_default = ensure_directory(&home.join("ply2")).unwrap();
        let mut old = Store::open(old_default.join(LEGACY_DATABASE)).unwrap();
        old.save("local", 0, SNAPSHOT).unwrap();
        drop(old);

        let storage = Storage::open(home, &legacy, "app.ply.desktop").unwrap();
        assert_eq!(storage.migration_error(), None);
        assert_eq!(storage.root(), default);
        assert_eq!(storage.configured_root().unwrap(), default);
        assert!(storage.worktrees_path().is_dir());
        assert!(old_default.join(LEGACY_DATABASE).is_file());
        assert!(Storage::open(home, &legacy, "app.ply.desktop").is_err());
        let mut initial = Store::open(storage.database_path()).unwrap();
        assert_eq!(initial.load("local").unwrap().unwrap().revision, 1);

        storage.configure_root(&custom).unwrap();
        assert_eq!(storage.root(), default);
        assert_eq!(storage.configured_root().unwrap(), custom);
        assert!(!custom.join(DATABASE).exists());
        initial.save("local", 1, SNAPSHOT).unwrap();
        fs::create_dir(storage.worktrees_path().join("task")).unwrap();
        drop(initial);
        drop(storage);

        let storage = Storage::open(home, &legacy, "app.ply.desktop").unwrap();
        assert_eq!(storage.root(), custom);
        assert_eq!(
            Store::open(storage.database_path())
                .unwrap()
                .load("local")
                .unwrap()
                .unwrap()
                .revision,
            2
        );
        assert!(default.join("worktrees/task").is_dir());
        storage.configure_root(&default).unwrap();
        drop(storage);
        let storage = Storage::open(home, &legacy, "app.ply.desktop").unwrap();
        assert_eq!(storage.root(), default);
        assert_eq!(
            Store::open(storage.database_path())
                .unwrap()
                .load("local")
                .unwrap()
                .unwrap()
                .revision,
            2
        );
        assert!(fs::read_dir(&default).unwrap().any(|item| {
            item.unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".ply-backup-")
        }));
    }
}
