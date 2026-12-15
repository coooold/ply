use crate::{
    pstack,
    skill_repository_git::{self, RepositorySkill},
};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
};

#[derive(Clone)]
pub struct Repository(Arc<Mutex<Cache>>, Arc<Condvar>);

struct Cache {
    path: PathBuf,
    source: String,
    generation: u64,
    refreshing: bool,
    skills: Arc<[RepositorySkill]>,
}

#[derive(Deserialize, Serialize)]
struct Snapshot {
    source: String,
    skills: Vec<RepositorySkill>,
}

pub struct Refresh {
    source: String,
    generation: u64,
}

#[derive(PartialEq)]
pub enum RefreshMode {
    IfChanged,
    Always,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum RefreshOutcome {
    Success,
    Failed { message: String },
    Superseded,
}

impl Repository {
    pub fn open(path: PathBuf, source: String) -> Self {
        let skills = if source.is_empty() {
            Arc::default()
        } else {
            read_snapshot(&path)
                .filter(|snapshot| snapshot.source == source)
                .map(|snapshot| {
                    snapshot
                        .skills
                        .into_iter()
                        .filter(|skill| skill.path.as_ref().is_none_or(|path| path.is_file()))
                        .collect()
                })
                .unwrap_or_default()
        };
        Self(
            Arc::new(Mutex::new(Cache {
                path,
                source,
                generation: 0,
                refreshing: false,
                skills,
            })),
            Arc::default(),
        )
    }

    pub fn register(&self, source: String, mode: RefreshMode) -> Option<Refresh> {
        let mut cache = self.0.lock().ok()?;
        if cache.source != source {
            cache.source = source;
            cache.skills = Arc::default();
            // Clearing or changing the source also drops its persisted snapshot.
            if let Err(error) = fs::remove_file(&cache.path) {
                if error.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("无法移除旧 Skill 仓库缓存：{}", error.kind());
                }
            }
        } else if mode == RefreshMode::IfChanged || cache.source.is_empty() {
            return None;
        }
        cache.generation += 1;
        cache.refreshing = !cache.source.is_empty();
        self.1.notify_all();
        (!cache.source.is_empty()).then(|| Refresh {
            source: cache.source.clone(),
            generation: cache.generation,
        })
    }

    pub fn schedule(&self, refresh: Option<Refresh>) {
        let Some(refresh) = refresh else { return };
        let repository = self.clone();
        tauri::async_runtime::spawn(async move {
            if let RefreshOutcome::Failed { message } = repository.refresh(refresh).await {
                eprintln!("Skill 仓库同步失败：{message}");
            }
        });
    }

    pub async fn refresh(&self, refresh: Refresh) -> RefreshOutcome {
        let source = refresh.source.clone();
        let files = match self.0.lock() {
            Ok(cache) => cache.path.with_extension("files"),
            Err(_) => {
                return RefreshOutcome::Failed {
                    message: "无法访问 Skill 仓库缓存".into(),
                }
            }
        };
        let fetched = tauri::async_runtime::spawn_blocking(move || {
            skill_repository_git::fetch(&source, &files)
        })
        .await
        .unwrap_or_else(|error| Err(error.to_string()));
        self.publish(refresh, fetched)
    }

    fn publish(
        &self,
        refresh: Refresh,
        fetched: Result<Vec<RepositorySkill>, String>,
    ) -> RefreshOutcome {
        let Ok(mut cache) = self.0.lock() else {
            return RefreshOutcome::Failed {
                message: "无法访问 Skill 仓库缓存".into(),
            };
        };
        if cache.generation != refresh.generation {
            return RefreshOutcome::Superseded;
        }
        cache.refreshing = false;
        self.1.notify_all();
        let skills = match fetched {
            Ok(skills) => skills,
            Err(message) => return RefreshOutcome::Failed { message },
        };
        let snapshot = Snapshot {
            source: refresh.source,
            skills,
        };
        if write_snapshot(&cache.path, &snapshot).is_err() {
            eprintln!("无法保存 Skill 仓库缓存");
        }
        cache.skills = snapshot.skills.into();
        RefreshOutcome::Success
    }

    // Only a cold start waits for Git. An update never stalls an existing snapshot.
    pub fn for_source(&self, source: &str) -> Arc<[RepositorySkill]> {
        let Ok(cache) = self.0.lock() else {
            return Arc::default();
        };
        let Ok(cache) = self.1.wait_while(cache, |c| {
            c.source == source && c.refreshing && c.skills.is_empty()
        }) else {
            return Arc::default();
        };
        if cache.source == source {
            Arc::clone(&cache.skills)
        } else {
            Arc::default()
        }
    }
}

fn read_snapshot(path: &Path) -> Option<Snapshot> {
    // JSON escaping may expand Markdown. Bound reads even for a damaged cache file.
    const MAX_CACHE_BYTES: u64 = 512 * 1024;
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(MAX_CACHE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_CACHE_BYTES {
        return None;
    }
    serde_json::from_slice(&bytes).ok()
}

fn write_snapshot(path: &Path, snapshot: &Snapshot) -> std::io::Result<()> {
    let parent = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    serde_json::to_writer(temporary.as_file_mut(), snapshot)?;
    temporary.flush()?;
    temporary.persist(path)?;
    Ok(())
}

fn package_files(dir: &Path, root: &Path, files: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let path = entry.path();
        if kind.is_dir() {
            package_files(&path, root, files);
        } else if kind.is_file() {
            let relative = path.strip_prefix(root).unwrap();
            if relative != Path::new("SKILL.md") {
                files.push(relative.to_string_lossy().replace('\\', "/"));
            }
        }
    }
}

pub fn catalog(skills: &[RepositorySkill]) -> Vec<pstack::SkillEntry> {
    skills
        .iter()
        .map(|skill| {
            let mut files = Vec::new();
            if let Some(dir) = skill.path.as_deref().and_then(Path::parent) {
                package_files(dir, dir, &mut files);
                files.sort();
            }
            pstack::SkillEntry {
                name: skill.id.clone(),
                description: skill.description.clone(),
                content: skill
                    .path
                    .as_ref()
                    .and_then(|path| fs::read_to_string(path).ok())
                    .unwrap_or_else(|| skill.content.clone()),
                files,
            }
        })
        .collect()
}

pub fn agent_prompt(
    skills: &[RepositorySkill],
    stage: Option<pstack::Stage>,
    prompt: String,
) -> String {
    let mut context = String::new();
    if !skills.is_empty() {
        let entries: Vec<_> = skills
            .iter()
            .map(|skill| {
                pstack::SkillSummary::new(&skill.id, &skill.description, skill.path.clone())
            })
            .collect();
        context.push_str(&format!(
            "Ply Skill 仓库清单（JSON）：{}\n",
            serde_json::json!(entries)
        ));
        // Old caches carried inline Markdown and may not yet have files to read.
        for (skill, entry) in skills.iter().zip(entries) {
            if entry.path.is_none() && !skill.content.is_empty() {
                context.push_str(&format!(
                    "\n仓库 Skill {}（暂无可读文件）：\n{}\n",
                    skill.id, skill.content
                ));
            }
        }
    }
    pstack::with_guidance(stage, &context, prompt)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "需要可访问 ply-skills 的 SSH 凭据"]
    fn syncs_the_team_skill_repository() {
        let data = tempfile::tempdir().unwrap();
        let path = data.path().join("skill-repository.json");
        let source = "git@git.xiaojukeji.com:fangming/ply-skills.git";
        let repository = Repository::open(path.clone(), source.into());
        let refresh = repository
            .register(source.into(), RefreshMode::Always)
            .unwrap();
        assert_eq!(
            tauri::async_runtime::block_on(repository.refresh(refresh)),
            RefreshOutcome::Success
        );

        let restarted = Repository::open(path, source.into());
        let skills = restarted.for_source(source);
        assert!(skills.iter().all(|skill| skill
            .path
            .as_ref()
            .is_some_and(|p| p.is_absolute() && p.is_file())));
        let design = skills
            .iter()
            .find(|skill| skill.id == "ply-technical-design")
            .unwrap();
        assert!(!design.description.is_empty());
        assert!(design
            .path
            .as_ref()
            .unwrap()
            .parent()
            .unwrap()
            .join("tests/check_design.py")
            .is_file());
        let ids: Vec<_> = skills.iter().map(|skill| skill.id.as_str()).collect();
        println!(
            "同步并重启后发现 {} 项 Skill：{}",
            ids.len(),
            ids.join("、")
        );
    }

    fn skill(id: &str) -> RepositorySkill {
        RepositorySkill {
            id: id.into(),
            content: format!("正文：{id}"),
            ..Default::default()
        }
    }

    #[test]
    fn cache_survives_restart_but_a_superseded_refresh_cannot_revive_it() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("snapshot.json");
        let a = "https://example.com/a.git";
        let b = "https://example.com/b.git";
        let db_path = root.path().join("settings.sqlite3");
        let saved = ply_store::extensions::Extensions {
            skill_repository: a.into(),
            ..Default::default()
        };
        ply_store::Store::open(&db_path)
            .unwrap()
            .save_extensions(0, &saved)
            .unwrap();
        let configured = ply_store::Store::open(&db_path)
            .unwrap()
            .load_extensions()
            .unwrap()
            .config
            .skill_repository;
        assert_eq!(configured, a);
        let first = Repository::open(path.clone(), configured);
        let initial = first.register(a.into(), RefreshMode::Always).unwrap();
        assert_eq!(
            first.publish(initial, Ok(vec![skill("a")])),
            RefreshOutcome::Success
        );
        let restarted = Repository::open(path.clone(), a.into());
        assert_eq!(&*restarted.for_source(a), &[skill("a")]);
        assert!(Repository::open(path.clone(), b.into())
            .for_source(b)
            .is_empty());

        let failed = restarted.register(a.into(), RefreshMode::Always).unwrap();
        assert!(matches!(
            restarted.publish(failed, Err("Git 暂不可用".into())),
            RefreshOutcome::Failed { .. }
        ));
        assert_eq!(&*restarted.for_source(a), &[skill("a")]);
        assert_eq!(
            &*Repository::open(path.clone(), a.into()).for_source(a),
            &[skill("a")]
        );

        let previous = restarted.register(a.into(), RefreshMode::Always).unwrap();
        assert!(restarted
            .register(b.into(), RefreshMode::IfChanged)
            .is_some());
        let latest = restarted
            .register(a.into(), RefreshMode::IfChanged)
            .unwrap();
        assert_eq!(
            restarted.publish(previous, Ok(vec![skill("outdated")])),
            RefreshOutcome::Superseded
        );
        assert!(restarted.0.lock().unwrap().skills.is_empty());
        let reader = restarted.clone();
        let first_request = std::thread::spawn(move || reader.for_source(a));
        let manifest = root.path().join("SKILL.md");
        fs::write(&manifest, "最新技能正文").unwrap();
        let current = RepositorySkill {
            id: "latest".into(),
            description: "最新技能概览".into(),
            path: Some(manifest),
            root: Some(root.path().to_owned()),
            ..Default::default()
        };
        assert_eq!(
            restarted.publish(latest, Ok(vec![current.clone()])),
            RefreshOutcome::Success
        );
        assert_eq!(&*first_request.join().unwrap(), &[current.clone()]);
        assert_eq!(
            &*Repository::open(path.clone(), a.into()).for_source(a),
            &[current]
        );
        assert!(restarted
            .register(String::new(), RefreshMode::IfChanged)
            .is_none());
        assert!(restarted.for_source(a).is_empty());
        assert!(Repository::open(path, a.into()).for_source(a).is_empty());
    }

    #[test]
    fn repository_skills_reach_the_request_with_or_without_stage_guidance() {
        let root = tempfile::tempdir().unwrap();
        let file_skill = |id: &str, content: &str| {
            let path = root.path().join(id).join("SKILL.md");
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, content).unwrap();
            RepositorySkill {
                id: id.into(),
                description: format!("概览：{id}"),
                path: Some(path),
                root: Some(root.path().to_owned()),
                ..Default::default()
            }
        };
        let input = "只返回 JSON\n{\"task\":1}";
        let templates = [
            file_skill("ply-requirements-document", "正文：ply-requirements-document"),
            file_skill("ply-technical-design", "正文：ply-technical-design"),
            file_skill("ply-readable-writing", "## 路线一：需求文档\n读者场景\n## 路线二：技术文档\n技术取舍\n## 路线三：审查\n复核"),
        ];
        for stage in [
            Some(pstack::Stage::Product),
            Some(pstack::Stage::Technical),
            None,
        ] {
            let text = agent_prompt(&templates, stage, input.into());
            assert!(!text.contains("正文："));
            for skill in &templates {
                assert!(text.contains(&serde_json::to_string(&skill.path).unwrap()));
                let package = root.path().join(&skill.id);
                assert!(text.contains(&serde_json::to_string(&package).unwrap()));
            }
            assert!(text.ends_with(input));
        }
        let repository = [skill("team-review")];
        let staged = agent_prompt(&repository, Some(pstack::Stage::Review), input.into());
        assert!(staged.contains("正文：team-review"));
        assert!(staged.contains("Ply 内置 Skill 清单"));
        assert!(staged.ends_with(input));
        let independent = agent_prompt(&repository, None, input.into());
        assert!(independent.contains("正文：team-review"));
        assert!(independent.contains("当前阶段：独立对话"));
        assert!(independent.contains("Ply 内置 Skill 清单"));
        assert!(independent.ends_with(input));
        assert_eq!(agent_prompt(&repository, None, " ".into()), " ");
        let review = file_skill("review", "按需要读取，不放入每个请求");
        let prompt = agent_prompt(&[review.clone()], None, input.into());
        assert!(prompt.contains("概览：review"));
        assert!(prompt.contains(&serde_json::to_string(&review.path).unwrap()));
        assert!(!prompt.contains("不放入每个请求"));
    }
}
