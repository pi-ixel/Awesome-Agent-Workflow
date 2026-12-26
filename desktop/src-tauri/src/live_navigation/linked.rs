use super::*;
use crate::storage_preferences::read_record;
use std::collections::BTreeMap;
type Records = BTreeMap<String, Option<String>>;
fn paths(v: &Value) -> Result<Vec<PathBuf>> {
    v.as_array()
        .ok_or(STALE)?
        .iter()
        .map(|item| {
            let raw = item.as_str().ok_or(STALE)?;
            let p = Path::new(raw);
            if !p.is_absolute()
                || raw.starts_with("//")
                || raw.starts_with(r"\\")
                || p.components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err(STALE.into());
            }
            // Resolve only paths from persisted grants. A linked checkout is never a second project root.
            if !p.is_dir() || p.join(".git").is_file() {
                return Err(STALE.into());
            }
            p.canonicalize().map_err(|_| STALE.into())
        })
        .collect()
}
impl Scope {
    pub(super) fn verify_links(&self) -> Result<()> {
        if self.links.is_empty() {
            return Ok(());
        }
        let prefs: Records = read_record(&self.data.join("configuration/preferences.json"))?;
        let workspace: Value = serde_json::from_str(
            prefs
                .get("aaw-desktop/workspace/v1")
                .and_then(Option::as_deref)
                .ok_or(STALE)?,
        )
        .map_err(|_| STALE)?;
        let configured = paths(&workspace["projectFolders"][&self.project]["relatedPaths"])?;
        for (i, p) in self.links.iter().enumerate() {
            if !configured.contains(p)
                || std::iter::once(&self.root)
                    .chain(self.links[..i].iter())
                    .any(|q| p.starts_with(q) || q.starts_with(p))
            {
                return Err(STALE.into());
            }
        }
        Ok(())
    }
    pub(super) fn roots(&self) -> impl Iterator<Item = &PathBuf> {
        std::iter::once(&self.root).chain(self.links.iter())
    }
    pub(super) fn locate(&self, path: &Path) -> Result<(&PathBuf, String)> {
        for root in self.roots() {
            if let Ok(rel) = path.strip_prefix(display_path(root)) {
                if !rel
                    .components()
                    .all(|p| matches!(p, std::path::Component::Normal(_)))
                {
                    return Err(STALE.into());
                }
                let name = rel.to_str().ok_or(STALE)?.replace('\\', "/");
                if root.join(&name).canonicalize().ok().as_ref() != Some(&root.join(&name)) {
                    return Err(STALE.into());
                }
                return Ok((root, name));
            }
        }
        Err(STALE.into())
    }
}
pub(super) fn requested(
    input: &Value,
    data: &Path,
    project: &str,
) -> Result<Vec<PathBuf>> {
    match input.get("related") {
        Some(v) if v.as_array().is_some_and(|a| a.is_empty()) => Ok(vec![]),
        Some(v) => {
            let prefs: Records = read_record(&data.join("configuration/preferences.json"))?;
            let workspace: Value = serde_json::from_str(
                prefs
                    .get("aaw-desktop/workspace/v1")
                    .and_then(Option::as_deref)
                    .ok_or(STALE)?,
            )
            .map_err(|_| STALE)?;
            let known = workspace["projectFolders"][project]["relatedPaths"]
                .as_array()
                .ok_or(STALE)?;
            if v.as_array()
                .ok_or(STALE)?
                .iter()
                .any(|p| !known.contains(p))
            {
                return Err(STALE.into());
            }
            paths(v)
        }
        None => Ok(vec![]),
    }
}
