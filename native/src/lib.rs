use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;

pub mod agent;
pub mod auto_tests;
pub mod extensions;
pub mod git;
pub mod git_flow;
pub mod languages;
pub mod lsp;
pub mod repository;
pub mod runner;
pub mod task_changes;

#[derive(Serialize, Debug)]
pub struct Snapshot {
    pub revision: i64,
    pub data: String,
}

pub struct Store(Connection);

impl Store {
    pub fn copy_database(source: &Path, destination: &Path) -> Result<(), String> {
        let source =
            Connection::open_with_flags(source, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
                .map_err(|error| error.to_string())?;
        source
            .execute_batch("PRAGMA query_only=ON")
            .map_err(|error| error.to_string())?;
        source
            .backup(rusqlite::DatabaseName::Main, destination, None)
            .map_err(|error| error.to_string())?;
        let copy = Connection::open(destination).map_err(|error| error.to_string())?;
        let integrity: String = copy
            .query_row("PRAGMA quick_check", [], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        if integrity != "ok" {
            return Err(integrity);
        }
        copy.query_row("PRAGMA journal_mode=DELETE", [], |_| Ok(()))
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let db = Connection::open(path).map_err(|e| e.to_string())?;
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS workspaces (
               name TEXT PRIMARY KEY, revision INTEGER NOT NULL, data TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS project_authorizations (
               root TEXT PRIMARY KEY, data TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS global_extensions (
               id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS chat_images (
               id TEXT PRIMARY KEY, media_type TEXT NOT NULL, data BLOB NOT NULL
            );
            DELETE FROM chat_images
            WHERE id NOT IN (
               SELECT entry.value FROM workspaces w, json_tree(w.data) entry
               WHERE w.name='local' AND entry.key='id' AND entry.type='text'
            );",
        )
        .map_err(|e| e.to_string())?;
        let store = Self(db);
        store.migrate_legacy_projects()?;
        Ok(store)
    }

    fn migrate_legacy_projects(&self) -> Result<(), String> {
        // Snapshot the pre-upgrade catalog once, before the webview can save anything.
        // Later workspace edits and arbitrary IPC paths cannot grant access.
        self.0
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS legacy_projects AS
             SELECT json_extract(p.value,'$.root') AS root,
                    coalesce(json_extract(p.value,'$.folder'),0) AS folder
             FROM workspaces w, json_each(w.data,'$.projects') p
             WHERE w.name='local' AND json_extract(w.data,'$.mode')='local'
               AND p.type='object' AND json_type(p.value,'$.root')='text';
             DELETE FROM legacy_projects WHERE root IN (SELECT root FROM project_authorizations);",
            )
            .map_err(|e| e.to_string())?;
        let mut query = self
            .0
            .prepare("SELECT root,folder FROM legacy_projects WHERE folder=0")
            .map_err(|e| e.to_string())?;
        let pending = query
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        for (root, folder) in pending {
            // A disconnected disk may return on a later launch.
            let Ok(record) = repository::ProjectAuthorization::from_legacy(&root, folder) else {
                continue;
            };
            let data = serde_json::to_string(&record).map_err(|e| e.to_string())?;
            self.0
                .execute(
                    "INSERT OR IGNORE INTO project_authorizations(root,data) VALUES(?1,?2)",
                    params![root, data],
                )
                .map_err(|e| e.to_string())?;
            self.0
                .execute("DELETE FROM legacy_projects WHERE root=?1", [root])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn project_authorizations(&self) -> Result<Vec<repository::ProjectAuthorization>, String> {
        let mut statement = self
            .0
            .prepare("SELECT root,data FROM project_authorizations")
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|error| error.to_string())?;
        let mut authorizations = Vec::new();
        for row in rows {
            let (root, data) = row.map_err(|error| error.to_string())?;
            if let Ok(authorization) =
                serde_json::from_str::<repository::ProjectAuthorization>(&data)
            {
                if authorization.root == root {
                    authorizations.push(authorization);
                }
            }
        }
        Ok(authorizations)
    }

    pub fn remember_project(
        &self,
        authorization: &repository::ProjectAuthorization,
    ) -> Result<(), String> {
        let data = serde_json::to_string(authorization).map_err(|error| error.to_string())?;
        self.0
            .execute(
                "INSERT OR REPLACE INTO project_authorizations(root,data) VALUES(?1,?2)",
                params![authorization.root, data],
            )
            .map_err(|error| error.to_string())?;
        Ok(())
    }

    pub fn remember_worktrees(
        &self,
        records: &[repository::ProjectAuthorization],
    ) -> Result<(), String> {
        let tx = self.0.unchecked_transaction().map_err(|e| e.to_string())?;
        for record in records {
            self.remember_project(record)?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn forget_worktrees(&self, roots: &[String]) -> Result<(), String> {
        let tx = self.0.unchecked_transaction().map_err(|e| e.to_string())?;
        for root in roots {
            tx.execute("DELETE FROM project_authorizations WHERE root=?1", [root])
                .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM legacy_projects WHERE root=?1", [root])
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn load(&self, name: &str) -> Result<Option<Snapshot>, String> {
        if name != "local" {
            return Err("工作区名称无效".into());
        }
        self.0
            .query_row(
                "SELECT revision,data FROM workspaces WHERE name=?1",
                [name],
                |row| {
                    Ok(Snapshot {
                        revision: row.get(0)?,
                        data: row.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn save_chat_image(&self, id: &str, media_type: String, data: &str) -> Result<(), String> {
        if id.len() != 36
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() || byte == b'-')
        {
            return Err("图片标识无效".into());
        }
        let image = agent::ImageAttachment::from_base64(media_type, data)?;
        self.0
            .execute(
                "INSERT INTO chat_images(id,media_type,data) VALUES(?1,?2,?3)",
                params![id, image.media_type(), image.bytes()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn chat_image(&self, id: &str) -> Result<agent::ImageAttachment, String> {
        let (media_type, data) = self
            .0
            .query_row(
                "SELECT media_type,data FROM chat_images WHERE id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or("找不到会话图片")?;
        agent::ImageAttachment::new(media_type, data)
    }

    pub fn read_chat_image(&self, id: &str) -> Result<String, String> {
        Ok(self.chat_image(id)?.base64())
    }

    pub fn chat_images(&self, ids: &[String]) -> Result<Vec<agent::ImageAttachment>, String> {
        if ids.len() > agent::images::MAX_IMAGES {
            return Err("每条消息最多添加 12 张图片".into());
        }
        let mut total = 0;
        ids.iter()
            .map(|id| {
                let image = self.chat_image(id)?;
                total += image.bytes().len();
                if total > agent::images::MAX_IMAGES_BYTES {
                    return Err("每条消息的图片总计不能超过 6 MiB".into());
                }
                Ok(image)
            })
            .collect()
    }

    pub fn save(&mut self, name: &str, expected: i64, data: &str) -> Result<i64, String> {
        if name != "local" || data.len() > 16 * 1024 * 1024 {
            return Err("工作区名称无效或数据超过 16 MiB".into());
        }
        let value: serde_json::Value = serde_json::from_str(data).map_err(|e| e.to_string())?;
        if value["schema"] != 1 || !value["requests"].is_array() || value["mode"] != name {
            return Err("工作区格式不匹配".into());
        }
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let rev: i64 = tx
            .query_row(
                "SELECT revision FROM workspaces WHERE name=?1",
                [name],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(0);
        if expected != rev {
            return Err("另一窗口已更新，请保留本地改动后重新打开".into());
        }
        tx.execute(
            "INSERT OR REPLACE INTO workspaces(name,revision,data) VALUES(?1,?2,?3)",
            params![name, rev + 1, data],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(rev + 1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const STATE: &str = r#"{"schema":1,"mode":"local","requests":[]}"#;

    #[test]
    fn chat_image_bytes_survive_a_workspace_reopen() {
        let temp = tempfile::tempdir().unwrap();
        let database = temp.path().join("workspace.sqlite3");
        let mut store = Store::open(&database).unwrap();
        let kept = "2c78b7e5-8850-4e72-9507-e394e455962b";
        let removed = "b270c7cf-b59f-44b3-810c-a4ee84654a46";
        let image = "iVBORw0KGgo=";
        for id in [kept, removed] {
            store
                .save_chat_image(id, "image/png".into(), image)
                .unwrap();
        }
        assert!(store
            .save_chat_image(kept, "image/jpeg".into(), image)
            .is_err());
        let state = serde_json::json!({
            "schema": 1, "mode": "local", "requests": [],
            "chats": [{"messages": [{"attachments": [{"kind":"image","id": kept}]}]}],
        });
        store.save("local", 0, &state.to_string()).unwrap();
        drop(store);
        let store = Store::open(&database).unwrap();
        assert_eq!(store.read_chat_image(kept).unwrap(), image);
        assert!(store.read_chat_image(removed).is_err());
    }

    #[test]
    fn database_backup_includes_committed_wal_data_and_settings() {
        let temp = tempfile::tempdir().unwrap();
        let source = temp.path().join("source.sqlite3");
        let destination = temp.path().join("destination.sqlite3");
        let mut store = Store::open(&source).unwrap();
        store.save("local", 0, STATE).unwrap();
        store
            .save_extensions(0, &extensions::Extensions::default())
            .unwrap();
        assert!(source.with_extension("sqlite3-wal").is_file());
        Store::copy_database(&source, &destination).unwrap();
        let backup = Store::open(&destination).unwrap();
        assert_eq!(backup.load("local").unwrap().unwrap().revision, 1);
        assert_eq!(backup.load_extensions().unwrap().revision, 1);
        assert_eq!(store.load("local").unwrap().unwrap().revision, 1);
    }

    #[test]
    fn isolation_and_stale_writers() {
        let mut store = Store::open(":memory:").unwrap();
        assert!(store.load("local").unwrap().is_none());
        assert!(store.load("demo").is_err());
        assert!(store.save("demo", 0, STATE).is_err());
        assert_eq!(store.save("local", 0, STATE).unwrap(), 1);
        assert!(store.save("local", 0, STATE).is_err());
        assert!(store.save("local", 1, "{}").is_err());
        assert_eq!(store.load("local").unwrap().unwrap().data, STATE);
    }
}
