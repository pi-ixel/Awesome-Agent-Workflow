use super::*;
use crate::document::{
    MarkerChoice, MarkerChoiceOverride, MarkerImage, ParagraphAlign, ParagraphIndent,
    ParagraphListStyle, ParagraphMarker, ParagraphMarkerKind, ParagraphSpacing, RunOutline,
    RunStyle, TextParagraph, TextRun,
};

#[derive(Serialize, Deserialize)]
pub(crate) struct TextAnchor {
    pub needle: String,
    pub after: bool,
    pub regex: bool,
}

pub(crate) enum ParagraphEdit {
    Marker(MarkerChoice),
    Format(Option<ParagraphAlign>, Option<bool>),
    Spacing(ParagraphSpacing),
    Indent(ParagraphIndent),
    ShiftIndent(i32),
}

impl ParagraphEdit {
    fn apply(&self, paragraph: &mut TextParagraph) -> Result<bool> {
        match self {
            Self::Marker(choice) => {
                if matches!(choice, MarkerChoice::Clear)
                    && paragraph.list_style.as_ref().and_then(|style| style.marker.as_ref()).is_none()
                {
                    return Ok(false);
                }
                let (set_indent, retained) = update_marker(paragraph, choice.kind());
                paragraph.marker_image_override = None;
                paragraph.marker_choice_override = Some(MarkerChoiceOverride {
                    choice: choice.clone(),
                    set_indent,
                    retained,
                });
            }
            Self::Format(align, rtl) => {
                let align = align.filter(|align| paragraph.align != align.native());
                let rtl = rtl.filter(|&rtl| paragraph.rtl.unwrap_or_default() != rtl);
                if align.is_none() && rtl.is_none() {
                    return Ok(false);
                }
                if let Some(align) = align {
                    paragraph.align = align.native().into();
                    paragraph.align_override = Some(align);
                }
                if let Some(rtl) = rtl {
                    paragraph.rtl = Some(rtl);
                    paragraph.rtl_override = Some(rtl);
                }
            }
            Self::Spacing(spacing) => {
                spacing.apply(paragraph.layout.as_mut().context("此段落没有可编辑的间距")?);
                let stored = paragraph.spacing_override.get_or_insert(ParagraphSpacing([None; 3]));
                for (current, update) in stored.0.iter_mut().zip(spacing.0) {
                    if update.is_some() {
                        *current = update;
                    }
                }
            }
            Self::Indent(_) | Self::ShiftIndent(_) => {
                let style = paragraph.list_style.get_or_insert(ParagraphListStyle {
                    level: 0,
                    margin_left: 0,
                    margin_right: 0,
                    indent: 0,
                    marker: None,
                });
                let indent = match self {
                    Self::Indent(indent) => *indent,
                    Self::ShiftIndent(delta) => {
                        let left = style.margin_left.saturating_add(*delta).clamp(0, 51_206_400);
                        ParagraphIndent { left, first: style.indent.max(-left) }
                    }
                    _ => unreachable!(),
                };
                style.margin_left = indent.left;
                style.indent = indent.first;
                if style.marker.is_none() && style.margin_left == 0 && style.margin_right == 0 && style.indent == 0 {
                    paragraph.list_style = None;
                }
                paragraph.indent_override = Some(indent);
            }
        }
        Ok(true)
    }
}

#[derive(Default)]
pub(super) struct RunPaints {
    outline: Option<(String, Paint)>,
    outline_gradient: Option<crate::document::Gradient>,
    outline_pattern: Option<crate::document::PatternFill>,
    highlight: Option<(String, Paint)>,
}

impl RunPaints {
    pub(super) fn resolve(
        style: &RunStyle,
        color: impl Fn(&str) -> Result<(String, Paint)>,
    ) -> Result<Self> {
        ensure!(
            [
                style.outline_color.is_some(),
                style.outline_gradient.is_some(),
                style.outline_pattern.is_some()
            ]
            .into_iter()
            .filter(|present| *present)
            .count()
                <= 1,
            "文字描边只能指定一种填充"
        );
        let mut outline_gradient = style.outline_gradient.clone();
        if let Some(gradient) = &mut outline_gradient {
            for stop in &mut gradient.stops {
                let (_, paint) = color(&stop.color)?;
                stop.color = paint.color.context("渐变色标必须有颜色")?;
                if stop.binding.is_none() {
                    stop.binding = paint.binding;
                }
            }
            gradient.normalize_with_linear_tile(true)?;
        }
        let mut outline_pattern = style.outline_pattern.clone();
        if let Some(pattern) = &mut outline_pattern {
            for entry in [&mut pattern.foreground, &mut pattern.background] {
                if let Some(value) = &entry.color {
                    let (_, resolved) = color(value)?;
                    entry.color = Some(resolved.color.context("图案颜色必须有颜色")?);
                    entry.binding = entry.binding.take().or(resolved.binding);
                }
            }
            pattern.normalize()?;
            for entry in [&mut pattern.foreground, &mut pattern.background] {
                entry.opacity = (entry.opacity * 100_000.).round() / 100_000.;
            }
        }
        Ok(Self {
            outline: style.outline_color.as_deref().map(&color).transpose()?,
            outline_gradient,
            outline_pattern,
            highlight: style.highlight.as_deref().map(color).transpose()?,
        })
    }
}

fn position(paragraphs: &[TextParagraph], mut offset: usize) -> Result<(usize, usize)> {
    for (index, paragraph) in paragraphs.iter().enumerate() {
        let len = length(paragraph);
        if offset <= len {
            return Ok((index, offset));
        }
        offset -= len + 1;
    }
    anyhow::bail!("选区越界")
}

fn length(paragraph: &TextParagraph) -> usize {
    paragraph
        .runs
        .iter()
        .map(|r| r.text.encode_utf16().count())
        .sum()
}

fn slice(paragraph: &TextParagraph, bounds: Range<usize>, removed: bool) -> Result<Vec<TextRun>> {
    let mut offset = 0;
    let mut items = Vec::new();
    for run in &paragraph.runs {
        let end = offset + run.text.encode_utf16().count();
        let start_at = bounds.start.max(offset);
        let end_at = bounds.end.min(end);
        if start_at < end_at {
            ensure!(!removed || run.editable, "选区包含自动字段或手动换行");
            let start = byte_at_utf16(&run.text, start_at - offset)?;
            let finish = byte_at_utf16(&run.text, end_at - offset)?;
            let mut run = run.clone();
            run.text = run.text[start..finish].into();
            items.push(run);
        }
        offset = end;
    }
    Ok(items)
}

fn update_marker(
    paragraph: &mut TextParagraph,
    kind: Option<ParagraphMarkerKind>,
) -> (bool, Option<ParagraphMarker>) {
    let style = paragraph.list_style.get_or_insert(ParagraphListStyle {
        level: 0,
        margin_left: 0,
        margin_right: 0,
        indent: 0,
        marker: None,
    });
    let was_generated = paragraph
        .marker_image_override
        .as_ref()
        .is_some_and(|edit| edit.set_indent)
        || paragraph
            .marker_choice_override
            .as_ref()
            .is_some_and(|edit| edit.set_indent);
    let had_marker = style.marker.is_some();
    let retained = style.marker.take().or_else(|| {
        paragraph
            .marker_choice_override
            .as_ref()
            .and_then(|edit| edit.retained.clone())
    });
    let set_indent = paragraph.indent_override.is_none()
        && kind.is_some()
        && (was_generated || (!had_marker && style.margin_left == 0 && style.indent == 0));
    if set_indent {
        style.margin_left = MarkerImage::INDENT;
        style.indent = -MarkerImage::INDENT;
    } else if was_generated && paragraph.indent_override.is_none() {
        style.margin_left = 0;
        style.indent = 0;
    }
    if let Some(kind) = kind {
        style.marker = Some(match retained {
            Some(mut marker) => {
                marker.kind = kind;
                marker
            }
            None => ParagraphMarker {
                kind,
                scale: None,
                size: None,
                font: None,
                color: None,
            },
        });
        (set_indent, None)
    } else {
        if style.margin_left == 0 && style.margin_right == 0 && style.indent == 0 {
            paragraph.list_style = None;
        }
        (false, retained)
    }
}

fn marker_paragraph(
    shape: &Shape,
    index: usize,
    version: u64,
    paragraphs: &mut [TextParagraph],
) -> Result<()> {
    let paragraph = paragraphs.get(index).context("找不到段落")?;
    let current = if shape.paragraphs.is_empty() {
        shape.version
    } else {
        paragraph.version()
    };
    ensure!(current == version, "段落已变化，请重新读取");
    ensure!(
        paragraph
            .runs
            .iter()
            .any(|run| run.editable && !run.text.trim().is_empty()),
        "请选择已有文字的列表段落"
    );
    Ok(())
}

impl Draft {
    pub(super) fn run_paints(&self, id: &str, style: &RunStyle) -> Result<RunPaints> {
        RunPaints::resolve(style, |color| {
            let (slide, _) = id.rsplit_once('#').context("无效的文字对象标识")?;
            crate::pptx::edit_text_color(&self.source, self.source_slide(slide), color)
        })
    }

    pub(crate) fn set_marker_image(
        &mut self,
        id: &str,
        index: usize,
        version: u64,
        bytes: Vec<u8>,
        actor: &str,
    ) -> Result<()> {
        let (format, _) = crate::pptx::inspect_upload(&bytes)?;
        let digest = fingerprint(&bytes);
        let shape = self.shape(id)?;
        ensure!(
            shape.editable,
            "请选择可编辑的文本对象或表格单元格"
        );
        let mut paragraphs = shape.flow_paragraphs().into_owned();
        marker_paragraph(shape, index, version, &mut paragraphs)?;
        let paragraph = &mut paragraphs[index];
        let mut edit = MarkerImage {
            image: InsertedImage {
                digest: digest.clone(),
                format,
            },
            set_indent: false,
        };
        (edit.set_indent, _) = update_marker(
            paragraph,
            Some(ParagraphMarkerKind::Picture {
                asset: edit.asset(),
            }),
        );
        paragraph.marker_image_override = Some(edit.clone());
        paragraph.marker_choice_override = None;
        let before = shape.text_flow().encode();
        let after = TextFlow {
            active: true,
            plain_text: None,
            paragraphs,
        }
        .encode();
        if before != after {
            self.apply_values(actor, vec![(id.into(), Field::TextFlow, before, after)])?;
            self.images.entry(digest).or_insert(bytes);
            self.bullet_assets.insert(edit.relation_id(), edit);
        }
        Ok(())
    }

    pub(crate) fn set_marker_choice(
        &mut self,
        id: &str,
        index: usize,
        version: u64,
        choice: MarkerChoice,
        actor: &str,
    ) -> Result<()> {
        self.edit_paragraphs(id, &[(index, version)], ParagraphEdit::Marker(choice), actor, true)
    }

    pub(crate) fn set_paragraph_format(
        &mut self,
        id: &str,
        index: usize,
        version: u64,
        align: Option<ParagraphAlign>,
        rtl: Option<bool>,
        actor: &str,
    ) -> Result<()> {
        self.edit_paragraphs(id, &[(index, version)], ParagraphEdit::Format(align, rtl), actor, true)
    }

    pub(crate) fn set_paragraph_spacing(
        &mut self,
        id: &str,
        index: usize,
        version: u64,
        spacing: ParagraphSpacing,
        actor: &str,
    ) -> Result<()> {
        self.edit_paragraphs(id, &[(index, version)], ParagraphEdit::Spacing(spacing), actor, true)
    }

    pub(crate) fn set_paragraph_indent(
        &mut self,
        id: &str,
        index: usize,
        version: u64,
        indent: ParagraphIndent,
        actor: &str,
    ) -> Result<()> {
        self.edit_paragraphs(id, &[(index, version)], ParagraphEdit::Indent(indent), actor, true)
    }

    // 表格选区内的文字与段落使用同一批次，保留各格未修改的格式和自动字段。
    pub(crate) fn format_table_text(
        &mut self,
        id: &str,
        version: u64,
        [row, col, rows, cols]: [usize; 4],
        style: Option<RunStyle>,
        edit: Option<ParagraphEdit>,
    ) -> Result<()> {
        ensure!(self.rev == version, "文稿已改变，请重新选择单元格");
        ensure!(style.is_some() || edit.is_some(), "缺少文字格式");
        let table = self.table(id)?;
        ensure!(table.can_edit_structure, "当前表格只读");
        let top = row.checked_sub(1).context("行号从 1 开始")?;
        let left = col.checked_sub(1).context("列号从 1 开始")?;
        ensure!(rows > 0 && cols > 0 && rows <= table.rows.len().saturating_sub(top)
            && cols <= table.rows[0].len().saturating_sub(left), "表格选区越界");
        let paints = style.as_ref().map(|s| self.run_paints(id, s)).transpose()?;
        let mut values = Vec::new();
        for line in &table.rows[top..top + rows] {
            for cell in &line[left..left + cols] {
                if cell.cell.as_ref().is_some_and(|tc| tc.covered) { continue; }
                ensure!(cell.editable, "选区包含只读单元格");
                let mut paragraphs = cell.flow_paragraphs().into_owned();
                let mut changed = false;
                for p in &mut paragraphs {
                    if let Some(edit) = &edit {
                        changed |= edit.apply(p)?;
                    }
                    if let (Some(style), Some(paints)) = (&style, &paints) {
                        for run in p.runs.iter_mut().filter(|run| run.editable) {
                            apply_run_style(run, style.clone(), paints)?;
                            changed = true;
                        }
                    }
                }
                if changed {
                    let before = cell.text_flow().encode();
                    let after = TextFlow { active: true, plain_text: None, paragraphs }.encode();
                    if before != after {
                        values.push((cell.id.clone(), Field::TextFlow, before, after));
                    }
                }
            }
        }
        self.apply_values("用户", values)
    }

    pub(crate) fn edit_paragraphs(
        &mut self,
        id: &str,
        targets: &[(usize, u64)],
        edit: ParagraphEdit,
        actor: &str,
        require_text: bool,
    ) -> Result<()> {
        let shape = self.shape(id)?;
        ensure!(
            shape.editable,
            "请选择可编辑的段落"
        );
        ensure!(!targets.is_empty() && targets.windows(2).all(|pair| pair[0].0 < pair[1].0),
            "段落需按文稿顺序指定且不可重复");
        let mut paragraphs = shape.flow_paragraphs().into_owned();
        let mut changed = false;
        for &(index, version) in targets {
            if require_text {
                marker_paragraph(shape, index, version, &mut paragraphs)?;
            } else {
                let paragraph = paragraphs.get(index).context("找不到段落")?;
                let current = if shape.paragraphs.is_empty() { shape.version } else { paragraph.version() };
                ensure!(current == version, "段落已变化，请重新读取");
            }
            changed |= edit.apply(&mut paragraphs[index])?;
        }
        if changed {
            let before = shape.text_flow().encode();
            let after = TextFlow { active: true, plain_text: None, paragraphs }.encode();
            if before != after {
                self.apply_values(actor, vec![(id.into(), Field::TextFlow, before, after)])?;
            }
        }
        Ok(())
    }

    pub(crate) fn format_marker_size(
        &mut self,
        id: &str,
        index: usize,
        version: u64,
        size: crate::document::MarkerSize,
        actor: &str,
    ) -> Result<()> {
        let shape = self.shape(id)?;
        ensure!(
            shape.editable,
            "此对象的段落只读"
        );
        let mut paragraphs = shape.flow_paragraphs().into_owned();
        let paragraph = paragraphs.get_mut(index).context("找不到段落")?;
        ensure!(!paragraph.runs.is_empty(), "请选择已有文字的列表段落");
        let current = if shape.paragraphs.is_empty() {
            shape.version
        } else {
            paragraph.version()
        };
        ensure!(current == version, "段落已变化，请重新读取");
        let marker = paragraph
            .list_style
            .as_mut()
            .and_then(|style| style.marker.as_mut())
            .context("该段落没有项目符号")?;
        (marker.scale, marker.size) = size.display_size();
        paragraph.marker_size_override = Some(size);
        let before = shape.text_flow().encode();
        let after = TextFlow {
            active: true,
            plain_text: None,
            paragraphs,
        }
        .encode();
        if before != after {
            self.apply_values(actor, vec![(id.into(), Field::TextFlow, before, after)])?;
        }
        Ok(())
    }

    pub(crate) fn format_range(
        &mut self,
        id: &str,
        paragraph: Option<usize>,
        selected: Range<usize>,
        version: u64,
        style: RunStyle,
        actor: &str,
    ) -> Result<()> {
        ensure!(selected.start < selected.end, "请选择要设置样式的文字");
        ensure!(style != RunStyle::default(), "请选择要修改的文字样式");
        let shape = self.shape(id)?;
        ensure!(shape.editable, "此对象的文字样式只读");
        let mut paragraphs = shape.flow_paragraphs().into_owned();
        let (first, start, last, end) = if let Some(index) = paragraph {
            let p = paragraphs.get(index).context("找不到段落")?;
            ensure!(
                p.version() == version,
                "段落已变化（{id}，第 {} 段，提交 {version}，当前 {}）。请 get 同一段落路径的 version",
                index + 1,
                p.version()
            );
            ensure!(selected.end <= length(p), "选区越界");
            (index, selected.start, index, selected.end)
        } else {
            ensure!(
                shape.version == version,
                "对象文字已更改（{id}，提交 {version}，当前 {}）。请 get --object 读取 version",
                shape.version
            );
            let (first, start) = position(&paragraphs, selected.start)?;
            let (last, end) = position(&paragraphs, selected.end)?;
            (first, start, last, end)
        };
        if shape.paragraphs.is_empty()
            && shape.can_color
            && self.source_values.get(&Field::Color.key(id)) != Some(&shape.color)
        {
            paragraphs[0].runs[0].color = Some(shape.color.clone());
        }
        let color_edit = style.color.as_ref().and_then(|_| shape.effects.release_color(id, &mut paragraphs));
        let paints = self.run_paints(id, &style)?;
        style_selection(
            &mut paragraphs,
            (first, start)..(last, end),
            &style,
            &paints,
        )?;
        let before = shape.text_flow().encode();
        let after = TextFlow {
            active: true,
            plain_text: None,
            paragraphs,
        }
        .encode();
        let mut values = color_edit.into_iter().collect::<Vec<_>>();
        if before != after {
            values.push((id.into(), Field::TextFlow, before, after));
        }
        self.apply_values(actor, values)
    }

    pub(crate) fn format_note_range(
        &mut self,
        slide: &str,
        selected: Range<usize>,
        version: u64,
        style: RunStyle,
        actor: &str,
    ) -> Result<()> {
        ensure!(selected.start < selected.end, "请选择要设置样式的文字");
        ensure!(style != RunStyle::default(), "请选择要修改的文字样式");
        let note = self.speaker_notes(slide)?;
        ensure!(note.version == version, "备注已更新，请重新读取后再编辑");
        let source = self.source_slide(slide);
        let mut paragraphs = note.paragraphs.clone();
        let start = position(&paragraphs, selected.start)?;
        let end = position(&paragraphs, selected.end)?;
        let paints = RunPaints::resolve(&style, |color| {
            crate::pptx::notes::edit_color(&self.source, source, color)
        })?;
        style_selection(&mut paragraphs, start..end, &style, &paints)?;
        let edit = NotesEdit {
            slide: slide.into(),
            before: note.value(),
            after: crate::pptx::notes::patch(&self.source, source, note, paragraphs)?,
        };
        self.apply_object_batch(actor, vec![], None, vec![], vec![edit])
    }

    pub(crate) fn edit_run(
        &mut self,
        id: &str,
        [paragraph, run]: [usize; 2],
        version: u64,
        style: RunStyle,
        text: Option<&str>,
        actor: &str,
    ) -> Result<()> {
        let shape = self.shape(id)?;
        ensure!(shape.editable, "此对象的文字样式只读");
        let mut paragraphs = shape.flow_paragraphs().into_owned();
        let color_edit = style.color.as_ref().and_then(|_| shape.effects.release_color(id, &mut paragraphs));
        let item = paragraphs
            .get_mut(paragraph)
            .and_then(|p| p.runs.get_mut(run))
            .context("找不到文字区间")?;
        ensure!(item.editable, "此文字区间只读");
        ensure!(
            item.version == version,
            "文字区间已更改（{id}，第 {} 段第 {} 个区间，提交 {version}，当前 {}）。请 get 同一文字区间路径的 version",
            paragraph + 1,
            run + 1,
            item.version
        );
        if shape.paragraphs.is_empty()
            && shape.can_color
            && self.source_values.get(&Field::Color.key(id)) != Some(&shape.color)
        {
            item.color = Some(shape.color.clone());
        }
        let paints = self.run_paints(id, &style)?;
        apply_run_style(item, style, &paints)?;
        if let Some(text) = text {
            ensure!(
                text.chars().all(|ch| ch == '\t'
                    || (shape.cell.is_none() && ch == '\n')
                    || (ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}'))),
                "文字含不支持的控制字符"
            );
            item.text = text.into();
        }
        paragraphs[paragraph].fit_font(24.);
        let before = shape.text_flow().encode();
        let after = TextFlow {
            active: true,
            plain_text: None,
            paragraphs,
        }
        .encode();
        let mut values = color_edit.into_iter().collect::<Vec<_>>();
        if before != after {
            values.push((id.into(), Field::TextFlow, before, after));
        }
        self.apply_values(actor, values)
    }

    pub(super) fn restore_run_typography(&self, id: &str, value: &mut String) -> Result<()> {
        let mut flow: TextFlow = serde_json::from_str(value)?;
        let native = self.shape(id).ok().map(Shape::flow_paragraphs);
        for paragraph in &mut flow.paragraphs {
            let source = native
                .as_deref()
                .and_then(|paragraphs| paragraphs.get(paragraph.source));
            if paragraph.layout.is_none()
                && let Some(layout) = source.and_then(|p| p.layout)
            {
                paragraph.layout = Some(layout);
                paragraph.fit_font(layout.font_size);
            }
            if paragraph.list_style.is_none()
                && paragraph.marker_choice_override.is_none()
                && paragraph.indent_override.is_none()
            {
                paragraph.list_style = source.and_then(|source| source.list_style.clone());
            }
            if paragraph.rtl.is_none() {
                paragraph.rtl = source.and_then(|source| source.rtl);
            }
        }
        if id.contains("/cell[") {
            *value = flow.encode();
            return Ok(());
        }
        for run in flow
            .paragraphs
            .iter_mut()
            .flat_map(|paragraph| &mut paragraph.runs)
        {
            let [paragraph, index] = run.source;
            if let Some(origin) = native
                .as_deref()
                .and_then(|p| p.get(paragraph))
                .and_then(|p| p.runs.get(index))
            {
                if run.underline_style.is_none() {
                    let legacy = run
                        .style_override
                        .as_ref()
                        .and_then(|style| style.underline);
                    run.underline_style = match legacy {
                        Some(true) => Some("sng".into()),
                        Some(false) => Some("none".into()),
                        None => origin.underline_style.clone(),
                    };
                }
                if run.strike.is_none() {
                    run.strike.clone_from(&origin.strike);
                }
                run.spacing = run.spacing.or(origin.spacing);
                run.baseline = run.baseline.or(origin.baseline);
                run.kern = run.kern.or(origin.kern);
                if run.outline.is_none() {
                    run.outline.clone_from(&origin.outline);
                }
                if run.highlight.is_none()
                    && run
                        .style_override
                        .as_ref()
                        .is_none_or(|style| style.highlight.is_none())
                {
                    run.highlight.clone_from(&origin.highlight);
                }
            }
        }
        *value = flow.encode();
        Ok(())
    }

    pub(crate) fn insert_matching_run(
        &mut self,
        id: &str,
        paragraph: Option<usize>,
        version: u64,
        anchor: &TextAnchor,
        text: &str,
        actor: &str,
    ) -> Result<()> {
        ensure!(!anchor.needle.is_empty(), "查找内容不能为空");
        ensure!(
            !text.is_empty() && !text.contains(['\r', '\n']),
            "请输入非空的单行区间文字"
        );
        let shape = self.shape(id)?;
        let paragraphs = shape.flow_paragraphs();
        let expected = match paragraph {
            Some(index) if !shape.paragraphs.is_empty() => paragraphs
                .get(index)
                .context("找不到要查找的段落")?
                .version(),
            _ => shape.version,
        };
        ensure!(expected == version, "文字已更改，请重新查找");
        let pattern = anchor
            .regex
            .then(|| regex::Regex::new(&anchor.needle))
            .transpose()
            .context("无效的正则表达式")?;
        let mut offset = 0;
        for (index, item) in paragraphs.iter().enumerate() {
            if paragraph.is_none_or(|target| target == index) {
                let content: String = item.runs.iter().map(|run| run.text.as_str()).collect();
                let bounds = if let Some(pattern) = &pattern {
                    pattern.find(&content).map(|matched| matched.range())
                } else {
                    content
                        .find(&anchor.needle)
                        .map(|at| at..at + anchor.needle.len())
                };
                if let Some(bounds) = bounds {
                    let end = if anchor.after {
                        bounds.end
                    } else {
                        bounds.start
                    };
                    let position = offset + content[..end].encode_utf16().count();
                    return self.replace_text_flow(
                        id,
                        position..position,
                        shape.version,
                        text,
                        actor,
                    );
                }
            }
            offset += length(item) + 1;
        }
        anyhow::bail!("未找到匹配文字")
    }

    pub(crate) fn replace_text_flow(
        &mut self,
        id: &str,
        selected: Range<usize>,
        version: u64,
        replacement: &str,
        actor: &str,
    ) -> Result<()> {
        let shape = self.shape(id)?;
        ensure!(
            shape.version == version,
            "对象文字已更改（{id}，提交 {version}，当前 {}）。请 get --object 读取 version",
            shape.version
        );
        let before = shape.text_flow().encode();
        let after = self
            .plan_text_flow(shape, selected, replacement, &shape.color)?
            .encode();
        if before != after {
            self.apply_values(actor, vec![(id.into(), Field::TextFlow, before, after)])?;
        }
        Ok(())
    }

    pub(super) fn plan_text_flow(
        &self,
        shape: &Shape,
        selected: Range<usize>,
        replacement: &str,
        color: &str,
    ) -> Result<TextFlow> {
        ensure!(
            shape.editable && (!shape.paragraphs.is_empty() || shape.plain_flow.is_some()),
            "此对象暂不支持跨段编辑"
        );
        ensure!(selected.start <= selected.end, "选区越界");
        let replacement = replacement.replace("\r\n", "\n");
        ensure!(
            replacement
                .chars()
                .all(|c| matches!(c, '\n' | '\t')
                    || (c >= ' ' && !matches!(c, '\u{fffe}' | '\u{ffff}'))),
            "文字含不支持的控制字符"
        );
        let mut ps = shape.flow_paragraphs();
        if shape.paragraphs.is_empty()
            && shape.can_color
            && self
                .source_values
                .get(&Field::Color.key(&shape.id))
                .map(String::as_str)
                != Some(color)
        {
            ps.to_mut()[0].runs[0].color = Some(color.into());
        }
        if selected.is_empty() && replacement.is_empty() {
            return Ok(shape.text_flow());
        }
        Ok(TextFlow {
            active: true,
            plain_text: None,
            paragraphs: splice_paragraphs(ps.into_owned(), selected, &replacement)?,
        })
    }
}

pub(super) fn splice_paragraphs(
    mut ps: Vec<TextParagraph>,
    selected: Range<usize>,
    replacement: &str,
) -> Result<Vec<TextParagraph>> {
    let (first, start) = position(&ps, selected.start)?;
    let (last, end) = position(&ps, selected.end)?;
    if selected.is_empty() {
        let mut offset = 0;
        for run in &ps[first].runs {
            let end = offset + run.text.encode_utf16().count();
            ensure!(
                run.editable || start <= offset || start >= end,
                "插入位置在自动字段内"
            );
            offset = end;
        }
    }
    for (index, p) in ps.iter().enumerate().take(last + 1).skip(first) {
        let start = if index == first { start } else { 0 };
        let end = if index == last { end } else { length(p) };
        slice(p, start..end, true)?;
    }
    let prefix = slice(&ps[first], 0..start, false)?;
    let suffix = slice(&ps[last], end..length(&ps[last]), false)?;
    let at_start = slice(&ps[first], start..length(&ps[first]), false)?;
    let ahead = at_start.first().filter(|r| r.editable);
    let behind = prefix.last().filter(|r| r.editable);
    let base = if selected.is_empty() {
        behind.or(ahead)
    } else {
        ahead.or(behind)
    }
    .or_else(|| ps[first].runs.iter().find(|r| r.editable))
    .or_else(|| suffix.iter().find(|r| r.editable))
    .or_else(|| ps.iter().flat_map(|p| &p.runs).find(|r| r.editable))
    .context("找不到可编辑的文字样式")?
    .clone();
    let mut affected: Vec<_> = replacement
        .split('\n')
        .map(|text| TextParagraph {
            source: ps[first].source,
            source_defaults: ps[first].source_defaults.clone(),
            layout: ps[first].layout,
            tabs: ps[first].tabs.clone(),
            list_style: ps[first].list_style.clone(),
            marker_size_override: ps[first].marker_size_override,
            marker_image_override: ps[first].marker_image_override.clone(),
            marker_choice_override: ps[first].marker_choice_override.clone(),
            indent_override: ps[first].indent_override,
            spacing_override: ps[first].spacing_override,
            end_size: ps[first].end_size,
            align: ps[first].align.clone(),
            align_override: ps[first].align_override,
            rtl: ps[first].rtl,
            rtl_override: ps[first].rtl_override,
            runs: if text.is_empty() {
                Vec::new()
            } else {
                vec![TextRun {
                    text: text.into(),
                    ..base.clone()
                }]
            },
        })
        .collect();
    affected[0].runs.splice(0..0, prefix);
    affected.last_mut().unwrap().runs.extend(suffix);
    for paragraph in &mut affected {
        if paragraph.runs.is_empty() {
            paragraph.runs.push(TextRun {
                text: String::new(),
                ..base.clone()
            });
        }
        paragraph.fit_font(24.);
    }
    ps.splice(first..=last, affected);
    Ok(ps)
}

fn style_selection(
    paragraphs: &mut [TextParagraph],
    selected: Range<(usize, usize)>,
    style: &RunStyle,
    paints: &RunPaints,
) -> Result<()> {
    let (first, start) = selected.start;
    let (last, end) = selected.end;
    let mut any_selected = false;
    for (index, p) in paragraphs.iter_mut().enumerate().take(last + 1).skip(first) {
        let start = if index == first { start } else { 0 };
        let end = if index == last { end } else { length(p) };
        let mut offset = 0;
        let mut runs = Vec::with_capacity(p.runs.len());
        for mut run in std::mem::take(&mut p.runs) {
            let early = offset;
            offset += run.text.encode_utf16().count();
            let from = start.max(early);
            let to = end.min(offset);
            if from >= to {
                runs.push(run);
                continue;
            }
            let from = byte_at_utf16(&run.text, from - early)?;
            let to = byte_at_utf16(&run.text, to - early)?;
            if !run.editable {
                runs.push(run);
                continue;
            }
            if from > 0 {
                runs.push(TextRun {
                    text: run.text[..from].into(),
                    ..run.clone()
                });
            }
            let suffix = (to < run.text.len()).then(|| TextRun {
                text: run.text[to..].into(),
                ..run.clone()
            });
            run.text = run.text[from..to].into();
            apply_run_style(&mut run, style.clone(), paints)?;
            runs.push(run);
            runs.extend(suffix);
            any_selected = true;
        }
        p.runs = runs;
        p.fit_font(24.);
    }
    ensure!(any_selected, "选区没有可编辑文字");
    Ok(())
}

pub(super) fn apply_run_style(
    item: &mut TextRun,
    style: RunStyle,
    paints: &RunPaints,
) -> Result<()> {
    let mut overrides = item.style_override.take().unwrap_or_default();
    if let Some(font) = style.font {
        ensure!(
            !font.trim().is_empty()
                && !font.starts_with('+')
                && font
                    .chars()
                    .all(|ch| ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}')),
            "字体名称无效"
        );
        item.font = Some(font.clone());
        let [_, east, complex] = crate::fonts::slots(&font, &item.text);
        for (index, enabled) in [east, complex].into_iter().enumerate() {
            if enabled {
                item.script_fonts[index] = Some(font.clone());
                overrides.script_fonts[index] = Some(font.clone());
            }
        }
        overrides.font = Some(font);
    }
    for (index, face) in style.script_fonts.into_iter().enumerate() {
        if let Some(face) = face {
            ensure!(!face.is_empty() && crate::pptx::theme::font(&face).is_some(), "字体名称无效");
            item.script_fonts[index] = Some(face.clone());
            overrides.script_fonts[index] = Some(face);
        }
    }
    if let Some(size) = style.size {
        ensure!((1. ..=4000.).contains(&size), "字号须在 1 到 4000 pt 之间");
        let native_size = (size * 100.).round();
        item.size = Some(native_size / 75.);
        overrides.size = Some(native_size / 100.);
    }
    if let Some(color) = style.color {
        let color = crate::pptx::text_rgb(&color)?;
        item.color = Some(color.clone());
        overrides.color = Some(color);
    }
    for (value, current, explicit) in [
        (style.bold, &mut item.bold, &mut overrides.bold),
        (style.italic, &mut item.italic, &mut overrides.italic),
    ] {
        if let Some(value) = value {
            *current = value;
            *explicit = Some(value);
        }
    }
    ensure!(
        style.underline_style.is_none() || style.underline.is_none(),
        "下划线样式重复"
    );
    let underline = style.underline_style.or_else(|| {
        style
            .underline
            .map(|on| if on { "sng" } else { "none" }.into())
    });
    if let Some(underline) = underline {
        let native = match underline.as_str() {
            "single" | "sng" => "sng",
            "double" | "dbl" => "dbl",
            "none" | "words" | "heavy" | "dotted" | "dottedHeavy" | "dash" | "dashHeavy"
            | "dashLong" | "dashLongHeavy" | "dotDash" | "dotDashHeavy" | "dotDotDash"
            | "dotDotDashHeavy" | "wavy" | "wavyHeavy" | "wavyDbl" => &underline,
            _ => anyhow::bail!("无效的下划线样式"),
        };
        item.underline = native != "none";
        item.underline_style = Some(native.into());
        overrides.underline = None;
        overrides.underline_style = item.underline_style.clone();
    }
    if let Some(strike) = style.strike {
        let native = match strike.as_str() {
            "single" | "sngStrike" | "true" => "sngStrike",
            "double" | "dblStrike" => "dblStrike",
            "none" | "noStrike" | "false" => "noStrike",
            _ => anyhow::bail!("无效的删除线样式"),
        };
        item.strike = Some(native.into());
        overrides.strike = item.strike.clone();
    }
    if let Some(spacing) = style.spacing {
        ensure!(
            (-4000. ..=4000.).contains(&spacing),
            "字符间距须在 -4000 到 4000 pt 之间"
        );
        item.spacing = Some((spacing * 100.).round() / 100.);
        overrides.spacing = item.spacing;
    }
    if let Some(baseline) = style.baseline {
        let native = (baseline * 1000.).round();
        ensure!(
            (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&native),
            "基线偏移超出范围"
        );
        item.baseline = Some(native / 1000.);
        overrides.baseline = item.baseline;
    }
    if let Some(kern) = style.kern {
        ensure!(kern <= 400_000, "字偶距阈值超出范围");
        item.kern = Some(kern);
        overrides.kern = item.kern;
    }
    if let Some(width) = style.outline_width {
        ensure!(width <= RunOutline::MAX_WIDTH, "文字描边线宽超出范围");
        item.outline.get_or_insert_with(RunOutline::default).width = Some(width);
        overrides.outline_width = Some(width);
    }
    if let Some((color, paint)) = &paints.outline {
        let outline = item.outline.get_or_insert_with(RunOutline::default);
        outline.paint = Some(paint.clone());
        outline.pattern = None;
        overrides.outline_color = Some(color.clone());
        overrides.outline_gradient = None;
        overrides.outline_pattern = None;
    }
    if let Some(gradient) = &paints.outline_gradient {
        let outline = item.outline.get_or_insert_with(RunOutline::default);
        outline.paint = Some(Paint {
            gradient: Some(gradient.clone()),
            ..Paint::default()
        });
        outline.pattern = None;
        overrides.outline_gradient = Some(gradient.clone());
        overrides.outline_color = None;
        overrides.outline_pattern = None;
    }
    if let Some(pattern) = &paints.outline_pattern {
        let outline = item.outline.get_or_insert_with(RunOutline::default);
        outline.pattern = Some(pattern.clone());
        outline.paint = None;
        overrides.outline_pattern = Some(pattern.clone());
        overrides.outline_gradient = None;
        overrides.outline_color = None;
    }
    if let Some(dash) = style.outline_dash {
        let outline = item.outline.get_or_insert_with(RunOutline::default);
        outline.dash = dash;
        outline.dash_pattern = None;
        overrides.outline_dash = Some(dash);
    }
    if let Some(compound) = style.outline_compound {
        item.outline
            .get_or_insert_with(RunOutline::default)
            .compound = compound;
        overrides.outline_compound = Some(compound);
    }
    if let Some((color, paint)) = &paints.highlight {
        item.highlight = paint.color.is_some().then(|| paint.clone());
        overrides.highlight = Some(color.clone());
    }
    item.style_override = (overrides != RunStyle::default()).then_some(overrides);
    Ok(())
}

#[test]
fn reenabling_a_generated_list_restores_hanging_indent() {
    let mut paragraph = TextParagraph::default();
    let choice = MarkerChoice::Character("◆".into());
    let (set_indent, _) = update_marker(&mut paragraph, choice.kind());
    assert!(set_indent);
    paragraph.marker_choice_override = Some(MarkerChoiceOverride {
        choice: choice.clone(),
        set_indent,
        retained: None,
    });
    let (set_indent, retained) = update_marker(&mut paragraph, None);
    assert!(paragraph.list_style.is_none());
    paragraph.marker_choice_override = Some(MarkerChoiceOverride {
        choice: MarkerChoice::Clear,
        set_indent,
        retained,
    });
    let (set_indent, _) = update_marker(&mut paragraph, choice.kind());
    assert!(set_indent);
    assert_eq!(paragraph.list_style.unwrap().indent, -MarkerImage::INDENT);
}
#[test]
fn explicit_paragraph_indent_survives_list_changes() -> Result<()> {
    let indent = ParagraphIndent::parse("48pt,-42pt")?;
    assert_eq!(
        indent,
        ParagraphIndent {
            left: 609600,
            first: -533400
        }
    );
    for invalid in ["48pt", "12pt,-42pt", "-1pt,0", "inf,0", "5000pt,0"] {
        assert!(ParagraphIndent::parse(invalid).is_err());
    }
    let mut paragraph = TextParagraph {
        list_style: Some(ParagraphListStyle {
            level: 1,
            margin_left: indent.left,
            margin_right: 1000,
            indent: indent.first,
            marker: None,
        }),
        indent_override: Some(indent),
        ..Default::default()
    };
    let (generated, _) = update_marker(&mut paragraph, MarkerChoice::Character("•".into()).kind());
    assert!(!generated);
    update_marker(&mut paragraph, None);
    let style = paragraph.list_style.unwrap();
    assert_eq!(
        (
            style.level,
            style.margin_left,
            style.margin_right,
            style.indent
        ),
        (1, indent.left, 1000, indent.first)
    );
    Ok(())
}
