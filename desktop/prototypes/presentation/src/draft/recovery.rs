use super::{Draft, Snapshot, fingerprint};
use crate::document::{Field, TextFlow};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fmt, fs,
    io::{self, Write},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use uuid::Uuid;

#[derive(Debug)]
pub(super) struct SourceChanged {
    pub checkpoint: PathBuf,
    pub has_unsaved_edits: bool,
}

impl fmt::Display for SourceChanged {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "源文件已改变，历史草稿仍保留在 {}",
            self.checkpoint.display()
        )
    }
}

impl std::error::Error for SourceChanged {}

pub(super) fn on_recovery_stack<T: Send>(f: impl FnOnce() -> Result<T> + Send) -> Result<T> {
    std::thread::scope(|scope| {
        // 大型图表和历史记录需要比默认线程更大的恢复栈。
        std::thread::Builder::new()
            .name("presentation-recovery".into())
            .stack_size(8 * 1024 * 1024)
            .spawn_scoped(scope, f)?
            .join()
            .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
    })
}

impl Draft {
    pub(super) fn preserve_recovery_source(&self, checkpoint: &Path) -> Result<()> {
        let path = checkpoint.with_extension(format!("{}.original", self.file_fingerprint()));
        if path.try_exists()? {
            return Ok(());
        }
        let mut file = tempfile::NamedTempFile::new_in(path.parent().context("缺少草稿目录")?)?;
        file.write_all(&self.saved_source)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(path)?;
        Ok(())
    }

    pub(crate) fn verify_current_source(&self) -> Result<()> {
        ensure!(
            self.is_new || fingerprint(&fs::read(&self.path)?) == self.file_fingerprint(),
            "原件已被其他程序修改，草稿仍保留"
        );
        Ok(())
    }
}

pub(crate) struct DraftConflicts<'a> {
    checkpoint: &'a Path,
    archive: PathBuf,
}

impl<'a> DraftConflicts<'a> {
    pub(crate) fn new(checkpoint: &'a Path) -> Self {
        Self {
            checkpoint,
            archive: checkpoint.with_extension("conflicts"),
        }
    }

    pub(crate) fn recover_on_open(&self, draft: &mut Draft) -> Result<()> {
        if let Err(error) = draft.recover(self.checkpoint) {
            let Some(conflict) = error.downcast_ref::<SourceChanged>() else {
                return Err(error);
            };
            if conflict.has_unsaved_edits {
                fs::create_dir_all(&self.archive)?;
                let archived = self.archive.join(format!("{}.json", Uuid::new_v4()));
                fs::rename(self.checkpoint, archived).context("无法保留旧草稿")?;
            } else {
                Draft::forget_checkpoint(self.checkpoint)?;
            }
        }
        Ok(())
    }

    fn entries(&self) -> Result<Vec<(u64, Uuid, PathBuf)>> {
        let entries = match fs::read_dir(&self.archive) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
            Err(error) => return Err(error.into()),
        };
        let mut result = Vec::new();
        for entry in entries {
            let entry = entry?;
            let path = entry.path();
            if path.extension().is_some_and(|ext| ext == "json")
                && let Some(id) = path
                    .file_stem()
                    .and_then(|name| Uuid::parse_str(&name.to_string_lossy()).ok())
                && entry.file_type()?.is_file()
            {
                let time = entry.metadata()?.modified()?.duration_since(UNIX_EPOCH);
                result.push((time.map_or(0, |time| time.as_millis() as u64), id, path));
            }
        }
        result.sort_unstable_by(|left, right| right.cmp(left));
        Ok(result)
    }

    pub(crate) fn list(&self) -> Result<Value> {
        Ok(json!(
            self.entries()?
                .into_iter()
                .map(|(time, id, _)| { json!({ "id": id.to_string(), "modifiedAt": time }) })
                .collect::<Vec<_>>()
        ))
    }

    fn original(&self, snapshot: &Snapshot) -> Result<Option<Vec<u8>>> {
        let hash = &snapshot.fingerprint;
        ensure!(
            hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()),
            "旧草稿的源文件指纹无效"
        );
        for suffix in ["original", "base"] {
            let path = self.checkpoint.with_extension(format!("{hash}.{suffix}"));
            match fs::read(path) {
                Ok(bytes) if fingerprint(&bytes) == *hash => return Ok(Some(bytes)),
                Ok(_) => continue,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            }
        }
        // 旧版有可能只保留了 JSON；只有完全匹配的磁盘文件才可用于恢复。
        match fs::read(&snapshot.path) {
            Ok(bytes) if fingerprint(&bytes) == *hash => Ok(Some(bytes)),
            Ok(_) => Ok(None),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub(crate) fn details(&self, id: Uuid, path: &Path) -> Result<Value> {
        on_recovery_stack(|| {
            let snapshot = self.read(id, path)?;
            let mut changes = Vec::new();
            for change in &snapshot.changes {
                let label = match change.property {
                    Field::Text | Field::RunText { .. } => "文字",
                    Field::TextFlow => "文字与格式",
                    Field::X | Field::Y => "位置",
                    Field::Width | Field::Height => "大小",
                    Field::Rotation => "旋转",
                    Field::ObjectName => "对象名称",
                    Field::Fill | Field::PlaceholderFill => "填充",
                    Field::Stroke => "边框",
                    Field::Color => "字色",
                    Field::ChartData | Field::ChartStructure | Field::ChartStyle => "图表",
                    _ => "对象属性",
                };
                let text = match change.property {
                    Field::TextFlow => serde_json::from_str::<TextFlow>(&change.text)
                        .ok()
                        .map(|flow| {
                            flow.plain_text.unwrap_or_else(|| {
                                flow.paragraphs
                                    .iter()
                                    .map(|paragraph| {
                                        paragraph
                                            .runs
                                            .iter()
                                            .map(|run| run.text.as_str())
                                            .collect::<String>()
                                    })
                                    .collect::<Vec<_>>()
                                    .join("\n")
                            })
                        })
                        .unwrap_or_default()
                        .chars()
                        .take(300)
                        .collect(),
                    Field::Text
                    | Field::RunText { .. }
                    | Field::ObjectName
                    | Field::Color
                    | Field::X
                    | Field::Y
                    | Field::Width
                    | Field::Height
                    | Field::Rotation => change.text.chars().take(300).collect::<String>(),
                    _ => String::new(),
                };
                push_change(&mut changes, &snapshot, &change.object, label, text);
            }
            for object in snapshot.insertions.iter().filter(|object| !object.hidden) {
                push_change(
                    &mut changes,
                    &snapshot,
                    &object.id(),
                    "新增对象",
                    object.text.chars().take(300).collect(),
                );
            }
            for object in &snapshot.removed_objects {
                push_change(&mut changes, &snapshot, object, "删除对象", String::new());
            }
            Ok(json!({
                "canRestore": self.original(&snapshot)?.is_some(),
                "changes": changes.iter().take(60).collect::<Vec<_>>(),
                "totalChanges": changes.len(),
                "historyCount": snapshot.history.iter().filter(|batch| !batch.undone).count()
            }))
        })
    }

    fn read(&self, id: Uuid, path: &Path) -> Result<Snapshot> {
        let file =
            fs::File::open(self.archive.join(format!("{id}.json"))).context("旧草稿已不存在")?;
        let snapshot: Snapshot = serde_json::from_reader(file)?;
        ensure!(snapshot.path == path, "旧草稿与当前文稿不匹配");
        Ok(snapshot)
    }

    pub(crate) fn restore_copy(&self, id: Uuid, original: &Path, destination: &Path) -> Result<()> {
        ensure!(destination.is_absolute(), "另存目标须是本机 PPTX 路径");
        on_recovery_stack(|| {
            let snapshot = self.read(id, original)?;
            let parent = destination
                .parent()
                .context("另存目标缺少目录")?
                .canonicalize()?;
            let filename = destination.file_name().context("另存目标缺少文件名")?;
            ensure!(
                !original.parent().is_some_and(|dir| dir == parent)
                    || !original.file_name().is_some_and(|name| name
                        .to_string_lossy()
                        .eq_ignore_ascii_case(&filename.to_string_lossy())),
                "恢复副本须使用不同的文件名或目录"
            );
            let source = self
                .original(&snapshot)?
                .context("缺少对应的旧版原件，仍可查看修改记录")?;
            let mut recovered = Draft::from_bytes(snapshot.path, source, snapshot.is_new)?;
            let archived = self.archive.join(format!("{id}.json"));
            recovered.restore_snapshot(&archived, self.checkpoint)?;
            recovered.save_copy(&parent.join(filename), &BTreeMap::new())
        })
    }

    pub(crate) fn clear_after_save(&self) -> Result<()> {
        for (_, _, path) in self.entries()? {
            fs::remove_file(path)?;
        }
        let name = self
            .checkpoint
            .file_stem()
            .context("草稿文件名无效")?
            .to_string_lossy();
        let prefix = format!("{name}.");
        for entry in fs::read_dir(self.checkpoint.parent().context("缺少草稿目录")?)? {
            let entry = entry?;
            if entry.file_type()?.is_file()
                && entry
                    .file_name()
                    .to_string_lossy()
                    .strip_prefix(&prefix)
                    .and_then(|name| name.strip_suffix(".original"))
                    .is_some_and(|hash| {
                        hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
                    })
            {
                fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }
}

fn push_change(
    changes: &mut Vec<Value>,
    snapshot: &Snapshot,
    object: &str,
    label: &str,
    text: String,
) {
    let (slide, object) = object.split_once('#').unwrap_or((object, ""));
    let page = snapshot
        .order
        .iter()
        .position(|part| part == slide)
        .map(|index| index + 1);
    changes.push(json!({ "page": page, "object": object, "label": label, "text": text }));
}
