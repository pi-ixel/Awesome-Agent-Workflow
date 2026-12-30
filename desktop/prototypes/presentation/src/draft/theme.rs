use super::*;
use crate::document::{TextParagraph, ThemePalette};
use crate::pptx::theme as pptx_theme;

type Settings = BTreeMap<String, String>;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct ThemeEdit {
    part: String,
    before: Settings,
    after: Settings,
}

fn key(part: &str, slot: &str) -> String {
    let kind = if pptx_theme::COLOR_SLOTS.contains(&slot) {
        "color"
    } else {
        "font"
    };
    format!("{part}#{slot}:theme-{kind}")
}

pub(super) fn is_key(key: &str) -> bool {
    key.ends_with(":theme-color") || key.ends_with(":theme-font")
}

pub(super) fn values(
    themes: &BTreeMap<String, ThemePalette>,
) -> impl Iterator<Item = (String, String)> + '_ {
    themes.iter().flat_map(|(part, theme)| {
        theme
            .settings()
            .map(move |(slot, value)| (key(part, slot), value.clone()))
    })
}

impl Draft {
    pub(super) fn theme_updates(&self) -> BTreeMap<String, Settings> {
        self.deck
            .themes
            .iter()
            .filter_map(|(part, palette)| {
                let changes: Settings = palette
                    .settings()
                    .filter(|(slot, value)| self.source_values.get(&key(part, slot)) != Some(value))
                    .map(|(slot, value)| (slot.clone(), value.clone()))
                    .collect();
                (!changes.is_empty()).then(|| (part.clone(), changes))
            })
            .collect()
    }

    pub fn set_theme(
        &mut self,
        part: &str,
        version: u64,
        changes: Settings,
        actor: &str,
    ) -> Result<()> {
        for page in self.deck.slides.iter().filter(|page| page.theme.as_deref() == Some(part)) {
            self.require_preserved_imports(Some(&page.id))?;
        }
        let palette = self.deck.themes.get(part).context("找不到主题")?;
        ensure!(palette.version == version, "主题已更改，请重新读取");
        let mut before = Settings::new();
        let mut after = Settings::new();
        for (slot, value) in changes {
            let (current, normalized) = if let Some(color) = palette.colors.get(&slot) {
                (
                    color,
                    pptx_theme::color(&value).context("主题颜色需要六位 RGB 十六进制值")?,
                )
            } else if let Some(font) = palette.fonts.get(&slot) {
                (
                    font,
                    pptx_theme::font(&value).context("字体名称无效")?.to_owned(),
                )
            } else {
                anyhow::bail!("找不到主题属性 {slot}");
            };
            if current != &normalized {
                before.insert(slot.clone(), current.clone());
                after.insert(slot, normalized);
            }
        }
        if before.is_empty() {
            return Ok(());
        }
        self.replace_settings(part, &after)?;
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
            layout: None,
            show_settings: None,
            print_fields: None,
            animation: None,
            transition: None,
            theme: Some(ThemeEdit {
                part: part.into(),
                before,
                after,
            }),
            page_size: None,
        });
        Ok(())
    }

    pub(super) fn undo_theme(&mut self, index: usize, redo: bool) -> Result<()> {
        let edit = self.history[index]
            .theme
            .as_ref()
            .context("批次缺少主题修改")?;
        let part = edit.part.clone();
        ensure!(
            !self.history[index + 1..]
                .iter()
                .any(|b| { !b.undone && b.theme.as_ref().is_some_and(|other| other.part == part) }),
            "此主题已有后续编辑，请先撤销后续编辑"
        );
        let (expected, replacement) = if redo {
            (&edit.before, &edit.after)
        } else {
            (&edit.after, &edit.before)
        };
        ensure!(
            expected.iter().all(|(slot, expected)| {
                let theme = &self.deck.themes[&part];
                theme.colors.get(slot).or_else(|| theme.fonts.get(slot)) == Some(expected)
            }),
            "主题已被其他编辑修改"
        );
        let replacement = replacement.clone();
        self.replace_settings(&part, &replacement)?;
        self.history[index].undone = !redo;
        Ok(())
    }

    fn replace_settings(&mut self, part: &str, values: &Settings) -> Result<()> {
        let mut palette = self.deck.themes[part].clone();
        for (key, value) in values {
            palette
                .colors
                .get_mut(key)
                .or_else(|| palette.fonts.get_mut(key))
                .context("主题属性不再存在")?
                .clone_from(value);
        }
        palette.version = self.rev + 1;
        let previous = self.deck.themes.insert(part.into(), palette).unwrap();
        match self.build_inherited_view() {
            Ok(view) => {
                self.rev += 1;
                *self.theme_view.get_mut() = view.map(|view| (self.rev, view));
                Ok(())
            }
            Err(err) => {
                self.deck.themes.insert(part.into(), previous);
                Err(err)
            }
        }
    }

    pub(super) fn restore_themes(
        &mut self,
        mut saved: BTreeMap<String, ThemePalette>,
        history: &[Batch],
        rev: u64,
    ) -> Result<()> {
        let valid_settings = |part: &str, settings: &Settings| {
            self.deck.themes.get(part).is_some_and(|theme| {
                settings.iter().all(|(key, value)| {
                    if theme.colors.contains_key(key) {
                        pptx_theme::color(value).as_ref() == Some(value)
                    } else {
                        theme.fonts.contains_key(key) && pptx_theme::font(value) == Some(value)
                    }
                })
            })
        };
        ensure!(
            saved.iter().all(|(part, theme)| {
                theme.version > 0
                    && theme.version <= rev
                    && valid_settings(part, &theme.colors)
                    && valid_settings(part, &theme.fonts)
                    && theme.colors.keys().eq(self.deck.themes[part].colors.keys())
                    && (theme.fonts.is_empty()
                        || theme.fonts.keys().eq(self.deck.themes[part].fonts.keys()))
                    && theme.name == self.deck.themes[part].name
            }) && history.iter().filter_map(|b| b.theme.as_ref()).all(|edit| {
                !edit.before.is_empty()
                    && edit.before.keys().eq(edit.after.keys())
                    && valid_settings(&edit.part, &edit.before)
                    && valid_settings(&edit.part, &edit.after)
            }),
            "主题草稿无法恢复"
        );
        for (part, theme) in &mut saved {
            if theme.fonts.is_empty() {
                theme.fonts.clone_from(&self.deck.themes[part].fonts);
            }
        }
        self.deck.themes.extend(saved);
        *self.theme_view.get_mut() = None;
        Ok(())
    }

    pub(super) fn text_flow_ids(&self) -> BTreeSet<&str> {
        self.deck
            .slides
            .iter()
            .flat_map(|slide| slide.objects())
            .filter(|shape| {
                shape.has_text_flow || (shape.cell.is_some() && !shape.paragraphs.is_empty())
            })
            .map(|shape| shape.id.as_str())
            .collect()
    }

    pub(super) fn read_rendered(&self, source: &[u8], text_flows: &BTreeSet<&str>) -> Result<Deck> {
        let mut deck = document::read_for_save(source, text_flows)?;
        deck.refresh_dates(&self.date_clock);
        Ok(deck)
    }

    pub(super) fn apply_inheritance(&self, source: &[u8]) -> Result<Option<Vec<u8>>> {
        let layout = crate::pptx::layout::apply(source, self.layout_updates())?;
        let appearance = crate::pptx::layout::apply_appearances(
            layout.as_deref().unwrap_or(source),
            self.template_updates(),
            &self.images,
        )?;
        let theme = pptx_theme::apply(
            appearance
                .as_deref()
                .or(layout.as_deref())
                .unwrap_or(source),
            &self.theme_updates(),
        )?;
        let inherited = theme.or(appearance).or(layout);
        let charts = crate::pptx::chart::apply_template(
            inherited.as_deref().unwrap_or(source),
            &mut self.template_chart_edits()?,
        )?;
        Ok(charts.or(inherited))
    }

    pub(super) fn has_inheritance_updates(&self) -> bool {
        self.layout_updates().next().is_some()
            || self.template_updates().next().is_some()
            || !self.theme_updates().is_empty()
    }

    pub(super) fn build_inherited_view(&self) -> Result<Option<Deck>> {
        if !self.has_inheritance_updates() {
            return Ok(None);
        }
        let package = self.render_package()?;
        let updated = self
            .apply_inheritance(&package)?
            .context("无法预览版式或主题修改")?;
        let parsed = self.read_rendered(&updated, &self.text_flow_ids())?;
        ensure!(
            parsed.warnings == self.deck.warnings && parsed.slides.len() == self.deck.slides.len(),
            "版式或主题修改后无法完整预览"
        );
        let mut view = self.deck.clone();
        for (master, rendered) in view.masters.iter_mut().zip(parsed.masters) {
            master.name = rendered.name;
            master.placeholders = rendered.placeholders;
            master.objects = rendered.objects;
            master.scene = rendered.scene;
            master.appearance.background = rendered.appearance.background;
            master.appearance.background_edges = rendered.appearance.background_edges;
            master.appearance.background_shadow = rendered.appearance.background_shadow;
            master.appearance.background_glow = rendered.appearance.background_glow;
            master.appearance.background_outer_shadow = rendered.appearance.background_outer_shadow;
            master.appearance.background_reflection = rendered.appearance.background_reflection;
            master.appearance.background_overlay = rendered.appearance.background_overlay;
        }
        for (layout, rendered) in view.layouts.iter_mut().zip(parsed.layouts) {
            layout.name = rendered.name;
            layout.text_slots = rendered.text_slots;
            layout.picture_slots = rendered.picture_slots;
            layout.chart_slots = rendered.chart_slots;
            layout.table_slots = rendered.table_slots;
            layout.placeholders = rendered.placeholders;
            layout.objects = rendered.objects;
            layout.scene = rendered.scene;
            layout.appearance.background = rendered.appearance.background;
            layout.appearance.background_edges = rendered.appearance.background_edges;
            layout.appearance.background_shadow = rendered.appearance.background_shadow;
            layout.appearance.background_glow = rendered.appearance.background_glow;
            layout.appearance.background_outer_shadow = rendered.appearance.background_outer_shadow;
            layout.appearance.background_reflection = rendered.appearance.background_reflection;
            layout.appearance.background_overlay = rendered.appearance.background_overlay;
        }
        for (slide, rendered) in view.slides.iter_mut().zip(parsed.slides) {
            ensure!(
                slide.id == rendered.id && slide.layout == rendered.layout,
                "预览的幻灯片和版式不一致"
            );
            slide.theme = rendered.theme.clone();
            slide
                .appearance
                .background
                .clone_from(&rendered.appearance.background);
            slide.appearance.background_edges = rendered.appearance.background_edges;
            slide
                .appearance
                .background_shadow
                .clone_from(&rendered.appearance.background_shadow);
            slide
                .appearance
                .background_glow
                .clone_from(&rendered.appearance.background_glow);
            slide
                .appearance
                .background_outer_shadow
                .clone_from(&rendered.appearance.background_outer_shadow);
            slide
                .appearance
                .background_reflection
                .clone_from(&rendered.appearance.background_reflection);
            slide
                .appearance
                .background_overlay
                .clone_from(&rendered.appearance.background_overlay);
            slide.background = rendered.background.clone();
            slide
                .background_gradient
                .clone_from(&rendered.background_gradient);
            slide
                .background_picture
                .clone_from(&rendered.background_picture);
            slide
                .background_pattern
                .clone_from(&rendered.background_pattern);
            slide
                .background_overlay
                .clone_from(&rendered.background_overlay);
            slide
                .background_inner_shadow
                .clone_from(&rendered.background_inner_shadow);
            slide.background_glow.clone_from(&rendered.background_glow);
            slide
                .background_outer_shadow
                .clone_from(&rendered.background_outer_shadow);
            slide
                .background_reflection
                .clone_from(&rendered.background_reflection);
            slide.background_opacity = rendered.background_opacity;
            slide.background_edges = rendered.background_edges;
            let paints: BTreeMap<_, _> = rendered
                .objects()
                .map(|shape| (shape.id.as_str(), shape))
                .collect();
            for shape in slide.objects_mut() {
                if let Some(rendered) = paints.get(shape.id.as_str()) {
                    preview_shape(shape, rendered);
                } else {
                    ensure!(
                        shape.placeholder.is_none(),
                        "目标版式无法保留本页已有的占位符"
                    );
                }
            }
            for table in &mut slide.tables {
                if let Some(rendered) = rendered.tables.iter().find(|other| other.id == table.id) {
                    table.borders.clone_from(&rendered.borders);
                }
            }
            preview_paragraphs(&mut slide.notes.paragraphs, &rendered.notes.paragraphs);
        }
        Ok(Some(view))
    }

    pub fn with_display_deck<T>(&self, read: impl FnOnce(&Deck) -> T) -> Result<T> {
        if !self.has_inheritance_updates() {
            return Ok(read(&self.deck));
        }
        if self
            .theme_view
            .borrow()
            .as_ref()
            .is_none_or(|(rev, _)| *rev != self.rev)
        {
            *self.theme_view.borrow_mut() =
                self.build_inherited_view()?.map(|deck| (self.rev, deck));
        }
        Ok(read(
            self.theme_view
                .borrow()
                .as_ref()
                .map_or(&self.deck, |(_, deck)| deck),
        ))
    }
}

// 草稿继续用原来的对象、文字区间和版本定位编辑。
fn preview_shape(shape: &mut Shape, rendered: &Shape) {
    if let (Some(placeholder), Some(rendered_placeholder)) =
        (&mut shape.placeholder, &rendered.placeholder)
    {
        [shape.x, shape.y, shape.w, shape.h, shape.rotation] = [
            rendered.x,
            rendered.y,
            rendered.w,
            rendered.h,
            rendered.rotation,
        ];
        shape.text_flips = rendered.text_flips;
        if let Some(picture) = &mut shape.picture {
            [picture.flip_h, picture.flip_v] = rendered.text_flips;
        }
        placeholder.text_body = rendered_placeholder.text_body.clone();
        placeholder.inherited_text_anchor = rendered_placeholder.inherited_text_anchor;
        placeholder.inherited_text_orientation = rendered_placeholder.inherited_text_orientation;
        placeholder.inherited_text_insets = rendered_placeholder.inherited_text_insets;
        placeholder.inherited_text_wrap = rendered_placeholder.inherited_text_wrap;
        let fill_version = placeholder.paint.as_ref().map_or(0, |paint| paint.version);
        placeholder.paint.clone_from(&rendered_placeholder.paint);
        if let Some(paint) = &mut placeholder.paint {
            paint.version = fill_version;
        }
        placeholder.layout_frame = rendered_placeholder.layout_frame;
        placeholder.can_reset_frame = rendered_placeholder.can_reset_frame;
    }
    shape.font.clone_from(&rendered.font);
    shape.color.clone_from(&rendered.color);
    shape.cell.clone_from(&rendered.cell);
    if let (Some(geometry), Some(rendered)) = (&mut shape.geometry, &rendered.geometry) {
        geometry.fill.clone_from(&rendered.fill);
        geometry.fill_gradient.clone_from(&rendered.fill_gradient);
        geometry.line.clone_from(&rendered.line);
        geometry.line_gradient.clone_from(&rendered.line_gradient);
    }
    if let (Some(chart), Some(rendered)) = (&mut shape.chart, &rendered.chart) {
        chart.style.clone_from(&rendered.style);
    }
    preview_paragraphs(&mut shape.paragraphs, &rendered.paragraphs);
    if let (Some(paragraph), Some(rendered)) = (&mut shape.plain_flow, &rendered.plain_flow) {
        preview_paragraphs(
            std::slice::from_mut(paragraph),
            std::slice::from_ref(rendered),
        );
    }
}

fn preview_paragraphs(paragraphs: &mut [TextParagraph], rendered: &[TextParagraph]) {
    for (paragraph, rendered) in paragraphs.iter_mut().zip(rendered) {
        paragraph.layout.clone_from(&rendered.layout);
        paragraph.align.clone_from(&rendered.align);
        paragraph.end_size = rendered.end_size;
        if paragraph.runs.len() == rendered.runs.len() {
            for (run, rendered) in paragraph.runs.iter_mut().zip(&rendered.runs) {
                run.font.clone_from(&rendered.font);
                run.script_fonts.clone_from(&rendered.script_fonts);
                run.color.clone_from(&rendered.color);
                run.highlight.clone_from(&rendered.highlight);
                run.outline.clone_from(&rendered.outline);
                run.size = rendered.size;
                run.bold = rendered.bold;
                run.italic = rendered.italic;
            }
        }
    }
}
