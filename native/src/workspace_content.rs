//! Large immutable strings are shared by the diff, its checkpoints and later tasks.
//! Only the SQLite representation uses references; the UI still sees ordinary strings.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

const MIN_BYTES: usize = 4096;
type Bodies = HashMap<String, String>;

// Visit only history, never drafts, settings or project identifiers.
fn history(value: &mut Value, mut visit: impl FnMut(&mut Value)) {
    fn thread(chat: &mut Value, visit: &mut impl FnMut(&mut Value)) {
        for path in ["/messages", "/active/baseline", "/interrupted/baseline"] {
            if let Some(field) = chat.pointer_mut(path) {
                visit(field);
            }
        }
    }
    if let Some(chats) = value.get_mut("chats").and_then(Value::as_array_mut) {
        for chat in chats {
            thread(chat, &mut visit);
        }
    }
    for request in value["requests"].as_array_mut().unwrap() {
        if let Some(nodes) = request
            .pointer_mut("/flow/sessions")
            .and_then(Value::as_object_mut)
        {
            for node in nodes.values_mut() {
                thread(node, &mut visit);
            }
        }
        if let Some(html) = request.pointer_mut("/reviewReport/html") {
            visit(html);
        }
        if let Some(tasks) = request.get_mut("tasks").and_then(Value::as_array_mut) {
            for task in tasks {
                if let Some(talk) = task.get_mut("talk") {
                    thread(talk, &mut visit);
                }
                for key in ["changes", "changeCheckpoints"] {
                    if let Some(files) = task.get_mut(key) {
                        visit(files);
                    }
                }
            }
        }
    }
}

fn walk(v: &mut Value, f: &mut impl FnMut(&mut Value)) {
    match v {
        Value::Array(items) => items.iter_mut().for_each(|item| walk(item, f)),
        Value::Object(map) if !map.contains_key("$plyBody") => {
            map.values_mut().for_each(|item| walk(item, f))
        }
        _ => f(v),
    }
}

pub fn pack(value: &mut Value) -> Result<Bodies, String> {
    let mut bodies = Bodies::new();
    let mut invalid = false;
    history(value, |root| {
        walk(root, &mut |v| {
            if v.is_object() {
                invalid = true;
                return;
            }
            if let Value::String(s) = v {
                if s.len() >= MIN_BYTES {
                    let id = URL_SAFE_NO_PAD.encode(Sha256::digest(s.as_bytes()));
                    bodies
                        .entry(id.clone())
                        .or_insert_with(|| std::mem::take(s));
                    *v = json!({"$plyBody":id});
                }
            }
        })
    });
    if invalid {
        return Err("工作区包含未还原的历史内容引用".into());
    }
    if !bodies.is_empty() {
        value["schema"] = 2.into();
    }
    Ok(bodies)
}

// Called in the same transaction as the revision check and snapshot replacement.
// There is one local workspace. Avoid rewriting unchanged bodies on every keystroke.
pub fn replace(db: &Connection, mut bodies: Bodies) -> rusqlite::Result<()> {
    let mut statement = db.prepare("SELECT id FROM workspace_content")?;
    let ids = statement
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in ids {
        if bodies.remove(&id).is_none() {
            db.execute("DELETE FROM workspace_content WHERE id=?1", [id])?;
        }
    }
    for (id, body) in bodies {
        db.execute(
            "INSERT INTO workspace_content(id,body) VALUES(?1,?2)",
            params![id, body],
        )?;
    }
    Ok(())
}

pub fn restore(db: &Connection, data: &mut String) -> Result<(), String> {
    let mut value: Value = serde_json::from_str(data).map_err(|e| e.to_string())?;
    if value["schema"] != 2 {
        return Ok(());
    }
    if !value["requests"].is_array() {
        return Err("工作区格式不匹配".into());
    }
    let mut statement = db
        .prepare("SELECT id,body FROM workspace_content")
        .map_err(|e| e.to_string())?;
    let bodies = statement
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .and_then(|rows| rows.collect::<rusqlite::Result<Bodies>>())
        .map_err(|e| e.to_string())?;
    let mut missing = false;
    history(&mut value, |root| {
        walk(root, &mut |v| {
            if v.is_object() {
                if let Some(body) = v["$plyBody"].as_str().and_then(|id| bodies.get(id)) {
                    *v = Value::String(body.clone());
                } else {
                    missing = true;
                }
            }
        })
    });
    if missing {
        return Err("工作区历史内容缺失，无法还原快照".into());
    }
    value["schema"] = 1.into();
    *data = value.to_string();
    Ok(())
}
