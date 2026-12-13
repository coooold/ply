//! Built into the portable desktop app, independent of the CLI's working directory.
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    Initial,
    Product,
    Technical,
    Plan,
    Develop,
    Review,
    Test,
    Accept,
    Archive,
}

macro_rules! skill {
    ($name:literal) => {
        include_str!(concat!("../../skills/pstack/", $name, "/SKILL.md"))
    };
}

const GOAL: &str = skill!("in-your-own-words");
const EXPERIENCE: &str = skill!("principle-experience-first");
const ARCHITECT: &str = skill!("architect");
const FOUNDATION: &str = skill!("principle-foundational-thinking");
const UNITS: &str = skill!("principle-sequence-verifiable-units");
const ISOLATION: &str = skill!("principle-separate-before-serializing-shared-state");
const DOMAIN: &str = skill!("principle-model-the-domain");
const DEBUG: &str = skill!("principle-fix-root-causes");
const TDD: &str = skill!("tdd");
const IMPACT: &str = skill!("blast-radius");
const REVIEW: &str = skill!("interrogate");
const TEST: &str = skill!("principle-test-behavior-not-implementation");
const PROOF: &str = skill!("principle-prove-it-works");
const UNSLOP: &str = skill!("unslop");

impl Stage {
    fn guidance(&self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Initial => (
                "初始方案 · 从用户目标推导可观察的验收条件，将技术分工和验证步骤逐项对应到这些条件。",
                &[GOAL, EXPERIENCE, ARCHITECT, TEST],
            ),
            Self::Product => (
                "产品方案 · 明确谁在什么场景下遇到什么问题，写清核心路径、范围和可观察的成功条件。",
                &[GOAL, EXPERIENCE],
            ),
            Self::Technical => (
                "技术方案 · 结合项目现状确定模块边界、接口和状态归属，说明跨项目协作及验证方式。",
                &[ARCHITECT, FOUNDATION],
            ),
            Self::Plan => (
                "开发计划 · 按可单独验证的成果拆分任务，标出真实依赖、可并行部分和共享写入冲突。使用 create_tasks 时，把交付范围写入 description，把可操作的验收步骤和预期结果写入 acceptanceCriteria。移交前逐项核对产品方案中的验收条件由哪些任务覆盖。",
                &[UNITS, ISOLATION],
            ),
            Self::Develop => (
                "任务开发 · 按本轮目的应用技能。实现时检查状态建模，排错时追溯根因。仅在明确要求或缺陷有低成本复现路径时采用 TDD。交付改动时给出实测证据。",
                &[DOMAIN, DEBUG, TDD, PROOF],
            ),
            Self::Review => (
                "审查 · 对照任务验收条件、方案和实际变更构造反例，检查下游影响，按文件位置、触发条件和证据说明结论。整体评审时可通过 read_task 核对当前版本的变更文件与验证记录，指出未实测的条件。",
                &[REVIEW, IMPACT, GOAL, UNSLOP],
            ),
            Self::Test => (
                "测试 · 从验收条件推导正反用例，验证真实行为，记录复现步骤、预期和实测结果。",
                &[TEST, PROOF],
            ),
            Self::Accept => (
                "验收核对 · 将验收条件与当前版本的审查结论和测试证据逐项对应，标明过期或缺失的证据。",
                &[PROOF],
            ),
            Self::Archive => (
                "需求归档 · 按任务核对交付版本、审查、测试与验收记录，区分已验证成果和遗留缺口。",
                &[PROOF],
            ),
        }
    }
}

#[derive(Serialize)]
pub struct Guide {
    title: &'static str,
    focus: &'static str,
    skills: &'static [&'static str],
}

#[tauri::command]
pub fn pstack_catalog() -> Vec<Guide> {
    use Stage::*;
    [
        Initial, Product, Technical, Plan, Develop, Review, Test, Accept, Archive,
    ]
    .iter()
    .map(|stage| {
        let (heading, skills) = stage.guidance();
        let (title, focus) = heading.split_once(" · ").unwrap_or((heading, ""));
        Guide {
            title,
            focus,
            skills,
        }
    })
    .collect()
}

pub fn with_guidance(stage: Option<Stage>, prompt: String) -> String {
    let Some(stage) = stage.filter(|_| !prompt.trim().is_empty()) else {
        return prompt;
    };
    let (focus, skills) = stage.guidance();
    let arena = if matches!(stage, Stage::Initial | Stage::Technical | Stage::Review) {
        "\n\nPly2 中的 arena 用法：以当前任务、项目差异及已有提交或 PR 信息明确目标和评判标准。能独立并行时，使用当前可用的 Codex 或 Claude 分别验证候选方案或反例，隔离各自的工作成果。单会话中可逐一比较方案、复现疑点，如实说明验证方式。设计时按同一标准取舍并复核最终方案。评审时重跑复现步骤，合并同一根因，保留所有经证实的问题并列出证据缺口。"
    } else {
        ""
    };
    format!(
        "Ply2 内置 pstack · {focus}\nPly2 已显式选用以下技能，文件头为上游元数据。按各自适用条件使用全文，以本次请求的范围、工具协议和输出格式为准。\n\n{}{arena}\n\n本次请求\n{prompt}",
        skills.join("\n")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_only_the_selected_skills_and_keeps_the_protocol_intact() {
        let cli: serde_json::Value = serde_json::from_str(include_str!(
            "../../scripts/autopilot/pstack-stages.json"
        )).unwrap();
        let input = "只返回 JSON\n{\"input\":\"评审与测试\"}";
        assert_eq!(with_guidance(None, input.into()), input);
        assert_eq!(with_guidance(Some(Stage::Test), " ".into()), " ");
        for (id, expected) in [
            ("initial", vec![GOAL, EXPERIENCE, ARCHITECT, TEST]),
            ("product", vec![GOAL, EXPERIENCE]),
            ("technical", vec![ARCHITECT, FOUNDATION]),
            ("plan", vec![UNITS, ISOLATION]),
            ("develop", vec![DOMAIN, DEBUG, TDD, PROOF]),
            ("review", vec![REVIEW, IMPACT, GOAL, UNSLOP]),
            ("test", vec![TEST, PROOF]),
            ("accept", vec![PROOF]),
            ("archive", vec![PROOF]),
        ] {
            let stage = serde_json::from_value(serde_json::json!(id)).unwrap();
            let names: Vec<_> = expected.iter().map(|skill| {
                skill.lines().find_map(|line| line.strip_prefix("name: ")).unwrap()
            }).collect();
            assert_eq!(cli[id], serde_json::json!(names), "{id}");
            let message = with_guidance(Some(stage), input.into());
            assert!(message.ends_with(input));
            assert_eq!(message.matches("\nname: ").count(), expected.len(), "{id}");
            for skill in expected {
                assert!(message.contains(skill), "{id}");
            }
        }
    }
}
