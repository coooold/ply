//! The portable desktop app carries its Harness and a browsable skill bundle.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::OnceLock,
};

const HARNESS: &str = include_str!("../../HARNESS.md");

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Initial,
    Product,
    Technical,
    Plan,
    Develop,
    Review,
    Meeting,
    Test,
    Accept,
    Archive,
}

struct Builtin {
    id: &'static str,
    path: &'static str,
    body: &'static str,
}

include!(concat!(env!("OUT_DIR"), "/skills.rs"));

static SKILL_ROOT: OnceLock<PathBuf> = OnceLock::new();

fn install_resources(data: &Path) -> io::Result<PathBuf> {
    let mut hash = Sha256::new();
    for &(path, bytes, executable) in FILES {
        hash.update(path);
        hash.update([executable as u8]);
        hash.update(bytes);
    }
    let version: String = hash.finalize().iter().map(|b| format!("{b:02x}")).collect();
    let root = data.join("builtin-skills").join(version);
    for &(path, bytes, executable) in FILES {
        let path = root.join(path);
        if fs::read(&path).ok().as_deref() != Some(bytes) {
            let parent = path.parent().unwrap();
            fs::create_dir_all(parent)?;
            let mut file = tempfile::NamedTempFile::new_in(parent)?;
            std::io::Write::write_all(file.as_file_mut(), bytes)?;
            #[cfg(unix)]
            if executable {
                use std::os::unix::fs::PermissionsExt;
                file.as_file()
                    .set_permissions(fs::Permissions::from_mode(0o755))?;
            }
            file.persist(path)?;
        }
    }
    dunce::canonicalize(root)
}

pub fn prepare_resources(data: &Path) {
    let installed = install_resources(data).or_else(|_| {
        let temporary = tempfile::tempdir()?;
        let root = install_resources(temporary.path())?;
        let _ = temporary.keep();
        Ok::<_, io::Error>(root)
    });
    match installed {
        Ok(root) => {
            let _ = SKILL_ROOT.set(root);
        }
        Err(error) => eprintln!("无法展开内置 Skill：{error}"),
    }
}

impl Stage {
    fn label(&self) -> &'static str {
        match self {
            Self::Initial => "初始方案",
            Self::Product => "产品方案",
            Self::Technical => "技术方案",
            Self::Plan => "开发计划",
            Self::Develop => "开发",
            Self::Review => "审查",
            Self::Meeting => "代码评审",
            Self::Test => "测试",
            Self::Accept => "验收核对",
            Self::Archive => "需求归档",
        }
    }
}

#[derive(Serialize)]
pub struct SkillEntry {
    pub name: String,
    pub description: String,
    pub content: String,
    pub files: Vec<String>,
}

pub fn catalog() -> Vec<SkillEntry> {
    SKILLS
        .iter()
        .map(|skill| SkillEntry {
            name: skill.id.into(),
            description: description(skill).into(),
            content: skill.body.into(),
            files: FILES
                .iter()
                .filter_map(|(file, _, _)| {
                    let relative = file.strip_prefix(skill.path.strip_suffix("SKILL.md")?)?;
                    (relative != "SKILL.md").then(|| relative.to_owned())
                })
                .collect(),
        })
        .collect()
}

#[derive(Serialize)]
pub struct SkillSummary<'a> {
    pub id: &'a str,
    pub description: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub root: Option<PathBuf>,
}

impl<'a> SkillSummary<'a> {
    // The manifest is authoritative even for older Git caches whose root was
    // the entire checkout. Both sources resolve references relative to it.
    pub fn new(id: &'a str, description: &'a str, path: Option<PathBuf>) -> Self {
        let path = path.filter(|p| p.is_absolute() && p.is_file());
        Self {
            id,
            description: if description.is_empty() {
                id
            } else {
                description
            },
            root: path.as_deref().and_then(Path::parent).map(Path::to_owned),
            path,
        }
    }
}

fn description(skill: &Builtin) -> &'static str {
    skill
        .body
        .lines()
        .skip(1)
        .take_while(|line| line.trim_end() != "---")
        .find_map(|line| line.strip_prefix("description:"))
        .map(|value| value.trim().trim_matches(['\'', '"']))
        .unwrap_or(skill.id)
}

pub fn with_guidance(stage: Option<Stage>, repository: &str, prompt: String) -> String {
    guidance(
        SKILL_ROOT.get().map(PathBuf::as_path),
        stage,
        repository,
        prompt,
    )
}

fn guidance(root: Option<&Path>, stage: Option<Stage>, repository: &str, prompt: String) -> String {
    if prompt.trim().is_empty() {
        return prompt;
    }
    let catalog = SKILLS
        .iter()
        .map(|skill| {
            SkillSummary::new(
                skill.id,
                description(skill),
                root.map(|root| root.join(skill.path)),
            )
        })
        .collect::<Vec<_>>();
    let label = stage.as_ref().map(Stage::label).unwrap_or("独立对话");
    let mut context = format!(
        "{HARNESS}\n\n当前阶段：{label}\n\nPly 内置 Skill 清单（JSON）：{}\n使用适合本轮的技能时，读取其绝对路径 path 指向的 SKILL.md；脚本和引用相对该技能目录 root。\n",
        serde_json::json!(catalog),
    );
    for (skill, entry) in SKILLS.iter().zip(catalog) {
        if entry.path.is_none() {
            context.push_str(&format!("\n内置 Skill 文件暂不可读取，以下为 {} 正文；如辅助文件不可用，按技能说明手工验证。\n{}\n", skill.id, skill.body));
        }
    }
    format!("{context}{repository}\n本次请求\n{prompt}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installs_every_skill_and_keeps_prompt_bodies_on_disk() {
        let app = tempfile::tempdir().unwrap();
        let root = install_resources(app.path()).unwrap();
        assert!(root.is_absolute());
        for &(path, bytes, _) in FILES {
            assert_eq!(fs::read(root.join(path)).unwrap(), bytes, "{path}");
        }
        assert_eq!(fs::read_to_string(root.join("HARNESS.md")).unwrap(), HARNESS);
        let entries = catalog();
        let report = entries
            .iter()
            .find(|s| s.name == "ply-review-report")
            .unwrap();
        for asset in [
            "bin/review-scope.mjs",
            "bin/walkthrough.mjs",
            "bin/report.mjs",
            "bin/flow.mjs",
            "bin/view.mjs",
            "bin/text.mjs",
            "bin/changes.mjs",
            "assets/mermaid.min.js",
            "references/deep-review.md",
            "references/visual-review.md",
        ] {
            assert!(report.files.iter().any(|file| file == asset));
        }
        assert!(entries.iter().any(|s| s.name == "tdd"));
        assert!(entries.iter().any(|s| s.name == "ply-plan-writing"));
        assert!(entries.iter().any(|s| s.name == "ply-development-planning"));
        assert!(entries.iter().any(|s| s.name == "ply-unit-testing"));
        let input = "只返回 JSON\n{\"input\":\"评审与测试\"}";
        for stage in [None, Some(Stage::Meeting)] {
            let output = guidance(Some(&root), stage, "", input.into());
            assert!(output.contains(HARNESS.trim()));
            assert!(output.ends_with(input));
            for skill in SKILLS {
                assert!(
                    output.contains(&serde_json::json!(root.join(skill.path)).to_string()),
                    "{}",
                    skill.id
                );
                assert!(
                    output.contains(&serde_json::json!(description(skill)).to_string()),
                    "{}",
                    skill.id
                );
                assert!(!output.contains(skill.body), "{}", skill.id);
            }
        }
        assert_eq!(guidance(Some(&root), None, "", " ".into()), " ");
    }

    #[test]
    fn settings_and_independent_fallback_expose_the_complete_bundle() {
        let entries = catalog();
        assert_eq!(entries.len(), SKILLS.len());
        let fallback = guidance(None, None, "", "查看技能".into());
        for skill in SKILLS {
            let entry = entries.iter().find(|s| s.name == skill.id).unwrap();
            assert_eq!(entry.content, skill.body);
            assert!(fallback.contains(skill.body));
        }
    }
}
