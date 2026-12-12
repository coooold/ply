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
    pub passed: bool,
    pub output: String,
}

pub(crate) struct Execution {
    pub status: ExitStatus,
    pub stdout: String,
    stderr: String,
}

impl Execution {
    pub fn output(&self) -> String {
        format!("{}\n{}\n{}", self.status, self.stdout, self.stderr)
    }
}

fn capture(mut reader: impl Read + Send + 'static) -> mpsc::Receiver<String> {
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
        let prefix = if clipped {
            "…已截取最后 32 KiB\n"
        } else {
            ""
        };
        let _ = tx.send(format!("{prefix}{}", String::from_utf8_lossy(&data)));
    });
    rx
}

pub fn run(root: &Path, runner: &str) -> Result<Report, String> {
    let (program, args): (&str, &[&str]) = match runner {
        "node" => ("node", &["--test", "--test-reporter=tap"]),
        "cargo" if root.join("Cargo.toml").is_file() => ("cargo", &["test", "--color", "never"]),
        "cargo" => return Err("根目录缺少 Cargo.toml".into()),
        _ => return Err("不支持此测试框架".into()),
    };
    let execution = execute(root, Command::new(program).args(args))?;
    let ran = match runner {
        "node" => execution.stdout.lines().any(|l| {
            l.trim()
                .strip_prefix("# pass ")
                .is_some_and(|n| n.parse::<u64>().unwrap_or(0) > 0)
        }),
        _ => cargo_has_passing_cases(&execution.stdout),
    };
    let passed = execution.status.success() && ran;
    let output = execution.output();
    Ok(Report {
        passed,
        output: if !ran && execution.status.success() {
            format!("未检测到实际通过的测试用例。\n{output}")
        } else {
            output
        },
    })
}

pub(crate) fn cargo_has_passing_cases(stdout: &str) -> bool {
    stdout.lines().any(|l| {
        l.trim()
            .strip_prefix("test result: ok. ")
            .and_then(|s| s.split_whitespace().next())
            .is_some_and(|n| n.parse::<u64>().unwrap_or(0) > 0)
    })
}

pub(crate) fn execute(root: &Path, cmd: &mut Command) -> Result<Execution, String> {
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
        .map_err(|e| {
            format!(
                "请检查 {} 安装和 PATH。{e}",
                cmd.get_program().to_string_lossy()
            )
        })?;
    let out = capture(child.stdout.take().unwrap());
    let err = capture(child.stderr.take().unwrap());
    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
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
            return Err("测试超过 180 秒，未登记通过".into());
        }
        thread::sleep(Duration::from_millis(60));
    };
    let read = |rx: mpsc::Receiver<String>| {
        rx.recv_timeout(Duration::from_secs(2))
            .map_err(|_| "测试输出读取超时")
    };
    Ok(Execution {
        status,
        stdout: read(out)?,
        stderr: read(err)?,
    })
}

#[test]
fn node_suite_requires_a_passing_case() {
    let root = std::env::temp_dir().join(format!("ply-run-{}", std::process::id()));
    std::fs::create_dir(&root).unwrap();
    assert!(run(&root, "other").is_err());
    assert!(!run(&root, "node").unwrap().passed);
    let file = root.join("smoke.test.cjs");
    for (source, passed) in [
        ("require('node:test')('pass',()=>{})", true),
        (
            "require('node:test')('fail',()=>{throw Error('failed')})",
            false,
        ),
    ] {
        std::fs::write(&file, source).unwrap();
        let report = run(&root, "node").unwrap();
        assert_eq!(report.passed, passed, "{}", report.output);
    }
    std::fs::remove_file(file).unwrap();
    std::fs::remove_dir(root).unwrap();
}
