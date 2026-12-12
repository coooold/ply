//! Opt in with --ignored. Each test uses an authenticated request and temporary Git projects.
use ply_store::{agent, repository::Projects, runner};
use std::{fs, process::Command};

#[test]
#[ignore = "requires a signed-in Codex CLI and uses model quota"]
fn codex_reads_and_edits_both_linked_projects() {
    let temp = tempfile::tempdir().unwrap();
    let mut projects = Projects::default();
    let mut create = |name: &str| {
        let root = temp.path().join(name);
        fs::create_dir(&root).unwrap();
        assert!(Command::new("git")
            .current_dir(&root)
            .args(["init", "-q", "-b", "main"])
            .status()
            .unwrap()
            .success());
        let marker = tempfile::NamedTempFile::new().unwrap();
        let id = marker
            .path()
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .to_owned();
        fs::write(root.join("README.md"), &id).unwrap();
        (projects.authorize(&root).unwrap().root, id)
    };
    let (cwd, first) = create("main app");
    let (other, second) = create("另一个项目");
    let paths: agent::SessionDirectories =
        serde_json::from_value(serde_json::json!({"cwd": cwd, "related": [other]})).unwrap();
    let answer = agent::ask_question(
        "Codex",
        "读取两个项目根目录的 README.md。分别在每个项目的根目录创建 peer.txt，内容为另一个项目 README.md 中的标识符。完成后回复这两个标识符。",
        agent::QuestionOptions {
            model: Some("gpt-6.3-astra"),
            effort: Some("medium"),
            fast: Some(false),
            ..agent::QuestionOptions::default()
        },
        Some(paths.authorize(&projects).unwrap()),
    ).unwrap();
    println!("{answer}");
    assert!(answer.contains(&first) && answer.contains(&second));
    for (root, expected) in [(cwd, second), (other, first)] {
        assert_eq!(
            fs::read_to_string(std::path::Path::new(&root).join("peer.txt"))
                .unwrap()
                .trim(),
            expected
        );
    }
}

#[test]
#[ignore = "requires a signed-in Codex CLI and uses model quota"]
fn codex_repairs_a_failing_checkout() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let git = |args: &[&str]| {
        let result = Command::new("git")
            .args(args)
            .current_dir(root)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        String::from_utf8(result.stdout).unwrap()
    };
    git(&["init", "-b", "main"]);
    let path = "sum.cjs";
    let before = "module.exports = (a, b) => a - b;";
    fs::write(root.join(path), before).unwrap();
    fs::write(
        root.join("sum.test.cjs"),
        r#"const sum = require('./sum.cjs');
const assert = require('node:assert/strict');
const test = require('node:test');
test('positive', () => assert.equal(sum(2, 3), 5));
test('negative', () => assert.equal(sum(2, -3), -1));
"#,
    )
    .unwrap();
    git(&["add", "."]);
    git(&[
        "-c",
        "user.name=Ply2 test",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-m",
        "add regression",
    ]);
    let mut projects = Projects::default();
    let listing = projects.authorize(root).unwrap();
    let file = projects.read(&listing.root, path).unwrap();
    let failed = runner::run(root, "node").unwrap();
    assert!(
        !failed.passed && failed.output.contains("# fail 2"),
        "{}",
        failed.output
    );
    println!("Git HEAD {}. Node baseline: 2 failures.", listing.head);
    let proposed = agent::ask("Codex", &format!(
        "修复加法函数，只把减号改为加号。只输出修改后的完整 JS 文件，保留空格和分号，无解释、无代码围栏。\n{}",file.text
    )).unwrap();
    // Never run unreviewed model-generated code.
    assert_eq!(proposed, "module.exports = (a, b) => a + b;");
    println!("Codex proposed: {proposed}");
    projects
        .write(&listing.root, path, &file.text, &proposed, &file.head)
        .unwrap();
    projects
        .verify(&listing.root, path, &proposed, &file.head)
        .unwrap();
    let result = runner::run(root, "node").unwrap();
    projects
        .verify(&listing.root, path, &proposed, &file.head)
        .unwrap();
    assert!(
        result.passed && result.output.contains("# pass 2"),
        "{}",
        result.output
    );
    println!("{}\n{}", git(&["diff", "--", path]), result.output);
}
