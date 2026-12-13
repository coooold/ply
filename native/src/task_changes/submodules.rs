use super::*;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use cap_fs_ext::DirExt;
use sha2::{Digest, Sha256};

pub(super) fn fingerprint(
    root: &Path,
    directory: &Dir,
    path: &str,
    oid: &str,
) -> Result<Option<String>, String> {
    Ok(worktree_digest(root, directory, path, oid)?.map(|digest| URL_SAFE_NO_PAD.encode(digest)))
}

fn worktree_digest(
    root: &Path,
    directory: &Dir,
    path: &str,
    oid: &str,
) -> Result<Option<sha2::digest::Output<Sha256>>, String> {
    let relative = relative_path(path)?;
    if !metadata(directory, relative)?.is_some_and(|entry| entry.is_dir()) {
        return Ok(None);
    }
    let directory = directory.open_dir_nofollow(relative).map_err(io_error)?;
    if !exists_at(&directory, ".git")? {
        return Ok(None);
    }
    let root = root.join(relative);
    check_root(&root)?;
    if commit_head(&root, "HEAD")?.as_deref() != Some(oid) {
        return Ok(None);
    }
    let git = Git {
        root: &root,
        index: None,
        objects: None,
    };
    // Enumerate the pinned tree without consulting index flags or clean filters.
    // The tree binds names and Git modes. Each entry contributes a fixed-size
    // digest of its actual worktree state, including nested submodules.
    let tree = tree(&git, oid)?;
    let mut digest = Sha256::new();
    digest.update(b"ply2 submodule worktree v1\0");
    digest.update(Sha256::digest(&tree));
    for entry in tree_entries(&tree) {
        let (path, entry) = entry?;
        let path = utf8(path)?;
        let entry = Entry::from_staging(entry)?;
        if entry.mode == "160000" {
            let Some(child) = worktree_digest(&root, &directory, path, entry.oid)? else {
                return Ok(None);
            };
            digest.update(child);
            continue;
        }
        let mut file = Sha256::new();
        if let Some(metadata) = metadata(&directory, relative_path(path)?)? {
            let kind = metadata.file_type();
            if !kind.is_file() && !kind.is_symlink() {
                return Ok(None);
            }
            file.update([if kind.is_symlink() { b'l' } else { b'f' }]);
            #[cfg(unix)]
            {
                use cap_std::fs::PermissionsExt;
                file.update((metadata.permissions().mode() & 0o111).to_le_bytes());
            }
            file.update(Entry::worktree_bytes(&directory, path)?);
        } else {
            file.update(b"missing");
        }
        digest.update(file.finalize());
    }
    Ok((commit_head(&root, "HEAD")?.as_deref() == Some(oid)).then(|| digest.finalize()))
}

fn metadata(directory: &Dir, path: &Path) -> Result<Option<cap_std::fs::Metadata>, String> {
    match directory.symlink_metadata(path) {
        Ok(entry) => Ok(Some(entry)),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(error) => Err(io_error(error)),
    }
}
