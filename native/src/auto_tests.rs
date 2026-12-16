pub use crate::runner::Report;
use crate::runner::{self, Diagnostic};
use serde::Deserialize;
#[cfg(unix)]
use std::env;
use std::{
    collections::HashSet,
    fs, io,
    path::{Component, Path, PathBuf},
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

const GO_TEST_ARGS: &[&str] = &["test", "-json", "-count=1"];

enum Suite {
    Package {
        manager: &'static str,
        node_harness: bool,
    },
    Cargo,
    Go(Vec<String>),
    Php(String),
}

impl Suite {
    fn label(&self) -> String {
        match self {
            Self::Package { manager, .. } => format!("{manager} run test"),
            Self::Cargo => "cargo test --workspace".into(),
            Self::Php(path) => format!("php ./{path}"),
            Self::Go(paths) => format!("go {} {}", GO_TEST_ARGS.join(" "), paths.join(" ")),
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
            Self::Php(path) => {
                let mut command = Command::new("php");
                command.arg(format!("./{path}"));
                // Finder-launched builds may not inherit Homebrew's PATH.
                #[cfg(unix)]
                {
                    let mut paths: Vec<_> = env::var_os("PATH")
                        .map(|value| env::split_paths(&value).collect())
                        .unwrap_or_default();
                    paths.extend(
                        ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"].map(PathBuf::from),
                    );
                    if let Ok(path) = env::join_paths(paths) {
                        command.env("PATH", path);
                    }
                }
                command
            }
            Self::Go(paths) => {
                let mut command = Command::new("go");
                command.args(GO_TEST_ARGS).args(paths);
                command
            }
        }
    }

    fn case_detector(&self) -> Option<runner::CaseDetector> {
        match self {
            Self::Go(_) => Some(go_case_passed),
            _ => None,
        }
    }

    fn reports_no_passing_cases(&self, execution: &runner::Execution) -> bool {
        match self {
            Self::Cargo => !runner::cargo_has_passing_cases(&execution.stdout),
            Self::Go(_) => !execution.case_passed,
            Self::Php(_) => !php_succeeded(&execution.stdout),
            Self::Package {
                node_harness: true, ..
            } => execution
                .stdout
                .lines()
                .any(|line| matches!(line.trim(), "# pass 0" | "ℹ pass 0")),
            Self::Package { .. } => false,
        }
    }
}

fn go_case_passed(line: &[u8]) -> bool {
    #[derive(Deserialize)]
    #[serde(rename_all = "PascalCase")]
    struct Event {
        action: String,
        test: Option<String>,
    }

    serde_json::from_slice::<Event>(line).is_ok_and(|event| {
        event.action == "pass" && event.test.is_some_and(|test| !test.is_empty())
    })
}

// PHP repositories with standalone test scripts often print a result count
// rather than using PHPUnit. A definition-only file may exit zero without running any cases.
fn php_counts(line: &str) -> (Option<usize>, Option<usize>) {
    let count = |field: &str| {
        line.split_whitespace()
            .find_map(|word| word.strip_prefix(field))
            .and_then(|count| count.parse().ok())
    };
    (count("passed="), count("failed="))
}

fn php_succeeded(output: &str) -> bool {
    let mut result = None;
    for line in output.lines().map(str::trim) {
        if line.starts_with("RESULT ") {
            result = Some(php_counts(line));
        }
    }
    result.map_or_else(
        || {
            output.lines().map(str::trim).any(|line| {
                line.starts_with("PASS ")
                    || line.starts_with("PASS: ")
                    || line.starts_with("[PASS] ")
                    || line.ends_with(" PASS")
            })
        },
        |(passed, failed)| passed.is_some_and(|count| count > 0) && failed == Some(0),
    )
}

fn php_failed(output: &str) -> bool {
    output.lines().map(str::trim).any(|line| {
        (line.starts_with("RESULT ") && php_counts(line).1.is_some_and(|count| count > 0))
            || line.starts_with("FAIL ")
            || line.starts_with("FAIL: ")
            || line.starts_with("[FAIL] ")
            || line.ends_with(" FAIL")
    })
}

fn php_suite(root: &Path, path: &str) -> Option<Suite> {
    let path_ref = Path::new(path);
    let mut parts = path_ref.components();
    if path.contains('\\') || !parts.clone().all(|part| matches!(part,
        Component::Normal(name) if name.to_str().is_some_and(|text| !text.starts_with('.') && text != "vendor"))) {
        return None;
    }
    if !parts.any(|part| part.as_os_str() == "tests") || !path.ends_with("Test.php") {
        return None;
    }
    let file = root.join(path_ref).canonicalize().ok()?;
    // Resolve symlinks before execution. A linked path must not escape the authorized repository.
    (file.starts_with(root.canonicalize().ok()?) && file.is_file()).then(|| Suite::Php(path.into()))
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
    run_scoped(roots, None, None)
}

pub fn run_scoped(
    roots: &[PathBuf],
    go_tests: Option<&[Vec<String>]>,
    task_paths: Option<&std::collections::HashMap<PathBuf, Vec<String>>>,
) -> Report {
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
        if root.join("go.mod").is_file() {
            match go_tests {
                None => suites.push(Suite::Go(vec!["./...".into()])),
                Some(groups)
                    if !groups.is_empty()
                        && groups.iter().all(|group| {
                            !group.is_empty()
                                && group.iter().all(|path| {
                                    path.starts_with("./")
                                        && !Path::new(path)
                                            .components()
                                            .any(|part| part == std::path::Component::ParentDir)
                                })
                        }) =>
                {
                    suites.extend(groups.iter().cloned().map(Suite::Go))
                }
                Some(_) => {
                    failed = true;
                    results.push("Go 测试范围必须为以 ./ 开头的项目内相对路径。".into());
                }
            }
        }
        if root.join("composer.json").is_file() {
            if let Some(paths) = task_paths.and_then(|paths| paths.get(root)) {
                let mut selected = HashSet::new();
                suites.extend(
                    paths
                        .iter()
                        .filter(|path| selected.insert(*path))
                        .filter_map(|path| php_suite(root, path)),
                );
            }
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
            match runner::execute(root, &mut suite.command(), suite.case_detector()) {
                Ok(execution) => {
                    let no_passing_cases = suite.reports_no_passing_cases(&execution);
                    let reported_failure =
                        matches!(suite, Suite::Php(_)) && php_failed(&execution.stdout);
                    if !execution.status.success() || reported_failure {
                        failed = true;
                    } else if no_passing_cases {
                        incomplete = true;
                    }
                    diagnostics.extend(
                        execution.diagnostics(&heading, no_passing_cases && !reported_failure),
                    );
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

    #[test]
    fn go_requires_a_passing_test_not_a_package_or_a_skipped_case() {
        for line in [
            r#"{"Action":"pass","Package":"orders"}"#,
            r#"{"Action":"skip","Test":"TestOrder"}"#,
            r#"{"Action":"output","Output":"PASS"}"#,
        ] {
            assert!(!go_case_passed(line.as_bytes()), "{line}");
        }
        assert!(go_case_passed(br#"{"Action":"pass","Test":"TestOrder"}"#));
    }

    #[test]
    fn php_requires_a_real_passing_result_and_honors_explicit_failures() {
        assert!(!php_succeeded(""));
        assert!(!php_succeeded("PASS sample\nRESULT passed=0 failed=0"));
        assert!(php_succeeded("RESULT samples=4 passed=4 failed=0"));
        assert!(php_succeeded("PASS ExampleTest (4 assertions)"));
        assert!(php_failed("PASS first\nRESULT passed=1 failed=1"));
    }

    #[test]
    fn php_runs_only_task_scripts_and_does_not_count_empty_or_failing_scripts() {
        let project = tempfile::tempdir().unwrap();
        if Suite::Php("tests/Test.php".into())
            .command()
            .current_dir(project.path())
            .output()
            .is_err()
        {
            return;
        }
        let root = project.path().to_path_buf();
        fs::write(root.join("composer.json"), "{}").unwrap();
        fs::create_dir(root.join("tests")).unwrap();
        fs::write(
            root.join("tests/ScopedTest.php"),
            r#"<?php echo "RESULT passed=1 failed=0\n";"#,
        )
        .unwrap();
        fs::write(root.join("tests/UnrelatedTest.php"), "<?php exit(9);").unwrap();
        fs::write(root.join("tests/EmptyTest.php"), "<?php function test() {}").unwrap();
        fs::write(root.join("tests/TestBase.php"), "<?php exit(10);").unwrap();
        let run = |paths: &[&str]| {
            let scoped = std::collections::HashMap::from([(
                root.clone(),
                paths.iter().map(|path| (*path).into()).collect(),
            )]);
            run_scoped(std::slice::from_ref(&root), None, Some(&scoped))
        };
        let report = run(&[
            "tests/ScopedTest.php",
            "tests/TestBase.php",
            "tests/../tests/UnrelatedTest.php",
        ]);
        assert!(report.passed, "{report:?}");
        assert_eq!(report.runner, "php ./tests/ScopedTest.php");
        let report = run(&["tests/EmptyTest.php"]);
        assert!(report.unavailable && !report.passed, "{report:?}");
        let report = run(&["tests/UnrelatedTest.php"]);
        assert!(!report.unavailable && !report.passed, "{report:?}");
        let report = run(&[]);
        assert!(report.unavailable && !report.passed, "{report:?}");
    }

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
