use crate::Store;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use url::Url;

#[derive(Default, Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Extensions {
    pub servers: Vec<Server>,
    #[serde(
        default,
        rename = "skillRepository",
        skip_serializing_if = "String::is_empty"
    )]
    pub skill_repository: String,
}

#[derive(Default, Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Server {
    pub name: String,
    pub enabled: bool,
    pub command: String,
    pub args: Vec<String>,
    pub url: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub env: BTreeMap<String, String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub headers: BTreeMap<String, String>,
}

#[derive(Default, Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct ExtensionSnapshot {
    pub revision: i64,
    pub config: Extensions,
}

impl Extensions {
    pub fn validate(&self) -> Result<(), String> {
        if self.servers.len() > 16 {
            return Err("最多可配置 16 个 MCP 服务器".into());
        }

        let mut names = HashSet::new();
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
                if !server.headers.is_empty() {
                    return Err("STDIO MCP 不能配置 HTTP 请求头".into());
                }
                if server.env.iter().any(|(key, value)| {
                    key.is_empty()
                        || key.contains('=')
                        || contains_control(key)
                        || value.contains('\0')
                }) {
                    return Err(
                        "MCP 环境变量名不能为空或包含等号与控制字符，值不能包含空字符".into(),
                    );
                }
            } else {
                if !server.command.is_empty() || !server.args.is_empty() || !server.env.is_empty() {
                    return Err("HTTP MCP 不能配置命令、参数或环境变量".into());
                }
                validate_http_url(&server.url)?;
                let mut header_names = HashSet::new();
                for (name, value) in &server.headers {
                    if name.is_empty()
                        || !name
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"!#$%&'*+-.^`_|~".contains(&c))
                        || value.chars().any(|c| {
                            c != '\t' && (c.is_control() || matches!(c, '\u{2028}' | '\u{2029}'))
                        })
                    {
                        return Err("MCP HTTP 请求头的名称或值无效".into());
                    }
                    if !header_names.insert(name.to_ascii_lowercase()) {
                        return Err("MCP HTTP 请求头名称不能重复（不区分大小写）".into());
                    }
                }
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

fn read_extensions(db: &Connection) -> Result<ExtensionSnapshot, String> {
    let entry: Option<(i64, String)> = db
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

fn check_revision(expected: i64, revision: i64) -> Result<(), String> {
    if expected != revision {
        return Err("另一窗口已更新 Skill 与 MCP 配置，请重新打开设置后再保存".into());
    }
    Ok(())
}

fn write_extensions(db: &Connection, revision: i64, config: &Extensions) -> Result<i64, String> {
    let data = serde_json::to_string(config).map_err(|e| e.to_string())?;
    let next_revision = revision.checked_add(1).ok_or("扩展配置版本号已达上限")?;
    db.execute(
        "INSERT INTO global_extensions(id,revision,data) VALUES(1,?1,?2)
         ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data",
        params![next_revision, data],
    )
    .map_err(|e| e.to_string())?;
    Ok(next_revision)
}

impl Store {
    pub fn load_extensions(&self) -> Result<ExtensionSnapshot, String> {
        read_extensions(&self.0)
    }

    pub fn save_extensions(&mut self, expected: i64, config: &Extensions) -> Result<i64, String> {
        config.validate()?;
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
        check_revision(expected, revision)?;
        let next_revision = write_extensions(&tx, revision, config)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(next_revision)
    }

    /// Replace only the repository address, already normalized by the caller.
    pub fn save_skill_repository(
        &mut self,
        expected: i64,
        address: String,
    ) -> Result<ExtensionSnapshot, String> {
        let tx = self
            .0
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let mut snapshot = read_extensions(&tx)?;
        check_revision(expected, snapshot.revision)?;
        if snapshot.config.skill_repository != address {
            snapshot.config.skill_repository = address;
            snapshot.revision = write_extensions(&tx, snapshot.revision, &snapshot.config)?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(snapshot)
    }
}

#[test]
fn legacy_manual_skills_are_ignored_without_losing_repository_or_mcp() {
    let store = Store::open(":memory:").unwrap();
    let repository = "git@example.com:team/skills.git";
    let legacy = serde_json::json!({
        "skills": [{"name": "legacy", "content": "legacy instructions", "enabled": true}],
        "servers": [{"name": "docs", "enabled": true, "command": "", "args": [], "url": "https://example.com/mcp"}],
        "skillRepository": repository,
    });
    store
        .0
        .execute(
            "INSERT INTO global_extensions(id, revision, data) VALUES(1, 7, ?1)",
            [legacy.to_string()],
        )
        .unwrap();

    let snapshot = store.load_extensions().unwrap();
    assert_eq!(snapshot.revision, 7);
    let config = serde_json::to_value(snapshot.config).unwrap();
    assert_eq!(config["skillRepository"], repository);
    assert_eq!(config["servers"], legacy["servers"]);
    assert!(
        config.get("skills").is_none(),
        "旧手动 Skill 不应返回给客户端"
    );
}

#[test]
fn mcp_transport_options_survive_storage() {
    let mut store = Store::open(":memory:").unwrap();
    let config = Extensions {
        servers: vec![
            Server {
                name: "local".into(),
                command: "node".into(),
                env: [("MCP_TOKEN".into(), "a=b\n\"c\"".into())].into(),
                ..Default::default()
            },
            Server {
                name: "remote".into(),
                url: "https://example.com/mcp".into(),
                headers: [("Authorization".into(), "Bearer a=b".into())].into(),
                ..Default::default()
            },
        ],
        ..Default::default()
    };
    let revision = store.save_extensions(0, &config).unwrap();
    let snapshot = store.load_extensions().unwrap();
    assert_eq!(snapshot.revision, revision);
    assert_eq!(snapshot.config, config);
}

#[test]
fn mcp_transport_options_reject_unusable_entries() {
    let local = Server {
        name: "local".into(),
        command: "node".into(),
        ..Default::default()
    };
    let remote = Server {
        name: "remote".into(),
        url: "https://example.com/mcp".into(),
        ..Default::default()
    };
    let env = |key: &str, value: &str| [(key.into(), value.into())].into();
    let cases = [
        (
            "empty environment key",
            Server {
                env: env("", "value"),
                ..local.clone()
            },
        ),
        (
            "environment key with equals",
            Server {
                env: env("KEY=OTHER", "value"),
                ..local.clone()
            },
        ),
        (
            "NUL in environment value",
            Server {
                env: env("KEY", "value\0"),
                ..local.clone()
            },
        ),
        (
            "headers on stdio",
            Server {
                headers: env("X-Header", "value"),
                ..local
            },
        ),
        (
            "environment variables on HTTP",
            Server {
                env: env("KEY", "value"),
                ..remote.clone()
            },
        ),
        (
            "invalid HTTP field name",
            Server {
                headers: env("X:Header", "value"),
                ..remote.clone()
            },
        ),
        (
            "HTTP field injection",
            Server {
                headers: env("X-Header", "value\r\nHost: other"),
                ..remote.clone()
            },
        ),
        (
            "case-insensitive duplicate HTTP field",
            Server {
                headers: [
                    ("Authorization".into(), "Bearer one".into()),
                    ("authorization".into(), "Bearer two".into()),
                ]
                .into(),
                ..remote
            },
        ),
    ];
    for (case, server) in cases {
        let config = Extensions {
            servers: vec![server],
            ..Default::default()
        };
        assert!(config.validate().is_err(), "{case}");
    }
}
