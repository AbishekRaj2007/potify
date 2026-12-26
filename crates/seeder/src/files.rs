//! Writing files so that a crash cannot leave a half-written catalog or key behind.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, bail};
use serde::{Serialize, de::DeserializeOwned};

/// Who may read a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Normal,
    /// Only this user (mode 0600), for keys and private caches.
    Private,
}

/// Write next to the target, then rename over it, so readers see the old file or the new one.
pub fn write_file(path: &Path, data: &[u8], access: Access) -> Result<()> {
    let dir = path.parent().context("a file path needs a folder")?;
    fs::create_dir_all(dir).with_context(|| format!("cannot create {}", dir.display()))?;
    let name = path.file_name().context("a file path needs a name")?.to_string_lossy();
    let temp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
    let write = || -> std::io::Result<()> {
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        if access == Access::Private {
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        }
        let mut file = options.open(&temp)?;
        file.write_all(data)?;
        file.sync_all()?;
        fs::rename(&temp, path)
    };
    write()
        .inspect_err(|_| drop(fs::remove_file(&temp)))
        .with_context(|| format!("cannot write {}", path.display()))
}

/// Indented JSON with a final newline, as the TypeScript tools write it.
pub fn write_json(path: &Path, value: &impl Serialize, access: Access) -> Result<()> {
    write_file(path, format!("{}\n", serde_json::to_string_pretty(value)?).as_bytes(), access)
}

pub fn read_json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let text =
        fs::read_to_string(path).with_context(|| format!("cannot read {}", path.display()))?;
    serde_json::from_str(&text).with_context(|| format!("{} is not valid", path.display()))
}

/// Like [`read_json`], but a missing file gives `None`.
pub fn read_json_if_there<T: DeserializeOwned>(path: &Path) -> Result<Option<T>> {
    if path.exists() { read_json(path).map(Some) } else { Ok(None) }
}

/// Refuse a config file with a secret key in it that other users of this machine can read.
pub fn check_private(path: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        let mode = std::os::unix::fs::PermissionsExt::mode(&fs::metadata(path)?.permissions());
        if mode & 0o077 != 0 {
            let p = path.display();
            bail!("{p} holds a secret key: run  chmod 600 {p}");
        }
    }
    Ok(())
}

/// `~/.swarmplay/<name>`: settings with keys live outside the repository.
pub fn home_file(name: &str) -> PathBuf {
    std::env::home_dir().unwrap_or_default().join(".swarmplay").join(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_json_like_the_typescript_tools_and_leaves_no_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a/b.json");
        write_json(&path, &serde_json::json!({ "v": 1, "list": [] }), Access::Normal).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "{\n  \"v\": 1,\n  \"list\": []\n}\n");
        assert_eq!(fs::read_dir(path.parent().unwrap()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn private_files_are_for_this_user_only() {
        let dir = tempfile::tempdir().unwrap();
        let (secret, open) = (dir.path().join("key"), dir.path().join("open"));
        write_file(&secret, b"k", Access::Private).unwrap();
        write_file(&open, b"k", Access::Normal).unwrap();
        fs::set_permissions(&open, std::os::unix::fs::PermissionsExt::from_mode(0o644)).unwrap();
        assert!(check_private(&secret).is_ok());
        assert!(check_private(&open).unwrap_err().to_string().contains("chmod 600"));
    }
}
