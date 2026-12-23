#![windows_subsystem = "windows"]

use sha2::{Digest, Sha256};
use std::{
    env,
    fs::{self, File},
    io::{self, Read},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
    process::ExitCode,
};

// 清单和安装包使用同一组构建输入，绝不信任安装目录提供的摘要。
const ASSETS: [(&str, u64, &str); 4] = include!(env!("AAW_DELTA_ASSETS"));
const REPARSE_POINT: u32 = 0x400;
const OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const SHARE_READ: u32 = 1;

fn verify(root: &Path) -> io::Result<bool> {
    if !root.is_absolute() {
        return Ok(false);
    }
    let mut buffer = vec![0; 128 * 1024];
    for (name, size, expected) in ASSETS {
        let path = root.join(name);
        for parent in path.ancestors().skip(1) {
            if fs::symlink_metadata(parent)?.file_attributes() & REPARSE_POINT != 0 {
                return Ok(false);
            }
        }
        let mut file = File::options()
            .read(true)
            .share_mode(SHARE_READ)
            .custom_flags(OPEN_REPARSE_POINT)
            .open(path)?;
        let meta = file.metadata()?;
        if !meta.is_file() || meta.file_attributes() & REPARSE_POINT != 0 || meta.len() != size {
            return Ok(false);
        }
        let mut hash = Sha256::new();
        loop {
            let n = file.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            hash.update(&buffer[..n]);
        }
        if format!("{:x}", hash.finalize()) != expected {
            return Ok(false);
        }
    }
    Ok(true)
}

fn main() -> ExitCode {
    match env::args_os().nth(1) {
        Some(root) if matches!(verify(Path::new(&root)), Ok(true)) => ExitCode::SUCCESS,
        _ => ExitCode::FAILURE,
    }
}
