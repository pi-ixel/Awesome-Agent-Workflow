use super::*;
use crate::document::ShowSettings;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Edit {
    pub(super) before: ShowSettings,
    pub(super) after: ShowSettings,
}

pub(super) fn value(deck: &Deck) -> (String, String) {
    (
        crate::pptx::show_settings::KEY.into(),
        serde_json::to_string(&retained_settings(deck)).expect("放映设置可以序列化"),
    )
}

pub(super) fn retained_settings(deck: &Deck) -> ShowSettings {
    let mut settings = deck.show_properties.settings.clone();
    for show in &mut settings.custom_shows {
        show.slides
            .retain(|id| deck.slides.iter().any(|slide| &slide.id == id));
    }
    settings
}

impl Draft {
    pub(crate) fn set_show_settings(
        &mut self,
        version: u64,
        changes: serde_json::Map<String, serde_json::Value>,
        actor: &str,
    ) -> Result<()> {
        ensure!(self.deck.warnings.is_empty(), "当前文档只读");
        let properties = &self.deck.show_properties;
        ensure!(properties.version == version, "放映设置已更新，请重新读取");
        let before = properties.settings.clone();
        let mut settings = serde_json::to_value(&before)?;
        settings
            .as_object_mut()
            .expect("放映设置应为对象")
            .extend(changes);
        let mut after: ShowSettings = serde_json::from_value(settings)?;
        if after.custom_shows != before.custom_shows {
            let mut ids = BTreeSet::new();
            for show in &after.custom_shows {
                ensure!(ids.insert(show.id), "自定义演示编号重复");
                if before.custom_shows.iter().any(|original| original == show) {
                    continue;
                }
                ensure!(!show.name.trim().is_empty(), "请输入自定义演示名称");
                ensure!(
                    !show
                        .name
                        .chars()
                        .any(|c| c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}')),
                    "演示名称含有不支持的字符"
                );
                ensure!(!show.slides.is_empty(), "请为自定义演示添加幻灯片");
                ensure!(
                    show.slides.iter().all(|id| self
                        .deck
                        .slides
                        .iter()
                        .any(|slide| &slide.id == id)),
                    "自定义演示包含不存在的幻灯片"
                );
            }
            if after.custom_show == before.custom_show
                && after.custom_show.is_some_and(|id| {
                    before.custom_shows.iter().any(|show| show.id == id) && !ids.contains(&id)
                })
            {
                after.custom_show = None;
            }
        }
        if after == before {
            return Ok(());
        }
        if after.slide_range != before.slide_range || after.custom_show != before.custom_show {
            ensure!(
                after.slide_range.is_none() || after.custom_show.is_none(),
                "请选择一种放映范围"
            );
            if let Some([start, end]) = after.slide_range {
                ensure!(
                    start > 0 && start <= end && end <= self.deck.slides.len(),
                    "放映页码超出范围"
                );
            }
            if let Some(id) = after.custom_show {
                ensure!(
                    after.custom_shows.iter().any(|show| show.id == id),
                    "找不到自定义演示"
                );
            }
        }
        let removed: BTreeSet<_> = before
            .custom_shows
            .iter()
            .map(|show| show.id)
            .filter(|id| !after.custom_shows.iter().any(|show| show.id == *id))
            .collect();
        let mut values = Vec::new();
        if !removed.is_empty() {
            for shape in self.deck.slides.iter().flat_map(|slide| &slide.shapes) {
                for (field, action) in [
                    (Field::ShowAction, &shape.show_action),
                    (Field::ShowHoverAction, &shape.show_hover_action),
                ] {
                    if matches!(action, Some(document::ShowAction::Custom { id, .. }) if removed.contains(id))
                    {
                        values.push((
                            shape.id.clone(),
                            field,
                            field.value(shape).0,
                            "null".to_owned(),
                        ));
                    }
                }
            }
        }
        self.write_show_settings(after.clone());
        for (object, field, _, value) in &values {
            self.write(object, *field, value.clone());
        }
        self.history.push(Batch {
            id: self.rev,
            actor: actor.into(),
            undone: false,
            undone_at: None,
            values,
            movement: None,
            deletion: None,
            insertion: None,
            object_removal: None,
            table_layout: vec![],
            grouping: None,
            notes: vec![],
            theme: None,
            layout: None,
            print_fields: None,
            animation: None,
            transition: None,
            show_settings: Some(Edit { before, after }),
            page_size: None,
        });
        Ok(())
    }

    pub(super) fn undo_show_settings(&mut self, index: usize, redo: bool) -> Result<()> {
        ensure!(
            !self.history[index + 1..]
                .iter()
                .any(|batch| !batch.undone && batch.show_settings.is_some()),
            "请先撤销后续放映设置编辑"
        );
        let edit = self.history[index]
            .show_settings
            .as_ref()
            .context("缺少放映设置编辑")?;
        let (expected, replacement) = if redo {
            (&edit.before, &edit.after)
        } else {
            (&edit.after, &edit.before)
        };
        ensure!(
            &self.deck.show_properties.settings == expected,
            "放映设置已更改"
        );
        let changes = self.history[index]
            .values
            .iter()
            .map(|(object, field, before, after)| {
                let (expected, replacement) = if redo {
                    (before, after)
                } else {
                    (after, before)
                };
                ensure!(
                    field.value(self.shape(object)?).0 == *expected,
                    "请先撤销目标对象的后续放映动作编辑"
                );
                Ok((object.clone(), *field, replacement.clone()))
            })
            .collect::<Result<Vec<_>>>()?;
        self.write_show_settings(replacement.clone());
        for (object, field, value) in changes {
            self.write(&object, field, value);
        }
        self.history[index].undone = !redo;
        Ok(())
    }

    fn write_show_settings(&mut self, settings: ShowSettings) {
        self.rev += 1;
        self.deck.show_properties.settings = settings;
        self.deck.show_properties.version = self.rev;
    }
}
