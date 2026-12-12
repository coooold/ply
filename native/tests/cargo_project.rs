use ply_store::runner;
use std::fs;

#[test]
fn cargo_requires_a_successful_test_in_the_current_project() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path();
    fs::write(
        dir.join("Cargo.toml"),
        "[package]\nname = \"ply_fixture\"\nversion = \"0.0.1\"\nedition = \"2021\"\n[lib]\npath = \"lib.rs\"\n",
    ).unwrap();
    for (test, expected) in [
        ("", false),
        ("#[test] fn check() { assert_eq!(2 + 3, 6); }", false),
        ("#[test] fn check() { assert_eq!(2 + 3, 5); }", true),
    ] {
        fs::write(dir.join("lib.rs"), test).unwrap();
        let result = runner::run(dir, "cargo").unwrap();
        assert_eq!(result.passed, expected, "{}", result.output);
        if !test.is_empty() {
            assert!(
                result.output.contains("test check ..."),
                "{}",
                result.output
            );
        }
    }
}
