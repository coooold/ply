use crate::runner;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Debug, Serialize)]
pub struct Report {
    pub runner: String,
    pub passed: bool,
    pub output: String,
    pub unavailable: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Package {
    package_manager: Option<String>,
    scripts: Option<Scripts>,
}

#[derive(Deserialize)]
struct Scripts {
    test: Option<String>,
}

enum Suite {
    Package {
        manager: &'static str,
        node_harness: bool,
    },
    Cargo,
}

impl Suite {
    fn label(&self) -> String {
        match self {
            Self::Package { manager, .. } => format!("{manager} run test"),
            Self::Cargo => "cargo test --workspace".into(),
        }
    }

    fn command(&self) -> Command {
        match self {
            Self::Package { manager, .. } => {
                let program = if cfg!(windows) && *manager != "bun" {
                    format!("{manager}.cmd")
                } else {
                    manager.to_string()
                };
                let mut command = Command::new(program);
                command.args(["run", "test"]).env("CI", "true");
                command
            }
            Self::Cargo => {
                let mut command = Command::new("cargo");
                command.args(["test", "--workspace", "--color", "never"]);
                command
            }
        }
    }

    fn reports_no_passing_cases(&self, stdout: &str) -> bool {
        match self {
            Self::Cargo => !runner::cargo_has_passing_cases(stdout),
            Self::Package {
                node_harness: true, ..
            } => stdout
                .lines()
                .any(|line| matches!(line.trim(), "# pass 0" | "ℹ pass 0")),
            Self::Package { .. } => false,
        }
    }
}

fn package_suite(root: &Path) -> Result<Option<Suite>, String> {
    let source = match fs::read(root.join("package.json")) {
        Ok(source) => source,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法读取 package.json。{error}")),
    };
    let package: Package = serde_json::from_slice(&source)
        .map_err(|error| format!("package.json 无法解析。{error}"))?;
    let Some(test) = package
        .scripts
        .as_ref()
        .and_then(|scripts| scripts.test.as_deref())
    else {
        return Ok(None);
    };
    let test = test.trim();
    let echo_only = test.split_whitespace().next() == Some("echo")
        && !test.contains(['&', '|', ';', '\n', '`', '$']);
    if matches!(test, "" | ":" | "true" | "exit 0")
        || echo_only
        || test.starts_with("echo \"Error: no test specified\"")
    {
        return Ok(None);
    }

    let managers = [
        ("pnpm", &["pnpm-lock.yaml"][..]),
        ("yarn", &["yarn.lock"][..]),
        ("bun", &["bun.lock", "bun.lockb"][..]),
        ("npm", &["package-lock.json", "npm-shrinkwrap.json"][..]),
    ];
    let configured = package
        .package_manager
        .as_deref()
        .and_then(|declaration| declaration.split_once('@').map(|(name, _)| name));
    let manager = managers
        .iter()
        .find(|(name, _)| Some(*name) == configured)
        .or_else(|| {
            managers
                .iter()
                .find(|(_, locks)| locks.iter().any(|lock| root.join(lock).is_file()))
        })
        .map_or("npm", |(name, _)| *name);

    Ok(Some(Suite::Package {
        manager,
        node_harness: test.starts_with("node --test"),
    }))
}

pub fn run(roots: &[PathBuf]) -> Report {
    let mut seen = HashSet::new();
    let mut runners = Vec::new();
    let mut results = Vec::new();
    let mut failed = false;
    let mut incomplete = roots.is_empty();

    for root in roots.iter().filter(|root| seen.insert(*root)) {
        let mut suites = Vec::new();
        match package_suite(root) {
            Ok(Some(suite)) => suites.push(suite),
            Ok(None) => {}
            Err(error) => {
                failed = true;
                results.push(format!("{}\n{error}", root.display()));
            }
        }
        if root.join("Cargo.toml").is_file() {
            suites.push(Suite::Cargo);
        }
        if suites.is_empty() {
            incomplete = true;
            results.push(format!("{}\n未找到可运行的项目测试。", root.display()));
        }
        for suite in suites {
            let label = suite.label();
            let heading = format!("{} · {label}", root.display());
            if !runners.contains(&label) {
                runners.push(label);
            }
            match runner::execute(root, &mut suite.command()) {
                Ok(execution) => {
                    let output = execution.output();
                    if !execution.status.success() {
                        failed = true;
                    } else if suite.reports_no_passing_cases(&execution.stdout) {
                        incomplete = true;
                        results.push(format!("{heading}\n未检测到实际通过的测试用例。\n{output}"));
                        continue;
                    }
                    results.push(format!("{heading}\n{output}"));
                }
                Err(error) => {
                    failed = true;
                    results.push(format!("{heading}\n{error}"));
                }
            }
        }
    }
    Report {
        runner: if runners.is_empty() {
            "项目测试".into()
        } else {
            runners.join("、")
        },
        passed: !failed && !incomplete,
        output: if results.is_empty() {
            "没有关联的项目目录。".into()
        } else {
            results.join("\n\n")
        },
        unavailable: !failed && incomplete,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node_repository() -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        let git = Command::new(crate::repository::git_program().unwrap())
            .args(["init", "--quiet"])
            .current_dir(root.path())
            .status()
            .unwrap();
        assert!(git.success());
        fs::write(
            root.path().join("package.json"),
            r#"{"scripts":{"test":"node --test"}}"#,
        )
        .unwrap();
        root
    }

    #[test]
    fn executes_package_tests_for_each_project_and_reports_failures() {
        let first = node_repository();
        let second = node_repository();
        for (root, marker) in [(&first, "first-suite"), (&second, "second-suite")] {
            fs::write(
                root.path().join("app.test.cjs"),
                format!("require('node:test')('{marker}',()=>{{}})"),
            )
            .unwrap();
        }
        let roots = [first.path().to_owned(), second.path().to_owned()];
        let report = run(&roots);
        assert!(report.passed && !report.unavailable, "{report:?}");
        assert!(report.output.contains("first-suite"), "{report:?}");
        assert!(report.output.contains("second-suite"), "{report:?}");

        fs::write(
            second.path().join("app.test.cjs"),
            "require('node:test')('failure',()=>{throw Error('second-error')})",
        )
        .unwrap();
        let report = run(&roots);
        assert!(!report.passed && !report.unavailable, "{report:?}");
        assert!(report.output.contains("first-suite"), "{report:?}");
        assert!(report.output.contains("second-error"), "{report:?}");
    }

    #[test]
    fn empty_or_unconfigured_node_suite_does_not_pass() {
        let root = node_repository();
        let roots = [root.path().to_owned()];
        let report = run(&roots);
        assert!(!report.passed && report.unavailable, "{report:?}");
        fs::write(
            root.path().join("package.json"),
            r#"{"scripts":{"test":"echo tests passed"}}"#,
        )
        .unwrap();
        let report = run(&roots);
        assert!(!report.passed && report.unavailable, "{report:?}");
        fs::write(
            root.path().join("package.json"),
            r#"{"scripts":{"test":"echo \"Error: no test specified\" && exit 1"}}"#,
        )
        .unwrap();
        let report = run(&roots);
        assert!(!report.passed && report.unavailable, "{report:?}");
    }

    #[test]
    fn executes_workspace_cargo_tests() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("src")).unwrap();
        fs::write(
            root.path().join("Cargo.toml"),
            "[package]\nname = 'auto-test-probe'\nversion = '0.1.0'\nedition = '2021'\n",
        )
        .unwrap();
        fs::write(
            root.path().join("src/lib.rs"),
            "#[test]\nfn cargo_project_suite() {}\n",
        )
        .unwrap();
        let report = run(&[root.path().to_owned()]);
        assert!(report.passed && !report.unavailable, "{report:?}");
        assert!(report.output.contains("cargo_project_suite"), "{report:?}");
    }
}
