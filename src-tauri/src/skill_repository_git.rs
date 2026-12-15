use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    env, fs,
    io::{Read, Write},
    net::Ipv6Addr,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const MAX_FILE: usize = 512 * 1024;
const MAX_ASSETS: usize = 256 * 1024 * 1024;
const MAX_TREE: usize = 4 * 1024 * 1024;
const MAX_SKILLS: usize = 128;
// Skill bundles can include substantial shared assets, not just manifests.
const TIMEOUT: Duration = Duration::from_secs(75);
const FETCH: &[&str] = &[
    "fetch",
    "--depth=1",
    "--filter=blob:limit=16777217",
    "--no-tags",
    "--no-recurse-submodules",
    "--",
];
const INVALID_URL: &str = "请输入有效的 SSH 或 HTTPS Git 地址，不要在地址中填写凭据。";
const GIT_ERROR: &str = "无法读取 Skill 仓库，请检查地址、网络和 Git 凭据。";
const TIMEOUT_ERROR: &str = "更新 Skill 仓库超时。";
const SIZE_ERROR: &str = "Skill 仓库包含过多文件或文件太大。";
const BLOB_ERROR: &str = "Skill 仓库中的 SKILL.md 必须是 UTF-8 的普通 Markdown 文件。";

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct RepositorySkill {
    pub id: String,
    // Legacy snapshots contain only an inline body.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub content: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub description: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<PathBuf>,
}

pub fn normalize_url(input: &str) -> Result<String, String> {
    fn user(value: &str) -> bool {
        value.len() <= 64
            && value
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
            && value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    }
    fn host(value: &str) -> bool {
        if let Some(ip) = value.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            return ip.parse::<Ipv6Addr>().is_ok();
        }
        !value.is_empty()
            && value.split('.').all(|part| {
                part.as_bytes()
                    .first()
                    .is_some_and(u8::is_ascii_alphanumeric)
                    && part
                        .as_bytes()
                        .last()
                        .is_some_and(u8::is_ascii_alphanumeric)
                    && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
            })
    }
    fn authority(value: &str, ssh: bool, allow_port: bool) -> bool {
        let server = match value.split_once('@') {
            Some((name, server)) if ssh && user(name) => server,
            Some(_) => return false,
            None => value,
        };
        let (name, suffix) = if server.starts_with('[') {
            let Some(end) = server.find(']') else {
                return false;
            };
            server.split_at(end + 1)
        } else {
            server.split_at(server.find(':').unwrap_or(server.len()))
        };
        host(name)
            && (suffix.is_empty()
                || (allow_port
                    && suffix.strip_prefix(':').is_some_and(|port| {
                        port.bytes().all(|c| c.is_ascii_digit())
                            && port.parse::<u16>().is_ok_and(|port| port > 0)
                    })))
    }
    fn path(value: &str) -> bool {
        value.split('/').all(|part| {
            part.as_bytes()
                .first()
                .is_some_and(|c| c.is_ascii_alphanumeric() || b"._~".contains(c))
                && part != "."
                && part != ".."
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._~-".contains(&c))
        })
    }

    let value = input.trim();
    if value.is_empty() {
        return Ok(String::new());
    }
    if value.len() > 2048 || !value.bytes().all(|c| (b'!'..=b'~').contains(&c)) {
        return Err(INVALID_URL.into());
    }
    let valid = if let Some((scheme, rest)) = value.split_once("://") {
        matches!(scheme, "ssh" | "https")
            && rest.split_once('/').is_some_and(|(server, repo)| {
                authority(server, scheme == "ssh", true) && path(repo)
            })
    } else {
        // In scp syntax an IPv6 host's colons are inside square brackets.
        let offset = value.find(']').map_or(0, |at| at + 1);
        value[offset..].find(':').is_some_and(|at| {
            let (server, repo) = value.split_at(offset + at);
            !matches!(
                server.to_ascii_lowercase().as_str(),
                "ext" | "file" | "git" | "http" | "https" | "ssh"
            ) && authority(server, true, false)
                && path(repo[1..].strip_prefix('/').unwrap_or(&repo[1..]))
        })
    };
    if valid {
        Ok(value.into())
    } else {
        Err(INVALID_URL.into())
    }
}

pub fn fetch(url: &str, files: &Path) -> Result<Vec<RepositorySkill>, String> {
    let normalized = normalize_url(url)?;
    if normalized.is_empty() {
        return Ok(Vec::new());
    }
    let directory = tempfile::tempdir().map_err(|_| GIT_ERROR)?;
    let deadline = Instant::now() + TIMEOUT;
    git(
        directory.path(),
        &["init", "--bare", "--template="],
        deadline,
        4096,
    )?;
    let args = [FETCH, &[normalized.as_str(), "HEAD"]].concat();
    git(directory.path(), &args, deadline, 4096)?;
    read_tree(directory.path(), "FETCH_HEAD", files, deadline)
}

fn valid_id(id: &str) -> bool {
    id.len() <= 64
        && id.split('-').all(|segment| {
            !segment.is_empty()
                && segment
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}

fn manifest(text: &str) -> Option<(&str, &str)> {
    let mut lines = text.trim_start_matches('\u{feff}').lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return None;
    }
    let mut name = None;
    let mut description = None;
    while let Some(line) = lines.next() {
        if line.trim_end() == "---" {
            let id = name?;
            return (valid_id(id) && lines.any(|line| !line.trim().is_empty()))
                .then_some((id, description?));
        }
        if let Some(value) = line.strip_prefix("name:") {
            name = Some(value.trim().trim_matches(['\'', '"']));
        }
        if let Some(value) = line.strip_prefix("description:") {
            let value = value.trim().trim_matches(['\'', '"']);
            let value = if value.starts_with(['|', '>']) {
                lines.next().filter(|line| line.starts_with(' '))?.trim()
            } else {
                value
            };
            if !value.is_empty() {
                description = Some(value);
            }
        }
    }
    None
}

fn skill_layout(path: &str) -> Option<(u8, Option<&str>)> {
    match path.split('/').collect::<Vec<_>>().as_slice() {
        ["skills", id, "SKILL.md"] => Some((0, Some(id))),
        ["plugins", _, "skills", _, "SKILL.md"] | ["plugins", _, "SKILL.md"] => Some((1, None)),
        ["SKILL.md"] => Some((2, None)),
        [_, "SKILL.md"] => Some((3, None)),
        _ => None,
    }
}

fn read_tree(
    directory: &Path,
    revision: &str,
    files: &Path,
    deadline: Instant,
) -> Result<Vec<RepositorySkill>, String> {
    let bytes = git(
        directory,
        &["rev-parse", "--verify", revision],
        deadline,
        128,
    )?;
    let version = std::str::from_utf8(&bytes).map_err(|_| GIT_ERROR)?.trim();
    if !matches!(version.len(), 40 | 64) || !version.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(GIT_ERROR.into());
    }
    let listing = git(directory, &["ls-tree", "-rzl", version], deadline, MAX_TREE)?;
    let mut manifests = Vec::new();
    let mut checkout = Vec::new();
    let mut used = 0usize;
    for record in listing.split(|b| *b == 0) {
        let Some((metadata, path)) = std::str::from_utf8(record)
            .ok()
            .and_then(|record| record.split_once('\t'))
        else {
            continue;
        };
        let mut fields = metadata.split_whitespace();
        let (Some("100644" | "100755"), Some("blob"), Some(_), Some(bytes)) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            // No symlinks or submodule checkout.
            continue;
        };
        let layout = skill_layout(path);
        let Ok(size) = bytes.parse::<usize>() else {
            if layout.is_some() {
                return Err(SIZE_ERROR.into());
            }
            // A blob above the fetch limit is not an available asset.
            continue;
        };
        used = used.saturating_add(size);
        if used > MAX_ASSETS {
            return Err(SIZE_ERROR.into());
        }
        checkout.extend_from_slice(path.as_bytes());
        checkout.push(0);
        if let Some((priority, expected_id)) = layout {
            if size == 0 || size > MAX_FILE || manifests.len() == MAX_SKILLS {
                return Err(SIZE_ERROR.into());
            }
            manifests.push((priority, expected_id, path));
        }
    }
    if manifests.is_empty() {
        return Ok(Vec::new());
    }
    let root = files.join(version);
    if !root.is_dir() {
        fs::create_dir_all(files).map_err(|_| GIT_ERROR)?;
        let staging = tempfile::tempdir_in(files).map_err(|_| GIT_ERROR)?;
        let path = staging.path().to_str().ok_or(GIT_ERROR)?;
        // Checkout from the index rather than clone hooks, setup scripts, or
        // hand-copying files. Git preserves executable mode and directory structure.
        let path = if cfg!(windows) {
            path.replace('\\', "/")
        } else {
            path.to_owned()
        };
        git(directory, &["read-tree", version], deadline, 4096)?;
        git_with_input(
            directory,
            &[
                &format!("--work-tree={path}"),
                "checkout-index",
                "--stdin",
                "-z",
                &format!("--prefix={path}/"),
            ],
            deadline,
            4096,
            Some(checkout),
        )?;
        if fs::rename(staging.path(), &root).is_err() && !root.is_dir() {
            return Err(GIT_ERROR.into());
        }
    }

    manifests.sort_by_key(|(priority, _, path)| (*priority, *path));
    let mut skills = BTreeMap::new();
    for (_, expected_id, relative) in manifests {
        let path = root.join(relative);
        let text = fs::read_to_string(&path).map_err(|_| BLOB_ERROR)?;
        if text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
        {
            return Err(BLOB_ERROR.into());
        }
        let Some((id, description)) = manifest(&text) else {
            return Err("SKILL.md 须包含有效的 name、description 和正文。".into());
        };
        if expected_id.is_some_and(|expected| id != expected) {
            return Err("skills 下 SKILL.md 的 name 须与目录名一致。".into());
        }
        let skill_root = path.parent().map(Path::to_owned);
        skills
            .entry(id.to_owned())
            .or_insert_with(|| RepositorySkill {
                id: id.into(),
                description: description.chars().take(512).collect(),
                content: String::new(),
                path: Some(path),
                root: skill_root,
            });
    }
    Ok(skills.into_values().collect())
}

fn git(
    directory: &Path,
    args: &[&str],
    deadline: Instant,
    limit: usize,
) -> Result<Vec<u8>, String> {
    git_with_input(directory, args, deadline, limit, None)
}

fn git_with_input(
    directory: &Path,
    args: &[&str],
    deadline: Instant,
    limit: usize,
    input: Option<Vec<u8>>,
) -> Result<Vec<u8>, String> {
    const SSH: &str = "ssh -oBatchMode=yes -oStrictHostKeyChecking=yes -oConnectTimeout=8 -oForwardAgent=no -oPermitLocalCommand=no -oClearAllForwardings=yes";
    if Instant::now() >= deadline {
        return Err(TIMEOUT_ERROR.into());
    }
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let mut command = Command::new("git");
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    for (key, _) in env::vars_os() {
        if key
            .to_string_lossy()
            .to_ascii_uppercase()
            .starts_with("GIT_")
        {
            command.env_remove(key);
        }
    }
    let mut child = command
        .args([
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.https.allow=always",
            "-c",
            "protocol.ssh.allow=always",
            "-c",
            "http.followRedirects=false",
            "-c",
            "http.lowSpeedLimit=1",
            "-c",
            "http.lowSpeedTime=8",
            "-c",
            "maintenance.auto=false",
            "-c",
            "gc.auto=0",
            "-c",
            "transfer.fsckObjects=true",
            "-c",
            "core.autocrlf=false",
            "-c",
            &format!("core.hooksPath={null}"),
        ])
        .args(args)
        .envs([
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_CONFIG_GLOBAL", null),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GIT_ASKPASS", null),
            ("GIT_NO_LAZY_FETCH", "1"),
            ("GIT_NO_REPLACE_OBJECTS", "1"),
            ("GIT_SSH_COMMAND", SSH),
            ("SSH_ASKPASS_REQUIRE", "never"),
            ("LC_ALL", "C"),
        ])
        .current_dir(directory)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| GIT_ERROR)?;
    if let Some(input) = input {
        let mut stdin = child.stdin.take().expect("stdin is piped");
        thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
    }
    let mut stdout = child
        .stdout
        .take()
        .expect("stdout is piped")
        .take((limit + 1) as u64);
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = send.send(stdout.read_to_end(&mut bytes).map(|_| bytes));
    });
    let mut bytes = None;
    loop {
        if let Ok(result) = receive.try_recv() {
            let Ok(output) = result else {
                stop(&mut child);
                return Err(GIT_ERROR.into());
            };
            if output.len() > limit {
                stop(&mut child);
                return Err(SIZE_ERROR.into());
            }
            bytes = Some(output);
        }
        match child.try_wait() {
            Ok(Some(status)) if status.success() => {
                return if let Some(output) = bytes {
                    Ok(output)
                } else {
                    let output = receive
                        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
                        .map_err(|_| TIMEOUT_ERROR)?
                        .map_err(|_| GIT_ERROR)?;
                    if output.len() > limit {
                        Err(SIZE_ERROR.into())
                    } else {
                        Ok(output)
                    }
                };
            }
            Ok(Some(_)) => return Err(GIT_ERROR.into()),
            Ok(None) => (),
            Err(_) => {
                stop(&mut child);
                return Err(GIT_ERROR.into());
            }
        }
        if Instant::now() >= deadline {
            stop(&mut child);
            return Err(TIMEOUT_ERROR.into());
        }
        thread::sleep(Duration::from_millis(20));
    }
}

fn stop(child: &mut Child) {
    #[cfg(unix)]
    let _ = Command::new("/bin/kill")
        .args(["-KILL", "--", &format!("-{}", child.id())])
        .output();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill.exe")
            .creation_flags(0x08000000)
            .args(["/T", "/F", "/PID", &child.id().to_string()])
            .output();
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn requires_ssh_or_https_and_rejects_git_options_and_embedded_credentials() {
        for (input, expected) in [
            ("  ", ""),
            (
                "  git@example.com:team/skills.git  ",
                "git@example.com:team/skills.git",
            ),
            (
                "https://example.com/team/skills.git",
                "https://example.com/team/skills.git",
            ),
            (
                "ssh://deployer@[::1]:2222/team/skills.git",
                "ssh://deployer@[::1]:2222/team/skills.git",
            ),
        ] {
            assert_eq!(normalize_url(input).as_deref(), Ok(expected));
        }
        for malformed in [
            "https://user:pass@example.com/team/skills.git",
            "file:///team/skills",
            "git@example.com:../skills",
            "ext::helper",
            "-option:skills",
            "ssh://user:pass@example.com/skills",
            "git@example.com:skills;extra",
            "https://example.com:65536/skills",
        ] {
            assert!(normalize_url(malformed).is_err(), "{malformed}");
        }
    }

    #[test]
    fn materializes_committed_skill_layouts_and_executable_assets_then_reflects_removal() {
        let directory = tempfile::tempdir().unwrap();
        let checkout = directory.path().join("source");
        fs::create_dir(&checkout).unwrap();
        let root = checkout.as_path();
        let deadline = Instant::now() + TIMEOUT;
        let git = |args: &[&str]| super::git(root, args, deadline, 4096).unwrap();
        git(&["init", "--template="]);
        git(&["config", "uploadpack.allowFilter", "true"]);

        // Like the default branch of ply-skills, the catalog is larger than
        // 64 KiB even though each of its Markdown blobs fits the per-file limit.
        let manifest = format!(
            "---\nname: useful\ndescription: Fixture description\n---\n\n{}",
            "技能正文。\n".repeat(2700)
        );
        let second = format!(
            "---\nname: additional\ndisplay-name: 附加技能\ndescription: Another skill\n---\n\n{}",
            "Additional guidance.\n".repeat(2000)
        );
        fs::create_dir_all(root.join("skills/additional")).unwrap();
        fs::write(root.join("skills/additional/SKILL.md"), &second).unwrap();
        fs::create_dir_all(root.join("skills/useful/references")).unwrap();
        fs::write(root.join("skills/useful/SKILL.md"), &manifest).unwrap();
        fs::create_dir_all(root.join("skills/useful/tests/fixture")).unwrap();
        fs::write(
            root.join("skills/useful/tests/fixture/SKILL.md"),
            "Not part of the published skill.",
        )
        .unwrap();
        fs::write(
            root.join("skills/useful/references/guide.md"),
            "Extra information.",
        )
        .unwrap();
        fs::create_dir_all(root.join("ply-review-report/bin")).unwrap();
        fs::create_dir_all(root.join("ply-review-report/references")).unwrap();
        fs::create_dir_all(root.join("plugins/visual-explainer/kit")).unwrap();
        fs::create_dir_all(root.join("plugins/extensions/skills/audit")).unwrap();
        fs::create_dir_all(root.join("bin")).unwrap();
        for (path, id) in [
            ("SKILL.md", "bundle"),
            ("plugins/visual-explainer/SKILL.md", "visual-explainer"),
            ("plugins/extensions/skills/audit/SKILL.md", "audit"),
        ] {
            fs::write(
                root.join(path),
                format!("---\nname: {id}\ndescription: {id} description\n---\n\n{id} guidance\n"),
            )
            .unwrap();
        }
        let review_files: [(&str, &[u8]); 4] = [
            (
                "SKILL.md",
                include_bytes!("../../skills/ply-review-report/SKILL.md"),
            ),
            (
                "bin/review-scope.mjs",
                include_bytes!("../../skills/ply-review-report/bin/review-scope.mjs"),
            ),
            (
                "references/deep-review.md",
                include_bytes!("../../skills/ply-review-report/references/deep-review.md"),
            ),
            (
                "references/visual-review.md",
                include_bytes!("../../skills/ply-review-report/references/visual-review.md"),
            ),
        ];
        for (relative, content) in review_files {
            fs::write(root.join("ply-review-report").join(relative), content).unwrap();
        }
        fs::write(
            root.join("plugins/visual-explainer/kit/figure.bin"),
            [0, 1, 255],
        )
        .unwrap();
        fs::write(
            root.join("bin/review-helper"),
            "#!/bin/sh\ncat \"$(dirname \"$0\")/../ply-review-report/references/deep-review.md\"\n",
        )
        .unwrap();
        fs::write(
            root.join("skills/useful/references/script.sh"),
            "echo not-a-skill",
        )
        .unwrap();
        fs::write(
            root.join("skills/useful/references/target"),
            "Outside guidance.",
        )
        .unwrap();
        git(&["add", "--all"]);
        git(&["update-index", "--chmod=+x", "bin/review-helper"]);
        git(&[
            "update-index",
            "--chmod=+x",
            "ply-review-report/bin/review-scope.mjs",
        ]);
        let oid = git(&["hash-object", "-w", "skills/useful/references/target"]);
        let symlink = format!(
            "120000,{},skills/useful/references/link.md",
            std::str::from_utf8(&oid).unwrap().trim()
        );
        git(&["update-index", "--add", "--cacheinfo", &symlink]);
        git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-m",
            "skills",
        ]);

        // Reading from the target tree must not pick up an edited or generated worktree file.
        fs::write(root.join("skills/useful/SKILL.md"), "Not committed.").unwrap();
        fs::write(root.join("notes.md"), "Untracked review input.").unwrap();
        let bare = tempfile::tempdir().unwrap();
        let bare = bare.path();
        let checkout = |args: &[&str]| super::git(bare, args, deadline, 4096).unwrap();
        checkout(&["init", "--bare", "--template="]);
        let path = root.to_str().unwrap().replace('\\', "/");
        let url = format!(
            "file://{}{path}",
            if path.starts_with('/') { "" } else { "/" }
        );
        let fetch_fixture = || {
            checkout(
                &[
                    &["-c", "protocol.file.allow=always"],
                    FETCH,
                    &[&url, "HEAD"],
                ]
                .concat(),
            );
        };
        fetch_fixture();
        let files = directory.path().join("cached");
        let skills = read_tree(bare, "FETCH_HEAD", &files, deadline).unwrap();
        assert_eq!(
            skills
                .iter()
                .map(|skill| skill.id.as_str())
                .collect::<Vec<_>>(),
            [
                "additional",
                "audit",
                "bundle",
                "ply-review-report",
                "useful",
                "visual-explainer"
            ]
        );
        let useful = skills.iter().find(|skill| skill.id == "useful").unwrap();
        let useful_root = useful.root.as_ref().unwrap();
        let cached = useful_root.parent().unwrap().parent().unwrap();
        assert!(useful_root.is_absolute() && useful.content.is_empty());
        assert_eq!(useful.path.as_ref().unwrap(), &useful_root.join("SKILL.md"));
        assert_eq!(
            fs::read_to_string(useful.path.as_ref().unwrap()).unwrap(),
            manifest
        );
        assert_eq!(
            fs::read_to_string(useful_root.join("references/guide.md")).unwrap(),
            "Extra information."
        );
        assert!(!useful_root.join("references/link.md").exists());
        assert_eq!(
            fs::read(cached.join("plugins/visual-explainer/kit/figure.bin")).unwrap(),
            [0, 1, 255]
        );
        let review = skills
            .iter()
            .find(|skill| skill.id == "ply-review-report")
            .unwrap();
        let review_root = review.root.as_ref().unwrap();
        assert_eq!(review_root, &cached.join("ply-review-report"));
        assert_eq!(review.path.as_ref().unwrap(), &review_root.join("SKILL.md"));
        for (relative, committed) in review_files {
            assert_eq!(fs::read(review_root.join(relative)).unwrap(), committed);
        }
        let result = Command::new("node")
            .arg(review_root.join("bin/review-scope.mjs"))
            .arg(root)
            .arg("HEAD")
            .current_dir(directory.path())
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let report = String::from_utf8(result.stdout).unwrap();
        assert!(report
            .lines()
            .any(|line| line == "M \"skills/useful/SKILL.md\""));
        assert!(report.lines().any(|line| line == "? \"notes.md\""));
        #[cfg(unix)]
        {
            let result = Command::new(cached.join("bin/review-helper"))
                .current_dir(directory.path())
                .output()
                .unwrap();
            assert!(result.status.success());
            assert_eq!(result.stdout, review_files[2].1);
        }
        git(&[
            "rm",
            "-rf",
            "--cached",
            "skills",
            "ply-review-report",
            "plugins",
            "SKILL.md",
        ]);
        git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-m",
            "remove",
        ]);
        fetch_fixture();
        assert!(read_tree(bare, "FETCH_HEAD", &files, deadline)
            .unwrap()
            .is_empty());
        assert!(
            review_root.join("SKILL.md").is_file(),
            "active sessions keep the reviewed revision"
        );
    }
}
