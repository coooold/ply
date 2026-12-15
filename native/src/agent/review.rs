use super::{QuestionDirectory, QuestionOptions};
use serde_json::json;
use std::process::Command;

pub(super) const CODEX_REVIEWER: &str = include_str!("review.toml");
const REVIEWER: &str = "ply_cr_reviewer";
const DESCRIPTION: &str = "独立代码评审：沿真实调用链核对变更、证据和回归";

impl<'a> QuestionOptions<'a> {
    pub(super) fn with_review_model(self, agent: &str) -> Self {
        if !self.review {
            return self;
        }
        let model = match agent {
            "Codex" => "gpt-6.3-astra",
            "Claude" => "fable",
            _ => return self,
        };
        Self {
            model: Some(model),
            effort: Some("high"),
            fast: None,
            ..self
        }
    }
}

pub(super) fn configure(
    command: &mut Command,
    agent: &str,
    review: bool,
    temporary: Option<&mut QuestionDirectory>,
) -> Result<(), String> {
    if !review {
        return Ok(());
    }
    if agent == "Codex" {
        command.args(["--enable", "multi_agent_v2"]);
        let path = temporary
            .expect("Codex reviewer needs a temporary config")
            .write_codex_reviewer()?
            .to_str()
            .ok_or("代码评审 Agent 配置路径无法编码。")?;
        command
            .arg("-c")
            .arg(format!(
                "agents.{REVIEWER}.description={}",
                json!(DESCRIPTION)
            ))
            .arg("-c")
            .arg(format!("agents.{REVIEWER}.config_file={}", json!(path)));
    } else if agent == "Claude" {
        command.args(["--fallback-model", "opus"]);
        let agents = json!({
            (REVIEWER): {
                "description": DESCRIPTION,
                "prompt": "独立核对本次评审分给你的代码与测试，给主 Agent 回传可定位的证据。",
                "model": "fable",
                "effort": "high",
            }
        });
        command.arg("--agents").arg(agents.to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::question_options;

    #[test]
    fn only_active_review_replaces_the_conversation_model() {
        for (agent, original, strongest) in [
            ("Codex", "gpt-6.2-sol", "gpt-6.3-astra"),
            ("Claude", "sonnet", "fable"),
        ] {
            for review in [false, true] {
                let options = QuestionOptions {
                    model: Some(original),
                    effort: Some("medium"),
                    fast: Some(true),
                    review,
                    ..Default::default()
                }
                .with_review_model(agent);
                let args = question_options(agent, &options).unwrap();
                assert_eq!(
                    &args[..2],
                    &["--model", if review { strongest } else { original }]
                );
                assert!(args
                    .iter()
                    .any(|arg| arg.contains(if review { "high" } else { "medium" })));
                assert_eq!(options.fast, (!review).then_some(true));
            }
        }
    }

    #[test]
    fn review_specialists_are_registered_with_provider_native_cli_arguments() {
        let mut directory = QuestionDirectory::new().unwrap();
        let mut codex = Command::new("codex");
        configure(&mut codex, "Codex", true, Some(&mut directory)).unwrap();
        let args: Vec<_> = codex.get_args().map(|arg| arg.to_str().unwrap()).collect();
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--enable", "multi_agent_v2"]));
        let file: String = serde_json::from_str(
            args.iter()
                .find_map(|arg| arg.strip_prefix("agents.ply_cr_reviewer.config_file="))
                .unwrap(),
        )
        .unwrap();
        let reviewer = std::fs::read_to_string(file).unwrap();
        assert!(reviewer.contains("model = \"gpt-6.3-astra\""));
        assert!(reviewer.contains("model_reasoning_effort = \"high\""));

        let mut claude = Command::new("claude");
        configure(&mut claude, "Claude", true, None).unwrap();
        let args: Vec<_> = claude.get_args().map(|arg| arg.to_str().unwrap()).collect();
        assert_eq!(&args[..3], &["--fallback-model", "opus", "--agents"]);
        let role: serde_json::Value = serde_json::from_str(args[3]).unwrap();
        assert_eq!(role["ply_cr_reviewer"]["model"], "fable");
        assert_eq!(role["ply_cr_reviewer"]["effort"], "high");
    }
}
