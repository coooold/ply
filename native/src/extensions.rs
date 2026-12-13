use crate::Store;
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use url::Url;

#[derive(Default, Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Extensions {
    pub skills: Vec<Skill>,
    pub servers: Vec<Server>,
}

#[derive(Default, Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Skill {
    pub name: String,
    pub content: String,
    pub enabled: bool,
}

#[derive(Default, Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Server {
    pub name: String,
    pub enabled: bool,
    pub command: String,
    pub args: Vec<String>,
    pub url: String,
}

#[derive(Default, Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ExtensionSnapshot {
    pub revision: i64,
    pub config: Extensions,
}

impl Extensions {
    pub fn validate(&self) -> Result<(), String> {
        if self.skills.len() > 32 || self.servers.len() > 16 {
            return Err("最多可配置 32 项 Skill 和 16 个 MCP 服务器".into());
        }

        let mut names = HashSet::new();
        let mut content_bytes = 0;
        for skill in &self.skills {
            let name = skill.name.trim();
            if name.is_empty() || name.chars().count() > 64 || contains_control(&skill.name) {
                return Err("Skill 名称须为 1–64 个字符，且不能含换行或控制字符".into());
            }
            if !names.insert(name.to_lowercase()) {
                return Err("Skill 名称不能重复".into());
            }
            if skill.content.trim().is_empty()
                || skill
                    .content
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
            {
                return Err("Skill 内容须有正文，控制字符仅允许换行和制表符".into());
            }
            content_bytes += skill.content.len();
            if content_bytes > 64 * 1024 {
                return Err("Skill 内容合计不能超过 64 KiB".into());
            }
        }

        names.clear();
        for server in &self.servers {
            if server.name.is_empty()
                || server.name.len() > 48
                || !server
                    .name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
            {
                return Err("MCP 名称须为 1–48 个英文字母、数字、下划线或连字符".into());
            }
            if !names.insert(server.name.to_ascii_lowercase()) {
                return Err("MCP 名称不能重复".into());
            }
            if server.url.is_empty() {
                if server.command.trim().is_empty() {
                    return Err("stdio MCP 必须填写启动命令".into());
                }
                if contains_control(&server.command)
                    || server.args.iter().any(|arg| contains_control(arg))
                {
                    return Err("MCP 命令和参数不能包含换行或控制字符".into());
                }
            } else {
                if !server.command.is_empty() || !server.args.is_empty() {
                    return Err("HTTP MCP 仅接受 URL，不能同时配置命令或参数".into());
                }
                validate_http_url(&server.url)?;
            }
        }
        let server_bytes = serde_json::to_vec(&self.servers).map_err(|e| e.to_string())?;
        if server_bytes.len() > 8 * 1024 {
            return Err("MCP 配置合计不能超过 8 KiB".into());
        }
        Ok(())
    }
}

fn contains_control(value: &str) -> bool {
    value
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
}

fn validate_http_url(value: &str) -> Result<(), String> {
    let message = "MCP URL 须为有效的 HTTP 或 HTTPS 地址，且不能包含用户名或密码";
    if contains_control(value) || value.chars().any(char::is_whitespace) || value.contains('\\') {
        return Err(message.into());
    }
    let (_, rest) = value.split_once("://").ok_or(message)?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let url = Url::parse(value).map_err(|_| message)?;
    // The URL parser can normalize a missing authority or empty user information.
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || authority.is_empty()
        || authority.contains('@')
    {
        return Err(message.into());
    }
    Ok(())
}

impl Store {
    pub fn load_extensions(&self) -> Result<ExtensionSnapshot, String> {
        let entry: Option<(i64, String)> = self
            .0
            .query_row(
                "SELECT revision,data FROM global_extensions WHERE id=1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((revision, data)) = entry else {
            return Ok(ExtensionSnapshot::default());
        };
        let config: Extensions = serde_json::from_str(&data).map_err(|e| e.to_string())?;
        config.validate()?;
        Ok(ExtensionSnapshot { revision, config })
    }

    pub fn save_extensions(&mut self, expected: i64, config: &Extensions) -> Result<i64, String> {
        config.validate()?;
        let data = serde_json::to_string(config).map_err(|e| e.to_string())?;
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let revision: i64 = tx
            .query_row(
                "SELECT revision FROM global_extensions WHERE id=1",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();
        if expected != revision {
            return Err("另一窗口已更新 Skill 与 MCP 配置，请重新打开设置后再保存".into());
        }
        let next_revision = revision.checked_add(1).ok_or("扩展配置版本号已达上限")?;
        tx.execute(
            "INSERT INTO global_extensions(id,revision,data) VALUES(1,?1,?2)
             ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data",
            params![next_revision, data],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(next_revision)
    }
}
