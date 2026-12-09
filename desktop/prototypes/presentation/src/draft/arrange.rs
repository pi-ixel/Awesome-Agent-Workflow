use super::*;
use crate::document::{
    EMU_PER_PIXEL, GroupTransform, ObjectGroup, UNITS_PER_DEGREE, object_number, rotated_enclosure,
};

pub(crate) enum Arrangement {
    Align {
        axis: usize,
        anchor: i64,
        slide: bool,
    },
    Distribute {
        axis: usize,
    },
    Nudge {
        axis: usize,
        delta: i64,
    },
}

impl Arrangement {
    pub(crate) fn parse(
        align: Option<&str>,
        distribute: Option<&str>,
        nudge: [Option<&str>; 2],
    ) -> Result<Self> {
        if nudge.iter().any(Option::is_some) {
            ensure!(
                align.is_none() && distribute.is_none(),
                "微移不能与对齐或分布混用"
            );
            let (axis, amount) = match nudge {
                [Some(x), None] => (0, x),
                [None, Some(y)] => (1, y),
                _ => anyhow::bail!("一次只能微移一个方向"),
            };
            let amount: f64 = amount.parse().context("微移距离须使用画布像素")?;
            ensure!(amount.abs() < 1e8, "微移距离超出范围");
            return Ok(Self::Nudge {
                axis,
                delta: (amount * EMU_PER_PIXEL).round() as i64,
            });
        }
        match (align, distribute) {
            (Some(value), None) => {
                let value = value.to_ascii_lowercase();
                let slide = value.starts_with("slide-");
                let (axis, anchor) = match value.strip_prefix("slide-").unwrap_or(&value) {
                    "left" => (0, 0),
                    "center" | "hcenter" | "centerh" => (0, 1),
                    "right" => (0, 2),
                    "top" => (1, 0),
                    "middle" | "vcenter" | "centerv" => (1, 1),
                    "bottom" => (1, 2),
                    _ => anyhow::bail!("未知的对齐方式 {value}"),
                };
                Ok(Self::Align {
                    axis,
                    anchor,
                    slide,
                })
            }
            (None, Some(value)) => {
                let axis = match value.to_ascii_lowercase().as_str() {
                    "horizontal" | "horiz" | "h" => 0,
                    "vertical" | "vert" | "v" => 1,
                    _ => anyhow::bail!("未知的分布方向 {value}"),
                };
                Ok(Self::Distribute { axis })
            }
            _ => anyhow::bail!("请选择一种对齐或分布操作"),
        }
    }
}

fn is_candidate(slide: &Slide, shape: &Shape) -> bool {
    shape.editable
        && shape.endpoints.is_none()
        && shape
            .placeholder
            .as_ref()
            .is_none_or(|slot| !slot.inherited_frame)
        && slide.is_top_level(shape)
}

enum Target<'a> {
    Shape(&'a Shape),
    Table(&'a Table),
    Group(&'a ObjectGroup, GroupTransform, Option<GroupTransform>),
}

impl Draft {
    pub fn arrange_objects(
        &mut self,
        page: usize,
        version: u64,
        ids: Option<&[String]>,
        arrangement: Arrangement,
        actor: &str,
    ) -> Result<()> {
        ensure!(self.deck.warnings.is_empty(), "当前文档只读");
        ensure!(self.rev == version, "草稿已更改，请重新读取");
        if matches!(arrangement, Arrangement::Nudge { .. }) {
            ensure!(ids.is_some_and(|ids| !ids.is_empty()), "请选择要微移的对象");
        }
        let slide = self.deck.slides.get(page).context("页号越界")?;
        let axis = match arrangement {
            Arrangement::Align { axis, .. }
            | Arrangement::Distribute { axis }
            | Arrangement::Nudge { axis, .. } => axis,
        };
        let field = [Field::X, Field::Y][axis];
        let to_emu = |value: f64| (value * EMU_PER_PIXEL).round() as i64;
        let targets = if let Some(ids) = ids {
            let mut seen = BTreeSet::new();
            let selected: BTreeSet<_> = ids.iter().filter_map(|id| object_number(id)).collect();
            ids.iter()
                .map(|id| {
                    ensure!(seen.insert(id), "对齐目标重复");
                    if let Some(shape) = slide.shapes.iter().find(|shape| &shape.id == id) {
                        ensure!(
                            is_candidate(slide, shape),
                            "请选择本页可编辑的整组或独立对象"
                        );
                        return Ok(Target::Shape(shape));
                    }
                    let number = id
                        .strip_prefix(&slide.id)
                        .and_then(|tail| tail.strip_prefix('#'))
                        .and_then(|tail| tail.parse::<u32>().ok())
                        .context("请选择本页的完整对象")?;
                    if let Some(table) = slide.tables.iter().find(|table| &table.id == id) {
                        ensure!(slide.grouping.parent(number).is_none(), "请选择整个组合");
                        return Ok(Target::Table(table));
                    }
                    let group = slide
                        .grouping
                        .groups
                        .iter()
                        .find(|group| group.id == number)
                        .context("找不到对齐对象")?;
                    let mut ancestor = number;
                    while let Some(parent) = slide.grouping.parent(ancestor) {
                        ensure!(!selected.contains(&parent.id), "不能同时排列组合及其子组合");
                        ancestor = parent.id;
                    }
                    let transform = match group.transform {
                        Some(transform) => transform,
                        None => {
                            grouping::initial_transform(slide, &slide.grouping, &group.children)?
                        }
                    };
                    Ok(Target::Group(
                        group,
                        transform,
                        slide.grouping.placement(number)?,
                    ))
                })
                .collect::<Result<Vec<_>>>()?
        } else {
            slide
                .top_level_shapes_in_stack()
                .filter(|shape| shape.picture.is_none() && is_candidate(slide, shape))
                .map(Target::Shape)
                .collect()
        };
        let mut frames: Vec<_> = targets
            .into_iter()
            .map(|target| {
                let (start, length) = match target {
                    Target::Shape(shape) => (
                        to_emu([shape.x, shape.y][axis]),
                        to_emu([shape.w, shape.h][axis]),
                    ),
                    Target::Table(table) => {
                        let bounds = grouping::object_enclosure(
                            slide,
                            object_number(&table.id).context("无效的表格标识")?,
                        )
                        .context("缺少表格边界")?;
                        let start = bounds[axis].round() as i64;
                        (start, bounds[axis + 2].round() as i64 - start)
                    }
                    Target::Group(_, transform, parent) => {
                        let mut bounds = transform.bounds.map(|value| value as f64);
                        let mut rotation = f64::from(transform.rotation) / UNITS_PER_DEGREE;
                        if let Some(parent) = parent {
                            let (projected, angle, _) = parent.member(
                                bounds.map(|value| value / EMU_PER_PIXEL),
                                rotation,
                                [transform.flip_h, transform.flip_v],
                            )?;
                            bounds = projected.map(|value| value * EMU_PER_PIXEL);
                            rotation = angle;
                        }
                        let bounds = rotated_enclosure(bounds, rotation);
                        let start = bounds[axis].round() as i64;
                        (start, bounds[axis + 2].round() as i64 - start)
                    }
                };
                Ok((target, start, length))
            })
            .collect::<Result<_>>()?;
        if frames.is_empty() {
            return Ok(());
        }
        let changes: Vec<_> = match arrangement {
            Arrangement::Nudge { delta, .. } => frames
                .into_iter()
                .map(|(target, _, _)| (target, delta))
                .collect(),
            Arrangement::Align {
                anchor,
                slide: to_slide,
                ..
            } => {
                let (start, end) = if to_slide {
                    (0, to_emu([self.deck.width, self.deck.height][axis]))
                } else {
                    let start = frames.iter().map(|(_, start, _)| *start).min().unwrap();
                    let end = frames
                        .iter()
                        .map(|(_, start, len)| start + len)
                        .max()
                        .unwrap();
                    (start, end)
                };
                frames
                    .into_iter()
                    .map(|(target, origin, length)| {
                        let position = match anchor {
                            0 => start,
                            1 => (start + end) / 2 - length / 2,
                            _ => end - length,
                        };
                        (target, position - origin)
                    })
                    .collect()
            }
            Arrangement::Distribute { .. } => {
                if frames.len() < 3 {
                    return Ok(());
                }
                frames.sort_by_key(|(_, position, _)| *position);
                let (_, start, _) = frames[0];
                let &(_, last, last_length) = frames.last().unwrap();
                let total: i64 = frames.iter().map(|(_, _, length)| length).sum();
                let gap = (last + last_length - start - total) / (frames.len() as i64 - 1);
                let mut cursor = start;
                frames
                    .into_iter()
                    .map(|(target, origin, length)| {
                        let next = (target, cursor - origin);
                        cursor += length + gap;
                        next
                    })
                    .collect()
            }
        };
        let mut values = Vec::new();
        let mut moved = BTreeMap::new();
        let mut groups = None;
        let mut tables = Vec::new();
        for (target, delta) in changes.into_iter().filter(|(_, delta)| *delta != 0) {
            match target {
                Target::Shape(shape) => {
                    let mut bounds = [shape.x, shape.y, shape.w, shape.h, shape.rotation];
                    bounds[axis] = (to_emu(bounds[axis]) + delta) as f64 / EMU_PER_PIXEL;
                    ensure!(bounds[axis].abs() < 1e8, "坐标超出范围");
                    moved.insert(&shape.id, bounds);
                    let (field, after) = if let Some(slot) = &shape.placeholder {
                        let mut frame = slot.frame.context("缺少占位符位置")?;
                        frame.set_axis(field, &bounds[axis].to_string())?;
                        (
                            Field::PlaceholderFrame,
                            serde_json::json!(frame).to_string(),
                        )
                    } else {
                        (field, bounds[axis].to_string())
                    };
                    values.push((shape.id.clone(), field, field.value(shape).0, after));
                }
                Target::Group(group, mut transform, parent) => {
                    let mut offset = [0; 2];
                    offset[axis] = delta;
                    if let Some(parent) = parent {
                        let [a, b, c, d, _, _] = parent.matrix();
                        let det = a * d - b * c;
                        ensure!(det.is_finite() && det != 0., "上层组合的坐标不可逆");
                        let [x, y] = offset.map(|value| value as f64);
                        let local = [(d * x - c * y) / det, (a * y - b * x) / det];
                        ensure!(
                            local.iter().all(|value| value.abs() < 1e8 * EMU_PER_PIXEL),
                            "组合坐标超出范围"
                        );
                        offset = local.map(|value| value.round() as i64);
                    }
                    for (position, delta) in transform.bounds[..2].iter_mut().zip(offset) {
                        *position = position.checked_add(delta).context("组合坐标超出范围")?;
                        ensure!(
                            (*position as f64).abs() < 1e8 * EMU_PER_PIXEL,
                            "组合坐标超出范围"
                        );
                    }
                    if offset == [0; 2] {
                        continue;
                    }
                    let next = groups.get_or_insert_with(|| slide.grouping.clone());
                    next.groups
                        .iter_mut()
                        .find(|entry| entry.id == group.id)
                        .unwrap()
                        .transform = Some(transform);
                }
                Target::Table(table) => {
                    let next = crate::pptx::translate_table(table, axis, delta)?;
                    let [x, y, w, h] = next.bounds;
                    moved.insert(&table.id, [x, y, w, h, 0.]);
                    let layout = TableLayout {
                        id: table.id.clone(),
                        before: Some(TableContents::capture(table)?),
                        after: TableContents::capture(&next)?,
                    };
                    tables.push((next, layout));
                }
            }
        }
        if let Some(layout) = &groups {
            values.extend(grouping::group_connection_updates(slide, layout, &moved)?);
            self.reset_straight_frames(&mut values);
        } else {
            self.plan_connections(&moved, &mut values)?;
        }
        let grouping = groups.map(|layout| grouping::GroupBatch::new(slide, layout));
        self.apply_object_batch(actor, values, grouping, tables, vec![])
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_group_arrangement_projects_page_motion_and_keeps_cross_group_binding() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let file = temp.path().join("组合微移.pptx");
        let mut draft = Draft::create(&file)?;
        let mut shapes = Vec::new();
        for _ in 0..4 {
            shapes.push(draft.insert_shape(0, 0, None, GeometryKind::Rect.into(), "用户")?);
        }
        let ids: Vec<_> = shapes.iter().map(|id| object_number(id).unwrap()).collect();
        let inner = draft.group_objects(0, draft.rev, &ids[..2], None, "用户")?;
        let middle = draft.group_objects(0, draft.rev, &[inner, ids[2]], None, "用户")?;
        let outer = draft.group_objects(0, draft.rev, &[middle, ids[3]], None, "用户")?;
        let group = |draft: &Draft, id| {
            draft.deck.slides[0]
                .grouping
                .groups
                .iter()
                .find(|group| group.id == id)
                .unwrap()
                .clone()
        };
        for (id, rotation, sx, sy) in [
            (inner, 11., 1., 1.),
            (middle, 18., 0.75, 1.2),
            (outer, 37., 1.4, 0.6),
        ] {
            let [_, _, w, h] = group(&draft, id).transform.unwrap().bounds;
            draft.transform_group(
                0,
                draft.rev,
                id,
                GroupGeometry {
                    width: Some(w as f64 * sx / EMU_PER_PIXEL),
                    height: Some(h as f64 * sy / EMU_PER_PIXEL),
                    rotation: Some(rotation),
                    flip_h: (id == middle).then_some(true),
                    ..GroupGeometry::default()
                },
                "用户",
            )?;
        }
        let link = Some(document::Connection {
            target: ids[0],
            site: 3,
        });
        let line = draft.insert_shape(
            0,
            0,
            None,
            InsertGeometry {
                connections: [link, None],
                ..GeometryKind::Curve5.into()
            },
            "用户",
        )?;
        draft.save()?;
        let original = fs::read(&file)?;
        let mut draft = Draft::open(&file)?;
        let key = |number| format!("{}#{number}", draft.deck.slides[0].id);
        let target = key(inner);
        let ancestor = key(outer);
        let before = draft.shape(&line)?.endpoints.unwrap();
        let local = group(&draft, inner).transform.unwrap();
        let parent = group(&draft, middle).transform;
        let nudge = || Arrangement::Nudge {
            axis: 0,
            delta: (10. * EMU_PER_PIXEL) as i64,
        };
        assert!(
            draft
                .arrange_objects(
                    0,
                    draft.rev,
                    Some(&[target.clone(), ancestor]),
                    nudge(),
                    "用户"
                )
                .is_err()
        );
        draft.arrange_objects(
            0,
            draft.rev,
            Some(std::slice::from_ref(&target)),
            nudge(),
            "用户",
        )?;
        let revision = draft.rev;
        let after = draft.shape(&line)?.endpoints.unwrap();
        assert!((after[0] - before[0] - 10.).abs() < 0.001);
        assert!((after[1] - before[1]).abs() < 0.001);
        assert_eq!(after[2..], before[2..]);
        assert_eq!(group(&draft, inner).parent, Some(middle));
        assert_eq!(group(&draft, middle).transform, parent);
        draft.undo(revision, false)?;
        assert_eq!(draft.shape(&line)?.endpoints, Some(before));
        assert_eq!(group(&draft, inner).transform, Some(local));
        draft.undo(revision, true)?;
        assert_eq!(draft.shape(&line)?.endpoints, Some(after));
        draft.arrange_objects(
            0,
            draft.rev,
            Some(&[target]),
            Arrangement::Align {
                axis: 0,
                anchor: 1,
                slide: true,
            },
            "用户",
        )?;
        let slide = &draft.deck.slides[0];
        let [x, y, w, h] = group(&draft, inner)
            .transform
            .unwrap()
            .bounds
            .map(|value| value as f64 / EMU_PER_PIXEL);
        let [a, _, c, _, tx, _] = slide.grouping.placement(inner)?.unwrap().matrix();
        assert!((a * (x + w / 2.) + c * (y + h / 2.) + tx - draft.deck.width / 2.).abs() < 0.001);
        let aligned = group(&draft, inner).transform.unwrap();
        let endpoints = draft.shape(&line)?.endpoints.unwrap();
        let route = draft.shape(&line)?.geometry.as_ref().unwrap().route.clone();
        let flip: GroupGeometry = serde_json::from_str(r#"{"flipH":true,"flipV":true}"#)?;
        draft.transform_group(0, draft.rev, inner, flip, "用户")?;
        let flip_revision = draft.rev;
        let mirrored = GroupTransform {
            flip_h: true,
            flip_v: true,
            ..aligned
        };
        assert_eq!(group(&draft, inner).transform, Some(mirrored));
        assert_eq!(group(&draft, middle).transform, parent);
        let mirrored_endpoints = draft.shape(&line)?.endpoints.unwrap();
        assert_ne!(mirrored_endpoints[..2], endpoints[..2]);
        assert_eq!(mirrored_endpoints[2..], endpoints[2..]);
        draft.undo(flip_revision, false)?;
        assert_eq!(group(&draft, inner).transform, Some(aligned));
        assert_eq!(draft.shape(&line)?.endpoints, Some(endpoints));
        draft.undo(flip_revision, true)?;
        assert_eq!(draft.shape(&line)?.endpoints, Some(mirrored_endpoints));
        let flip: GroupGeometry = serde_json::from_str(r#"{"flipV":false}"#)?;
        draft.transform_group(0, draft.rev, inner, flip, "用户")?;
        let placed = Some(GroupTransform {
            flip_v: false,
            ..mirrored
        });
        assert_eq!(group(&draft, inner).transform, placed);
        assert_eq!(fs::read(&file)?, original);
        draft.save()?;
        let reopened = Draft::open(&file)?;
        assert_eq!(group(&reopened, inner).transform, placed);
        let line = reopened.shape(&line)?;
        assert_eq!(line.connections, [link, None]);
        assert_eq!(line.geometry.as_ref().unwrap().route, route);
        Ok(())
    }
}
