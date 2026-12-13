use super::*;
use cap_fs_ext::DirExt;
use cap_std::fs::Permissions;
use cap_tempfile::TempDir;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileState {
    present: bool,
    text: String,
    version: Option<String>,
    bytes: Option<String>,
    #[serde(default)]
    from_head: bool,
}

#[derive(Deserialize)]
pub struct RestoreFile {
    pub root: String,
    path: String,
    head: String,
    branch: String,
    expected: FileState,
    restore: FileState,
}

#[derive(Clone)]
struct Contents {
    bytes: Vec<u8>,
    permissions: Permissions,
}

type CreatedDirs = Vec<(Dir, String)>;

fn open_parent(
    root: &Dir,
    path: &str,
    create: Option<&mut CreatedDirs>,
) -> Result<Option<Dir>, String> {
    relative_path(path)?;
    if path
        .split('/')
        .any(|part| !crate::repository::safe_component(part))
    {
        return Err("文件路径无效".into());
    }
    let mut dir = root.try_clone().map_err(io_error)?;
    let Some((parent, _)) = path.rsplit_once('/') else {
        return Ok(Some(dir));
    };
    let mut create = create;
    for component in parent.split('/') {
        dir = match dir.open_dir_nofollow(component) {
            Ok(next) => next,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let Some(created) = &mut create else {
                    return Ok(None);
                };
                dir.create_dir(component).map_err(io_error)?;
                created.push((dir.try_clone().map_err(io_error)?, component.into()));
                dir.open_dir_nofollow(component).map_err(io_error)?
            }
            Err(error) => return Err(io_error(error)),
        };
    }
    Ok(Some(dir))
}

fn read(parent: Option<&Dir>, name: &str) -> Result<Option<Contents>, String> {
    let Some(parent) = parent else {
        return Ok(None);
    };
    let metadata = match parent.symlink_metadata(name) {
        Ok(metadata) if metadata.is_file() => metadata,
        Ok(_) => return Err("检查点仅支持普通文件".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(io_error(error)),
    };
    let mut options = cap_std::fs::OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(unix)]
    {
        use cap_fs_ext::OpenOptionsSyncExt;
        options.nonblock(true);
    }
    let mut file = parent.open_with(name, &options).map_err(io_error)?;
    if !file.metadata().map_err(io_error)?.is_file() {
        return Err("检查点仅支持普通文件".into());
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(io_error)?;
    Ok(Some(Contents {
        bytes,
        permissions: metadata.permissions(),
    }))
}

fn fingerprint(state: &FileState) -> Result<Option<(&str, &str)>, String> {
    if !state.present {
        return Ok(None);
    }
    let parts = state
        .version
        .as_deref()
        .unwrap_or("")
        .split(':')
        .collect::<Vec<_>>();
    let (mode, oid) = match parts.as_slice() {
        [mode @ ("100644" | "100755"), oid] | [mode @ ("100644" | "100755"), _, oid]
            if [40, 64].contains(&oid.len()) && oid.bytes().all(|b| b.is_ascii_hexdigit()) =>
        {
            (*mode, *oid)
        }
        _ => return Err("检查点缺少普通文件的 Git 版本".into()),
    };
    Ok(Some((mode, oid)))
}

fn file_bytes(git: &Git<'_>, path: &str, state: &FileState, oid: &str) -> Result<Vec<u8>, String> {
    if state.from_head {
        return git.run(
            &["cat-file", "--filters", &format!("--path={path}"), oid],
            None,
        );
    }
    let bytes = match &state.bytes {
        Some(bytes) => STANDARD.decode(bytes).map_err(|error| error.to_string())?,
        None => state.text.as_bytes().to_vec(),
    };
    if git.text(&["hash-object", "--stdin"], Some(&bytes))? != oid {
        return Err("检查点的文件内容与版本不符".into());
    }
    Ok(bytes)
}

#[cfg(unix)]
fn mode_matches(permissions: &Permissions, mode: &str) -> bool {
    use cap_std::fs::PermissionsExt;
    (permissions.mode() & 0o100 != 0) == (mode == "100755")
}

#[cfg(not(unix))]
fn mode_matches(_: &Permissions, _: &str) -> bool {
    true
}

#[cfg(unix)]
fn set_mode(file: &cap_std::fs::File, mode: &str) -> io::Result<()> {
    use cap_std::fs::PermissionsExt;
    let mut permissions = file.metadata()?.permissions();
    if !mode_matches(&permissions, mode) {
        permissions.set_mode(if mode == "100755" {
            permissions.mode() | 0o111
        } else {
            permissions.mode() & !0o111
        });
        file.set_permissions(permissions)?;
    }
    Ok(())
}

#[cfg(not(unix))]
fn set_mode(_: &cap_std::fs::File, _: &str) -> io::Result<()> {
    Ok(())
}

fn same(current: Option<&Contents>, expected: Option<&Contents>) -> bool {
    match (current, expected) {
        (Some(a), Some(b)) => a.bytes == b.bytes && a.permissions == b.permissions,
        (None, None) => true,
        _ => false,
    }
}

fn write(
    parent: &Dir,
    name: &str,
    current: Option<&Contents>,
    bytes: Option<&[u8]>,
    permissions: Option<Permissions>,
    mode: Option<&str>,
) -> Result<(), String> {
    let staging = if let Some(bytes) = bytes {
        let staging = TempDir::new_in(parent).map_err(io_error)?;
        let mut file = staging.create("file").map_err(io_error)?;
        file.write_all(bytes).map_err(io_error)?;
        if let Some(permissions) = permissions {
            file.set_permissions(permissions).map_err(io_error)?;
        }
        if let Some(mode) = mode {
            set_mode(&file, mode).map_err(io_error)?;
        }
        file.sync_all().map_err(io_error)?;
        Some(staging)
    } else {
        None
    };
    if !same(read(Some(parent), name)?.as_ref(), current) {
        return Err("文件内容在恢复期间已变化".into());
    }
    match (staging, current) {
        (Some(staging), Some(_)) => staging.rename("file", parent, name).map_err(io_error),
        (Some(staging), None) => staging.hard_link("file", parent, name).map_err(io_error),
        (None, Some(_)) => parent.remove_file(name).map_err(io_error),
        (None, None) => Ok(()),
    }
}

struct Restore<'a> {
    path: &'a str,
    name: &'a str,
    root: &'a Path,
    directory: Dir,
    checkout: Checkout,
    current: Option<Contents>,
    replacement: Option<(Vec<u8>, &'a str)>,
}

impl<'a> Restore<'a> {
    fn check(root: &'a Path, file: &'a RestoreFile) -> Result<Self, String> {
        let directory = Dir::open_ambient_dir(root, ambient_authority()).map_err(io_error)?;
        let checkout = Checkout {
            branch: file.branch.clone(),
            head: file.head.clone(),
        };
        checkout.verify(root)?;
        let parent = open_parent(&directory, &file.path, None)?;
        let name = file.path.rsplit('/').next().expect("valid path");
        let current = read(parent.as_ref(), name)?;
        let git = Git {
            root,
            index: None,
            objects: None,
        };
        let mode_matches_git = git
            .text(&["config", "--type=bool", "--get", "core.filemode"], None)
            .as_deref()
            != Ok("false");
        match (fingerprint(&file.expected)?, &current) {
            (Some((mode, oid)), Some(contents))
                if (!mode_matches_git || mode_matches(&contents.permissions, mode))
                    && file_bytes(&git, &file.path, &file.expected, oid)? == contents.bytes => {}
            (None, None) => {}
            _ => return Err("文件内容已变化".into()),
        }
        let replacement = fingerprint(&file.restore)?
            .map(|(mode, oid)| {
                Ok::<_, String>((file_bytes(&git, &file.path, &file.restore, oid)?, mode))
            })
            .transpose()?;
        Ok(Self {
            path: &file.path,
            name,
            root,
            directory,
            checkout,
            current,
            replacement,
        })
    }

    fn apply(&self, created: &mut CreatedDirs) -> Result<(), String> {
        self.checkout.verify(self.root)?;
        let parent = open_parent(
            &self.directory,
            self.path,
            self.replacement.as_ref().map(|_| created),
        )?;
        let Some(parent) = parent else {
            return if self.current.is_none() {
                Ok(())
            } else {
                Err("文件目录已变化".into())
            };
        };
        write(
            &parent,
            self.name,
            self.current.as_ref(),
            self.replacement.as_ref().map(|(bytes, _)| bytes.as_slice()),
            self.current.as_ref().map(|file| file.permissions.clone()),
            self.replacement.as_ref().map(|(_, mode)| *mode),
        )
    }

    fn rollback(&self) -> Result<(), String> {
        if self.current.is_none() && self.replacement.is_none() {
            return Ok(());
        }
        self.checkout.verify(self.root)?;
        let parent = open_parent(&self.directory, self.path, None)?.ok_or("文件目录已变化")?;
        let current = read(Some(&parent), self.name)?;
        if current.as_ref().map(|file| file.bytes.as_slice())
            != self.replacement.as_ref().map(|(bytes, _)| bytes.as_slice())
        {
            return Err("新写入的内容已变化".into());
        }
        write(
            &parent,
            self.name,
            current.as_ref(),
            self.current.as_ref().map(|file| file.bytes.as_slice()),
            self.current.as_ref().map(|file| file.permissions.clone()),
            None,
        )
    }
}

pub fn restore(roots: &BTreeMap<String, PathBuf>, files: &[RestoreFile]) -> Result<(), String> {
    for root in roots.values() {
        check_root(root)?;
        check_idle(root)?;
    }
    let mut paths = BTreeSet::new();
    let mut checked = Vec::new();
    for file in files {
        let root = roots.get(&file.root).ok_or("项目目录未获访问授权")?;
        let path = root.join(&file.path);
        let path_key = if cfg!(windows) {
            path.to_string_lossy().to_lowercase()
        } else {
            path.to_string_lossy().into_owned()
        };
        if !paths.insert(path_key) {
            return Err(format!("检查点包含重复路径：{}", file.path));
        }
        checked
            .push(Restore::check(root, file).map_err(|error| format!("{}：{error}", file.path))?);
    }
    let mut created = Vec::new();
    for (index, file) in checked.iter().enumerate() {
        if let Err(error) = file.apply(&mut created) {
            let mut failures = Vec::new();
            for previous in checked[..index].iter().rev() {
                if let Err(error) = previous.rollback() {
                    failures.push(format!("{}：{error}", previous.path));
                }
            }
            for (parent, name) in created.into_iter().rev() {
                let _ = parent.remove_dir(&name);
            }
            let message = format!("{}：{error}", file.path);
            return if failures.is_empty() {
                Err(message)
            } else {
                Err(format!("{message}\n撤销恢复失败：{}", failures.join("、")))
            };
        }
    }
    Ok(())
}
