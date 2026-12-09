use super::*;
use document::TemplateBackground;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct PageLayoutEdit {
    slide: String,
    before: String,
    after: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct VisibilityEdit {
    slide: String,
    hidden_before: bool,
    hidden_after: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct TemplateEdit {
    part: String,
    before: document::TemplateAppearance,
    after: document::TemplateAppearance,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum LayoutEdit {
    Page(PageLayoutEdit),
    Template(TemplateEdit),
    Visibility(VisibilityEdit),
    SlideName(SlideNameEdit),
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct SlideNameEdit {
    page_id: String,
    old_name: String,
    new_name: String,
}

pub(super) fn name_value(slide: &Slide) -> (String, String) {
    (crate::pptx::slide_name_key(&slide.id), slide.name.clone())
}

pub(super) fn visibility_value(slide: &Slide) -> (String, String) {
    (
        crate::pptx::visibility_key(&slide.id),
        slide.hidden_in_show.to_string(),
    )
}

pub(super) fn template_key(part: &str) -> String {
    format!("{part}#template-appearance")
}

pub(super) fn template_values(deck: &Deck) -> impl Iterator<Item = (String, String)> + '_ {
    deck.part_appearances()
        .map(|(part, appearance)| (template_key(part), appearance.value()))
}

pub(super) fn check_saved_templates(draft: &Deck, saved: &Deck) -> Result<()> {
    ensure!(
        draft
            .part_appearances()
            .map(|(part, appearance)| (part, appearance.native_value()))
            .eq(saved
                .part_appearances()
                .map(|(part, appearance)| (part, appearance.native_value()))),
        "保存后的母版或版式设置不匹配"
    );
    for (part, appearance) in draft.part_appearances() {
        for (number, values) in &appearance.chart_values {
            let chart = template_chart(saved, part, number.parse()?)?;
            ensure!(
                values
                    .data
                    .as_deref()
                    .is_none_or(|data| chart.data == *data),
                "保存后的模板图表数据不匹配"
            );
        }
        for cells in appearance.table_cells.values() {
            let scene = saved.template_scene(part).context("保存后找不到模板表格")?;
            for (key, value) in cells {
                ensure!(
                    scene
                        .tables
                        .iter()
                        .flat_map(|table| table.rows.iter().flatten())
                        .any(|cell| {
                            (cell.id == *key && cell.text == *value)
                                || (Field::TextAnchor.key(&cell.id) == *key
                                    && cell
                                        .text_anchor()
                                        .is_some_and(|anchor| anchor.native() == value))
                                || (Field::TextOrientation.key(&cell.id) == *key
                                    && cell
                                        .text_orientation()
                                        .is_some_and(|orientation| orientation.native() == value))
                                || (Field::TextBodyLayout.key(&cell.id) == *key
                                    && serde_json::from_str(value)
                                        .is_ok_and(|layout| cell.text_body_layout == Some(layout)))
                                || (document::TemplateCellEdit::paragraph_alignment_key(&cell.id)
                                    == *key
                                    && cell
                                        .flow_paragraphs()
                                        .iter()
                                        .all(|paragraph| paragraph.align == *value))
                        }),
                    "保存后的模板单元格内容或样式不匹配"
                );
            }
        }
    }
    Ok(())
}

fn template_chart<'a>(deck: &'a Deck, part: &str, number: u32) -> Result<&'a document::Chart> {
    deck.template_scene(part)
        .and_then(|scene| {
            scene
                .shapes
                .iter()
                .find(|shape| document::object_number(&shape.id) == Some(number))
        })
        .and_then(|shape| shape.chart.as_ref())
        .context("找不到模板图表")
}

pub(super) fn key(slide: &str) -> String {
    format!("{slide}#slide-layout")
}

pub(super) fn is_key(key: &str) -> bool {
    key.ends_with("#slide-layout") || key.ends_with("#template-appearance")
}

impl Draft {
    pub(crate) fn set_template_chart(
        &mut self,
        part: &str,
        number: u32,
        edits: &[Change],
        actor: &str,
    ) -> Result<()> {
        ensure!(self.deck.warnings.is_empty(), "当前文稿无法安全编辑");
        let before = self
            .deck
            .part_appearances()
            .find_map(|(id, appearance)| (id == part).then_some(appearance))
            .context("找不到母版或版式")?
            .clone();
        ensure!(
            !edits.is_empty() && edits.iter().all(|edit| edit.version == before.version),
            "母版或版式已更改，请重新读取"
        );
        let mut data_patch = None;
        let mut style_patch = None;
        for edit in edits {
            let target = match edit.property {
                Field::ChartData => &mut data_patch,
                Field::ChartStyle => &mut style_patch,
                _ => anyhow::bail!("模板图表批次只接受图表数据和样式"),
            };
            ensure!(
                target.replace(edit.text.as_str()).is_none(),
                "模板图表属性重复"
            );
        }
        let (data, style) = self.with_display_deck(|deck| -> Result<_> {
            let chart = template_chart(deck, part, number)?;
            let data = data_patch
                .map(|patch| {
                    ensure!(chart.can_edit_data, "当前图表数据只读");
                    crate::pptx::chart::edit_data(chart, patch)
                })
                .transpose()?
                .filter(|data| *data != chart.data);
            let mut style = chart.style.clone();
            if let Some(data) = &data
                && let Some(hierarchy) = &mut style.hierarchy
                && chart.data.hierarchy_nodes != data.hierarchy_nodes
            {
                hierarchy.point_fills = crate::pptx::chart::remap_hierarchy_fills(
                    &chart.data.hierarchy_nodes,
                    &data.hierarchy_nodes,
                    &hierarchy.point_fills,
                )?;
            }
            if let Some(patch) = style_patch {
                style = crate::pptx::chart::style::edit(
                    &style,
                    chart.kind,
                    data.as_ref().unwrap_or(&chart.data),
                    patch,
                )?;
            }
            Ok((data, (style != chart.style).then_some(style)))
        })??;
        if data.is_none() && style.is_none() {
            return Ok(());
        }
        let mut after = before.clone();
        let values = after.chart_values.entry(number.to_string()).or_default();
        if let Some(data) = data {
            values.data = Some(Box::new(data));
        }
        if let Some(style) = style {
            values.style = Some(Box::new(style));
        }
        self.stage_template(part, &after)?;
        self.push_layout(
            actor,
            LayoutEdit::Template(TemplateEdit {
                part: part.into(),
                before,
                after,
            }),
        );
        Ok(())
    }

    pub(super) fn template_chart_edits(&self) -> Result<Edits> {
        let mut edits = Edits::new();
        for (part, appearance) in self.template_updates() {
            for (number, values) in &appearance.chart_values {
                let object = format!("{part}#{number}");
                if let Some(data) = &values.data {
                    edits.insert(Field::ChartData.key(&object), serde_json::to_string(data)?);
                }
                if let Some(style) = &values.style {
                    edits.insert(
                        Field::ChartStyle.key(&object),
                        serde_json::to_string(style)?,
                    );
                }
            }
        }
        Ok(edits)
    }

    pub(crate) fn rename_slide(
        &mut self,
        id: &str,
        name: &str,
        version: u64,
        actor: &str,
    ) -> Result<()> {
        ensure!(self.deck.warnings.is_empty(), "当前文稿无法安全编辑");
        ensure!(
            name.chars()
                .all(|c| !c.is_control() && !matches!(c, '\u{fffe}' | '\u{ffff}')),
            "幻灯片名称包含无效字符"
        );
        let rev = self.rev + 1;
        let page = self.timing_slide_mut(id)?;
        ensure!(page.name_version == version, "幻灯片名称已改变，请重新读取");
        let name = name.trim();
        if page.name == name {
            return Ok(());
        }
        let previous = std::mem::replace(&mut page.name, name.to_owned());
        page.name_version = rev;
        self.rev = rev;
        self.push_layout(
            actor,
            LayoutEdit::SlideName(SlideNameEdit {
                page_id: id.into(),
                old_name: previous,
                new_name: name.into(),
            }),
        );
        Ok(())
    }

    fn undo_slide_name(&mut self, index: usize, redo: bool, edit: SlideNameEdit) -> Result<()> {
        ensure!(!self.history[index + 1..].iter().any(|batch| !batch.undone &&
            matches!(&batch.layout, Some(LayoutEdit::SlideName(later)) if later.page_id == edit.page_id)),
            "请先撤销此页之后的重命名"
        );
        let (before, after) = if redo {
            (edit.old_name, edit.new_name)
        } else {
            (edit.new_name, edit.old_name)
        };
        let rev = self.rev + 1;
        let page = self.timing_slide_mut(&edit.page_id)?;
        ensure!(page.name == before, "幻灯片名称已改变");
        page.name = after;
        page.name_version = rev;
        self.rev = rev;
        self.history[index].undone = !redo;
        Ok(())
    }

    pub(crate) fn set_slide_visibility(
        &mut self,
        slide: &str,
        hidden: bool,
        version: u64,
        actor: &str,
    ) -> Result<()> {
        ensure!(self.deck.warnings.is_empty(), "当前文稿无法安全编辑");
        let rev = self.rev + 1;
        let page = self.timing_slide_mut(slide)?;
        ensure!(
            page.visibility_version == version,
            "放映可见性已改变，请重新读取"
        );
        let before = page.hidden_in_show;
        if before == hidden {
            return Ok(());
        }
        page.hidden_in_show = hidden;
        page.visibility_version = rev;
        self.rev = rev;
        self.push_layout(
            actor,
            LayoutEdit::Visibility(VisibilityEdit {
                slide: slide.into(),
                hidden_before: before,
                hidden_after: hidden,
            }),
        );
        Ok(())
    }

    fn undo_visibility(&mut self, index: usize, redo: bool, edit: VisibilityEdit) -> Result<()> {
        ensure!(
            !self.history[index + 1..].iter().any(|batch| !batch.undone &&
                matches!(&batch.layout, Some(LayoutEdit::Visibility(later)) if later.slide == edit.slide)),
            "请先撤销此页之后的放映可见性修改"
        );
        let (before, after) = if redo {
            (edit.hidden_before, edit.hidden_after)
        } else {
            (edit.hidden_after, edit.hidden_before)
        };
        let rev = self.rev + 1;
        let page = self.timing_slide_mut(&edit.slide)?;
        ensure!(page.hidden_in_show == before, "放映可见性已改变");
        page.hidden_in_show = after;
        page.visibility_version = rev;
        self.rev = rev;
        self.history[index].undone = !redo;
        Ok(())
    }

    pub(super) fn template_updates(
        &self,
    ) -> impl Iterator<Item = (&str, &document::TemplateAppearance)> + '_ {
        self.deck.part_appearances().filter(|(part, appearance)| {
            appearance.version > 0
                && self.source_values.get(&template_key(part)) != Some(&appearance.value())
        })
    }

    pub fn set_template(
        &mut self,
        part: &str,
        version: u64,
        edit: document::TemplateAppearanceEdit,
        actor: &str,
    ) -> Result<Option<u32>> {
        self.edit_template(part, version, edit, None, actor)
    }

    pub fn set_template_picture(
        &mut self,
        part: &str,
        version: u64,
        edit: document::TemplateAppearanceEdit,
        data: Vec<u8>,
        actor: &str,
    ) -> Result<Option<u32>> {
        let (format, pixels) = crate::pptx::inspect_upload(&data)?;
        let size = crate::pptx::physical_picture_size(format, &data, pixels);
        let digest = fingerprint(&data);
        let image = InsertedImage { format, digest };
        let fresh = !self.images.contains_key(&image.digest);
        self.images.entry(image.digest.clone()).or_insert(data);
        let before = self.rev;
        let result = self.edit_template(part, version, edit, Some((image.clone(), size)), actor);
        if fresh && self.rev == before {
            self.images.remove(&image.digest);
        }
        result
    }

    fn edit_template(
        &mut self,
        part: &str,
        version: u64,
        edit: document::TemplateAppearanceEdit,
        uploaded: Option<(InsertedImage, [f64; 2])>,
        actor: &str,
    ) -> Result<Option<u32>> {
        ensure!(self.deck.warnings.is_empty(), "当前文稿无法安全编辑");
        let page_background = self.deck.slides.iter().any(|slide| slide.id == part);
        if page_background {
            ensure!(
                edit.name.is_none()
                    && edit.frame.is_none()
                    && edit.placeholder_fill.is_none()
                    && edit.object_frame.is_none()
                    && edit.object_name.is_none()
                    && edit.object_run.is_none()
                    && edit.table_cells.is_empty()
                    && edit.object_paint.is_none()
                    && edit.object_crop.is_none()
                    && edit.object_picture_appearance.is_none()
                    && edit.text_layout.is_none()
                    && edit.paragraph_alignments.is_empty()
                    && edit.paragraph_directions.is_empty()
                    && edit.paragraph_indents.is_empty()
                    && edit.paragraph_markers.is_empty()
                    && edit.paragraph_spacings.is_empty()
                    && edit.insert_object.is_none()
                    && edit.insert_parent.is_none()
                    && edit.copy_object.is_none()
                    && !edit.insert_picture
                    && edit.replace_picture.is_none()
                    && edit.remove_object.is_none()
                    && edit.reorder_object.is_none()
                    && edit.group_objects.is_none()
                    && edit.ungroup_object.is_none(),
                "此路径只支持编辑本页背景"
            );
        }
        let before = self
            .deck
            .part_appearances()
            .find_map(|(id, style)| (id == part).then_some(style))
            .context("找不到背景所在部件")?
            .clone();
        ensure!(
            before.version == version,
            "{}已更改，请重新读取",
            if page_background {
                "本页背景"
            } else {
                "母版或版式"
            }
        );
        let mut after = before.clone();
        let group_edit = edit.group_objects.is_some() || edit.ungroup_object.is_some();
        ensure!(
            !group_edit
                || (edit.group_objects.is_none() || edit.ungroup_object.is_none())
                    && edit.insert_object.is_none()
                    && !edit.insert_picture
                    && edit.copy_object.is_none()
                    && edit.remove_object.is_none()
                    && edit.reorder_object.is_none()
                    && edit.object_frame.is_none(),
            "组合或取消组合请单独提交"
        );
        let (insert_picture, picture) = if let Some(id) = edit.replace_picture {
            ensure!(
                !edit.insert_picture
                    && edit.insert_object.is_none()
                    && edit.copy_object.is_none()
                    && edit.remove_object.is_none(),
                "替换模板图片请单独提交"
            );
            let (image, _) = uploaded.context("缺少替换图片")?;
            ensure!(
                matches!(
                    image.format,
                    document::ImageFormat::Png | document::ImageFormat::Jpeg
                ),
                "模板图片替换支持 PNG 和 JPEG"
            );
            let source = after
                .object_picture_sources
                .as_mut()
                .and_then(|sources| sources.get_mut(&id.to_string()))
                .context("找不到可替换资源的模板图片")?;
            *source = image.part();
            (None, None)
        } else if edit.insert_picture {
            (Some(uploaded.context("缺少要插入的模板图片")?), None)
        } else {
            (
                None,
                uploaded.map(|(image, _)| document::BackgroundPicture::new(image.part())),
            )
        };
        ensure!(
            (edit.insert_object.is_none() && insert_picture.is_none())
                || edit.remove_object.is_none(),
            "请选择新增或删除对象"
        );
        ensure!(
            insert_picture.is_none() || edit.insert_object.is_none(),
            "一次只能添加一个模板对象"
        );
        ensure!(
            edit.copy_object.is_none()
                || (edit.remove_object.is_none()
                    && edit.insert_object.is_none()
                    && insert_picture.is_none()),
            "复制请单独提交"
        );
        let parent = edit
            .copy_object
            .map(|id| {
                before
                    .object_position(id)
                    .map(|(parent, _)| parent)
                    .context("找不到源模板对象")
            })
            .transpose()?
            .unwrap_or(edit.insert_parent);
        ensure!(
            parent.is_none()
                || edit.copy_object.is_some()
                || edit.insert_object.is_some()
                || insert_picture.is_some(),
            "请为组合选择要新增的对象"
        );
        let inserted = if let Some(group) = edit.group_objects {
            Some(self.group_template_objects(part, &mut after, group)?)
        } else if let Some(id) = edit.ungroup_object {
            self.ungroup_template_objects(part, &before, &mut after, id)?;
            None
        } else if let Some(id) = edit.copy_object {
            Some(self.copy_template_object(part, &before, &mut after, id, parent)?)
        } else if let Some(picture) = insert_picture {
            Some(self.insert_template_object(
                part,
                &mut after,
                Default::default(),
                Some(picture),
                parent,
            )?)
        } else {
            edit.insert_object
                .map(|object| self.insert_template_object(part, &mut after, object, None, parent))
                .transpose()?
        };
        if let Some(id) = inserted.filter(|_| !group_edit) {
            if let Some(parent) = parent {
                after
                    .group_orders
                    .as_mut()
                    .and_then(|groups| groups.get_mut(&parent.to_string()))
                    .context("找不到目标组合")?
                    .push(id);
            } else if let Some(order) = &mut after.object_order {
                order.push(id);
            }
        }
        if let Some(id) = edit.remove_object {
            ensure!(
                !before.object_changes.removed.contains(&id),
                "模板对象已删除"
            );
            let parent = before.object_position(id).and_then(|(parent, _)| parent);
            if let Some(groups) = after.group_orders.as_mut()
                && (parent.is_some() || groups.contains_key(&id.to_string()))
            {
                let mut pending = vec![id];
                let mut subtree = BTreeSet::new();
                while let Some(object) = pending.pop() {
                    subtree.insert(object);
                    if let Some(children) = groups.remove(&object.to_string()) {
                        pending.extend(children);
                    }
                }
                if let Some(parent) = parent {
                    groups
                        .get_mut(&parent.to_string())
                        .context("找不到父组合")?
                        .retain(|child| *child != id);
                } else if let Some(order) = &mut after.object_order {
                    order.retain(|object| *object != id);
                }
                let original = !after
                    .object_changes
                    .added
                    .iter()
                    .any(|object| object.id == id);
                after
                    .object_changes
                    .added
                    .retain(|object| !subtree.contains(&object.id));
                let keys: BTreeSet<_> = subtree
                    .into_iter()
                    .map(|object| object.to_string())
                    .collect();
                after.table_cells.retain(|key, _| !keys.contains(key));
                after
                    .chart_values
                    .retain(|number, _| !keys.contains(number));
                prune_template_keys(&mut after.object_frames, &keys);
                prune_template_keys(&mut after.object_names, &keys);
                prune_template_keys(&mut after.object_runs, &keys);
                prune_template_keys(&mut after.text_orientations, &keys);
                prune_template_keys(&mut after.text_anchors, &keys);
                prune_template_keys(&mut after.text_layouts, &keys);
                prune_template_keys(&mut after.paragraph_alignments, &keys);
                prune_template_keys(&mut after.paragraph_directions, &keys);
                prune_template_keys(&mut after.paragraph_indents, &keys);
                prune_template_keys(&mut after.paragraph_markers, &keys);
                prune_template_keys(&mut after.paragraph_spacings, &keys);
                prune_template_keys(&mut after.object_paints, &keys);
                prune_template_keys(&mut after.object_presets, &keys);
                prune_template_keys(&mut after.object_crops, &keys);
                prune_template_keys(&mut after.object_picture_sources, &keys);
                prune_template_keys(&mut after.object_picture_appearances, &keys);
                if original {
                    after.object_changes.removed.insert(id);
                }
            }
        }
        if let Some(id) = edit.remove_object
            && !after.object_changes.removed.contains(&id)
            && !(before.object_position(id).is_some() && after.object_position(id).is_none())
        {
            ensure!(
                edit.reorder_object
                    .as_ref()
                    .is_none_or(|edit| edit.object != id),
                "不能同时删除和调整同一模板对象的层级"
            );
            if let Some(order) = &mut after.object_order {
                order.retain(|object| *object != id);
            }
            ensure!(
                edit.table_cells.iter().all(|cell| cell.object != id)
                    && edit
                        .object_frame
                        .as_ref()
                        .is_none_or(|value| value.object != id)
                    && edit
                        .placeholder_fill
                        .as_ref()
                        .is_none_or(|value| value.object != id)
                    && edit
                        .object_run
                        .as_ref()
                        .is_none_or(|value| value.object != id)
                    && edit
                        .object_paint
                        .as_ref()
                        .is_none_or(|value| value.object != id)
                    && edit
                        .object_crop
                        .as_ref()
                        .is_none_or(|value| value.object != id)
                    && edit
                        .object_picture_appearance
                        .as_ref()
                        .is_none_or(|value| value.object != id)
                    && edit
                        .text_anchor
                        .as_ref()
                        .is_none_or(|value| value.key != id.to_string())
                    && edit
                        .text_layout
                        .as_ref()
                        .is_none_or(|value| value.key != id.to_string()),
                "不能同时删除和修改同一模板对象"
            );
            let key = id.to_string();
            after.table_cells.remove(&key);
            after.chart_values.remove(&key);
            let removed = after
                .object_frames
                .as_mut()
                .and_then(|frames| frames.remove(&key));
            let direction_key = if removed.is_some() {
                key.clone()
            } else {
                let index = self.removable_template_placeholder(part, id)?;
                let direction_key = format!("placeholder:{index}");
                ensure!(
                    edit.frame.as_ref().is_none_or(|value| value.index != index)
                        && edit
                            .text_orientation
                            .as_ref()
                            .is_none_or(|value| value.key != direction_key)
                        && edit
                            .text_anchor
                            .as_ref()
                            .is_none_or(|value| value.key != direction_key)
                        && edit
                            .text_layout
                            .as_ref()
                            .is_none_or(|value| value.key != direction_key),
                    "不能同时删除和修改同一模板占位符"
                );
                if let Some(frames) = &mut after.frames {
                    frames.remove(&index.to_string());
                }
                direction_key
            };
            if let Some(runs) = &mut after.object_runs {
                runs.remove(&key);
            }
            if let Some(names) = &mut after.object_names {
                names.remove(&id.to_string());
            }
            if let Some(directions) = &mut after.text_orientations {
                directions.remove(&direction_key);
            }
            if let Some(anchors) = &mut after.text_anchors {
                anchors.remove(&direction_key);
            }
            if let Some(layouts) = &mut after.text_layouts {
                layouts.remove(&direction_key);
            }
            if let Some(alignments) = &mut after.paragraph_alignments {
                alignments.remove(&direction_key);
            }
            if let Some(directions) = &mut after.paragraph_directions {
                directions.remove(&direction_key);
            }
            if let Some(indents) = &mut after.paragraph_indents {
                indents.remove(&direction_key);
            }
            if let Some(markers) = &mut after.paragraph_markers {
                markers.remove(&direction_key);
            }
            if let Some(spacings) = &mut after.paragraph_spacings {
                spacings.remove(&direction_key);
            }
            if let Some(paints) = &mut after.object_paints {
                paints.remove(&key);
            }
            if let Some(fills) = &mut after.placeholder_fills {
                fills.remove(&key);
            }
            if let Some(presets) = &mut after.object_presets {
                presets.remove(&key);
            }
            if let Some(crops) = &mut after.object_crops {
                crops.remove(&key);
            }
            if let Some(sources) = &mut after.object_picture_sources {
                sources.remove(&key);
            }
            if let Some(appearances) = &mut after.object_picture_appearances {
                appearances.remove(&key);
            }
            let added = &mut after.object_changes.added;
            let count = added.len();
            added.retain(|object| object.id != id);
            if added.len() == count {
                after.object_changes.removed.insert(id);
            }
        }
        if let Some(name) = edit.name {
            ensure!(
                name.chars()
                    .all(|ch| !ch.is_control() && ch != '\u{fffe}' && ch != '\u{ffff}'),
                "母版或版式名称包含无效字符"
            );
            after.name = (!name.trim().is_empty()).then(|| name.trim().to_owned());
        }
        let picture_edit = picture.is_some() || edit.background_picture.is_some();
        ensure!(
            u8::from(edit.background.is_some())
                + u8::from(edit.background_gradient.is_some())
                + u8::from(edit.background_pattern.is_some())
                + u8::from(picture_edit)
                <= 1,
            "背景只能指定一种填充"
        );
        if let Some(background) = edit.background {
            after.background = match background.to_ascii_lowercase().as_str() {
                "inherit" | "none" => TemplateBackground::Inherit,
                _ => TemplateBackground::Solid {
                    color: crate::pptx::text_rgb(&background)?,
                },
            };
        }
        if let Some(mut gradient) = edit.background_gradient {
            gradient.normalize()?;
            let background = TemplateBackground::Gradient { gradient };
            if background.stored() != after.background.stored() {
                after.background = background;
            }
        }
        if let Some(mut pattern) = edit.background_pattern {
            pattern.normalize()?;
            let background = TemplateBackground::Pattern { pattern };
            if background.stored() != after.background.stored() {
                after.background = background;
            }
        }
        if picture_edit {
            let mut picture = match (picture, &after.background) {
                (Some(upload), TemplateBackground::Picture { picture }) => {
                    document::BackgroundPicture {
                        part: upload.part,
                        ..picture.clone()
                    }
                }
                (Some(picture), _) => picture,
                (None, TemplateBackground::Picture { picture }) => picture.clone(),
                _ => anyhow::bail!("当前部件没有可编辑的图片背景"),
            };
            if let Some(edit) = edit.background_picture {
                ensure!(
                    !edit.stretch || edit.tile.is_none(),
                    "图片只能选择拉伸或平铺"
                );
                if edit.stretch {
                    picture.tile = None;
                }
                if let Some(tile) = edit.tile {
                    tile.validate()?;
                    picture.tile = Some(tile);
                    picture.inset = [0; 4];
                }
                if let Some(crop) = edit.crop {
                    picture.crop = document::Picture::validate_crop(crop)?;
                }
                if let Some(inset) = edit.inset {
                    ensure!(
                        picture.tile.is_none() || inset == [0; 4],
                        "平铺位置请通过图片平铺偏移设置"
                    );
                    picture.inset = document::Picture::validate_crop(inset)?;
                }
                if let Some(opacity) = edit.opacity {
                    ensure!(opacity <= 100000, "背景图片不透明度无效");
                    picture.opacity = opacity;
                }
                if let Some(replacement) = edit.alpha_replacement {
                    ensure!(
                        !edit.clear_alpha_replacement && replacement <= 100000,
                        "图片替换不透明度无效"
                    );
                    picture.alpha_replacement = Some(replacement);
                } else if edit.clear_alpha_replacement {
                    picture.alpha_replacement = None;
                    if let Some(input) = picture.opacity_before_replacement.take() {
                        picture.opacity = ((u64::from(input) * u64::from(picture.opacity) + 50000)
                            / 100000) as u32;
                    }
                }
                if let Some(color) = edit.transparent_color {
                    picture.transparent_color = if color.is_empty() {
                        None
                    } else {
                        Some(
                            crate::pptx::theme::color(&color)
                                .context("背景图片透明色须为六位 RGB")?,
                        )
                    };
                }
                if let Some(color) = edit.replacement_color {
                    picture.replacement_color = if color.is_empty() {
                        None
                    } else {
                        let mut paint = picture.replacement_color.unwrap_or_default();
                        paint.color = Some(color);
                        paint.binding = None;
                        paint.normalize()?;
                        Some(paint)
                    };
                }
                if let Some(grayscale) = edit.grayscale {
                    picture.grayscale = grayscale;
                    if !grayscale {
                        picture.grayscale_after_duotone = false;
                    }
                }
                if let Some(colors) = edit.duotone {
                    ensure!(!edit.clear_duotone, "双色效果不能同时设置和清除");
                    let mut paints = picture.duotone.take().unwrap_or_else(|| {
                        ["#000000", "#FFFFFF"].map(|color| document::Paint {
                            color: Some(color.into()),
                            ..Default::default()
                        })
                    });
                    for (paint, color) in paints.iter_mut().zip(colors) {
                        if let Some(color) = color {
                            paint.color = Some(color);
                            paint.binding = None;
                            paint.normalize()?;
                        }
                    }
                    picture.duotone = Some(paints);
                } else if edit.clear_duotone {
                    picture.duotone = None;
                    picture.grayscale_after_duotone = false;
                    picture.bilevel_before_duotone = false;
                }
                if let Some(threshold) = edit.bilevel_threshold {
                    ensure!(!edit.clear_bilevel && threshold <= 100000, "无效的黑白阈值");
                    picture.bilevel_threshold = Some(threshold);
                } else if edit.clear_bilevel {
                    picture.bilevel_threshold = None;
                    picture.bilevel_before_duotone = false;
                }
            }
            after.background = TemplateBackground::Picture { picture };
        }
        if matches!(after.background, TemplateBackground::Inherit) {
            ensure!(
                edit.background_edges.is_none()
                    && edit.background_shadow.is_none()
                    && edit.background_glow.is_none()
                    && edit.background_outer_shadow.is_none()
                    && edit.background_reflection.is_none()
                    && edit.background_overlay.is_none(),
                "请先选择背景填充"
            );
            after.background_edges = None;
            after.background_effect_nodes = None;
            after.background_shadow = None;
            after.background_glow = None;
            after.background_outer_shadow = None;
            after.background_reflection = None;
            after.background_overlay = None;
        } else {
            if after.background_edges.is_none()
                && matches!(
                    before.background,
                    TemplateBackground::Inherit | TemplateBackground::Native
                )
                && !matches!(after.background, TemplateBackground::Native)
            {
                after.background_edges = Some(Default::default());
                after.background_shadow = Some(Default::default());
                after.background_glow = Some(Default::default());
                after.background_outer_shadow = Some(Default::default());
                after.background_reflection = Some(Default::default());
                after.background_overlay = Some(Default::default());
            }
            if let Some(edges) = edit.background_edges {
                let next = after
                    .background_edges
                    .as_mut()
                    .context("请为支持编辑特效的背景设置半径")?;
                next.apply(edges)?;
            }
            if let Some(shadow) = edit.background_shadow {
                after
                    .background_shadow
                    .as_mut()
                    .context("当前背景无法编辑内阴影")?
                    .apply(shadow)?;
            }
            if let Some(glow) = edit.background_glow {
                after
                    .background_glow
                    .as_mut()
                    .context("当前背景无法编辑发光")?
                    .apply(glow)?;
            }
            if let Some(outer) = edit.background_outer_shadow {
                after
                    .background_outer_shadow
                    .as_mut()
                    .context("当前背景无法编辑外阴影")?
                    .apply(outer)?;
            }
            if let Some(reflection) = edit.background_reflection {
                after
                    .background_reflection
                    .as_mut()
                    .context("当前背景无法编辑倒影")?
                    .apply(reflection)?;
            }
            if let Some(overlay) = edit.background_overlay {
                after
                    .background_overlay
                    .as_mut()
                    .context("当前背景无法编辑混色")?
                    .apply(overlay)?;
            }
        }
        if let Some(edit) = edit.frame {
            self.update_template_frame(part, &mut after, edit)?;
        }
        if let Some(edit) = edit.object_frame {
            self.update_template_object_frame(part, &mut after, edit)?;
        }
        if let Some(edit) = edit.object_name {
            let name = edit.name.trim();
            ensure!(!name.is_empty(), "对象名称不能为空");
            check_template_text(name)?;
            ensure!(
                !name.chars().any(char::is_control),
                "对象名称不能包含控制字符"
            );
            let current = after
                .object_names
                .as_mut()
                .and_then(|names| names.get_mut(&edit.object.to_string()))
                .context("找不到可重命名的模板对象")?;
            *current = Some(name.to_owned());
        }
        if let Some(edit) = edit.object_run {
            update_template_run(&mut after, edit, &self.source, part)?;
        }
        if !edit.table_cells.is_empty() {
            self.with_display_deck(|deck| -> Result<()> {
                for edit in edit.table_cells {
                    let cell = deck.template_cell(part, edit.object, edit.row, edit.col)?;
                    ensure!(
                        cell.editable && cell.cell.as_ref().is_some_and(|style| !style.covered),
                        "此模板单元格不可编辑"
                    );
                    ensure!(
                        edit.text.is_some()
                            || edit.text_anchor.is_some()
                            || edit.text_orientation.is_some()
                            || edit.text_insets.is_some()
                            || edit.text_wrap.is_some()
                            || edit.paragraph_align.is_some(),
                        "请指定要修改的单元格文字或样式"
                    );
                    let mut changes = Edits::new();
                    if let Some(text) = edit.text {
                        let text = text.replace("\r\n", "\n");
                        ensure!(
                            text.len() <= 16_384
                                && text.chars().all(|c| {
                                    c == '\n' || (c >= ' ' && !matches!(c, '\u{fffe}' | '\u{ffff}'))
                                }),
                            "请输入不超过 16 KiB 的有效单元格文字"
                        );
                        if text != cell.text {
                            changes.insert(cell.id.clone(), text);
                        }
                    }
                    if let Some(anchor) = edit.text_anchor {
                        let anchor = document::TextBodyAnchor::parse(&anchor)?;
                        if cell.text_anchor() != Some(anchor) {
                            changes.insert(
                                Field::TextAnchor.key(&cell.id),
                                anchor.native().to_owned(),
                            );
                        }
                    }
                    if let Some(orientation) = edit.text_orientation {
                        let orientation = document::TextBodyOrientation::parse(&orientation)?;
                        if cell.text_orientation() != Some(orientation) {
                            changes.insert(
                                Field::TextOrientation.key(&cell.id),
                                orientation.native().to_owned(),
                            );
                        }
                    }
                    if edit.text_insets.is_some() || edit.text_wrap.is_some() {
                        let original = cell.text_body_layout.context("缺少单元格文字布局")?;
                        let mut layout = original;
                        layout.edit(edit.text_insets, edit.text_wrap.as_deref())?;
                        if layout != original {
                            changes.insert(
                                Field::TextBodyLayout.key(&cell.id),
                                serde_json::to_string(&layout)?,
                            );
                        }
                    }
                    if let Some(alignment) = edit.paragraph_align {
                        let alignment = document::ParagraphAlign::parse(&alignment)?.native();
                        if cell
                            .flow_paragraphs()
                            .iter()
                            .any(|paragraph| paragraph.align != alignment)
                        {
                            changes.insert(
                                document::TemplateCellEdit::paragraph_alignment_key(&cell.id),
                                alignment.to_owned(),
                            );
                        }
                    }
                    if !changes.is_empty() {
                        after
                            .table_cells
                            .entry(edit.object.to_string())
                            .or_default()
                            .extend(changes);
                    }
                }
                Ok(())
            })??;
        }
        if let Some(edit) = edit.text_orientation {
            let heading = after
                .text_orientations
                .as_mut()
                .and_then(|orientations| orientations.get_mut(&edit.key))
                .context("模板对象缺少可编辑的文字体属性")?;
            *heading = document::TextBodyOrientation::parse_edit(&edit.value)?;
        }
        if let Some(mut edit) = edit.placeholder_fill {
            let editable = self.with_display_deck(|deck| {
                deck.template_placeholders(part)
                    .into_iter()
                    .flatten()
                    .any(|slot| {
                        slot.native_id == edit.object
                            && slot.paint.as_ref().is_some_and(|paint| paint.editable)
                    })
            })?;
            ensure!(editable, "找不到可编辑填充的模板占位符");
            document::PlaceholderFill::normalize(&mut edit.fill)?;
            after
                .placeholder_fills
                .get_or_insert_with(BTreeMap::new)
                .insert(
                    edit.object.to_string(),
                    edit.fill.map(crate::pptx::layout::native_fill),
                );
        }
        if let Some(edit) = edit.text_anchor {
            let anchor = after
                .text_anchors
                .as_mut()
                .and_then(|anchors| anchors.get_mut(&edit.key))
                .context("模板对象缺少可编辑的文字体属性")?;
            *anchor = document::TextBodyAnchor::parse_edit(&edit.value)?;
        }
        if let Some(edit) = edit.text_layout {
            let layout = after
                .text_layouts
                .as_mut()
                .and_then(|layouts| layouts.get_mut(&edit.key))
                .context("模板对象缺少可编辑的文字布局")?;
            layout.edit(edit.insets, edit.wrap.as_deref())?;
        }
        for edit in edit.paragraph_alignments {
            let alignment = after
                .paragraph_alignments
                .as_mut()
                .and_then(|objects| objects.get_mut(&edit.key))
                .and_then(|paragraphs| paragraphs.get_mut(edit.paragraph))
                .context("找不到可编辑的模板段落")?;
            *alignment = if edit.value == "inherit" {
                None
            } else {
                Some(
                    document::ParagraphAlign::parse(&edit.value)?
                        .native()
                        .into(),
                )
            };
        }
        for edit in edit.paragraph_directions {
            let direction = after
                .paragraph_directions
                .as_mut()
                .and_then(|objects| objects.get_mut(&edit.key))
                .and_then(|paragraphs| paragraphs.get_mut(edit.paragraph))
                .context("找不到可编辑的模板段落")?;
            *direction = match edit.value.as_str() {
                "rtl" => Some(true),
                "ltr" => Some(false),
                "inherit" => None,
                _ => anyhow::bail!("段落方向应为 ltr、rtl 或 inherit"),
            };
        }
        for edit in edit.paragraph_indents {
            let indent = after
                .paragraph_indents
                .as_mut()
                .and_then(|objects| objects.get_mut(&edit.key))
                .and_then(|paragraphs| paragraphs.get_mut(edit.paragraph))
                .context("找不到可编辑的模板段落")?;
            *indent = if edit.value == "inherit" {
                [None, None]
            } else {
                let indent = document::ParagraphIndent::parse(&edit.value)?;
                [Some(indent.left), Some(indent.first)]
            };
        }
        for edit in edit.paragraph_markers {
            let marker = after
                .paragraph_markers
                .as_mut()
                .and_then(|objects| objects.get_mut(&edit.key))
                .and_then(|paragraphs| paragraphs.get_mut(edit.paragraph))
                .context("找不到可编辑的模板段落")?;
            ensure!(
                !matches!(marker, Some(document::TemplateParagraphMarker::Picture)),
                "此段落使用原有图片项目符号"
            );
            *marker = if edit.value == "inherit" {
                None
            } else {
                Some(document::TemplateParagraphMarker::Choice(
                    document::MarkerChoice::parse(&edit.value)?,
                ))
            };
        }
        for edit in edit.paragraph_spacings {
            let spacing = after
                .paragraph_spacings
                .as_mut()
                .and_then(|objects| objects.get_mut(&edit.key))
                .and_then(|paragraphs| paragraphs.get_mut(edit.paragraph))
                .context("找不到可编辑的模板段落")?;
            for (stored, change) in spacing
                .0
                .iter_mut()
                .zip(document::ParagraphSpacing::parse(&edit.value)?.0)
            {
                if change.is_some() {
                    *stored = change;
                }
            }
        }
        if let Some(edit) = edit.object_paint {
            self.update_template_paint(part, &mut after, edit)?;
        }
        if let Some(edit) = edit.object_crop {
            let crop = after
                .object_crops
                .as_mut()
                .and_then(|crops| crops.get_mut(&edit.object.to_string()))
                .context("找不到可裁切的模板图片")?;
            *crop = document::Picture::validate_crop(edit.crop)?;
        }
        if let Some(edit) = edit.object_picture_appearance {
            let appearance = after
                .object_picture_appearances
                .as_mut()
                .and_then(|appearances| appearances.get_mut(&edit.object.to_string()))
                .context("找不到可编辑外观的模板图片")?;
            *appearance = appearance.edit(edit.appearance)?;
        }
        if let Some(edit) = edit.reorder_object {
            let (parent, _) = after
                .object_position(edit.object)
                .context("找不到模板对象")?;
            let order = match parent {
                Some(group) => after
                    .group_orders
                    .as_mut()
                    .and_then(|orders| orders.get_mut(&group.to_string())),
                None => after.object_order.as_mut(),
            }
            .context("找不到模板对象树")?;
            *order = edit.order.parse::<StackOrder>()?.apply(
                order,
                &BTreeSet::from([edit.object]),
                edit.object,
            )?;
        }
        if before == after {
            return Ok(None);
        }
        self.stage_template(part, &after)?;
        self.push_layout(
            actor,
            LayoutEdit::Template(TemplateEdit {
                part: part.into(),
                before,
                after,
            }),
        );
        Ok(inserted)
    }

    fn update_template_object_frame(
        &self,
        part: &str,
        appearance: &mut document::TemplateAppearance,
        edit: document::TemplateObjectFrameEdit,
    ) -> Result<()> {
        self.with_display_deck(|deck| {
            let objects = deck.template_objects(part).context("找不到母版或版式")?;
            let object = objects
                .iter()
                .find(|item| item.object == edit.object)
                .context("找不到母版或版式对象")?;
            let before = object.resolved;
            let mut after = template_frame_axes(before, edit.bounds)?;
            if object.is_table {
                ensure!(before.rotation == after.rotation, "模板表格不能旋转");
                ensure!(edit.flips.iter().all(Option::is_none), "模板表格不能翻转");
            }
            if object.is_chart {
                ensure!(edit.flips.iter().all(Option::is_none), "模板图表不能翻转");
            }
            for (axis, flip) in after.flips.iter_mut().zip(edit.flips) {
                if let Some(flip) = flip {
                    *axis = flip;
                }
            }
            if before == after {
                return Ok(());
            }
            let frames = appearance.object_frames.get_or_insert_with(BTreeMap::new);
            frames.insert(edit.object.to_string(), after);

            let Some(scene) = deck.template_scene(part) else {
                return Ok(());
            };
            if object.is_group {
                return move_template_group_ports(scene, edit.object, after, frames);
            }
            use document::ConnectionTarget;
            let target = scene
                .shapes
                .iter()
                .map(ConnectionTarget::Shape)
                .chain(scene.tables.iter().map(ConnectionTarget::Table))
                .find(|node| document::object_number(node.id()) == Some(edit.object));
            let Some(target) = target else {
                return Ok(());
            };
            if let ConnectionTarget::Shape(shape) = target {
                ensure!(
                    shape.connections.iter().all(Option::is_none),
                    "请先解除连线绑定，再调整连线外框"
                );
            }
            let flipped_shape = match target {
                ConnectionTarget::Shape(shape) if after.flips != before.flips => {
                    let mut shape = shape.clone();
                    shape.set_flips(after.flips);
                    Some(shape)
                }
                _ => None,
            };
            let updated_target = flipped_shape
                .as_ref()
                .map_or(target, ConnectionTarget::Shape);
            let next = after.bounds().context("模板对象缺少变换")?;
            move_template_ports(scene, edit.object, target, updated_target, next, frames)
        })?
    }

    pub(super) fn staged_placeholder_source(
        &self,
        placeholder: &document::InsertedPlaceholder,
        history: &[Batch],
    ) -> Result<Option<Vec<u8>>> {
        let Some(layout) = self
            .deck
            .layouts
            .iter()
            .find(|layout| layout.id == placeholder.layout)
        else {
            return Ok(None);
        };
        let has_slot = |appearance: &document::TemplateAppearance| {
            appearance.object_changes.added.iter().any(|object| {
                object.id == placeholder.slot.index
                    && object
                        .placeholder
                        .is_some_and(|kind| kind.native() == placeholder.slot.kind)
            })
        };
        let staged = if has_slot(&layout.appearance) {
            Some(&layout.appearance)
        } else {
            history.iter().rev().find_map(|batch| match &batch.layout {
                Some(LayoutEdit::Template(edit)) if edit.part == layout.id => {
                    [&edit.after, &edit.before]
                        .into_iter()
                        .find(|appearance| has_slot(appearance))
                }
                _ => None,
            })
        };
        let Some(staged) = staged else {
            return Ok(None);
        };
        crate::pptx::layout::apply_appearances(
            &self.source,
            self.template_updates()
                .filter(|(part, _)| *part == layout.master)
                .chain(std::iter::once((layout.id.as_str(), staged))),
            &self.images,
        )
    }

    pub(super) fn require_template_slots(
        &self,
        slide: &document::Slide,
        uses_slot: impl Fn(u32) -> bool,
    ) -> Result<()> {
        let Some(layout) = self
            .deck
            .layouts
            .iter()
            .find(|layout| Some(&layout.id) == slide.layout.as_ref())
        else {
            return Ok(());
        };
        let removed = &layout.appearance.object_changes.removed;
        let mut missing = layout
            .placeholders
            .iter()
            .any(|slot| removed.contains(&slot.native_id) && uses_slot(slot.index));
        if !missing {
            let staged = &layout.appearance.object_changes.added;
            missing = self.history.iter().any(|batch| match &batch.layout {
                Some(LayoutEdit::Template(edit)) if edit.part == layout.id => {
                    edit.after.object_changes.added.iter().any(|slot| {
                        slot.placeholder.is_some()
                            && uses_slot(slot.id)
                            && !staged.iter().any(|current| current.id == slot.id)
                    })
                }
                _ => false,
            });
        }
        ensure!(!missing, "请先恢复版式中已删除的占位符");
        Ok(())
    }

    fn removable_template_placeholder(&self, part: &str, id: u32) -> Result<u32> {
        use crate::pptx::placeholder::normalized_kind;

        self.with_display_deck(|deck| {
            let slot = deck
                .template_placeholders(part)
                .and_then(|slots| slots.iter().find(|slot| slot.native_id == id))
                .context("找不到可删除的模板对象")?;
            ensure!(
                matches!(
                    slot.kind.as_str(),
                    "title"
                        | "ctrTitle"
                        | "subTitle"
                        | "body"
                        | "obj"
                        | "pic"
                        | "chart"
                        | "tbl"
                        | "dt"
                        | "ftr"
                        | "sldNum"
                ),
                "这个类型的占位符暂不支持删除"
            );
            if deck.layouts.iter().any(|layout| layout.id == part) {
                ensure!(
                    !deck.slides.iter().any(|slide| {
                        slide.layout.as_deref() == Some(part)
                            && (slide.has_placeholder(slot.index)
                                || slide.graphic_slot_sources.contains_key(&slot.index))
                    }),
                    "此占位符仍被幻灯片使用"
                );
            } else {
                let kind = normalized_kind(&slot.kind);
                ensure!(
                    !deck.layouts.iter().any(|layout| {
                        layout.master == part
                            && layout
                                .placeholders
                                .iter()
                                .any(|child| normalized_kind(&child.kind) == kind)
                    }),
                    "此母版占位符仍被版式使用"
                );
            }
            Ok(slot.index)
        })?
    }

    fn last_added_template_id(&self, part: &str) -> u32 {
        self.history
            .iter()
            .filter_map(|batch| match &batch.layout {
                Some(LayoutEdit::Template(edit)) if edit.part == part => Some(&edit.after),
                _ => None,
            })
            .flat_map(|after| {
                after
                    .object_changes
                    .added
                    .iter()
                    .map(|object| {
                        object
                            .copied
                            .as_ref()
                            .map_or(object.id, |copy| copy.last_id)
                    })
                    .chain(
                        after
                            .authored_groups
                            .iter()
                            .flat_map(|groups| groups.keys().filter_map(|id| id.parse().ok())),
                    )
            })
            .max()
            .unwrap_or(0)
    }

    fn group_template_objects(
        &self,
        part: &str,
        next: &mut document::TemplateAppearance,
        edit: document::TemplateGroupEdit,
    ) -> Result<u32> {
        use document::{EMU_PER_PIXEL, GroupTransform, PlaceholderFrame, rotated_enclosure};

        let selected: BTreeSet<_> = edit.objects.iter().copied().collect();
        ensure!(
            selected.len() >= 2 && selected.len() == edit.objects.len(),
            "请选择至少两个不同的对象"
        );
        let (parent, _) = next
            .object_position(edit.objects[0])
            .context("找不到模板对象")?;
        ensure!(
            selected.iter().all(|&id| next
                .object_position(id)
                .is_some_and(|(owner, _)| owner == parent)),
            "请选择同一层级的模板对象"
        );
        let frames = next.object_frames.as_mut().context("缺少模板对象外框")?;
        let mut enclosure = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        for id in selected.iter() {
            let [x, y, w, h, rotation] = frames
                .get(&id.to_string())
                .and_then(|frame| frame.bounds())
                .context("请为组合选择有外框的普通对象或组合")?;
            let [left, top, right, bottom] =
                rotated_enclosure([x, y, w, h].map(|n| n * EMU_PER_PIXEL), rotation);
            enclosure = [
                enclosure[0].min(left),
                enclosure[1].min(top),
                enclosure[2].max(right),
                enclosure[3].max(bottom),
            ];
        }
        let [left, top, right, bottom] = enclosure;
        let (x, y) = (left.floor() as i64, top.floor() as i64);
        let w = (right.ceil() as i64 - x).max(1);
        let h = (bottom.ceil() as i64 - y).max(1);
        let id = crate::pptx::layout::last_object_id(&self.source, part, false)?
            .max(self.last_added_template_id(part))
            .checked_add(1)
            .context("模板对象编号用尽")?;
        let name = edit
            .name
            .as_deref()
            .map(super::object_name)
            .transpose()?
            .map(str::to_owned)
            .unwrap_or_else(|| format!("组合 {id}"));
        frames.insert(
            id.to_string(),
            PlaceholderFrame {
                origin: Some([x, y]),
                extent: Some([w, h]),
                rotation: Some(0),
                ..Default::default()
            },
        );
        let order = template_siblings(next, parent)?;
        let children: Vec<_> = order
            .iter()
            .copied()
            .filter(|id| selected.contains(id))
            .collect();
        let top = *children.last().context("找不到组合成员")?;
        order.retain(|id| *id == top || !selected.contains(id));
        *order.iter_mut().find(|id| **id == top).unwrap() = id;
        next.group_orders
            .as_mut()
            .context("缺少模板组合层级")?
            .insert(id.to_string(), children);
        next.object_names
            .get_or_insert_with(BTreeMap::new)
            .insert(id.to_string(), Some(name));
        next.authored_groups
            .get_or_insert_with(BTreeMap::new)
            .insert(id.to_string(), GroupTransform::identity([x, y, w, h]));
        Ok(id)
    }

    fn ungroup_template_objects(
        &self,
        part: &str,
        before: &document::TemplateAppearance,
        next: &mut document::TemplateAppearance,
        id: u32,
    ) -> Result<()> {
        use document::{EMU_PER_PIXEL, UNITS_PER_DEGREE};

        let (parent, position) = before.object_position(id).context("找不到要取消的组合")?;
        let children = next
            .group_orders
            .as_mut()
            .and_then(|groups| groups.remove(&id.to_string()))
            .context("找不到要取消的组合")?;
        let package = crate::pptx::layout::apply_appearances(
            &self.source,
            std::iter::once((part, before)),
            &self.images,
        )?;
        crate::pptx::layout::check_template_ungroup(
            package.as_deref().unwrap_or(&self.source),
            part,
            id,
        )?;
        self.with_display_deck(|deck| -> Result<()> {
            let scene = deck.template_scene(part).context("缺少模板组合画布")?;
            let Some(transform) = scene
                .grouping
                .groups
                .iter()
                .find(|group| group.id == id)
                .context("找不到要取消的组合")?
                .transform
            else {
                return Ok(());
            };
            let [a, b, c, d, _, _] = transform.matrix();
            let uniform = (a.hypot(b) - c.hypot(d)).abs() < 1e-8;
            let frames = next.object_frames.as_mut().context("缺少模板对象外框")?;
            for child in &children {
                let frame = frames
                    .get_mut(&child.to_string())
                    .context("组合成员缺少外框")?;
                let [x, y, w, h, rotation] = frame.bounds().context("组合成员缺少外框")?;
                ensure!(
                    uniform || rotation.rem_euclid(180.) == 0.,
                    "无法无损取消具有非等比缩放的旋转组合成员"
                );
                let ([x, y, w, h], angle, flips) =
                    transform.member([x, y, w, h], rotation, frame.flips)?;
                if scene
                    .tables
                    .iter()
                    .any(|table| document::object_number(&table.id) == Some(*child))
                {
                    ensure!(
                        rotation.rem_euclid(360.) == angle && flips == frame.flips,
                        "无法取消带旋转或翻转表格的组合"
                    );
                }
                frame.origin = Some([x, y].map(|n| (n * EMU_PER_PIXEL).round() as i64));
                frame.extent = Some([w, h].map(|n| (n * EMU_PER_PIXEL).round() as i64));
                frame.rotation = (angle != 0. || frame.rotation.is_some())
                    .then_some((angle * UNITS_PER_DEGREE).round() as i32);
                frame.flips = flips;
            }
            Ok(())
        })??;
        template_siblings(next, parent)?.splice(position..=position, children);
        let keys = BTreeSet::from([id.to_string()]);
        prune_template_keys(&mut next.object_frames, &keys);
        prune_template_keys(&mut next.object_names, &keys);
        next.authored_groups.get_or_insert_with(BTreeMap::new);
        Ok(())
    }

    fn copy_template_object(
        &self,
        part: &str,
        before: &document::TemplateAppearance,
        after: &mut document::TemplateAppearance,
        source: u32,
        parent: Option<u32>,
    ) -> Result<u32> {
        let source_package = crate::pptx::layout::apply_appearances(
            &self.source,
            std::iter::once((part, before)),
            &self.images,
        )?;
        let last_id = crate::pptx::layout::last_object_id(&self.source, part, false)?
            .max(self.last_added_template_id(part));
        let copy = crate::pptx::layout::copy_template_object(
            source_package.as_deref().unwrap_or(&self.source),
            part,
            source,
            parent,
            last_id,
        )?;
        let id = copy.object.id;
        fn remap<T: Clone>(
            from: &Option<BTreeMap<String, T>>,
            to: &mut Option<BTreeMap<String, T>>,
            ids: &BTreeMap<u32, u32>,
        ) {
            if let Some(from) = from {
                to.get_or_insert_with(BTreeMap::new)
                    .extend(ids.iter().filter_map(|(old, new)| {
                        Some((new.to_string(), from.get(&old.to_string())?.clone()))
                    }));
            }
        }
        remap(&before.object_frames, &mut after.object_frames, &copy.ids);
        if let Some(frame) = after
            .object_frames
            .as_mut()
            .and_then(|frames| frames.get_mut(&id.to_string()))
            && copy.origin.is_some()
        {
            frame.origin = copy.origin;
        }
        remap(&before.object_names, &mut after.object_names, &copy.ids);
        after
            .object_names
            .get_or_insert_with(BTreeMap::new)
            .insert(id.to_string(), Some(copy.name));
        remap(&before.object_runs, &mut after.object_runs, &copy.ids);
        remap(&before.object_paints, &mut after.object_paints, &copy.ids);
        remap(&before.object_presets, &mut after.object_presets, &copy.ids);
        if let Some(paints) = &mut after.object_paints {
            for id in copy.ids.values() {
                if let Some(ends) = paints
                    .get_mut(&id.to_string())
                    .and_then(|paint| paint.connections.as_mut())
                {
                    for connection in ends.iter_mut().flatten() {
                        if let Some(&target) = copy.ids.get(&connection.target) {
                            connection.target = target;
                        }
                    }
                }
            }
        }
        remap(&before.object_crops, &mut after.object_crops, &copy.ids);
        remap(
            &before.object_picture_sources,
            &mut after.object_picture_sources,
            &copy.ids,
        );
        remap(
            &before.object_picture_appearances,
            &mut after.object_picture_appearances,
            &copy.ids,
        );
        remap(
            &before.text_orientations,
            &mut after.text_orientations,
            &copy.ids,
        );
        remap(&before.text_anchors, &mut after.text_anchors, &copy.ids);
        remap(&before.text_layouts, &mut after.text_layouts, &copy.ids);
        remap(
            &before.paragraph_alignments,
            &mut after.paragraph_alignments,
            &copy.ids,
        );
        remap(
            &before.paragraph_directions,
            &mut after.paragraph_directions,
            &copy.ids,
        );
        remap(
            &before.paragraph_indents,
            &mut after.paragraph_indents,
            &copy.ids,
        );
        remap(
            &before.paragraph_markers,
            &mut after.paragraph_markers,
            &copy.ids,
        );
        remap(
            &before.paragraph_spacings,
            &mut after.paragraph_spacings,
            &copy.ids,
        );
        if let Some(groups) = &before.group_orders {
            let cloned = copy.ids.iter().filter_map(|(old, new)| {
                let children = groups.get(&old.to_string())?;
                Some((
                    new.to_string(),
                    children
                        .iter()
                        .filter_map(|child| copy.ids.get(child).copied())
                        .collect(),
                ))
            });
            after
                .group_orders
                .get_or_insert_with(BTreeMap::new)
                .extend(cloned);
        }
        after.object_changes.added.push(copy.object);
        Ok(id)
    }

    fn insert_template_object(
        &self,
        part: &str,
        appearance: &mut document::TemplateAppearance,
        mut request: document::TemplateInsertObject,
        picture: Option<(InsertedImage, [f64; 2])>,
        parent: Option<u32>,
    ) -> Result<u32> {
        use crate::pptx::layout::{last_object_id, seed_object};
        let [x, y, width, height] = if let Some(parent) = parent {
            ensure!(request.placeholder.is_none(), "占位符只能直接添加到模板");
            self.with_display_deck(|deck| -> Result<[f64; 4]> {
                let group = deck
                    .template_scene(part)
                    .and_then(|scene| {
                        scene
                            .grouping
                            .groups
                            .iter()
                            .find(|group| group.id == parent)
                    })
                    .context("找不到目标组合")?;
                Ok(group
                    .transform
                    .map(|value| value.child_bounds.map(|v| v as f64 / 9525.))
                    .unwrap_or([0., 0., self.deck.width, self.deck.height]))
            })??
        } else {
            [0., 0., self.deck.width, self.deck.height]
        };
        ensure!(width > 0. && height > 0., "组合的可用范围为空");
        ensure!(
            request.kind != Some(document::GeometryKind::Custom),
            "新建自定义形状需要原生路径"
        );
        let mut fill = FillStyle::insert_fill(request.fill.take(), request.gradient.take())?;
        let chart_frame = request.chart.as_ref().map(|chart| chart.frame);
        let chart = request
            .chart
            .take()
            .map(|chart| {
                ensure!(
                    chart.placeholder.is_none() && chart.layout_version.is_none(),
                    "模板图表不能填充幻灯片占位符"
                );
                ensure!(
                    request.kind.is_none()
                        && request.placeholder.is_none()
                        && request.arrows.is_none()
                        && request.table.is_none()
                        && fill.is_none()
                        && request.text.is_empty()
                        && picture.is_none(),
                    "模板图表不能同时指定其他对象类型"
                );
                Ok::<_, anyhow::Error>(Box::new(document::TemplateAddedChart {
                    stamp: uuid::Uuid::new_v4().simple().to_string(),
                    chart: chart.model()?,
                }))
            })
            .transpose()?;
        if let Some(table) = &request.table {
            ensure!(
                request.kind.is_none()
                    && request.placeholder.is_none()
                    && request.arrows.is_none()
                    && fill.is_none()
                    && request.text.is_empty()
                    && picture.is_none(),
                "模板表格不能同时指定其他对象类型"
            );
            ensure!(
                table.placeholder.is_none() && table.layout_version.is_none(),
                "模板表格不能填充幻灯片占位符"
            );
        }
        if let Some(kind) = request.placeholder {
            use crate::pptx::placeholder::normalized_kind;

            ensure!(
                request.kind.is_none()
                    && request.arrows.is_none()
                    && fill.is_none()
                    && picture.is_none(),
                "模板占位符不能同时指定其他对象类型"
            );
            ensure!(
                !kind.is_graphic() || request.text.is_empty(),
                "图形占位符不能填写文字"
            );
            ensure!(
                kind != document::TemplatePlaceholderKind::SlideNumber || request.text.is_empty(),
                "页码占位符自动编号"
            );
            self.with_display_deck(|deck| -> Result<()> {
                if let Some(master) = deck.masters.iter().find(|master| master.id == part) {
                    ensure!(
                        kind != document::TemplatePlaceholderKind::Content,
                        "内容占位符只能添加到版式"
                    );
                    let kind = normalized_kind(kind.native());
                    ensure!(
                        !master
                            .placeholders
                            .iter()
                            .any(|slot| normalized_kind(&slot.kind) == kind),
                        "母版中已有同类占位符"
                    );
                } else if kind.footer_column().is_some() {
                    ensure!(
                        !deck.template_placeholders(part).is_some_and(|slots| slots
                            .iter()
                            .any(|slot| slot.kind == kind.native())),
                        "版式中已有同类占位符"
                    );
                }
                Ok(())
            })??;
        }
        ensure!(
            request.text.is_empty() || request.kind.is_none_or(GeometryKind::has_text_region),
            "此模板图形不支持文字"
        );
        ensure!(
            request.arrows.is_none() || request.kind.is_some_and(GeometryKind::is_connector),
            "只可为连线设置箭头"
        );
        check_template_text(&request.text)?;
        if let Some(fill) = &mut fill {
            ensure!(
                request.kind.is_some_and(|kind| !kind.is_connector()),
                "请为填充选择封闭图形"
            );
            fill.normalize()?;
        }
        let id = last_object_id(&self.source, part, request.placeholder.is_some())?
            .max(self.last_added_template_id(part))
            .checked_add(1)
            .context("模板对象编号用尽")?;
        let (image, [w, h]) = if let Some((image, [w, h])) = picture {
            let scale = (width / w).min(height / h).min(1.);
            (Some(image), [w * scale, h * scale])
        } else {
            let content_frame = request.placeholder.is_some_and(|kind| {
                kind.is_graphic() || kind == document::TemplatePlaceholderKind::Content
            });
            (
                None,
                if content_frame {
                    [width * 0.5, height * 0.5]
                } else {
                    [
                        width * if request.kind.is_some() { 0.25 } else { 0.35 },
                        height * if request.kind.is_some() { 0.2 } else { 0.12 },
                    ]
                },
            )
        };
        let mut bounds = [x + (width - w) / 2., y + (height - h) / 2., w, h];
        if let Some(column) = request.placeholder.and_then(|kind| kind.footer_column()) {
            let h = (height * 0.065).min(32.);
            bounds = [
                width * (0.025 + column as f64 * 0.325),
                height * 0.97 - h,
                width * 0.30,
                h,
            ];
        }
        if let Some(table) = &mut request.table {
            let plan = crate::pptx::plan_table(id, [width, height], table.clone())?;
            bounds = [
                plan.x,
                plan.y,
                plan.widths.iter().sum(),
                plan.heights.iter().sum(),
            ]
            .map(|value| value as f64 / 9525.);
            bounds[0] += x;
            bounds[1] += y;
            table.x = Some(bounds[0]);
            table.y = Some(bounds[1]);
            table.width = Some(bounds[2]);
            table.height = Some(bounds[3]);
        }
        if let Some(frame) = chart_frame {
            let defaults = [
                x + width * 0.15,
                y + height * 0.18,
                width * 0.7,
                height * 0.6,
            ];
            bounds = std::array::from_fn(|axis| frame[axis].unwrap_or(defaults[axis]));
            ensure!(
                bounds
                    .iter()
                    .all(|value| value.is_finite() && value.abs() < 1e8)
                    && (bounds[2] * 9525.).round() > 0.
                    && (bounds[3] * 9525.).round() > 0.,
                "模板图表位置或大小无效"
            );
        }
        let mut date_field = None;
        if request.text.is_empty()
            && request.placeholder == Some(document::TemplatePlaceholderKind::Date)
        {
            let locale = crate::date_field::DateClock::locale();
            let date = crate::date_field::DateField {
                format: 14,
                language: locale,
            };
            request.text = self.date_clock.render(&date).unwrap_or_default();
            date_field = Some(date);
        }
        let object = document::TemplateAddedObject {
            id,
            parent,
            text: request.text,
            kind: request.kind,
            gradient: None,
            fill,
            arrows: request.arrows,
            image,
            placeholder: request.placeholder,
            date_field,
            bounds,
            table: request.table,
            chart,
            copied: None,
        };
        seed_object(part, &object, appearance)?;
        appearance.object_changes.added.push(object);
        Ok(id)
    }

    fn update_template_paint(
        &self,
        part: &str,
        appearance: &mut document::TemplateAppearance,
        edit: document::TemplatePaintEdit,
    ) -> Result<()> {
        let (geometry, connections) = self.with_display_deck(|deck| {
            let object = deck
                .template_objects(part)
                .and_then(|objects| objects.iter().find(|shape| shape.object == edit.object))
                .context("找不到支持样式编辑的模板形状")?;
            let scene = deck.template_scene(part).context("找不到模板画布")?;
            let shape = scene
                .shapes
                .iter()
                .find(|shape| document::object_number(&shape.id) == Some(edit.object))
                .context("找不到模板形状")?;
            let geometry = shape.geometry.clone().context("模板对象没有可编辑的样式")?;
            if edit.preset.is_some() || edit.route.is_some() {
                use document::{ConnectionTarget, PresetOutline};
                let connector = shape.endpoints.is_some();
                let current = if connector {
                    PresetOutline {
                        kind: geometry.kind,
                        route: geometry.route.clone(),
                        preset_scale: geometry.preset_scale,
                    }
                } else {
                    shape
                        .editable_preset()
                        .context("此模板对象没有可替换的预设")?
                };
                let kind = match &edit.preset {
                    Some(name) if connector => {
                        document::GeometryKind::connector_preset(name.trim())
                            .context("请选择直线、折线或曲线预设")?
                    }
                    Some(name) => PresetOutline::editable_kind(name.trim())
                        .context("请选择支持文字的预设形状")?,
                    None => current.kind,
                };
                let mut preset = if current.kind == kind {
                    current.clone()
                } else {
                    PresetOutline::new(kind)
                };
                if let Some(route) = &edit.route {
                    let count = kind
                        .guide_count()
                        .filter(|count| *count > 0)
                        .context("此预设没有可编辑的调整点")?;
                    preset.route = Some(normalized_guides(route.clone(), count)?);
                }
                if current != preset {
                    if !connector {
                        let mut updated = shape.clone();
                        updated.set_preset(preset.clone());
                        let target = ConnectionTarget::Shape(shape);
                        move_template_ports(
                            scene,
                            edit.object,
                            target,
                            ConnectionTarget::Shape(&updated),
                            target.bounds(),
                            appearance.object_frames.get_or_insert_with(BTreeMap::new),
                        )?;
                    }
                    appearance
                        .object_presets
                        .get_or_insert_with(BTreeMap::new)
                        .insert(edit.object.to_string(), preset);
                }
            }
            let connections = if let Some(ends) = edit.connections {
                let points = shape.endpoints.context("只可为连线设置绑定")?;
                if ends != shape.connections {
                    let destination = template_binding_points(scene, shape, ends, points)?;
                    if destination != points {
                        let mut frame = object.resolved;
                        place_template_connector(&mut frame, destination);
                        appearance
                            .object_frames
                            .get_or_insert_with(BTreeMap::new)
                            .insert(edit.object.to_string(), frame);
                    }
                    Some(ends)
                } else {
                    None
                }
            } else {
                None
            };
            Ok::<_, anyhow::Error>((geometry, connections))
        })??;
        if connections.is_none()
            && edit.fill.is_none()
            && edit.stroke.is_none()
            && edit.arrows.is_none()
        {
            return Ok(());
        }
        let value = appearance
            .object_paints
            .get_or_insert_with(BTreeMap::new)
            .entry(edit.object.to_string())
            .or_default();
        if let Some(fill) = edit.fill {
            ensure!(!geometry.kind.is_connector(), "连线只能设置描边");
            ensure!(geometry.picture_fill.is_none(), "此图形使用原生图片填充");
            let paint = edited_fill(
                &serde_json::to_string(&geometry.fill_style())?,
                &fill.to_string(),
            )?;
            value.fill = Some(crate::pptx::layout::native_fill(paint));
        }
        if let Some(stroke) = edit.stroke {
            let mut stroke = edited_stroke(
                &serde_json::to_string(&geometry.stroke_style())?,
                &stroke.to_string(),
            )?;
            stroke.paint = crate::pptx::layout::native_paint(stroke.paint);
            value.stroke = Some(stroke);
        }
        if let Some(edits) = edit.arrows {
            let before = geometry.arrows.context("只可为连线设置箭头")?;
            let mut after = before;
            for (end, edit) in after.iter_mut().zip(edits) {
                if let Some(edit) = edit {
                    *end = end.edited(&edit)?;
                }
            }
            if after != before {
                value.arrows = Some(after);
            }
        }
        if let Some(connections) = connections {
            value.connections = Some(connections);
        }
        Ok(())
    }

    fn update_template_frame(
        &self,
        part: &str,
        appearance: &mut document::TemplateAppearance,
        edit: document::TemplateFrameEdit,
    ) -> Result<()> {
        let slot = self
            .with_display_deck(|deck| {
                deck.template_placeholders(part)
                    .and_then(|slots| slots.iter().find(|slot| slot.index == edit.index))
                    .cloned()
            })?
            .context("找不到母版或版式占位符")?;
        let frames = appearance.frames.get_or_insert_with(BTreeMap::new);
        let index = edit.index.to_string();
        let Some(bounds) = edit.bounds else {
            if frames.contains_key(&index) {
                ensure!(slot.can_reset, "此占位符没有可继承的母版位置");
                frames.remove(&index);
            }
            return Ok(());
        };
        ensure!(slot.bounds.is_some(), "占位符缺少可编辑的位置或尺寸");
        // PowerPoint 把缺少尺寸的本地变换读成零宽高，写入时保留整个已解析外框。
        if bounds.iter().all(Option::is_none) {
            return Ok(());
        }
        frames.insert(index, template_frame_axes(slot.resolved, bounds)?);
        Ok(())
    }

    fn stage_template(
        &mut self,
        part: &str,
        appearance: &document::TemplateAppearance,
    ) -> Result<()> {
        let current = self
            .deck
            .part_appearance_mut(part)
            .context("找不到母版或版式")?;
        let mut next = appearance.clone();
        if next.background_edges.is_none()
            && !matches!(
                next.background,
                TemplateBackground::Inherit | TemplateBackground::Native
            )
        {
            next.background_edges = current.background_edges;
        }
        if next.frames.is_none() {
            next.frames.clone_from(&current.frames);
        }
        inherit_template_placeholder_fills(part, &mut next, current)?;
        if next.background_shadow.is_none()
            && !matches!(
                next.background,
                TemplateBackground::Inherit | TemplateBackground::Native
            )
        {
            next.background_shadow
                .clone_from(&current.background_shadow);
        }
        if next.background_glow.is_none()
            && !matches!(
                next.background,
                TemplateBackground::Inherit | TemplateBackground::Native
            )
        {
            next.background_glow.clone_from(&current.background_glow);
        }
        if next.background_outer_shadow.is_none()
            && !matches!(
                next.background,
                TemplateBackground::Inherit | TemplateBackground::Native
            )
        {
            next.background_outer_shadow
                .clone_from(&current.background_outer_shadow);
        }
        if next.background_reflection.is_none()
            && !matches!(
                next.background,
                TemplateBackground::Inherit | TemplateBackground::Native
            )
        {
            next.background_reflection
                .clone_from(&current.background_reflection);
        }
        if next.background_overlay.is_none()
            && !matches!(
                next.background,
                TemplateBackground::Inherit | TemplateBackground::Native
            )
        {
            next.background_overlay
                .clone_from(&current.background_overlay);
        }
        if next.object_frames.is_none() {
            next.object_frames.clone_from(&current.object_frames);
        }
        if next.object_names.is_none() {
            next.object_names.clone_from(&current.object_names);
        }
        if next.object_runs.is_none() {
            next.object_runs.clone_from(&current.object_runs);
        }
        if next.text_orientations.is_none() {
            next.text_orientations
                .clone_from(&current.text_orientations);
        }
        if next.text_anchors.is_none() {
            next.text_anchors.clone_from(&current.text_anchors);
        }
        if next.text_layouts.is_none() {
            next.text_layouts.clone_from(&current.text_layouts);
        }
        if next.paragraph_alignments.is_none() {
            next.paragraph_alignments
                .clone_from(&current.paragraph_alignments);
        }
        if next.paragraph_directions.is_none() {
            next.paragraph_directions
                .clone_from(&current.paragraph_directions);
        }
        if next.paragraph_indents.is_none() {
            next.paragraph_indents
                .clone_from(&current.paragraph_indents);
        }
        if next.paragraph_markers.is_none() {
            next.paragraph_markers
                .clone_from(&current.paragraph_markers);
        }
        if next.paragraph_spacings.is_none() {
            next.paragraph_spacings
                .clone_from(&current.paragraph_spacings);
        }
        if next.object_paints.is_none() {
            next.object_paints.clone_from(&current.object_paints);
        }
        if next.object_crops.is_none() {
            next.object_crops.clone_from(&current.object_crops);
        }
        if next.object_picture_appearances.is_none() {
            next.object_picture_appearances
                .clone_from(&current.object_picture_appearances);
        }
        next.restore_object_order(current);
        inherit_template_presets(&mut next, current);
        hydrate_group_object_details(&self.source, part, &mut next)?;
        hydrate_picture_sources(&self.source, part, &mut next, &self.images)?;
        let geometry_changed = next.frames != current.frames;
        let previous = std::mem::replace(current, next);
        current.version = self.rev + 1;
        match self.build_inherited_view() {
            Ok(mut view) => {
                self.rev += 1;
                if geometry_changed {
                    for deck in std::iter::once(&mut self.deck).chain(view.iter_mut()) {
                        for page in &mut deck.slides {
                            if deck.layouts.iter().any(|layout| {
                                page.layout.as_ref() == Some(&layout.id)
                                    && (part == layout.id || part == layout.master)
                            }) {
                                page.layout_version = self.rev;
                                for shape in page.objects_mut() {
                                    shape.touch_placeholder_frame(self.rev);
                                }
                            }
                        }
                    }
                }
                *self.theme_view.get_mut() = view.map(|view| (self.rev, view));
                Ok(())
            }
            Err(error) => {
                *self.deck.part_appearance_mut(part).unwrap() = previous;
                Err(error)
            }
        }
    }

    pub(super) fn layout_updates(&self) -> impl Iterator<Item = (String, String)> + '_ {
        self.deck.slides.iter().filter_map(|slide| {
            let layout = slide.layout.as_ref()?;
            (self.source_values.get(&key(&slide.id)) != Some(layout))
                .then(|| (slide.id.clone(), layout.clone()))
        })
    }

    pub fn set_layout(
        &mut self,
        slide: &str,
        layout: &str,
        version: u64,
        actor: &str,
    ) -> Result<()> {
        ensure!(self.deck.warnings.is_empty(), "当前文稿无法安全编辑");
        let page = self
            .deck
            .slides
            .iter()
            .find(|page| page.id == slide)
            .context("找不到幻灯片")?;
        ensure!(
            page.layout_version == version,
            "幻灯片版式已更改，请重新读取"
        );
        let before = page.layout.as_ref().context("幻灯片没有版式关系")?.clone();
        let after = self.with_display_deck(|deck| {
            Self::find_layout(deck, &before, layout).map(str::to_owned)
        })??;
        if before == after {
            return Ok(());
        }
        self.stage_layout(slide, &after)?;
        self.push_layout(
            actor,
            LayoutEdit::Page(PageLayoutEdit {
                slide: slide.into(),
                before,
                after,
            }),
        );
        Ok(())
    }

    fn push_layout(&mut self, actor: &str, layout: LayoutEdit) {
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
            show_settings: None,
            print_fields: None,
            animation: None,
            transition: None,
            theme: None,
            layout: Some(layout),
            page_size: None,
        });
    }

    fn find_layout<'a>(deck: &'a Deck, current: &str, name: &str) -> Result<&'a str> {
        let layouts = &deck.layouts;
        if let Some(layout) = layouts.iter().find(|layout| layout.id == name) {
            return Ok(&layout.id);
        }
        let current_master = layouts
            .iter()
            .find(|layout| layout.id == current)
            .map(|layout| &layout.master);
        let matches: Vec<_> = layouts
            .iter()
            .filter(|layout| {
                layout.name.to_lowercase() == name.to_lowercase()
                    || layout.kind.eq_ignore_ascii_case(name)
            })
            .collect();
        let local: Vec<_> = matches
            .iter()
            .copied()
            .filter(|layout| Some(&layout.master) == current_master)
            .collect();
        match if local.is_empty() { &matches } else { &local }.as_slice() {
            [layout] => Ok(&layout.id),
            [] => anyhow::bail!("找不到版式 {name}"),
            _ => anyhow::bail!("存在同名版式，请使用部件标识或 /slideLayout[N]"),
        }
    }

    fn stage_layout(&mut self, slide: &str, layout: &str) -> Result<()> {
        let target = self
            .deck
            .layouts
            .iter()
            .find(|entry| entry.id == layout)
            .context("找不到目标版式")?;
        let page = self
            .deck
            .slides
            .iter_mut()
            .find(|page| page.id == slide)
            .context("找不到幻灯片")?;
        ensure!(
            self.insertions
                .iter()
                .filter(|entry| entry.slide == slide
                    && !entry.hidden
                    && page.shapes.iter().any(|shape| shape.id == entry.id()))
                .filter_map(|entry| entry.placeholder.as_ref())
                .all(|placeholder| target.contains_slot(&placeholder.slot)),
            "目标版式没有本页新增的占位符槽位"
        );
        ensure!(
            page.tables
                .iter()
                .filter(|table| !self.source_values.contains_key(&table.layout_key()))
                .filter_map(|table| table.placeholder.as_ref())
                .all(|slot| target.has_table_slot(slot)),
            "目标版式没有本页新增的表格占位符槽位"
        );
        let previous_version = page.layout_version;
        let previous = page.layout.replace(layout.to_owned());
        page.layout_version = self.rev + 1;
        match self.build_inherited_view() {
            Ok(mut view) => {
                self.rev += 1;
                for deck in std::iter::once(&mut self.deck).chain(view.iter_mut()) {
                    if let Some(page) = deck.slides.iter_mut().find(|page| page.id == slide) {
                        for shape in &mut page.shapes {
                            shape.touch_placeholder_frame(self.rev);
                        }
                    }
                }
                *self.theme_view.get_mut() = view.map(|view| (self.rev, view));
                Ok(())
            }
            Err(error) => {
                let page = self
                    .deck
                    .slides
                    .iter_mut()
                    .find(|page| page.id == slide)
                    .unwrap();
                page.layout = previous;
                page.layout_version = previous_version;
                Err(error)
            }
        }
    }

    pub(super) fn undo_layout(&mut self, index: usize, redo: bool) -> Result<()> {
        let edit = match self.history[index].layout.clone().context("缺少版式修改")? {
            LayoutEdit::Page(edit) => edit,
            LayoutEdit::Template(edit) => return self.undo_template(index, redo, edit),
            LayoutEdit::Visibility(edit) => return self.undo_visibility(index, redo, edit),
            LayoutEdit::SlideName(edit) => return self.undo_slide_name(index, redo, edit),
        };
        ensure!(
            !self.history[index + 1..].iter().any(|batch| !batch.undone
                && matches!(&batch.layout, Some(LayoutEdit::Page(layout)) if layout.slide == edit.slide)),
            "请先撤销这页之后的版式修改"
        );
        let (expected, target) = if redo {
            (&edit.before, &edit.after)
        } else {
            (&edit.after, &edit.before)
        };
        let page = self
            .deck
            .slides
            .iter()
            .find(|page| page.id == edit.slide)
            .context("请先恢复此幻灯片")?;
        ensure!(page.layout.as_ref() == Some(expected), "幻灯片版式已被修改");
        self.stage_layout(&edit.slide, target)?;
        self.history[index].undone = !redo;
        Ok(())
    }

    fn undo_template(&mut self, index: usize, redo: bool, edit: TemplateEdit) -> Result<()> {
        ensure!(
            !self.history[index + 1..].iter().any(|batch| !batch.undone
                && matches!(&batch.layout, Some(LayoutEdit::Template(next)) if next.part == edit.part)),
            "请先撤销此母版或版式的后续修改"
        );
        let (expected, target) = if redo {
            (&edit.before, &edit.after)
        } else {
            (&edit.after, &edit.before)
        };
        let mut expected = expected.clone();
        hydrate_group_object_details(&self.source, &edit.part, &mut expected)?;
        ensure!(
            self.deck
                .part_appearances()
                .any(|(part, current)| part == edit.part
                    && current.name == expected.name
                    && current.background == expected.background
                    && (expected.frames.is_none() || current.frames == expected.frames)
                    && (expected.placeholder_fills.is_none()
                        || current.placeholder_fills == expected.placeholder_fills)
                    && (expected.object_frames.is_none()
                        || current.object_frames == expected.object_frames)
                    && (expected.object_names.is_none()
                        || current.object_names == expected.object_names)
                    && (expected.object_runs.is_none()
                        || current.object_runs == expected.object_runs)
                    && current.table_cells == expected.table_cells
                    && current.chart_values == expected.chart_values
                    && (expected.text_orientations.is_none()
                        || current.text_orientations == expected.text_orientations)
                    && (expected.text_anchors.is_none()
                        || current.text_anchors == expected.text_anchors)
                    && (expected.text_layouts.is_none()
                        || current.text_layouts == expected.text_layouts)
                    && (expected.paragraph_alignments.is_none()
                        || current.paragraph_alignments == expected.paragraph_alignments)
                    && (expected.paragraph_directions.is_none()
                        || current.paragraph_directions == expected.paragraph_directions)
                    && (expected.paragraph_indents.is_none()
                        || current.paragraph_indents == expected.paragraph_indents)
                    && (expected.paragraph_markers.is_none()
                        || current.paragraph_markers == expected.paragraph_markers)
                    && (expected.paragraph_spacings.is_none()
                        || current.paragraph_spacings == expected.paragraph_spacings)
                    && (expected.object_paints.is_none()
                        || current.object_paints == expected.object_paints)
                    && template_presets_match(&current, &expected)
                    && (expected.object_crops.is_none()
                        || current.object_crops == expected.object_crops)
                    && (expected.object_picture_sources.is_none()
                        || current.object_picture_sources == expected.object_picture_sources)
                    && (expected.object_picture_appearances.is_none()
                        || current.object_picture_appearances
                            == expected.object_picture_appearances)
                    && current.object_changes == expected.object_changes
                    && current.authored_groups == expected.authored_groups
                    && (expected.object_order.is_none()
                        || current.object_order == expected.object_order)
                    && (expected.group_orders.is_none()
                        || current.group_orders == expected.group_orders)),
            "母版或版式已被修改"
        );
        for object in &expected.object_changes.added {
            if object.placeholder.is_some()
                && !target
                    .object_changes
                    .added
                    .iter()
                    .any(|other| other.id == object.id)
            {
                self.removable_template_placeholder(&edit.part, object.id)?;
            }
        }
        for id in target
            .object_changes
            .removed
            .difference(&expected.object_changes.removed)
        {
            if self.with_display_deck(|deck| {
                deck.template_placeholders(&edit.part)
                    .is_some_and(|slots| slots.iter().any(|slot| slot.native_id == *id))
            })? {
                self.removable_template_placeholder(&edit.part, *id)?;
            }
        }
        self.stage_template(&edit.part, target)?;
        self.history[index].undone = !redo;
        Ok(())
    }

    pub(super) fn restore_layouts(
        &mut self,
        layouts: Vec<(String, String, u64)>,
        history: &[Batch],
        rev: u64,
    ) -> Result<()> {
        let valid = |layout: &str| self.deck.layouts.iter().any(|entry| entry.id == layout);
        ensure!(
            history
                .iter()
                .filter_map(|batch| match &batch.layout {
                    Some(LayoutEdit::Page(edit)) => Some(edit),
                    _ => None,
                })
                .all(|edit| valid(&edit.before)
                    && valid(&edit.after)
                    && self.deck.slides.iter().any(|page| page.id == edit.slide)),
            "版式历史无法恢复"
        );
        for (id, layout, version) in layouts {
            ensure!(
                version > 0 && version <= rev && valid(&layout),
                "版式草稿无法恢复"
            );
            let page = self
                .deck
                .slides
                .iter_mut()
                .find(|page| page.id == id)
                .context("版式草稿对应的幻灯片不存在")?;
            page.layout = Some(layout);
            page.layout_version = version;
        }
        Ok(())
    }

    pub(super) fn restore_template_pictures(
        &mut self,
        checkpoint: &Path,
        saved: &BTreeMap<String, document::TemplateAppearance>,
        history: &[Batch],
    ) -> Result<()> {
        let appearances = saved.values().chain(
            history
                .iter()
                .filter_map(|batch| match &batch.layout {
                    Some(LayoutEdit::Template(edit)) => Some([&edit.before, &edit.after]),
                    _ => None,
                })
                .flatten(),
        );
        let mut parts = BTreeSet::new();
        for appearance in appearances {
            if let TemplateBackground::Picture { picture } = &appearance.background {
                parts.insert(picture.part.clone());
            }
            parts.extend(
                appearance
                    .object_changes
                    .added
                    .iter()
                    .flat_map(|object| object.images().map(InsertedImage::part)),
            );
            parts.extend(
                appearance
                    .object_picture_sources
                    .iter()
                    .flat_map(|sources| sources.values().cloned()),
            );
        }
        if parts.is_empty() {
            return Ok(());
        }
        let source = self.source.clone();
        let archive = zip::ZipArchive::new(std::io::Cursor::new(source.as_slice()))?;
        for part in parts {
            if archive.index_for_name(&part).is_none()
                && let Some(image) = InsertedImage::from_part(&part)
            {
                self.restore_image_asset(checkpoint, &image)?;
            }
        }
        Ok(())
    }

    pub(super) fn restore_template_appearances(
        &mut self,
        saved: BTreeMap<String, document::TemplateAppearance>,
        rev: u64,
    ) -> Result<()> {
        for (part, mut appearance) in saved {
            ensure!(
                appearance.version > 0 && appearance.version <= rev,
                "母版或版式草稿版本无效"
            );
            let current = self
                .deck
                .part_appearance_mut(&part)
                .context("母版或版式草稿对应的部件不存在")?;
            if appearance.background_edges.is_none()
                && !matches!(
                    appearance.background,
                    TemplateBackground::Inherit | TemplateBackground::Native
                )
            {
                appearance.background_edges = current.background_edges;
            }
            if appearance.frames.is_none() {
                appearance.frames.clone_from(&current.frames);
            }
            inherit_template_placeholder_fills(&part, &mut appearance, current)?;
            if appearance.background_shadow.is_none()
                && !matches!(
                    appearance.background,
                    TemplateBackground::Inherit | TemplateBackground::Native
                )
            {
                appearance
                    .background_shadow
                    .clone_from(&current.background_shadow);
            }
            if appearance.background_glow.is_none()
                && !matches!(
                    appearance.background,
                    TemplateBackground::Inherit | TemplateBackground::Native
                )
            {
                appearance
                    .background_glow
                    .clone_from(&current.background_glow);
            }
            if appearance.background_outer_shadow.is_none()
                && !matches!(
                    appearance.background,
                    TemplateBackground::Inherit | TemplateBackground::Native
                )
            {
                appearance
                    .background_outer_shadow
                    .clone_from(&current.background_outer_shadow);
            }
            if appearance.background_reflection.is_none()
                && !matches!(
                    appearance.background,
                    TemplateBackground::Inherit | TemplateBackground::Native
                )
            {
                appearance
                    .background_reflection
                    .clone_from(&current.background_reflection);
            }
            if appearance.background_overlay.is_none()
                && !matches!(
                    appearance.background,
                    TemplateBackground::Inherit | TemplateBackground::Native
                )
            {
                appearance
                    .background_overlay
                    .clone_from(&current.background_overlay);
            }
            if appearance.object_frames.is_none() {
                appearance.object_frames.clone_from(&current.object_frames);
            }
            if appearance.object_names.is_none() {
                appearance.object_names.clone_from(&current.object_names);
            }
            if appearance.object_runs.is_none() {
                appearance.object_runs.clone_from(&current.object_runs);
            }
            if appearance.text_orientations.is_none() {
                appearance
                    .text_orientations
                    .clone_from(&current.text_orientations);
            }
            if appearance.text_anchors.is_none() {
                appearance.text_anchors.clone_from(&current.text_anchors);
            }
            if appearance.text_layouts.is_none() {
                appearance.text_layouts.clone_from(&current.text_layouts);
            }
            if appearance.paragraph_alignments.is_none() {
                appearance
                    .paragraph_alignments
                    .clone_from(&current.paragraph_alignments);
            }
            if appearance.paragraph_directions.is_none() {
                appearance
                    .paragraph_directions
                    .clone_from(&current.paragraph_directions);
            }
            if appearance.paragraph_indents.is_none() {
                appearance
                    .paragraph_indents
                    .clone_from(&current.paragraph_indents);
            }
            if appearance.paragraph_markers.is_none() {
                appearance
                    .paragraph_markers
                    .clone_from(&current.paragraph_markers);
            }
            if appearance.paragraph_spacings.is_none() {
                appearance
                    .paragraph_spacings
                    .clone_from(&current.paragraph_spacings);
            }
            if appearance.object_paints.is_none() {
                appearance.object_paints.clone_from(&current.object_paints);
            }
            if appearance.object_crops.is_none() {
                appearance.object_crops.clone_from(&current.object_crops);
            }
            if appearance.object_picture_appearances.is_none() {
                appearance
                    .object_picture_appearances
                    .clone_from(&current.object_picture_appearances);
            }
            appearance.restore_object_order(current);
            inherit_template_presets(&mut appearance, current);
            hydrate_group_object_details(&self.source, &part, &mut appearance)?;
            hydrate_picture_sources(&self.source, &part, &mut appearance, &self.images)?;
            *current = appearance;
        }
        Ok(())
    }
}

fn hydrate_picture_sources(
    source: &[u8],
    part: &str,
    appearance: &mut document::TemplateAppearance,
    images: &BTreeMap<String, Vec<u8>>,
) -> Result<()> {
    if appearance.object_picture_sources.is_none() && appearance.object_order.is_some() {
        let rendered = crate::pptx::layout::apply_appearances(
            source,
            std::iter::once((part, &*appearance)),
            images,
        )?;
        appearance.object_picture_sources = crate::pptx::layout::read_template_appearance(
            rendered.as_deref().unwrap_or(source),
            part,
        )?
        .object_picture_sources;
    }
    Ok(())
}

fn template_siblings(
    appearance: &mut document::TemplateAppearance,
    parent: Option<u32>,
) -> Result<&mut Vec<u32>> {
    match parent {
        Some(id) => appearance
            .group_orders
            .as_mut()
            .and_then(|groups| groups.get_mut(&id.to_string())),
        None => appearance.object_order.as_mut(),
    }
    .context("找不到模板对象层级")
}

#[test]
#[cfg(windows)]
fn authored_template_footer_slots_fill_and_reopen() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplateInsertObject, TemplatePlaceholderKind::*};

    let dir = tempfile::tempdir()?;
    let file = dir.path().join("template-footer-slots.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    draft.save()?;
    let original = fs::read(&file)?;
    let master = draft.deck.masters[0].id.clone();
    let layout = draft.deck.layouts[0].id.clone();
    let edit = |kind| TemplateAppearanceEdit {
        insert_object: Some(TemplateInsertObject {
            placeholder: Some(kind),
            ..Default::default()
        }),
        ..Default::default()
    };
    let mut slots = Vec::new();
    for kind in [Date, Footer, SlideNumber] {
        let version = draft.deck.masters[0].appearance.version;
        let master_id = draft
            .set_template(&master, version, edit(kind), "Agent")?
            .unwrap();
        let version = draft.deck.layouts[0].appearance.version;
        let layout_id = draft
            .set_template(&layout, version, edit(kind), "用户")?
            .unwrap();
        slots.push((kind, master_id, layout_id));
    }
    let version = draft.deck.layouts[0].appearance.version;
    assert!(
        draft
            .set_template(&layout, version, edit(Date), "Agent")
            .is_err()
    );
    let layout_version = draft.deck.slides[0].layout_version;
    let mut shapes = Vec::new();
    for (kind, master_id, layout_id) in slots {
        let text = if kind == Footer {
            "验收页脚".into()
        } else {
            String::new()
        };
        let version = draft.deck.masters[0].appearance.version;
        assert!(
            draft
                .set_template(
                    &master,
                    version,
                    TemplateAppearanceEdit {
                        remove_object: Some(master_id),
                        ..Default::default()
                    },
                    "Agent"
                )
                .is_err()
        );
        let shape = draft.insert_placeholder(
            0,
            0,
            PlaceholderRequest {
                selector: layout_id.to_string(),
                text,
                name: None,
                date_format: (kind == Date).then_some(2),
                date_language: (kind == Date).then(|| "en-US".into()),
                layout_version: Some(layout_version),
            },
            "用户",
        )?;
        let version = draft.deck.layouts[0].appearance.version;
        assert!(
            draft
                .set_template(
                    &layout,
                    version,
                    TemplateAppearanceEdit {
                        remove_object: Some(layout_id),
                        ..Default::default()
                    },
                    "Agent"
                )
                .is_err()
        );
        shapes.push((kind, layout_id, shape));
    }
    assert_eq!(fs::read(&file)?, original);
    draft.save()?;
    let mut reopened = Draft::open(&file)?;
    for (kind, slot, id) in &shapes {
        let shape = reopened.shape(id)?;
        assert_eq!(shape.placeholder_index(), Some(*slot));
        match kind {
            Date => assert_eq!(reopened.date_settings(id)?["format"], 2),
            Footer => assert_eq!(shape.text, "验收页脚"),
            SlideNumber => assert_eq!(shape.text, "1"),
            _ => unreachable!(),
        }
    }
    draft.checkpoint(&checkpoint)?;
    reopened.recover(&checkpoint)?;
    assert_eq!(reopened.shape(&shapes[2].2)?.text, "1");
    Ok(())
}

#[test]
fn template_group_and_ungroup_preserve_linked_member_geometry() -> Result<()> {
    use document::{
        Connection, TemplateAppearanceEdit, TemplateGroupEdit, TemplateInsertObject,
        TemplateObjectFrameEdit, TemplatePaintEdit,
    };

    let dir = tempfile::tempdir()?;
    let path = dir.path().join("template-grouping.pptx");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let original = fs::read(&path)?;
    let layout = draft.deck.layouts[0].id.clone();
    let version = |draft: &Draft| draft.deck.layouts[0].appearance.version;
    let mut add = |kind| -> Result<u32> {
        Ok(draft
            .set_template(
                &layout,
                version(&draft),
                TemplateAppearanceEdit {
                    insert_object: Some(TemplateInsertObject {
                        kind: Some(kind),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                "用户",
            )?
            .unwrap())
    };
    let first = add(GeometryKind::Rect)?;
    let second = add(GeometryKind::Ellipse)?;
    let line = add(GeometryKind::Line)?;
    draft.set_template(
        &layout,
        version(&draft),
        TemplateAppearanceEdit {
            object_paint: Some(TemplatePaintEdit {
                object: line,
                fill: None,
                stroke: None,
                arrows: None,
                preset: None,
                route: None,
                connections: Some([
                    Some(Connection {
                        target: first,
                        site: 1,
                    }),
                    None,
                ]),
            }),
            ..Default::default()
        },
        "用户",
    )?;
    let read_line = |draft: &Draft| {
        draft.with_display_deck(|deck| {
            let object = deck
                .template_scene(&layout)
                .unwrap()
                .shapes
                .iter()
                .find(|shape| document::object_number(&shape.id) == Some(line))
                .unwrap();
            (object.endpoints, object.connections)
        })
    };
    let original_line = read_line(&draft)?;
    let group = draft
        .set_template(
            &layout,
            version(&draft),
            TemplateAppearanceEdit {
                group_objects: Some(TemplateGroupEdit {
                    objects: vec![second, first],
                    name: Some("测试组合".into()),
                }),
                ..Default::default()
            },
            "用户",
        )?
        .unwrap();
    assert_eq!(read_line(&draft)?, original_line);
    assert_eq!(
        draft.deck.layouts[0].appearance.object_position(first),
        Some((Some(group), 0))
    );
    draft.set_template(
        &layout,
        version(&draft),
        TemplateAppearanceEdit {
            object_frame: Some(TemplateObjectFrameEdit {
                object: group,
                bounds: [None, None, None, None, Some(30.)],
                flips: [None, None],
            }),
            ..Default::default()
        },
        "用户",
    )?;
    let moved = read_line(&draft)?;
    assert_ne!(original_line.0, moved.0);
    draft.set_template(
        &layout,
        version(&draft),
        TemplateAppearanceEdit {
            ungroup_object: Some(group),
            ..Default::default()
        },
        "用户",
    )?;
    let ungrouped = draft.rev;
    assert_eq!(read_line(&draft)?, moved);
    assert_eq!(
        draft.deck.layouts[0].appearance.object_position(first),
        Some((None, 0))
    );
    draft.undo(ungrouped, false)?;
    assert_eq!(
        draft.deck.layouts[0].appearance.object_position(first),
        Some((Some(group), 0))
    );
    draft.undo(ungrouped, true)?;
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    let opened = Draft::open(&path)?;
    assert_eq!(read_line(&opened)?, moved);
    assert_eq!(
        opened.deck.layouts[0].appearance.object_position(first),
        Some((None, 0))
    );
    let checkpoint = dir.path().join("group-draft.json");
    draft.checkpoint(&checkpoint)?;
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&checkpoint)?;
    recovered.undo(ungrouped, false)?;
    assert_eq!(
        recovered.deck.layouts[0].appearance.object_position(first),
        Some((Some(group), 0))
    );
    Ok(())
}

#[test]
fn authored_layout_content_placeholder_is_available_for_text_and_tables() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplateInsertObject, TemplatePlaceholderKind};

    let dir = tempfile::tempdir()?;
    let path = dir.path().join("template-content-slot.pptx");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let source = fs::read(&path)?;
    let master = draft.deck.masters[0].id.clone();
    let layout = draft.deck.layouts[0].id.clone();
    let edit = || TemplateAppearanceEdit {
        insert_object: Some(TemplateInsertObject {
            placeholder: Some(TemplatePlaceholderKind::Content),
            ..Default::default()
        }),
        ..Default::default()
    };
    assert!(draft.set_template(&master, 0, edit(), "用户").is_err());
    let id = draft.set_template(&layout, 0, edit(), "用户")?.unwrap();
    let version = draft.deck.slides[0].layout_version;
    let text = draft.insert_placeholder(
        0,
        0,
        PlaceholderRequest {
            selector: id.to_string(),
            text: "内容槽位".into(),
            name: None,
            date_format: None,
            date_language: None,
            layout_version: Some(version),
        },
        "用户",
    )?;
    assert_eq!(draft.shape(&text)?.placeholder_index(), Some(id));
    let remove = TemplateAppearanceEdit {
        remove_object: Some(id),
        ..Default::default()
    };
    assert!(
        draft
            .set_template(&layout, version, remove, "Agent")
            .is_err()
    );
    draft.undo(draft.rev, false)?;
    let table = draft.insert_table(
        0,
        0,
        None,
        crate::pptx::TableSpec {
            placeholder: Some(id.to_string()),
            layout_version: Some(version),
            ..Default::default()
        },
        "用户",
    )?;
    assert_eq!(fs::read(&path)?, source);
    draft.save()?;
    let reopened = Draft::open(&path)?;
    let slot = reopened.deck.layouts[0]
        .placeholders
        .iter()
        .find(|slot| slot.index == id)
        .unwrap();
    assert_eq!(slot.kind, "obj");
    let placeholder = reopened.table(&table)?.placeholder.as_ref().unwrap();
    assert_eq!(placeholder.kind, "obj");
    assert_eq!(placeholder.index, id);
    Ok(())
}

#[test]
fn rectangular_placeholder_fill_can_override_and_restore_native_inheritance() -> Result<()> {
    use document::{
        Field, FillStyle, Paint, TemplateAppearanceEdit, TemplateInsertObject,
        TemplatePlaceholderFillEdit, TemplatePlaceholderKind,
    };

    let dir = tempfile::tempdir()?;
    let path = dir.path().join("placeholder-fill.pptx");
    let checkpoint = dir.path().join("placeholder-fill.json");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let source = fs::read(&path)?;
    let master = draft.deck.masters[0].id.clone();
    let layout = draft.deck.layouts[0].id.clone();
    let insert = || TemplateAppearanceEdit {
        insert_object: Some(TemplateInsertObject {
            placeholder: Some(TemplatePlaceholderKind::Body),
            ..Default::default()
        }),
        ..Default::default()
    };
    let master_id = draft.set_template(&master, 0, insert(), "用户")?.unwrap();
    let master_version = draft.rev;
    let layout_id = draft.set_template(&layout, 0, insert(), "用户")?.unwrap();
    let layout_version = draft.rev;
    let fill = |color: Option<&str>| -> FillStyle {
        Paint {
            color: color.map(str::to_owned),
            ..Default::default()
        }
        .into()
    };
    let template_fill = |object, fill| TemplateAppearanceEdit {
        placeholder_fill: Some(TemplatePlaceholderFillEdit { object, fill }),
        ..Default::default()
    };
    draft.set_template(
        &master,
        master_version,
        template_fill(master_id, Some(fill(Some("#69BFC2")))),
        "用户",
    )?;
    draft.set_template(
        &layout,
        layout_version,
        template_fill(layout_id, None),
        "用户",
    )?;
    let layout_version = draft.rev;
    let object = draft.insert_placeholder(
        0,
        draft.order_version,
        PlaceholderRequest {
            selector: layout_id.to_string(),
            text: "继承填充".into(),
            name: None,
            date_format: None,
            date_language: None,
            layout_version: None,
        },
        "用户",
    )?;
    let paint = |draft: &Draft| {
        draft.with_display_deck(|deck| {
            deck.slides[0]
                .shapes
                .iter()
                .find(|shape| shape.id == object)
                .unwrap()
                .placeholder
                .as_ref()
                .unwrap()
                .paint
                .as_ref()
                .unwrap()
                .clone()
        })
    };
    assert_eq!(paint(&draft)?.effective, Some(fill(Some("#69BFC2"))));
    draft.set_template(
        &layout,
        layout_version,
        template_fill(layout_id, Some(fill(None))),
        "Agent",
    )?;
    let suppress = draft.rev;
    assert_eq!(paint(&draft)?.effective, Some(fill(None)));
    draft.set_template(&layout, suppress, template_fill(layout_id, None), "Agent")?;
    assert_eq!(paint(&draft)?.effective, Some(fill(Some("#69BFC2"))));
    let change = |version, fill| Change {
        object: object.clone(),
        property: Field::PlaceholderFill,
        version,
        text: serde_json::json!(fill).to_string(),
    };
    let version = paint(&draft)?.version;
    draft.set("用户", &[change(version, Some(fill(Some("#E14329"))))])?;
    assert_eq!(paint(&draft)?.local, Some(fill(Some("#E14329"))));
    assert!(draft.set("Agent", &[change(version, None)]).is_err());
    let local = draft.rev;
    draft.set("用户", &[change(local, None)])?;
    let reset = draft.rev;
    assert_eq!(paint(&draft)?.local, None);
    assert_eq!(paint(&draft)?.effective, Some(fill(Some("#69BFC2"))));
    assert_eq!(fs::read(&path)?, source);
    draft.checkpoint(&checkpoint)?;
    let mut recovered = Draft::open(&path)?;
    recovered.recover(&checkpoint)?;
    recovered.undo(reset, false)?;
    assert_eq!(paint(&recovered)?.effective, Some(fill(Some("#E14329"))));
    recovered.undo(reset, true)?;
    recovered.save()?;
    let reopened = Draft::open(&path)?;
    assert_eq!(paint(&reopened)?.local, None);
    assert_eq!(paint(&reopened)?.effective, Some(fill(Some("#69BFC2"))));
    Ok(())
}

#[test]
fn template_charts_keep_their_workbooks_and_remove_only_unshared_parts() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplateInsertObject};

    let dir = tempfile::tempdir()?;
    let path = dir.path().join("template-charts.pptx");
    let checkpoint = dir.path().join("template-charts.json");
    let mut draft = Draft::create(&path)?;
    draft.save()?;
    let original = fs::read(&path)?;
    let layout = draft.deck.layouts[0].id.clone();
    let master = draft.deck.masters[0].id.clone();
    let insert = |kind: &str, name: &str| -> Result<TemplateAppearanceEdit> {
        Ok(TemplateAppearanceEdit {
            insert_object: Some(TemplateInsertObject {
                chart: Some(serde_json::from_value(serde_json::json!({
                    "kind": kind,
                    "name": name,
                    "title": name,
                    "data": { "categories": ["A", "B"], "data": [{ "name": "Series", "values": [8, 3] }] }
                }))?),
                ..Default::default()
            }),
            ..Default::default()
        })
    };
    let master_id = draft
        .set_template(&master, 0, insert("column", "Master chart")?, "用户")?
        .unwrap();
    let layout_id = draft
        .set_template(&layout, 0, insert("funnel", "Layout chart")?, "用户")?
        .unwrap();
    draft.with_display_deck(|deck| -> Result<()> {
        assert_eq!(
            crate::get_deck_path(&draft, deck, "/slideMaster[1]/chart[1]")?["id"],
            format!("{master}#{master_id}")
        );
        assert_eq!(
            crate::get_deck_path(&draft, deck, "/slideLayout[1]/chart[@name=Layout chart]")?["id"],
            format!("{layout}#{layout_id}")
        );
        Ok(())
    })??;
    let insertion = draft.rev;
    draft.undo(insertion, false)?;
    draft.with_display_deck(|deck| assert!(deck.template_scene(&layout).is_none()))?;
    draft.undo(insertion, true)?;
    for (part, id, name) in [
        (&master, master_id, "Master chart"),
        (&layout, layout_id, "Layout chart"),
    ] {
        draft.with_display_deck(|deck| {
            let object = &deck.template_objects(part).unwrap()[0];
            let chart = deck.template_scene(part).unwrap().shapes[0]
                .chart
                .as_ref()
                .unwrap();
            assert_eq!(object.object, id);
            assert!(object.is_chart);
            assert_eq!(chart.style.title, name);
            assert!(chart.can_edit_data);
        })?;
    }
    let edit = |part: &str, number: u32, version, property, text: &str| Change {
        object: format!("{part}#{number}"),
        property,
        text: text.into(),
        version,
    };
    let master_version = draft.deck.masters[0].appearance.version;
    let master_edits = [
        edit(
            &master,
            master_id,
            master_version,
            Field::ChartData,
            r#"{"data":[{"name":"Revised","values":[9,4]}]}"#,
        ),
        edit(
            &master,
            master_id,
            master_version,
            Field::ChartStyle,
            r#"{"title":"Master budget"}"#,
        ),
    ];
    draft.set_template_chart(&master, master_id, &master_edits, "用户")?;
    assert!(
        draft
            .set_template_chart(&master, master_id, &master_edits, "用户")
            .is_err()
    );
    let layout_version = draft.deck.layouts[0].appearance.version;
    draft.set_template_chart(
        &layout,
        layout_id,
        &[edit(
            &layout,
            layout_id,
            layout_version,
            Field::ChartData,
            r#"{"data":[{"name":"Stage","values":[11,2]}]}"#,
        )],
        "Agent",
    )?;
    let data_edit = draft.rev;
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&path)?;
    draft.recover(&checkpoint)?;
    draft.undo(data_edit, false)?;
    draft.with_display_deck(|deck| -> Result<()> {
        assert_eq!(
            template_chart(deck, &layout, layout_id)?.data.series[0].name,
            "Series"
        );
        assert_eq!(
            template_chart(deck, &master, master_id)?.style.title,
            "Master budget"
        );
        Ok(())
    })??;
    draft.undo(data_edit, true)?;
    assert_eq!(fs::read(&path)?, original);
    draft.save()?;
    let mut draft = Draft::open(&path)?;
    assert_eq!(
        template_chart(&draft.deck, &layout, layout_id)?.data.series[0].name,
        "Stage"
    );
    assert_eq!(
        template_chart(&draft.deck, &master, master_id)?.data.series[0].name,
        "Revised"
    );
    assert_eq!(
        template_chart(&draft.deck, &master, master_id)?.style.title,
        "Master budget"
    );
    assert!(
        draft.deck.slides[0]
            .objects()
            .all(|shape| shape.chart.is_none())
    );
    let saved = fs::read(&path)?;
    let archive = zip::ZipArchive::new(std::io::Cursor::new(saved.as_slice()))?;
    assert_eq!(
        archive
            .file_names()
            .filter(|name| name.starts_with("ppt/embeddings/"))
            .count(),
        2
    );
    draft.set_template(
        &layout,
        0,
        TemplateAppearanceEdit {
            remove_object: Some(layout_id),
            ..Default::default()
        },
        "用户",
    )?;
    let deletion = draft.rev;
    draft.undo(deletion, false)?;
    draft.with_display_deck(|deck| assert!(deck.template_objects(&layout).unwrap()[0].is_chart))?;
    draft.undo(deletion, true)?;
    assert_eq!(fs::read(&path)?, saved);
    draft.save()?;
    let reopened = Draft::open(&path)?;
    assert!(reopened.deck.template_objects(&layout).unwrap().is_empty());
    assert!(reopened.deck.template_objects(&master).unwrap()[0].is_chart);
    let bytes = fs::read(&path)?;
    let archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))?;
    assert_eq!(
        archive
            .file_names()
            .filter(|name| name.starts_with("ppt/embeddings/"))
            .count(),
        1
    );
    assert_eq!(
        archive
            .file_names()
            .filter(|name| name.starts_with("ppt/charts/chart-"))
            .count(),
        1
    );
    assert!(!archive.file_names().any(
        |name| name.starts_with("ppt/charts/style-") || name.starts_with("ppt/charts/colors-")
    ));
    Ok(())
}

#[test]
fn template_picture_replacement_keeps_the_object_and_undoes_after_restart() -> Result<()> {
    use document::{TemplateAppearanceEdit, TemplateObjectCropEdit};

    fn pixel(idat: &[u8]) -> Vec<u8> {
        let header = [
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52,
            0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xde, 0, 0, 0, 0x0c, 0x49,
            0x44, 0x41, 0x54,
        ];
        let end = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
        [header.as_slice(), idat, end.as_slice()].concat()
    }

    let first = pixel(&[
        0x78, 0x9c, 0x63, 0x60, 0x64, 0x62, 6, 0, 0, 0x0e, 0, 7, 0xd7, 0x6f, 0xe4, 0x78,
    ]);
    let second = pixel(&[
        0x78, 0x9c, 0x63, 0xf8, 0xa2, 0x15, 0x0a, 0, 3, 0x89, 1, 0x74, 0x62, 0x3e, 0xd7, 0x1c,
    ]);
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("template-picture-replacement.pptx");
    let checkpoint = dir.path().join("draft.json");
    let mut draft = Draft::create(&file)?;
    let master = draft.deck.masters[0].id.clone();
    let layout = draft.deck.layouts[0].id.clone();
    let insert = || TemplateAppearanceEdit {
        insert_picture: true,
        ..Default::default()
    };
    let object = draft
        .set_template_picture(&master, 0, insert(), first.clone(), "用户")?
        .unwrap();
    draft.set_template_picture(&layout, 0, insert(), first.clone(), "用户")?;
    let crop = [12000, 4500, 3000, 0];
    draft.set_template(
        &master,
        draft.deck.masters[0].appearance.version,
        TemplateAppearanceEdit {
            object_crop: Some(TemplateObjectCropEdit { object, crop }),
            ..Default::default()
        },
        "用户",
    )?;
    draft.save()?;
    let original = fs::read(&file)?;
    let mut draft = Draft::open(&file)?;
    let picture = |draft: &Draft, part: &str| -> Result<document::Picture> {
        draft.with_display_deck(|deck| {
            deck.template_scene(part)
                .unwrap()
                .shapes
                .iter()
                .find_map(|shape| shape.picture.clone())
                .unwrap()
        })
    };
    let before = picture(&draft, &master)?;
    let edit = || TemplateAppearanceEdit {
        replace_picture: Some(object),
        ..Default::default()
    };
    assert!(
        draft
            .set_template_picture(&master, 1, edit(), second.clone(), "Agent")
            .is_err()
    );
    draft.set_template_picture(&master, 0, edit(), second.clone(), "用户")?;
    let rev = draft.rev;
    let changed = picture(&draft, &master)?;
    assert_eq!(changed.crop, before.crop);
    assert_eq!(changed.crop, crop);
    assert_eq!(changed.appearance, before.appearance);
    assert_eq!(draft.picture(&changed.asset)?.1, second);
    assert_eq!(picture(&draft, &layout)?.asset, before.asset);
    assert_eq!(fs::read(&file)?, original);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    assert_eq!(draft.picture(&changed.asset)?.1, second);
    draft.save()?;
    let saved = Draft::open(&file)?;
    assert_eq!(saved.picture(&picture(&saved, &master)?.asset)?.1, second);
    assert_eq!(saved.picture(&picture(&saved, &layout)?.asset)?.1, first);
    draft.checkpoint(&checkpoint)?;
    let mut draft = Draft::open(&file)?;
    draft.recover(&checkpoint)?;
    draft.undo(rev, false)?;
    assert_eq!(picture(&draft, &master)?.asset, before.asset);
    draft.undo(rev, true)?;
    assert_eq!(picture(&draft, &master)?.asset, changed.asset);
    Ok(())
}

fn inherit_template_placeholder_fills(
    part: &str,
    next: &mut document::TemplateAppearance,
    current: &document::TemplateAppearance,
) -> Result<()> {
    if next.placeholder_fills.is_some() {
        return Ok(());
    }
    next.placeholder_fills
        .clone_from(&current.placeholder_fills);
    if let Some(fills) = &mut next.placeholder_fills {
        for id in &next.object_changes.removed {
            fills.remove(&id.to_string());
        }
        for object in &current.object_changes.added {
            if object.placeholder.is_some()
                && !next
                    .object_changes
                    .added
                    .iter()
                    .any(|item| item.id == object.id)
            {
                fills.remove(&object.id.to_string());
            }
        }
    }
    let mut authored = document::TemplateAppearance::default();
    for object in &next.object_changes.added {
        if object.placeholder.is_some() {
            crate::pptx::layout::seed_object(part, object, &mut authored)?;
        }
    }
    for (id, fill) in authored.placeholder_fills.into_iter().flatten() {
        next.placeholder_fills
            .get_or_insert_with(BTreeMap::new)
            .entry(id)
            .or_insert(fill);
    }
    Ok(())
}

fn inherit_template_presets(
    next: &mut document::TemplateAppearance,
    current: &document::TemplateAppearance,
) {
    let Some(existing) = next.object_presets.as_ref() else {
        next.object_presets.clone_from(&current.object_presets);
        return;
    };
    // Old checkpoints recorded ordinary shapes but did not track connector routes.
    let missing: Vec<_> = current
        .object_presets
        .iter()
        .flatten()
        .filter(|(key, preset)| {
            preset.kind.is_connector()
                && !existing.contains_key(*key)
                && key
                    .parse::<u32>()
                    .ok()
                    .is_some_and(|id| next.object_position(id).is_some())
        })
        .collect();
    if let Some(presets) = &mut next.object_presets {
        for (key, preset) in missing {
            presets.entry(key.clone()).or_insert_with(|| preset.clone());
        }
    }
}

fn template_presets_match(
    current: &document::TemplateAppearance,
    expected: &document::TemplateAppearance,
) -> bool {
    let Some(expected) = &expected.object_presets else {
        return true;
    };
    current.object_presets.as_ref().is_some_and(|current| {
        expected
            .iter()
            .all(|(key, preset)| current.get(key) == Some(preset))
            && current
                .iter()
                .all(|(key, preset)| preset.kind.is_connector() || expected.contains_key(key))
    })
}

#[test]
fn template_checkpoint_from_before_connector_editing_keeps_live_connector_presets() {
    use document::{GeometryKind, PresetOutline, TemplateAppearance};
    let current = TemplateAppearance {
        object_order: Some(vec![10, 11]),
        object_presets: Some(BTreeMap::from([
            ("10".into(), PresetOutline::new(GeometryKind::RoundRect)),
            ("11".into(), PresetOutline::new(GeometryKind::Elbow5)),
        ])),
        ..Default::default()
    };
    let mut older = current.clone();
    older.object_presets.as_mut().unwrap().remove("11");
    assert!(template_presets_match(&current, &older));
    inherit_template_presets(&mut older, &current);
    assert_eq!(older.object_presets, current.object_presets);

    let mut removed = older;
    removed.object_order = Some(vec![10]);
    removed.object_presets.as_mut().unwrap().remove("11");
    inherit_template_presets(&mut removed, &current);
    assert!(!removed.object_presets.unwrap().contains_key("11"));
}

fn hydrate_group_object_details(
    source: &[u8],
    part: &str,
    appearance: &mut document::TemplateAppearance,
) -> Result<()> {
    if appearance.group_object_details {
        return Ok(());
    }
    let Some(groups) = &appearance.group_orders else {
        return Ok(());
    };
    let members: BTreeSet<_> = groups.values().flatten().map(|id| id.to_string()).collect();
    if !members.is_empty() {
        let original = crate::pptx::layout::read_template_appearance(source, part)?;
        fn copy_members<T>(
            old: Option<BTreeMap<String, T>>,
            current: &mut Option<BTreeMap<String, T>>,
            members: &BTreeSet<String>,
        ) {
            if let Some(old) = old {
                let current = current.get_or_insert_with(BTreeMap::new);
                for (key, value) in old {
                    if members.contains(&key) {
                        current.entry(key).or_insert(value);
                    }
                }
            }
        }
        copy_members(
            original.object_frames,
            &mut appearance.object_frames,
            &members,
        );
        copy_members(original.object_runs, &mut appearance.object_runs, &members);
        copy_members(
            original.object_names,
            &mut appearance.object_names,
            &members,
        );
        copy_members(
            original.paragraph_alignments,
            &mut appearance.paragraph_alignments,
            &members,
        );
        copy_members(
            original.paragraph_directions,
            &mut appearance.paragraph_directions,
            &members,
        );
        copy_members(
            original.paragraph_indents,
            &mut appearance.paragraph_indents,
            &members,
        );
        copy_members(
            original.paragraph_markers,
            &mut appearance.paragraph_markers,
            &members,
        );
        copy_members(
            original.paragraph_spacings,
            &mut appearance.paragraph_spacings,
            &members,
        );
        copy_members(
            original.text_orientations,
            &mut appearance.text_orientations,
            &members,
        );
        copy_members(
            original.text_anchors,
            &mut appearance.text_anchors,
            &members,
        );
        copy_members(
            original.text_layouts,
            &mut appearance.text_layouts,
            &members,
        );
        copy_members(
            original.object_crops,
            &mut appearance.object_crops,
            &members,
        );
        copy_members(
            original.object_picture_appearances,
            &mut appearance.object_picture_appearances,
            &members,
        );
        for object in appearance.object_changes.added.clone() {
            if object.parent.is_some() {
                crate::pptx::layout::seed_object(part, &object, appearance)?;
            }
        }
    }
    appearance.group_object_details = true;
    Ok(())
}

#[test]
fn restore_template_member_details_from_an_older_draft() -> Result<()> {
    use std::io::{Cursor, Read, Write};
    use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

    let part = "ppt/slideLayouts/slideLayout1.xml";
    let mut base = ZipArchive::new(Cursor::new(crate::pptx::blank_deck()?))?;
    let mut file = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..base.len() {
        let mut entry = base.by_index(index)?;
        let mut content = Vec::new();
        entry.read_to_end(&mut content)?;
        if entry.name() == part {
            let xml = String::from_utf8(content)?;
            let group = r#"<p:grpSp><p:nvGrpSpPr><p:cNvPr id="700" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
            <p:sp><p:nvSpPr><p:cNvPr id="701" name="Member"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="95250" y="95250"/><a:ext cx="952500" cy="952500"/></a:xfrm>
            <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>
            <a:p><a:r><a:rPr b="1"/><a:t>Original</a:t></a:r></a:p></p:txBody></p:sp></p:grpSp>"#;
            content = xml
                .replace("</p:spTree>", &format!("{group}</p:spTree>"))
                .into_bytes();
        }
        file.start_file(entry.name(), SimpleFileOptions::default())?;
        file.write_all(&content)?;
    }
    let bytes = file.finish()?.into_inner();
    let native = crate::pptx::layout::read_template_appearance(&bytes, part)?;
    assert!(native.object_runs.as_ref().unwrap().contains_key("701"));
    let mut legacy = native.clone();
    legacy.group_object_details = false;
    let member = BTreeSet::from(["701".into()]);
    prune_template_keys(&mut legacy.object_frames, &member);
    prune_template_keys(&mut legacy.object_runs, &member);
    prune_template_keys(&mut legacy.text_orientations, &member);
    prune_template_keys(&mut legacy.text_anchors, &member);
    prune_template_keys(&mut legacy.text_layouts, &member);
    legacy.name = Some("Legacy layout edit".into());
    hydrate_group_object_details(&bytes, part, &mut legacy)?;
    assert_eq!(legacy.object_frames, native.object_frames);
    assert_eq!(legacy.object_runs, native.object_runs);
    assert_eq!(legacy.text_layouts, native.text_layouts);
    assert_eq!(legacy.name.as_deref(), Some("Legacy layout edit"));
    Ok(())
}

fn prune_template_keys<T>(map: &mut Option<BTreeMap<String, T>>, keys: &BTreeSet<String>) {
    if let Some(map) = map {
        map.retain(|key, _| !keys.contains(key));
    }
}

fn update_template_run(
    appearance: &mut document::TemplateAppearance,
    edit: document::TemplateRunEdit,
    bytes: &[u8],
    part: &str,
) -> Result<()> {
    let key = edit.object.to_string();
    let run = appearance
        .object_runs
        .as_mut()
        .and_then(|objects| objects.get_mut(&key))
        .and_then(|runs| runs.iter_mut().find(|run| run.source == edit.source))
        .context("找不到可编辑的模板文字区间")?;
    if let Some(text) = edit.text {
        check_template_text(&text)?;
        run.text = text;
    }
    let style = edit.style;
    let paints = super::text_flow::RunPaints::resolve(&style, |color| {
        crate::pptx::edit_text_color(bytes, part, color)
    })?;
    let mut normalized = document::TextRun {
        style_override: Some(run.style.clone()),
        ..Default::default()
    };
    super::text_flow::apply_run_style(&mut normalized, style, &paints)?;
    run.style = normalized.style_override.unwrap_or_default();
    if let Some(gradient) = &mut run.style.outline_gradient {
        gradient.clear_resolved_colors();
    }
    Ok(())
}

fn check_template_text(text: &str) -> Result<()> {
    ensure!(
        text.chars()
            .all(|ch| (ch == '\t' || !ch.is_control()) && !matches!(ch, '\u{fffe}' | '\u{ffff}')),
        "模板文字请输入单行文字"
    );
    Ok(())
}

fn template_frame_axes(
    mut frame: document::PlaceholderFrame,
    bounds: [Option<f64>; 5],
) -> Result<document::PlaceholderFrame> {
    let fields = [
        Field::X,
        Field::Y,
        Field::Width,
        Field::Height,
        Field::Rotation,
    ];
    for (field, value) in fields.into_iter().zip(bounds) {
        if let Some(value) = value {
            frame.set_axis(field, &value.to_string())?;
        }
    }
    Ok(frame)
}

fn place_template_connector(frame: &mut document::PlaceholderFrame, points: [f64; 4]) {
    let rotation = f64::from(frame.rotation.unwrap_or_default()) / document::UNITS_PER_DEGREE;
    let (bounds, flips) = document::connector_frame(points, rotation);
    let [x, y, w, h] = bounds.map(|value| (value * document::EMU_PER_PIXEL).round() as i64);
    frame.origin = Some([x, y]);
    frame.extent = Some([w, h]);
    frame.flips = flips;
}

fn move_template_group_ports(
    scene: &document::TemplateScene,
    object: u32,
    frame: document::PlaceholderFrame,
    frames: &mut BTreeMap<String, document::PlaceholderFrame>,
) -> Result<()> {
    use document::ConnectionTarget;
    let mut grouping = scene.grouping.clone();
    let transform = grouping
        .groups
        .iter_mut()
        .find(|group| group.id == object)
        .and_then(|group| group.transform.as_mut())
        .context("缺少模板组合变换")?;
    let [x, y] = frame.origin.context("缺少模板组合位置")?;
    let [w, h] = frame.extent.context("缺少模板组合尺寸")?;
    transform.bounds = [x, y, w, h];
    transform.rotation = frame.rotation.unwrap_or_default();
    [transform.flip_h, transform.flip_v] = frame.flips;
    ensure!(
        transform.matrix().iter().all(|value| value.is_finite()),
        "组合的尺寸超出范围"
    );
    let targets = scene
        .shapes
        .iter()
        .map(ConnectionTarget::Shape)
        .chain(scene.tables.iter().map(ConnectionTarget::Table));
    for (line, points) in super::grouping::grouped_connector_points(
        &scene.shapes,
        targets,
        &scene.grouping,
        &grouping,
        &BTreeMap::new(),
    )? {
        let id = document::object_number(&line.id).context("无效模板连线标识")?;
        let frame = frames
            .get_mut(&id.to_string())
            .context("缺少模板连线外框")?;
        place_template_connector(frame, points);
    }
    Ok(())
}

fn move_template_ports(
    scene: &document::TemplateScene,
    object: u32,
    target: document::ConnectionTarget<'_>,
    updated: document::ConnectionTarget<'_>,
    bounds: [f64; 5],
    frames: &mut BTreeMap<String, document::PlaceholderFrame>,
) -> Result<()> {
    let placement = scene.grouping.placement(object)?;
    for shape in &scene.shapes {
        let Some(points) = shape.endpoints else {
            continue;
        };
        let mut ports = [None; 2];
        for (port, link) in ports.iter_mut().zip(shape.connections) {
            let Some(link) = link.filter(|link| link.target == object) else {
                continue;
            };
            let old = target.projected_site(link.site, target.bounds(), None, placement);
            let next = updated.projected_site(link.site, bounds, None, placement);
            if let Some(old) = old {
                let next = next.context("新形状缺少已绑定的连接点，请先解除绑定")?;
                if old != next {
                    *port = Some((old, next, false));
                }
            }
        }
        if ports.iter().any(Option::is_some)
            && let Some(id) = document::object_number(&shape.id)
            && let Some(frame) = frames.get_mut(&id.to_string())
        {
            let placement = scene.grouping.placement(id)?;
            let next = super::grouping::move_cross_frame_ports(
                shape, points, placement, placement, ports,
            )?;
            if next != points {
                place_template_connector(frame, next);
            }
        }
    }
    Ok(())
}

fn template_binding_points(
    scene: &document::TemplateScene,
    line: &Shape,
    ends: Connections,
    points: [f64; 4],
) -> Result<[f64; 4]> {
    use document::ConnectionTarget;
    let mut ports = [None; 2];
    for (end, link) in ends.into_iter().enumerate() {
        let Some(link) = link.filter(|link| Some(*link) != line.connections[end]) else {
            continue;
        };
        let target = scene
            .shapes
            .iter()
            .map(ConnectionTarget::Shape)
            .chain(scene.tables.iter().map(ConnectionTarget::Table))
            .find(|item| document::object_number(item.id()) == Some(link.target))
            .context("目标必须位于同一母版或版式")?;
        let frame = scene.grouping.placement(link.target)?;
        let port = target
            .projected_site(link.site, target.bounds(), None, frame)
            .context("对象不支持指定连接点")?;
        ports[end] = Some((port, port, true));
    }
    let id = document::object_number(&line.id).context("无效模板连线标识")?;
    let placement = scene.grouping.placement(id)?;
    super::grouping::move_cross_frame_ports(line, points, placement, placement, ports)
}
