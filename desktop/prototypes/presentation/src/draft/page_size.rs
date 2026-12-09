use super::*;
use crate::pptx;

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Edit {
    pub(super) before: [f64; 2],
    pub(super) after: [f64; 2],
    groups: Vec<grouping::GroupBatch>,
}

impl Draft {
    pub(super) fn validate_page_size_undo(
        &self,
        index: usize,
        edit: &Edit,
        redo: bool,
    ) -> Result<()> {
        let expected = if redo { edit.before } else { edit.after };
        ensure!(
            [self.deck.width, self.deck.height] == expected
                && !self.history[index + 1..]
                    .iter()
                    .any(|later| !later.undone && later.page_size.is_some()),
            "请先撤销后续页面尺寸修改"
        );
        for group in &edit.groups {
            let slide = self
                .deck
                .slides
                .iter()
                .find(|slide| slide.id == group.slide)
                .context("组合所在页已删除")?;
            ensure!(
                slide.grouping == *if redo { &group.before } else { &group.after },
                "请先撤销后续组合编辑"
            );
        }
        Ok(())
    }

    pub(super) fn apply_page_size(&mut self, edit: &Edit, forward: bool) {
        [self.deck.width, self.deck.height] = if forward { edit.after } else { edit.before };
        for group in &edit.groups {
            let slide = self
                .deck
                .slides
                .iter_mut()
                .find(|slide| slide.id == group.slide)
                .expect("已校验组合所在页");
            slide
                .grouping
                .clone_from(if forward { &group.after } else { &group.before });
            slide.grouping_version = self.rev;
        }
    }

    pub(crate) fn resize_deck(
        &mut self,
        version: u64,
        width: f64,
        height: f64,
        scale: bool,
        actor: &str,
    ) -> Result<()> {
        ensure!(version == self.rev, "演示文稿已更改，请重新打开页面设置");
        ensure!(
            self.deck.warnings.is_empty(),
            "当前文稿暂不支持修改页面尺寸"
        );
        let before = [self.deck.width, self.deck.height];
        let after = [width, height].map(pptx::page_size_px);
        ensure!(
            after.iter().all(|value| (96.0..=5376.0).contains(value)),
            "页面尺寸须在 2.54–142.24 cm 之间"
        );
        if before == after {
            return Ok(());
        }
        let mut values = Vec::new();
        let mut groups = Vec::new();
        let mut tables = Vec::new();
        if scale {
            let ratio = (after[0] / before[0]).min(after[1] / before[1]);
            let offset = [
                (after[0] - before[0] * ratio) / 2.,
                (after[1] - before[1] * ratio) / 2.,
            ];
            let px = document::EMU_PER_PIXEL;
            let frame_axis = |axis: usize, value: f64| {
                pptx::page_size_px(value * ratio + if axis < 2 { offset[axis] } else { 0. })
            };
            for slide in &self.deck.slides {
                let layout = &slide.grouping;
                let grouped = |id: &str| {
                    document::object_number(id).is_some_and(|id| layout.parent(id).is_some())
                };
                if !layout.groups.is_empty() {
                    let mut next = layout.clone();
                    for group in next
                        .groups
                        .iter_mut()
                        .filter(|group| layout.parent(group.id).is_none())
                    {
                        let mut transform = match group.transform {
                            Some(transform) => transform,
                            None => grouping::initial_transform(slide, layout, &group.children)?,
                        };
                        transform.bounds = std::array::from_fn(|axis| {
                            (frame_axis(axis, transform.bounds[axis] as f64 / px) * px).round()
                                as i64
                        });
                        group.transform = Some(transform);
                    }
                    if &next != layout {
                        groups.push(grouping::GroupBatch::new(slide, next));
                    }
                }
                for table in slide.tables.iter().filter(|table| !grouped(&table.id)) {
                    let next = pptx::reposition_table(
                        table,
                        [
                            frame_axis(0, table.bounds[0]),
                            frame_axis(1, table.bounds[1]),
                            frame_axis(2, table.frame_extent[0]),
                            frame_axis(3, table.frame_extent[1]),
                        ],
                        table.rotation,
                        table.flips,
                    )?;
                    if next.layout() != table.layout() {
                        let edit = TableLayout {
                            id: table.id.clone(),
                            before: Some(TableContents::capture(table)?),
                            after: TableContents::capture(&next)?,
                        };
                        tables.push((next, edit));
                    }
                }
                for shape in slide.objects().filter(|shape| {
                    !grouped(
                        shape
                            .id
                            .split_once("/cell[")
                            .map_or(shape.id.as_str(), |(table, _)| table),
                    )
                }) {
                    let mut record = |field: Field, next: String| {
                        let previous = field.value(shape).0;
                        if previous != next {
                            values.push((shape.id.clone(), field, previous, next));
                        }
                    };
                    if shape.cell.is_some() {
                        // 单元格位置跟随表格，字号跟随页面缩放。
                    } else if let Some(points) = shape.endpoints {
                        let points = points
                            .into_iter()
                            .enumerate()
                            .map(|(axis, value)| value * ratio + offset[axis % 2])
                            .collect::<Vec<_>>();
                        record(Field::Endpoints, serde_json::to_string(&points)?);
                    } else {
                        let frame = [
                            (Field::X, pptx::page_size_px(shape.x * ratio + offset[0])),
                            (Field::Y, pptx::page_size_px(shape.y * ratio + offset[1])),
                            (Field::Width, pptx::page_size_px(shape.w * ratio)),
                            (Field::Height, pptx::page_size_px(shape.h * ratio)),
                        ];
                        if shape.placeholder.is_some() {
                            let mut native = document::PlaceholderFrame::from_shape(shape);
                            for (axis, value) in frame {
                                native.set_axis(axis, &value.to_string())?;
                            }
                            record(Field::PlaceholderFrame, serde_json::to_string(&native)?);
                        } else {
                            for (axis, value) in frame {
                                if editable_value(shape, axis) {
                                    record(axis, value.to_string());
                                }
                            }
                        }
                    }
                    if ratio != 1.
                        && !shape.text.is_empty()
                        && editable_value(shape, Field::TextFlow)
                    {
                        let mut paragraphs = shape.flow_paragraphs().into_owned();
                        for paragraph in &mut paragraphs {
                            if let Some(layout) = &mut paragraph.layout {
                                layout.font_size *= ratio;
                                layout.line_height *= ratio;
                                layout.space_before *= ratio;
                                layout.space_after *= ratio;
                            }
                            for run in paragraph.runs.iter_mut().filter(|run| run.editable) {
                                let size = ((run.size.unwrap_or(shape.size) * ratio * 75.).round()
                                    / 100.)
                                    .clamp(1., 4000.);
                                run.size = Some(size / 0.75);
                                run.style_override.get_or_insert_with(Default::default).size =
                                    Some(size);
                            }
                        }
                        record(
                            Field::TextFlow,
                            document::TextFlow {
                                active: true,
                                plain_text: None,
                                paragraphs,
                            }
                            .encode(),
                        );
                    }
                }
            }
        }
        self.apply_object_batch_with_page_size(
            actor,
            values,
            None,
            tables,
            vec![],
            Some(Edit {
                before,
                after,
                groups,
            }),
        )
    }
}
