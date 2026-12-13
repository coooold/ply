use serde::Serialize;
use std::{path::Path, process::Command};

#[derive(Debug, Serialize)]
pub struct Source {
    project: String,
    path: String,
    branch: String,
    head: String,
    base: String,
    text: String,
}

fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = Command::new("git");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let result = command
        .current_dir(dir)
        .args(args)
        .output()
        .map_err(|e| e.to_string())?;
    if !result.status.success() {
        return Err("请选择有提交记录的 Git 项目中的文件".into());
    }
    String::from_utf8(result.stdout).map_err(|_| "只支持 UTF-8 项目".into())
}

// The caller supplies a path from a native file picker, never from the webview.
pub fn snapshot(path: &Path) -> Result<Source, String> {
    let abs = path.canonicalize().map_err(|e| e.to_string())?;
    let dir = abs.parent().ok_or("请选择文件")?;
    if !abs.is_file() || abs.metadata().map_err(|e| e.to_string())?.len() > 256 * 1024 {
        return Err("请选择 256 KiB 以内的文本文件".into());
    }
    let root = git(dir, &["rev-parse", "--show-toplevel"])?;
    let root = Path::new(root.trim_end())
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let relative = abs
        .strip_prefix(&root)
        .map_err(|e| e.to_string())?
        .to_str()
        .ok_or("文件路径编码错误")?
        .replace('\\', "/");
    let project = root
        .file_name()
        .ok_or("项目名称无效")?
        .to_string_lossy()
        .to_string();
    let head = git(&root, &["rev-parse", "--verify", "HEAD"])?
        .trim()
        .to_owned();
    let branch = git(&root, &["rev-parse", "--abbrev-ref", "HEAD"])?
        .trim()
        .to_owned();
    let object = format!("{head}:{relative}");
    let size = git(&root, &["cat-file", "-s", &object])?
        .trim()
        .parse::<usize>()
        .map_err(|e| e.to_string())?;
    if size > 256 * 1024 {
        return Err("基线文件过大".into());
    }
    let base = git(&root, &["cat-file", "blob", &object])?;
    let text = std::fs::read_to_string(&abs).map_err(|e| e.to_string())?;
    if text.contains('\0') || base.contains('\0') {
        return Err("不支持二进制文件".into());
    }
    Ok(Source {
        project,
        path: relative,
        branch,
        head,
        base,
        text,
    })
}
