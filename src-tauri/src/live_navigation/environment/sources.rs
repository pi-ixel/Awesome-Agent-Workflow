//! One native picker result grants one exact entry, never a directory or a path from IPC.
//! Keep the grant in the owning navigation scope. Do not persist or serialize it.
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use uuid::Uuid;

mod archive;
mod guarded;
#[cfg(test)]
mod tests;

#[derive(Clone, PartialEq, Eq)]
pub(in crate::live_navigation) enum Origin {
    Maven {
        group: String,
        artifact: String,
        version: String,
    },
    Jdk {
        module: String,
    },
}

// All fields come from the current authorized analysis, not renderer claims.
// revision must change on classpath, module graph or toolchain changes.
#[derive(Clone, PartialEq, Eq)]
pub(in crate::live_navigation) struct Binding {
    pub project: String,
    pub session: String,
    pub epoch: u64,
    pub revision: u64,
    pub module: String,
    pub origin: Origin,
    pub qualified_type: String,
}

#[derive(Clone, Copy)]
pub(in crate::live_navigation) struct Limits {
    pub archive_bytes: u64,
    pub entry_bytes: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(in crate::live_navigation) enum Failure {
    Denied,
    InvalidArchive,
    Missing,
    Budget,
    Stale,
}

type Result<T> = std::result::Result<T, Failure>;

pub(in crate::live_navigation) struct Grant {
    binding: Binding,
    path: PathBuf,
    entry: String,
    identity: guarded::Identity,
    digest: [u8; 32],
    ticket: Uuid,
    revoked: AtomicBool,
}

// The only object that contains source text. This is not a workspace document.
pub(in crate::live_navigation) struct Preview {
    pub text: String,
    pub version: [u8; 32],
}

fn coordinate(value: &str) -> bool {
    value
        .as_bytes()
        .first()
        .is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_')
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
        && !value.contains("..")
        && !value.ends_with('.')
}

fn qualified(value: &str) -> bool {
    value.split('.').all(|part| {
        let mut chars = part.chars();
        chars.next().is_some_and(|c| c.is_alphabetic() || c == '_')
            && chars.all(|c| c.is_alphanumeric() || c == '_')
    })
}

impl Binding {
    fn entry(&self, path: &Path) -> Result<String> {
        if self.project.is_empty()
            || self.session.is_empty()
            || self.module.is_empty()
            || !qualified(&self.qualified_type)
            || !super::local(path)
        {
            return Err(Failure::Denied);
        }
        let source = format!("{}.java", self.qualified_type.replace('.', "/"));
        match &self.origin {
            Origin::Maven {
                group,
                artifact,
                version,
            } => {
                if !group.split('.').all(coordinate)
                    || !coordinate(artifact)
                    || !coordinate(version)
                {
                    return Err(Failure::Denied);
                }
                let mut suffix = group.split('.').collect::<PathBuf>();
                suffix.push(artifact);
                suffix.push(version);
                suffix.push(format!("{artifact}-{version}-sources.jar"));
                if !path.ends_with(suffix) {
                    return Err(Failure::Denied);
                }
                Ok(source)
            }
            Origin::Jdk { module } => {
                if !qualified(module)
                    || path.file_name().and_then(|n| n.to_str()) != Some("src.zip")
                {
                    return Err(Failure::Denied);
                }
                Ok(format!("{module}/{source}"))
            }
        }
    }
}

impl Grant {
    // Only call after an explicit source archive pick. A metadata check never calls this.
    pub(in crate::live_navigation) fn authorize(
        binding: &Binding,
        picked_archive: &Path,
        limits: Limits,
        current: impl Fn() -> bool,
    ) -> Result<Self> {
        if !current() {
            return Err(Failure::Stale);
        }
        let entry = binding.entry(picked_archive)?;
        let (identity, source) = archive::read(picked_archive, &entry, limits, None, &current)?;
        let digest = Sha256::digest(source.as_bytes()).into();
        if !current() {
            return Err(Failure::Stale);
        }
        Ok(Self {
            binding: binding.clone(),
            path: picked_archive.into(),
            entry,
            identity,
            digest,
            ticket: Uuid::new_v4(),
            revoked: AtomicBool::new(false),
        })
    }

    pub(in crate::live_navigation) fn ticket(&self) -> Uuid {
        self.ticket
    }

    pub(in crate::live_navigation) fn revoke(&self) {
        self.revoked.store(true, Ordering::Release);
    }

    pub(in crate::live_navigation) fn open(
        &self,
        current_binding: &Binding,
        ticket: Uuid,
        limits: Limits,
        current: impl Fn() -> bool,
    ) -> Result<Preview> {
        if ticket != self.ticket || current_binding != &self.binding {
            return Err(Failure::Denied);
        }
        let valid = || current() && !self.revoked.load(Ordering::Acquire);
        if !valid() {
            return Err(Failure::Stale);
        }
        let (_, text) = archive::read(
            &self.path,
            &self.entry,
            limits,
            Some(&self.identity),
            &valid,
        )?;
        let version: [u8; 32] = Sha256::digest(text.as_bytes()).into();
        if version != self.digest || !valid() {
            return Err(Failure::Stale);
        }
        Ok(Preview { text, version })
    }
}
