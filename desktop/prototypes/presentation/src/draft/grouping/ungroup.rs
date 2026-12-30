use super::*;
use crate::document::StraightFrame;

impl Draft {
    pub(super) fn promote_children(
        &self,
        slide: &Slide,
        group: &ObjectGroup,
        target: &mut Grouping,
        tables: &mut Vec<(Table, TableLayout)>,
    ) -> Result<Vec<(String, Field, String, String)>> {
        if group.matrix().is_none() {
            return Ok(vec![]);
        }
        let transform = group.transform.expect("组合包含变换");
        let mut values = vec![];
        for &id in &group.children {
            if let Some(subgroup) = target.groups.iter_mut().find(|item| item.id == id) {
                let native = match subgroup.transform {
                    Some(native) => native,
                    None => initial_transform(slide, &slide.grouping, &subgroup.children)?,
                };
                let (bounds, rotation, [flip_h, flip_v]) = transform.member(
                    native.bounds.map(|value| value as f64 / EMU_PER_PIXEL),
                    f64::from(native.rotation) / UNITS_PER_DEGREE,
                    [native.flip_h, native.flip_v],
                )?;
                subgroup.transform = Some(GroupTransform {
                    bounds: bounds.map(|value| (value * EMU_PER_PIXEL).round() as i64),
                    rotation: (rotation * UNITS_PER_DEGREE).round() as i32,
                    flip_h,
                    flip_v,
                    ..native
                });
                continue;
            }
            let object = format!("{}#{id}", slide.id);
            if let Some(table) = slide.tables.iter().find(|table| table.id == object) {
                let [x, y, _, _] = table.bounds;
                let [w, h] = table.frame_extent;
                let (bounds, rotation, flips) =
                    transform.member([x, y, w, h], table.rotation, table.flips)?;
                let next = crate::pptx::reposition_table(table, bounds, rotation, flips)?;
                let layout = TableLayout {
                    id: object,
                    before: Some(TableContents::capture(table)?),
                    after: Some(TableContents::capture(&next)?),
                };
                tables.push((next, layout));
                continue;
            }
            let shape = slide
                .shapes
                .iter()
                .find(|shape| shape.id == object)
                .with_context(|| format!("组合成员 {id} 的几何暂不可提升"))?;
            let mut write = |field: Field, next: String| {
                let (previous, _) = field.value(shape);
                if previous != next {
                    values.push((object.clone(), field, previous, next));
                }
            };
            if let Some(points) = shape.endpoints {
                let routed = shape
                    .geometry
                    .as_ref()
                    .is_some_and(|model| model.route.is_some());
                let (bounds, local_rotation, flips) = if let Some(frame) = shape.straight_frame {
                    (
                        frame.bounds.map(|value| value as f64 / EMU_PER_PIXEL),
                        f64::from(frame.rotation) / UNITS_PER_DEGREE,
                        frame.flips,
                    )
                } else {
                    let (bounds, flips) = document::connector_frame(points, shape.rotation);
                    (bounds, shape.rotation, flips)
                };
                let (bounds, rotation, flips) = transform.member(bounds, local_rotation, flips)?;
                if routed {
                    write(Field::Rotation, rotation.to_string());
                } else {
                    let frame = (rotation != 0.).then_some(StraightFrame {
                        bounds: bounds.map(|value| (value * EMU_PER_PIXEL).round() as i64),
                        rotation: (rotation * UNITS_PER_DEGREE).round() as i32,
                        flips,
                    });
                    write(Field::StraightFrame, serde_json::json!(frame).to_string());
                }
                let points = document::line_points(bounds, flips[0], flips[1], rotation);
                write(Field::Endpoints, normalized_endpoints(points, rotation)?);
            } else {
                let (bounds, rotation, flips) = transform.member(
                    [shape.x, shape.y, shape.w, shape.h],
                    shape.rotation,
                    shape.flips(),
                )?;
                for (field, value) in [Field::X, Field::Y, Field::Width, Field::Height]
                    .into_iter()
                    .zip(bounds)
                {
                    write(field, value.to_string());
                }
                write(Field::Rotation, rotation.to_string());
                write(Field::Flips, serde_json::json!(flips).to_string());
            }
        }
        Ok(values)
    }
}
