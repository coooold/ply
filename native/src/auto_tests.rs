pub use crate::runner::Report;
use crate::runner::{self, Diagnostic};
use serde::Deserialize;
use std::{
    collections::HashSet,
    fs, io,
    path::{Path, PathBuf},
    process::Command,
};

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

fn package_suite(root: &Path) -> Result<Option<Suite>, Diagnostic> {
    let source = match fs::read(root.join("package.json")) {
        Ok(source) => source,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(Diagnostic::PackageRead {
                heading: root.display().to_string(),
                detail: error.to_string(),
            })
        }
    };
    let package: Package =
        serde_json::from_slice(&source).map_err(|error| Diagnostic::PackageParse {
            heading: root.display().to_string(),
            detail: error.to_string(),
        })?;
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
    let mut diagnostics = Vec::new();
    let mut failed = false;
    let mut incomplete = roots.is_empty();
    if incomplete {
        diagnostics.push(Diagnostic::NoProjects);
    }

    for root in roots.iter().filter(|root| seen.insert(*root)) {
        let mut suites = Vec::new();
        match package_suite(root) {
            Ok(Some(suite)) => suites.push(suite),
            Ok(None) => {}
            Err(error) => {
                failed = true;
                diagnostics.push(error);
            }
        }
        if root.join("Cargo.toml").is_file() {
            suites.push(Suite::Cargo);
        }
        if suites.is_empty() {
            incomplete = true;
            diagnostics.push(Diagnostic::MissingSuite {
                heading: root.display().to_string(),
            });
        }
        for suite in suites {
            let label = suite.label();
            let heading = format!("{} · {label}", root.display());
            if !runners.contains(&label) {
                runners.push(label);
            }
            match runner::execute(root, &mut suite.command()) {
                Ok(execution) => {
                    let no_passing_cases = suite.reports_no_passing_cases(&execution.stdout);
                    if !execution.status.success() {
                        failed = true;
                    } else if no_passing_cases {
                        incomplete = true;
                    }
                    diagnostics.extend(execution.diagnostics(&heading, no_passing_cases));
                    results.push(format!("{heading}\n{}", execution.command_output()));
                }
                Err(error) => {
                    failed = true;
                    diagnostics.push(Diagnostic::Runner { heading, error });
                }
            }
        }
    }
    Report {
        runner: runners.join(", "),
        passed: !failed && !incomplete,
        output: results.join("\n\n"),
        unavailable: !failed && incomplete,
        diagnostics,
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

        let empty = tempfile::tempdir().unwrap();
        let mixed = run(&[first.path().to_owned(), empty.path().to_owned()]);
        assert!(!mixed.passed && mixed.unavailable, "{mixed:?}");
        assert!(mixed.output.contains("first-suite"), "{mixed:?}");
        assert!(
            !mixed.output.contains(empty.path().to_str().unwrap()),
            "{mixed:?}"
        );
        let json = serde_json::to_value(mixed).unwrap();
        assert_eq!(json["diagnostics"][0]["kind"], "missingSuite");
        assert_eq!(
            json["diagnostics"][0]["heading"],
            empty.path().to_str().unwrap()
        );
    }
}
