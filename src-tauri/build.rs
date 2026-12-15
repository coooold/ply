use std::{env, fs, path::Path};

// Discover package roots once at build time. Nested SKILL.md files inside a
// package (e.g. test fixtures) are assets, not additional published skills.
fn bundle(dir: &Path, inside: bool, skills: &mut String, files: &mut String) {
    let manifest = dir.join("SKILL.md");
    let package = !inside && manifest.is_file();
    if package {
        let id = dir.file_name().unwrap().to_str().unwrap();
        let path = relative(&manifest);
        skills.push_str(&format!(
            "Builtin {{ id: {id:?}, path: {path:?}, body: include_str!({manifest:?}) }},\n"
        ));
    }
    let mut entries = fs::read_dir(dir)
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        let path = entry.path();
        let kind = entry.file_type().unwrap();
        if kind.is_dir() {
            bundle(&path, inside || package, skills, files);
        } else if kind.is_file() {
            let name = relative(&path);
            #[cfg(unix)]
            let executable = {
                use std::os::unix::fs::PermissionsExt;
                entry.metadata().unwrap().permissions().mode() & 0o111 != 0
            };
            #[cfg(not(unix))]
            let executable = false;
            files.push_str(&format!(
                "({name:?}, include_bytes!({path:?}), {executable}),\n"
            ));
        }
    }
}

fn relative(path: &Path) -> String {
    path.strip_prefix(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
        .unwrap()
        .to_str()
        .unwrap()
        .replace('\\', "/")
}

fn main() {
    println!("cargo:rerun-if-changed=../skills");
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("skills");
    let mut skills = String::new();
    let mut files = String::new();
    bundle(&root, false, &mut skills, &mut files);
    fs::write(Path::new(&env::var_os("OUT_DIR").unwrap()).join("skills.rs"),
        format!("const SKILLS: &[Builtin] = &[{skills}];\nconst FILES: &[(&str, &[u8], bool)] = &[{files}];")).unwrap();
    tauri_build::build()
}
