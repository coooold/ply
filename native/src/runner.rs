//! Fixed test harnesses only. Running project tests executes trusted local code.
use serde::Serialize;
use std::{
    io::Read,
    path::Path,
    process::{Command, ExitStatus, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[derive(Serialize, Debug)]
pub struct Report {
    pub runner: String,
    pub passed: bool,
    pub output: String,
    pub unavailable: bool,
    pub(crate) diagnostics: Vec<Diagnostic>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Diagnostic {
    NoProjects,
    MissingSuite {
        heading: String,
    },
    MissingCargoManifest {
        heading: String,
    },
    NoPassingCases {
        heading: String,
    },
    OutputClipped {
        heading: String,
    },
    PackageRead {
        heading: String,
        detail: String,
    },
    PackageParse {
        heading: String,
        detail: String,
    },
    Runner {
        heading: String,
        error: ExecutionError,
    },
}

pub(crate) struct Execution {
    pub status: ExitStatus,
    pub stdout: String,
    stderr: String,
    stdout_clipped: bool,
    stderr_clipped: bool,
}

impl Execution {
    pub fn command_output(&self) -> String {
        format!("{}\n{}\n{}", self.status, self.stdout, self.stderr)
    }

    pub fn diagnostics(&self, heading: &str, no_passing_cases: bool) -> Vec<Diagnostic> {
        let mut diagnostics = Vec::new();
        if self.status.success() && no_passing_cases {
            diagnostics.push(Diagnostic::NoPassingCases {
                heading: heading.into(),
            });
        }
        if self.stdout_clipped || self.stderr_clipped {
            diagnostics.push(Diagnostic::OutputClipped {
                heading: heading.into(),
            });
        }
        diagnostics
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ExecutionError {
    Start { program: String, detail: String },
    Wait { detail: String },
    Timeout,
    OutputTimeout,
}

fn capture(mut reader: impl Read + Send + 'static) -> mpsc::Receiver<(String, bool)> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut data = Vec::new();
        let mut buf = [0u8; 4096];
        let mut clipped = false;
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            data.extend_from_slice(&buf[..n]);
            if data.len() > 32 * 1024 {
                data.drain(..data.len() - 32 * 1024);
                clipped = true;
            }
        }
        let _ = tx.send((String::from_utf8_lossy(&data).into_owned(), clipped));
    });
    rx
}

pub fn run(root: &Path, runner: &str) -> Result<Report, String> {
    let heading = format!("{} · {runner}", root.display());
    let mut report = Report {
        runner: runner.into(),
        passed: false,
        output: String::new(),
        unavailable: false,
        diagnostics: Vec::new(),
    };
    let (program, args): (&str, &[&str]) = match runner {
        "node" => ("node", &["--test", "--test-reporter=tap"]),
        "cargo" if root.join("Cargo.toml").is_file() => ("cargo", &["test", "--color", "never"]),
        "cargo" => {
            report.unavailable = true;
            report
                .diagnostics
                .push(Diagnostic::MissingCargoManifest { heading });
            return Ok(report);
        }
        _ => return Err("不支持此测试框架".into()),
    };
    let execution = match execute(root, Command::new(program).args(args)) {
        Ok(execution) => execution,
        Err(error) => {
            report
                .diagnostics
                .push(Diagnostic::Runner { heading, error });
            return Ok(report);
        }
    };
    let ran = match runner {
        "node" => execution.stdout.lines().any(|l| {
            l.trim()
                .strip_prefix("# pass ")
                .is_some_and(|n| n.parse::<u64>().unwrap_or(0) > 0)
        }),
        _ => cargo_has_passing_cases(&execution.stdout),
    };
    report.passed = execution.status.success() && ran;
    report.output = execution.command_output();
    report.diagnostics = execution.diagnostics(&heading, !ran);
    Ok(report)
}

pub(crate) fn cargo_has_passing_cases(stdout: &str) -> bool {
    stdout.lines().any(|l| {
        l.trim()
            .strip_prefix("test result: ok. ")
            .and_then(|s| s.split_whitespace().next())
            .is_some_and(|n| n.parse::<u64>().unwrap_or(0) > 0)
    })
}

pub(crate) fn execute(root: &Path, cmd: &mut Command) -> Result<Execution, ExecutionError> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| ExecutionError::Start {
            program: cmd.get_program().to_string_lossy().into_owned(),
            detail: e.to_string(),
        })?;
    let out = capture(child.stdout.take().unwrap());
    let err = capture(child.stderr.take().unwrap());
    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| ExecutionError::Wait {
            detail: e.to_string(),
        })? {
            break s;
        }
        if start.elapsed() > Duration::from_secs(180) {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                let _ = Command::new("taskkill.exe")
                    .creation_flags(0x08000000)
                    .args(["/T", "/F", "/PID", &child.id().to_string()])
                    .output();
            }
            #[cfg(unix)]
            let _ = Command::new("/bin/kill")
                .args(["-KILL", "--", &format!("-{}", child.id())])
                .output();
            let _ = child.kill();
            let _ = child.wait();
            return Err(ExecutionError::Timeout);
        }
        thread::sleep(Duration::from_millis(60));
    };
    let read = |rx: mpsc::Receiver<_>| {
        rx.recv_timeout(Duration::from_secs(2))
            .map_err(|_| ExecutionError::OutputTimeout)
    };
    let (stdout, stdout_clipped) = read(out)?;
    let (stderr, stderr_clipped) = read(err)?;
    Ok(Execution {
        status,
        stdout,
        stderr,
        stdout_clipped,
        stderr_clipped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explicit_node_reports_no_passing_cases_separately_from_command_output() {
        let root = tempfile::tempdir().unwrap();
        let report = run(root.path(), "node").unwrap();
        assert!(!report.passed);
        assert!(report.output.contains("# pass 0"), "{report:?}");
        assert!(!report.output.contains("未检测到实际通过的测试用例。"));
        assert_eq!(
            serde_json::to_value(report).unwrap()["diagnostics"][0]["kind"],
            "noPassingCases"
        );
    }
}
