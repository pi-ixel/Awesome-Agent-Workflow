use super::*;
use crate::pptx::print_fields::{Settings, Target};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Edit {
    pub target: Target,
    pub before: Settings,
    pub after: Settings,
}

pub(super) fn values(deck: &Deck) -> impl Iterator<Item = (String, String)> + '_ {
    deck.print_masters
        .iter()
        .map(|(target, master)| (target.key(), master.settings.encode()))
}

impl Draft {
    pub(crate) fn set_print_fields(
        &mut self,
        target: Target,
        version: u64,
        mut changes: serde_json::Map<String, serde_json::Value>,
        actor: &str,
    ) -> Result<()> {
        ensure!(self.deck.warnings.is_empty(), "当前文档只读");
        let master = &self.deck.print_masters[&target];
        ensure!(master.version == version, "页眉页脚已更改，请重新读取");
        let before = master.settings.clone();
        if changes.contains_key("date") && !changes.contains_key("dateField") {
            changes.insert("dateField".into(), serde_json::Value::Null);
        }
        for name in ["header", "footer", "date"] {
            if let Some(serde_json::Value::String(text)) = changes.get_mut(name) {
                *text = text.replace("\r\n", "\n").replace('\r', "\n");
            }
        }
        let mut settings = serde_json::to_value(&before)?;
        settings.as_object_mut().unwrap().extend(changes);
        let mut after: Settings = serde_json::from_value(settings)?;
        after.validate()?;
        if after.date_field != before.date_field {
            if let Some(field) = &after.date_field {
                let (normalized, text) =
                    self.automatic_date(field.format, Some(&field.language))?;
                after.date_field = Some(normalized);
                after.date = text;
            }
        }
        if before == after {
            return Ok(());
        }
        self.write_print_fields(target, after.clone());
        self.history.push(Batch {
            id: self.rev,
            actor: actor.into(),
            undone: false,
            undone_at: None,
            values: vec![],
            movement: None,
            deletion: None,
            insertion: None,
            object_removal: None,
            table_layout: vec![],
            grouping: None,
            notes: vec![],
            theme: None,
            layout: None,
            animation: None,
            transition: None,
            show_settings: None,
            print_fields: Some(Edit {
                target,
                before,
                after,
            }),
            page_size: None,
        });
        Ok(())
    }

    pub(super) fn undo_print_fields(&mut self, index: usize, redo: bool) -> Result<()> {
        let edit = self.history[index]
            .print_fields
            .as_ref()
            .context("批次缺少页眉页脚修改")?;
        let target = edit.target;
        ensure!(
            !self.history[index + 1..].iter().any(|batch| !batch.undone
                && batch
                    .print_fields
                    .as_ref()
                    .is_some_and(|next| next.target == target)),
            "请先撤销此母版的后续编辑"
        );
        let (expected, replacement) = if redo {
            (&edit.before, &edit.after)
        } else {
            (&edit.after, &edit.before)
        };
        ensure!(
            &self.deck.print_masters[&target].settings == expected,
            "母版页眉页脚已更改"
        );
        self.write_print_fields(target, replacement.clone());
        self.history[index].undone = !redo;
        Ok(())
    }

    fn write_print_fields(&mut self, target: Target, fields: Settings) {
        self.rev += 1;
        let master = self.deck.print_masters.get_mut(&target).unwrap();
        master.settings = fields;
        master.version = self.rev;
    }
}
