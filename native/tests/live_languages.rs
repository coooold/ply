//! Opt-in integration tests. PLY2_TEST_LANGUAGE_SERVERS can point to an existing installation.
use ply_store::{languages, lsp::LanguageServers};
use std::{env, fs, path::PathBuf};

fn install_root(temp: &tempfile::TempDir, language: &str) -> PathBuf {
    let tools = env::var_os("PLY2_TEST_LANGUAGE_SERVERS")
        .map(PathBuf::from)
        .unwrap_or_else(|| temp.path().join("tools"));
    languages::install(&tools, language).unwrap();
    tools
}

fn position(source: &str, needle: &str) -> (u32, u32) {
    let prefix = &source[..source.rfind(needle).unwrap()];
    let line = prefix.matches('\n').count() as u32;
    let column = prefix.rsplit('\n').next().unwrap().encode_utf16().count() as u32;
    (line, column)
}

fn check(language: &str, file: &str, text: &str, call: &str, definition: &str) {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("示例 project");
    fs::create_dir(&root).unwrap();
    let tools = install_root(&temp, language);
    fs::write(root.join(file), "").unwrap();
    if language == "go" {
        fs::write(root.join("go.mod"), "module example.org/test\n\ngo 1.22\n").unwrap();
    }
    let target = match file {
        "main.ts" => "lib.ts",
        "main.js" => "lib.js",
        _ => file,
    };
    if target != file {
        fs::write(root.join(target), definition).unwrap();
    }
    let servers = LanguageServers::default();
    let (line, column) = position(text, call);
    let results = servers
        .request(&tools, &root, file, text, line, column + 2, "definition")
        .unwrap();
    let (expected_line, expected_column) = position(definition, call);
    assert_eq!(results[0]["path"], target, "{results}");
    assert_eq!(results[0]["line"], expected_line, "{results}");
    assert_eq!(results[0]["character"], expected_column, "{results}");
    let changed = format!("{}{}", &text[..text.rfind(call).unwrap()], &call[..4]);
    let candidates = servers
        .request(
            &tools,
            &root,
            file,
            &changed,
            line,
            column + 4,
            "completion",
        )
        .unwrap();
    let items = candidates
        .as_array()
        .or_else(|| candidates["items"].as_array())
        .unwrap();
    assert!(
        items.iter().any(|item| item["label"]
            .as_str()
            .is_some_and(|label| label.contains(call))),
        "Missing {call} in {:?}",
        items.iter().take(5).collect::<Vec<_>>()
    );
    servers.clear_language(language);
}

#[test]
#[ignore = "uses npm to install TypeScript language server if missing"]
fn javascript_typescript() {
    for file in ["main.js", "main.ts"] {
        check(
            "js",
            file,
            "import { calculate } from './lib'\nconst value = calculate()\n",
            "calculate",
            "export function calculate() { return 1 }\n",
        );
    }
}
#[test]
#[ignore = "uses go install if gopls is missing"]
fn go() {
    let declaration = "package main\nfunc calculate() int { return 1 }\n";
    check(
        "go",
        "main.go",
        &format!("{declaration}func main() {{ _ = calculate() }}\n"),
        "calculate",
        declaration,
    );
}

#[test]
#[ignore = "uses go install if gopls is missing"]
fn go_navigation_across_files() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("workspace");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("go.mod"), "module example.org/test\n\ngo 1.22\n").unwrap();
    let contract = "package demo\ntype Calculator interface { Compute() int }\n";
    let implementation_a =
        "package demo\ntype Alpha struct{}\nfunc (Alpha) Compute() int { return 1 }\n";
    let implementation_b =
        "package demo\ntype Beta struct{}\nfunc (Beta) Compute() int { return 2 }\n";
    let source = "package demo\nfunc use(value Calculator) int { return value.Compute() }\n";
    for (path, text) in [
        ("contract.go", contract),
        ("alpha.go", implementation_a),
        ("beta.go", implementation_b),
        ("source.go", source),
    ] {
        fs::write(root.join(path), text).unwrap();
    }
    let tools = install_root(&temp, "go");
    let servers = LanguageServers::default();
    let request = |symbol, kind| {
        let (line, column) = position(source, symbol);
        servers
            .request(&tools, &root, "source.go", source, line, column + 1, kind)
            .unwrap()
    };
    let target = |path, text, symbol| {
        let (line, character) = position(text, symbol);
        serde_json::json!({ "path": path, "line": line, "character": character })
    };

    let declaration = target("contract.go", contract, "Compute");
    assert_eq!(
        request("Compute", "definition"),
        serde_json::json!([declaration])
    );
    assert_eq!(
        request("Compute", "declaration"),
        serde_json::json!([declaration])
    );
    assert_eq!(
        request("value", "typeDefinition"),
        serde_json::json!([target("contract.go", contract, "Calculator")]),
    );
    let implementations = request("Compute", "implementation");
    let implementations = implementations.as_array().unwrap();
    assert_eq!(implementations.len(), 2, "{implementations:?}");
    assert!(implementations.contains(&target("alpha.go", implementation_a, "Compute")));
    assert!(implementations.contains(&target("beta.go", implementation_b, "Compute")));
    let references = request("Compute", "references");
    let references = references.as_array().unwrap();
    assert!(references.contains(&declaration), "{references:?}");
    assert!(
        references.contains(&target("source.go", source, "Compute")),
        "{references:?}"
    );
}
#[test]
#[ignore = "uses npm to install Intelephense if missing"]
fn php() {
    let declaration = "<?php\nfunction calculate() { return 1; }\n";
    check(
        "php",
        "main.php",
        &format!("{declaration}$value = calculate();\n"),
        "calculate",
        declaration,
    );
}
