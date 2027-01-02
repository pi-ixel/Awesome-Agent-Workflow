use super::*;
use crate::document::{
    EMU_PER_PIXEL, GroupTransform, ObjectGroup, UNITS_PER_DEGREE, object_number, rotated_enclosure,
};
mod ungroup;

#[derive(Clone, Copy)]
pub(crate) enum StackOrder {
    Front,
    Back,
    Forward,
    Backward,
    Position(i64),
}

impl std::str::FromStr for StackOrder {
    type Err = anyhow::Error;

    fn from_str(value: &str) -> Result<Self> {
        Ok(match value.to_ascii_lowercase().as_str() {
            "front" => Self::Front,
            "back" => Self::Back,
            "forward" => Self::Forward,
            "backward" => Self::Backward,
            number => Self::Position(number.parse().context("未知的叠放顺序")?),
        })
    }
}

impl StackOrder {
    pub(super) fn apply(
        self,
        siblings: &[u32],
        selected: &BTreeSet<u32>,
        first: u32,
    ) -> Result<Vec<u32>> {
        let mut ordered = siblings.to_vec();
        match self {
            Self::Front => ordered.sort_by_key(|id| selected.contains(id)),
            Self::Back => ordered.sort_by_key(|id| !selected.contains(id)),
            Self::Forward => {
                for i in (0..ordered.len() - 1).rev() {
                    if selected.contains(&ordered[i]) && !selected.contains(&ordered[i + 1]) {
                        ordered.swap(i, i + 1);
                    }
                }
            }
            Self::Backward => {
                for i in 1..ordered.len() {
                    if selected.contains(&ordered[i]) && !selected.contains(&ordered[i - 1]) {
                        ordered.swap(i, i - 1);
                    }
                }
            }
            Self::Position(position) => {
                ensure!(selected.len() == 1, "请为单个对象指定绝对层级");
                ordered.remove(ordered.iter().position(|id| *id == first).unwrap());
                ordered.insert(position.clamp(1, siblings.len() as i64) as usize - 1, first);
            }
        }
        Ok(ordered)
    }
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct GroupGeometry {
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub rotation: Option<f64>,
    #[serde(rename = "flipH")]
    pub flip_h: Option<bool>,
    #[serde(rename = "flipV")]
    pub flip_v: Option<bool>,
    #[serde(rename = "keepAspect")]
    pub keep_aspect: bool,
}

pub(super) fn object_enclosure(slide: &Slide, number: u32) -> Option<[f64; 4]> {
    if let Some(shape) = slide
        .shapes
        .iter()
        .find(|shape| object_number(&shape.id) == Some(number))
    {
        return Some(rotated_enclosure(
            [shape.x, shape.y, shape.w, shape.h].map(|value| value * EMU_PER_PIXEL),
            shape.rotation,
        ));
    }
    let table = slide
        .tables
        .iter()
        .find(|table| object_number(&table.id) == Some(number))?;
    Some(rotated_enclosure(
        table.bounds.map(|value| value * EMU_PER_PIXEL),
        table.rotation,
    ))
}

fn union(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

pub(super) fn initial_transform(
    slide: &Slide,
    layout: &Grouping,
    objects: &[u32],
) -> Result<GroupTransform> {
    let mut pending = objects.to_vec();
    let mut visited = BTreeSet::new();
    let mut bounds = None;
    while let Some(number) = pending.pop() {
        if !visited.insert(number) {
            continue;
        }
        let extent = if let Some(group) = layout.groups.iter().find(|group| group.id == number) {
            let Some(transform) = group.transform else {
                pending.extend_from_slice(&group.children);
                continue;
            };
            Some(rotated_enclosure(
                transform.bounds.map(|value| value as f64),
                f64::from(transform.rotation) / UNITS_PER_DEGREE,
            ))
        } else {
            object_enclosure(slide, number)
        };
        if let Some(extent) = extent {
            bounds = Some(bounds.map_or(extent, |previous| union(previous, extent)));
        }
    }
    let [left, top, right, bottom] = bounds.context("缺少组合成员的位置和尺寸")?;
    let (x, y) = (left.floor() as i64, top.floor() as i64);
    Ok(GroupTransform::identity([
        x,
        y,
        (right.ceil() as i64 - x).max(1),
        (bottom.ceil() as i64 - y).max(1),
    ]))
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct GroupBatch {
    pub(super) slide: String,
    pub(super) before: Grouping,
    pub(super) after: Grouping,
}
pub(super) type PortMotion = ([f64; 2], [f64; 2], bool);

pub(super) fn connection_order<'a>(
    shapes: &'a [Shape],
    mut binding: impl FnMut(&Shape) -> Result<Connections>,
) -> Result<Vec<(&'a Shape, Connections)>> {
    let links = shapes
        .iter()
        .filter(|shape| shape.endpoints.is_some())
        .map(|shape| Ok((shape, binding(shape)?)))
        .collect::<Result<Vec<_>>>()?;
    if !links
        .iter()
        .any(|(shape, _)| shape.is_line_connection_target())
    {
        return Ok(links);
    }
    let mut lines = BTreeMap::new();
    let mut dependents = BTreeMap::<u32, Vec<u32>>::new();
    let targets: BTreeMap<_, _> = links
        .iter()
        .filter(|(shape, _)| shape.is_line_connection_target())
        .filter_map(|(shape, links)| Some((object_number(&shape.id)?, *links)))
        .collect();
    let mut ready = std::collections::VecDeque::new();
    for (shape, links) in links {
        let id = object_number(&shape.id).context("无效连线标识")?;
        let mut waits = 0;
        // 只等待受绑定影响的端点，另一端可独立参与双向连线。
        for link in links.iter().flatten().filter(|link| {
            targets
                .get(&link.target)
                .and_then(|links| links.get(link.site as usize))
                .is_some_and(Option::is_some)
        }) {
            dependents.entry(link.target).or_default().push(id);
            waits += 1;
        }
        if waits == 0 {
            ready.push_back(id);
        }
        lines.insert(id, (shape, links, waits));
    }
    let mut order = Vec::with_capacity(lines.len());
    while let Some(id) = ready.pop_front() {
        let (shape, links, _) = lines.remove(&id).expect("连线依赖只处理一次");
        order.push((shape, links));
        for dependent in dependents.remove(&id).into_iter().flatten() {
            let waits = &mut lines.get_mut(&dependent).expect("连线依赖存在").2;
            *waits -= 1;
            if *waits == 0 {
                ready.push_back(dependent);
            }
        }
    }
    order.extend(lines.into_values().map(|(shape, links, _)| (shape, links)));
    Ok(order)
}

pub(super) fn move_cross_frame_ports(
    line: &Shape,
    local: [f64; 4],
    before: Option<GroupTransform>,
    after: Option<GroupTransform>,
    ports: [Option<PortMotion>; 2],
) -> Result<[f64; 4]> {
    if ports.iter().all(Option::is_none) {
        return Ok(local);
    }
    let original = line.endpoints.context("缺少原生连线端点")?;
    let saved_rotation = line.straight_frame.map_or(line.rotation, |frame| {
        f64::from(frame.rotation) / UNITS_PER_DEGREE
    });
    let previous = before
        .map(|frame| frame.project_connector(original, saved_rotation))
        .transpose()?
        .unwrap_or(original);
    let mut world = after
        .map(|frame| {
            frame.project_connector(
                local,
                if local == original {
                    saved_rotation
                } else {
                    line.rotation
                },
            )
        })
        .transpose()?
        .unwrap_or(local);
    for (end, port) in ports.into_iter().enumerate() {
        let Some((old, next, rebind)) = port else {
            continue;
        };
        for axis in 0..2 {
            let i = end * 2 + axis;
            world[i] = next[axis] + if rebind { 0. } else { previous[i] - old[axis] };
        }
    }
    after
        .map(|frame| frame.local_connector(world, line.rotation))
        .transpose()
        .map(|points| points.unwrap_or(world))
}

pub(super) fn group_connection_updates(
    slide: &Slide,
    after: &Grouping,
    moved: &BTreeMap<&String, [f64; 5]>,
) -> Result<Vec<(String, Field, String, String)>> {
    let points = grouped_connector_points(
        &slide.shapes,
        slide.connection_targets(),
        &slide.grouping,
        after,
        moved,
    )?;
    let mut edits = Vec::new();
    for (line, points) in points {
        let old = Field::Endpoints.value(line).0;
        let new = normalized_endpoints(points, line.rotation)?;
        if old != new {
            edits.push((line.id.clone(), Field::Endpoints, old, new));
        }
    }
    Ok(edits)
}

pub(super) fn grouped_connector_points<'a>(
    shapes: &'a [Shape],
    targets: impl Iterator<Item = document::ConnectionTarget<'a>>,
    before: &Grouping,
    after: &Grouping,
    moved: &BTreeMap<&String, [f64; 5]>,
) -> Result<Vec<(&'a Shape, [f64; 4])>> {
    let targets: BTreeMap<_, _> = targets
        .filter_map(|target| Some((object_number(target.id())?, target)))
        .collect();
    let mut edits = Vec::new();
    let lines = connection_order(shapes, |line| Ok(line.connections))?;
    let mut moved_lines = BTreeMap::new();
    for (line, links) in lines {
        let mut points = line.endpoints.expect("已查找原生连线端点");
        if links.iter().all(Option::is_none) {
            continue;
        }
        let number = object_number(&line.id).context("无效连线标识")?;
        let before_line = before.placement(number)?;
        let after_line = after.placement(number)?;
        let mut cross = [None; 2];
        for (end, link) in links.iter().enumerate() {
            let Some(link) = link else { continue };
            let before_target = before.placement(link.target)?;
            let after_target = after.placement(link.target)?;
            let target = targets.get(&link.target);
            let moved_bounds = target.and_then(|target| moved.get(target.id())).copied();
            let moved_endpoints = moved_lines.get(&link.target).copied();
            let shares_frame = before_line == before_target && after_line == after_target;
            if moved_bounds.is_none()
                && moved_endpoints.is_none()
                && ((before_line == after_line && before_target == after_target) || shares_frame)
            {
                continue;
            }
            let target = target.context("缺少连线绑定对象")?;
            let bounds = target.bounds();
            let previous = target
                .projected_site(
                    link.site,
                    bounds,
                    None,
                    before_target.filter(|_| !shares_frame),
                )
                .context("找不到旧连接点")?;
            let after_frame = after_target.filter(|_| !shares_frame);
            let next = match (target, moved_endpoints) {
                (document::ConnectionTarget::Shape(shape), Some(points)) => {
                    shape.line_connection_site(link.site, Some(points), after_frame)
                }
                _ => target.projected_site(
                    link.site,
                    moved_bounds.unwrap_or(bounds),
                    None,
                    after_frame,
                ),
            }
            .context("找不到新连接点")?;
            if shares_frame {
                for axis in 0..2 {
                    points[end * 2 + axis] += next[axis] - previous[axis];
                }
            } else {
                cross[end] = Some((previous, next, false));
            }
        }
        let points = move_cross_frame_ports(line, points, before_line, after_line, cross)?;
        if Some(points) != line.endpoints {
            if line.is_line_connection_target() {
                moved_lines.insert(
                    number,
                    serde_json::from_str::<[f64; 4]>(&normalized_endpoints(
                        points,
                        line.rotation,
                    )?)?,
                );
            }
            edits.push((line, points));
        }
    }
    Ok(edits)
}

pub(super) fn restore_group_transform(slide: &Slide, layout: &mut Grouping) {
    let transforms: Vec<_> = layout
        .groups
        .iter()
        .filter(|group| group.transform.is_none())
        .map(|group| {
            let value = slide
                .grouping
                .groups
                .iter()
                .find(|origin| origin.id == group.id)
                .map_or_else(
                    || {
                        Some(
                            initial_transform(slide, layout, &group.children)
                                .unwrap_or_else(|_| GroupTransform::identity([0, 0, 1, 1])),
                        )
                    },
                    |origin| origin.transform,
                );
            (group.id, value)
        })
        .collect();
    for (id, transform) in transforms {
        if let Some(group) = layout.groups.iter_mut().find(|group| group.id == id) {
            group.transform = transform;
        }
    }
}

impl GroupBatch {
    pub(super) fn new(slide: &Slide, after: Grouping) -> Self {
        Self {
            slide: slide.id.clone(),
            before: slide.grouping.clone(),
            after,
        }
    }
    pub(super) fn for_insertion(slide: &Slide, number: u32, order: StackOrder) -> Self {
        let visible = slide.visible_grouping();
        let last = visible.roots.len();
        let index = match order {
            StackOrder::Front | StackOrder::Forward => last,
            StackOrder::Back => 0,
            StackOrder::Backward => last.saturating_sub(1),
            StackOrder::Position(position) => position.clamp(1, last as i64 + 1) as usize - 1,
        };
        let neighbor = visible.roots.get(index);
        let before = slide.grouping.clone();
        let mut after = before.clone();
        let present: BTreeSet<_> = after.roots.iter().copied().collect();
        after
            .roots
            .extend(visible.roots.iter().filter(|id| !present.contains(id)));
        let at = neighbor.map_or(after.roots.len(), |neighbor| {
            after.roots.iter().position(|id| id == neighbor).unwrap()
        });
        after.roots.insert(at, number);
        Self {
            slide: slide.id.clone(),
            before,
            after,
        }
    }

    pub(super) fn for_slot_insertion(slide: &Slide, blank: u32, number: u32) -> Self {
        let mut after = slide.grouping.clone();
        if let Some(root) = after.roots.iter_mut().find(|root| **root == blank) {
            *root = number;
        } else {
            after.roots.push(number);
        }
        Self::new(slide, after)
    }

    pub(super) fn restore_transforms(&mut self, slide: &Slide) {
        restore_group_transform(slide, &mut self.before);
        restore_group_transform(slide, &mut self.after);
    }
}

impl Draft {
    pub(super) fn grouping_edits(&self) -> impl Iterator<Item = (String, String)> + '_ {
        self.deck
            .slides
            .iter()
            .filter(|slide| slide.grouping_version > 0)
            .map(|slide| {
                (
                    slide.group_layout_key(),
                    serde_json::json!(slide.visible_grouping()).to_string(),
                )
            })
    }

    pub(super) fn reserved_structure_number(&self, slide: &Slide) -> u32 {
        slide
            .grouping
            .groups
            .iter()
            .chain(
                self.history
                    .iter()
                    .filter_map(|batch| batch.grouping.as_ref())
                    .filter(|grouping| grouping.slide == slide.id)
                    .flat_map(|grouping| {
                        grouping.before.groups.iter().chain(&grouping.after.groups)
                    }),
            )
            .map(|group| group.id)
            .chain(slide.graphic_slot_sources.values().copied())
            .max()
            .unwrap_or(1)
    }

    fn require_grouping(&self, page: usize, version: u64) -> Result<&Slide> {
        ensure!(self.rev == version, "草稿已更改，请重新读取");
        let slide = self.deck.slides.get(page).context("页号越界")?;
        self.require_preserved_imports(Some(&slide.id))?;
        Ok(slide)
    }

    pub fn reorder_objects(
        &mut self,
        page: usize,
        version: u64,
        objects: &[u32],
        order: &str,
        actor: &str,
    ) -> Result<()> {
        let slide = self.require_grouping(page, version)?;
        let first = *objects.first().context("请先选择对象")?;
        let selected: BTreeSet<_> = objects.iter().copied().collect();
        ensure!(selected.len() == objects.len(), "叠放顺序目标重复");
        let visible = slide.visible_grouping();
        let siblings = visible.siblings(first);
        ensure!(
            selected.iter().all(|id| siblings.contains(id)),
            "请选择同一层级上的对象"
        );
        let ordered = order
            .parse::<StackOrder>()?
            .apply(siblings, &selected, first)?;
        if ordered == siblings {
            return Ok(());
        }
        let mut next = slide.grouping.clone();
        let stack = if let Some(parent) = visible.parent(first) {
            &mut next
                .groups
                .iter_mut()
                .find(|group| group.id == parent.id)
                .context("找不到对象所属组合")?
                .children
        } else {
            &mut next.roots
        };
        // 保留已删除对象的槽位，撤销删除时仍可恢复其叠放位置。
        let present: BTreeSet<_> = siblings.iter().copied().collect();
        let mut order = ordered.into_iter();
        for slot in stack.iter_mut().filter(|id| present.contains(id)) {
            *slot = order.next().unwrap();
        }
        stack.extend(order);
        self.record_grouping(page, next, vec![], actor);
        Ok(())
    }

    pub fn group_objects(
        &mut self,
        page: usize,
        version: u64,
        objects: &[u32],
        name: Option<&str>,
        actor: &str,
    ) -> Result<u32> {
        let slide = self.require_grouping(page, version)?;
        let visible = slide.visible_grouping();
        let selected: BTreeSet<_> = objects.iter().copied().collect();
        ensure!(
            selected.len() >= 2 && selected.len() == objects.len(),
            "请选择至少两个不同的对象"
        );
        ensure!(
            !slide.shapes.iter().any(|shape| shape.placeholder.is_some()
                && object_number(&shape.id).is_some_and(|id| selected.contains(&id))),
            "由版式定位的占位符不能直接组合"
        );
        let parent = visible.parent(objects[0]).map(|group| group.id);
        let siblings = parent
            .and_then(|id| visible.groups.iter().find(|group| group.id == id))
            .map_or(&visible.roots, |group| &group.children);
        ensure!(
            selected.iter().all(|id| siblings.contains(id)),
            "请选择同一层级的对象"
        );
        let prefix = format!("{}#", slide.id);
        let high = self
            .removed_objects
            .keys()
            .filter(|id| id.starts_with(&prefix))
            .filter_map(|id| object_number(id))
            .chain(
                self.insertions
                    .iter()
                    .filter(|entry| entry.slide == slide.id)
                    .map(|entry| entry.number),
            )
            .chain(visible.roots.iter().copied())
            .chain(
                visible
                    .groups
                    .iter()
                    .flat_map(|group| group.children.iter().copied()),
            )
            .chain([
                self.reserved_structure_number(slide),
                self.reserved_table_number(&slide.id),
            ])
            .max()
            .unwrap_or(1);
        let id = high.checked_add(1).context("绘图对象编号已用尽")?;
        let name = name
            .map(str::to_owned)
            .unwrap_or_else(|| format!("组合 {id}"));
        ensure!(
            !name.trim().is_empty()
                && name
                    .chars()
                    .all(|ch| ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}')),
            "组合名称无效"
        );
        let mut next = slide.grouping.clone();
        for &root in &visible.roots {
            if !next.roots.contains(&root) {
                next.roots.push(root);
            }
        }
        let place = if let Some(parent) = parent {
            &mut next
                .groups
                .iter_mut()
                .find(|group| group.id == parent)
                .unwrap()
                .children
        } else {
            &mut next.roots
        };
        let children: Vec<_> = place
            .iter()
            .copied()
            .filter(|id| selected.contains(id))
            .collect();
        let top = *children.last().context("找不到选中的对象")?;
        place.retain(|id| *id == top || !selected.contains(id));
        *place.iter_mut().find(|id| **id == top).unwrap() = id;
        for group in next
            .groups
            .iter_mut()
            .filter(|group| selected.contains(&group.id))
        {
            group.parent = Some(id);
        }
        let transform = initial_transform(slide, &slide.grouping, &children)?;
        next.groups.push(ObjectGroup {
            effects: Default::default(),
            id,
            name,
            parent,
            children,
            transform: Some(transform),
        });
        self.record_grouping(page, next, vec![], actor);
        Ok(id)
    }

    pub fn ungroup_objects(
        &mut self,
        page: usize,
        version: u64,
        id: u32,
        actor: &str,
    ) -> Result<()> {
        let slide = self.require_grouping(page, version)?;
        let mut next = slide.grouping.clone();
        let at = next
            .groups
            .iter()
            .position(|group| group.id == id)
            .context("找不到要取消的组合")?;
        let group = next.groups.remove(at);
        ensure!(
            !slide.shapes.iter().any(|shape| shape
                .connections
                .iter()
                .flatten()
                .any(|end| end.target == id)),
            "请先解除此组合的连线"
        );
        let source_page = self
            .additions
            .iter()
            .find(|entry| entry.id == slide.id)
            .map_or(slide.id.as_str(), |entry| &entry.template);
        crate::pptx::check_removed_object(&self.source, source_page, &id.to_string())?;
        let siblings = if let Some(parent) = group.parent {
            &mut next
                .groups
                .iter_mut()
                .find(|group| group.id == parent)
                .context("上层组合不存在")?
                .children
        } else {
            &mut next.roots
        };
        let position = siblings
            .iter()
            .position(|node| *node == id)
            .context("组合层级已更改")?;
        siblings.splice(position..=position, group.children.iter().copied());
        for child in next
            .groups
            .iter_mut()
            .filter(|child| child.parent == Some(id))
        {
            child.parent = group.parent;
        }
        let mut tables = vec![];
        let values = self.promote_children(slide, &group, &mut next, &mut tables)?;
        if tables.is_empty() {
            self.record_grouping(page, next, values, actor);
            return Ok(());
        }
        let edit = GroupBatch {
            slide: slide.id.clone(),
            before: slide.grouping.clone(),
            after: next,
        };
        self.apply_object_batch(actor, values, Some(edit), tables, vec![])
    }

    pub fn rename_group(
        &mut self,
        page: usize,
        version: u64,
        id: u32,
        name: &str,
        actor: &str,
    ) -> Result<()> {
        let slide = self.require_grouping(page, version)?;
        let name = super::object_name(name)?;
        let mut next = slide.grouping.clone();
        let group = next
            .groups
            .iter_mut()
            .find(|group| group.id == id)
            .context("找不到组合")?;
        if group.name != name {
            group.name = name.to_owned();
            self.record_grouping(page, next, vec![], actor);
        }
        Ok(())
    }

    // 画布拖动和批量尺寸面板共用校验、单位换算和旋转归一化。
    pub(super) fn group_transform(
        slide: &Slide,
        group: &ObjectGroup,
        edit: GroupGeometry,
    ) -> Result<Option<GroupTransform>> {
        let before = match group.transform {
            Some(transform) => transform,
            None => initial_transform(slide, &slide.grouping, &group.children)?,
        };
        let inputs = [edit.x, edit.y, edit.width, edit.height];
        ensure!(
            inputs
                .iter()
                .flatten()
                .all(|value| value.is_finite() && value.abs() < 1e8)
                && edit.rotation.is_none_or(f64::is_finite),
            "组合的坐标或旋转角度无效"
        );
        let mut after = before;
        for (value, supplied) in after.bounds.iter_mut().zip(inputs) {
            if let Some(supplied) = supplied {
                *value = (supplied * EMU_PER_PIXEL).round() as i64;
            }
        }
        if edit.keep_aspect {
            let [w, h] = [before.bounds[2], before.bounds[3]].map(|value| value as f64);
            match (edit.width, edit.height) {
                (Some(_), None) if w > 0. => {
                    after.bounds[3] = (after.bounds[2] as f64 * h / w).round() as i64
                }
                (None, Some(_)) if h > 0. => {
                    after.bounds[2] = (after.bounds[3] as f64 * w / h).round() as i64
                }
                _ => {}
            }
        }
        if let Some(degrees) = edit.rotation {
            after.rotation = ((degrees.rem_euclid(360.) * UNITS_PER_DEGREE).round() as i32)
                .rem_euclid(21_600_000);
        }
        after.flip_h = edit.flip_h.unwrap_or(before.flip_h);
        after.flip_v = edit.flip_v.unwrap_or(before.flip_v);
        ensure!(
            after.bounds[2..]
                .iter()
                .zip(&before.bounds[2..])
                .all(|(&value, &old)| value == old
                    || value > 0 && (value as f64) < 1e8 * EMU_PER_PIXEL)
                && after.matrix().iter().all(|value| value.is_finite()),
            "组合的尺寸超出范围"
        );
        Ok((after != before).then_some(after))
    }

    pub fn transform_group(
        &mut self,
        page: usize,
        version: u64,
        id: u32,
        edit: GroupGeometry,
        actor: &str,
    ) -> Result<()> {
        let slide = self.require_grouping(page, version)?;
        let mut next = slide.grouping.clone();
        let group = next
            .groups
            .iter_mut()
            .find(|group| group.id == id)
            .context("找不到组合")?;
        let Some(after) = Self::group_transform(slide, group, edit)? else {
            return Ok(());
        };
        group.transform = Some(after);
        let mut values = group_connection_updates(slide, &next, &BTreeMap::new())?;
        self.reset_straight_frames(&mut values);
        self.record_grouping(page, next, values, actor);
        Ok(())
    }

    fn record_grouping(
        &mut self,
        page: usize,
        after: Grouping,
        values: Vec<(String, Field, String, String)>,
        actor: &str,
    ) {
        let slide = &mut self.deck.slides[page];
        self.rev += 1;
        let before = std::mem::replace(&mut slide.grouping, after.clone());
        slide.grouping_version = self.rev;
        let slide = slide.id.clone();
        for (id, field, _, value) in &values {
            self.write(id, *field, value.clone());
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
            notes: vec![],
            show_settings: None,
            print_fields: None,
            animation: None,
            transition: None,
            theme: None,
            layout: None,
            grouping: Some(GroupBatch {
                slide,
                before,
                after,
            }),
            page_size: None,
        });
    }

    pub(super) fn apply_insertion_order(&mut self, order: Option<&GroupBatch>) {
        if let Some(order) = order {
            let slide = self
                .deck
                .slides
                .iter_mut()
                .find(|slide| slide.id == order.slide)
                .expect("已校验插入对象所在页");
            slide.grouping.clone_from(&order.after);
            slide.grouping_version = self.rev;
        }
    }

    pub(super) fn validate_grouping_undo(&self, index: usize, redo: bool) -> Result<()> {
        let edit = self.history[index].grouping.as_ref().unwrap();
        ensure!(
            !self.history[index + 1..].iter().any(|batch| !batch.undone
                && batch
                    .grouping
                    .as_ref()
                    .is_some_and(|later| later.slide == edit.slide)),
            "请先撤销同一页的后续组合操作"
        );
        let slide = self
            .deck
            .slides
            .iter()
            .find(|slide| slide.id == edit.slide)
            .context("组合所在页已删除")?;
        let expected = if redo { &edit.before } else { &edit.after };
        ensure!(&slide.grouping == expected, "组合已更改");
        Ok(())
    }

    pub(super) fn restore_grouping_undo(&mut self, index: usize, redo: bool) {
        if let Some(edit) = &self.history[index].grouping {
            let slide = self
                .deck
                .slides
                .iter_mut()
                .find(|slide| slide.id == edit.slide)
                .expect("已校验组合所在页");
            slide
                .grouping
                .clone_from(if redo { &edit.after } else { &edit.before });
            slide.grouping_version = self.rev;
        }
    }
}
