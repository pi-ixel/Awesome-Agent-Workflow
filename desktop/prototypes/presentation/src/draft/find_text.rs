use super::{
    text_flow::{RunPaints, apply_run_style},
    *,
};
use crate::document::{RunStyle, TextParagraph, TextRun};
use std::collections::VecDeque;

pub(crate) enum FindScope {
    Deck,
    Slide(String),
    Notes(String),
    Table(String),
    Text {
        id: String,
        paragraph: Option<usize>,
    },
}

#[derive(Serialize, Deserialize)]
pub(crate) struct FindEdit {
    pub find: String,
    pub regex: bool,
    pub replace: Option<String>,
    pub style: RunStyle,
}

impl Draft {
    pub(crate) fn find_edit(
        &mut self,
        scope: FindScope,
        version: u64,
        edit: FindEdit,
        actor: &str,
    ) -> Result<usize> {
        ensure!(self.deck.warnings.is_empty(), "当前文档只读");
        ensure!(version == self.rev, "草稿已更改，请重新查找");
        ensure!(!edit.find.is_empty(), "查找内容不能为空");
        ensure!(
            edit.replace.is_some() || edit.style != RunStyle::default(),
            "请指定替换文字或样式"
        );
        let pattern = regex::Regex::new(&if edit.regex {
            edit.find.clone()
        } else {
            regex::escape(&edit.find)
        })
        .context("无效的正则表达式")?;
        let mut shapes = Vec::new();
        let mut notes = Vec::new();
        match &scope {
            FindScope::Deck | FindScope::Slide(_) | FindScope::Notes(_) => {
                for page in &self.deck.slides {
                    match &scope {
                        FindScope::Slide(id) | FindScope::Notes(id) if &page.id != id => continue,
                        _ => {}
                    }
                    if !matches!(scope, FindScope::Notes(_)) {
                        shapes.extend(page.objects().map(|shape| (shape, None)));
                    }
                    notes.push((page.id.as_str(), &page.notes));
                }
                if !matches!(scope, FindScope::Deck) {
                    ensure!(!notes.is_empty(), "找不到指定页面");
                }
            }
            FindScope::Table(id) => {
                shapes.extend(
                    self.table(id)?
                        .rows
                        .iter()
                        .flatten()
                        .map(|cell| (cell, None)),
                );
            }
            FindScope::Text { id, paragraph } => {
                let shape = self.shape(id)?;
                ensure!(shape.editable, "此对象的文字只读");
                shapes.push((shape, *paragraph));
            }
        }
        let mut values = Vec::new();
        let mut notes_edits = Vec::new();
        let mut count = 0;
        for (shape, paragraph) in shapes {
            if !shape.editable {
                continue;
            }
            let mut paragraphs = shape.flow_paragraphs();
            if shape.paragraphs.is_empty()
                && shape.can_color
                && self.source_values.get(&Field::Color.key(&shape.id)) != Some(&shape.color)
                && let Some(run) = paragraphs
                    .to_mut()
                    .first_mut()
                    .and_then(|p| p.runs.first_mut())
            {
                run.color = Some(shape.color.clone());
            }
            let mut paints = None;
            let mut after = Vec::with_capacity(paragraphs.len());
            let mut changed = false;
            for (index, p) in paragraphs.iter().enumerate() {
                if paragraph.is_some_and(|target| target != index) {
                    after.push(p.clone());
                    continue;
                }
                let original: String = p.runs.iter().map(|r| r.text.as_str()).collect();
                let mut matches = nonempty_matches(&pattern, &original).peekable();
                if matches.peek().is_none() {
                    after.push(p.clone());
                    continue;
                }
                let paints = match &paints {
                    Some(paints) => paints,
                    None => paints.insert(self.run_paints(&shape.id, &edit.style)?),
                };
                let (hits, rewritten) = edit_paragraph(p, matches, &edit, paints, &mut after)?;
                count += hits;
                changed |= rewritten;
            }
            if changed {
                let before = shape.text_flow().encode();
                let after = TextFlow {
                    active: true,
                    plain_text: None,
                    paragraphs: after,
                }
                .encode();
                if before != after {
                    values.push((shape.id.clone(), Field::TextFlow, before, after));
                }
            }
        }
        for (id, note) in notes {
            let slide = self.source_slide(id);
            let mut paints = None;
            let mut after = Vec::with_capacity(note.paragraphs.len());
            let mut changed = false;
            for paragraph in &note.paragraphs {
                let original: String = paragraph.runs.iter().map(|run| run.text.as_str()).collect();
                let mut matches = nonempty_matches(&pattern, &original).peekable();
                if matches.peek().is_none() {
                    after.push(paragraph.clone());
                    continue;
                }
                let paints = match &paints {
                    Some(paints) => paints,
                    None => paints.insert(RunPaints::resolve(&edit.style, |color| {
                        crate::pptx::notes::edit_color(&self.source, slide, color)
                    })?),
                };
                let (hits, rewritten) =
                    edit_paragraph(paragraph, matches, &edit, paints, &mut after)?;
                count += hits;
                changed |= rewritten;
            }
            if changed {
                notes_edits.push(NotesEdit {
                    slide: id.into(),
                    before: note.value(),
                    after: crate::pptx::notes::patch(&self.source, slide, note, after)?,
                });
            }
        }
        let bounds = self.table_reflow_bounds(&values)?;
        if !bounds.is_empty() {
            self.plan_connections(&bounds, &mut values)?;
        }
        self.apply_object_batch(actor, values, None, vec![], notes_edits)?;
        Ok(count)
    }
}

fn nonempty_matches<'a>(
    pattern: &'a regex::Regex,
    text: &'a str,
) -> impl Iterator<Item = regex::Captures<'a>> {
    pattern
        .captures_iter(text)
        .filter(|matched| !matched.get(0).unwrap().is_empty())
}

fn replacement(edit: &FindEdit, matched: &regex::Captures<'_>) -> Option<String> {
    edit.replace.as_ref().map(|text| {
        if edit.regex {
            let mut result = String::new();
            matched.expand(text, &mut result);
            result
        } else {
            text.clone()
        }
    })
}

fn take_runs(pending: &mut VecDeque<TextRun>, offset: &mut usize, until: usize) -> Vec<TextRun> {
    let mut result = Vec::new();
    while *offset < until {
        let mut run = pending.pop_front().expect("匹配范围来自段落原文");
        if run.text.len() > until - *offset {
            let suffix = run.text.split_off(until - *offset);
            pending.push_front(TextRun {
                text: suffix,
                ..run.clone()
            });
        }
        *offset += run.text.len();
        result.push(run);
    }
    result
}

fn edit_paragraph<'a>(
    p: &TextParagraph,
    matches: impl Iterator<Item = regex::Captures<'a>>,
    edit: &FindEdit,
    paints: &RunPaints,
    output: &mut Vec<TextParagraph>,
) -> Result<(usize, bool)> {
    let mut pending: VecDeque<_> = p.runs.iter().cloned().collect();
    let mut offset = 0;
    let mut hits = 0;
    let mut changed = false;
    let mut typing_style = None;
    let mut runs = Vec::new();
    let finish = |mut runs: Vec<TextRun>, seed: Option<&TextRun>| {
        if runs.is_empty()
            && let Some(seed) = seed
        {
            runs.push(TextRun {
                text: String::new(),
                ..seed.clone()
            });
        }
        let mut paragraph = TextParagraph {
            source: p.source,
            source_defaults: p.source_defaults.clone(),
            end_size: p.end_size,
            layout: p.layout,
            tabs: p.tabs.clone(),
            list_style: p.list_style.clone(),
            marker_size_override: p.marker_size_override,
            marker_image_override: p.marker_image_override.clone(),
            marker_choice_override: p.marker_choice_override.clone(),
            indent_override: p.indent_override,
            spacing_override: p.spacing_override,
            align: p.align.clone(),
            align_override: p.align_override,
            rtl: p.rtl,
            rtl_override: p.rtl_override,
            runs,
        };
        paragraph.fit_font(24.);
        paragraph
    };
    for matched in matches {
        let value = matched.get(0).unwrap();
        let text = replacement(edit, &matched);
        if edit.style == RunStyle::default() && text.as_deref() == Some(value.as_str()) {
            hits += 1;
            continue;
        }
        let range = value.range();
        runs.extend(take_runs(&mut pending, &mut offset, range.start));
        let mut selected = take_runs(&mut pending, &mut offset, range.end);
        if let Some(text) = text {
            ensure!(
                selected
                    .iter()
                    .all(|run| run.editable || run.text.is_empty()),
                "匹配包含自动字段或手动换行"
            );
            let text = text.replace("\r\n", "\n");
            ensure!(
                text.chars().all(|ch| matches!(ch, '\n' | '\t')
                    || (ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}'))),
                "替换文字含不支持的控制字符"
            );
            let mut template = selected
                .iter()
                .find(|run| run.editable && !run.text.is_empty())
                .context("匹配没有可编辑文字")?
                .clone();
            if edit.style != RunStyle::default() {
                apply_run_style(&mut template, edit.style.clone(), paints)?;
            }
            let mut lines = text.split('\n').peekable();
            while let Some(line) = lines.next() {
                if !line.is_empty() {
                    runs.push(TextRun {
                        text: line.into(),
                        ..template.clone()
                    });
                }
                if lines.peek().is_some() {
                    output.push(finish(std::mem::take(&mut runs), Some(&template)));
                }
            }
            typing_style = Some(template);
            changed = true;
            hits += 1;
        } else {
            let mut found = false;
            for run in &mut selected {
                if run.editable && !run.text.is_empty() {
                    apply_run_style(run, edit.style.clone(), paints)?;
                    found = true;
                }
            }
            hits += usize::from(found);
            changed |= found;
            runs.extend(selected);
        }
    }
    runs.extend(pending);
    output.push(if changed {
        finish(runs, typing_style.as_ref())
    } else {
        p.clone()
    });
    Ok((hits, changed))
}
