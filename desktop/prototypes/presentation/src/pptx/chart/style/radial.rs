use super::{
    ChartXmlEdits, area_border, area_fill, border_from_cli, chart_fill_from_cli, child,
    fill_markup, gridlines, is_series_fill_override, series_palette_color, update_area_fill,
};
use crate::document::{
    ChartExplosion, ChartFill, ChartKind, ChartPieProjection, ChartRadial, ChartRadialOutlines,
    ChartRadialPointFills, Paint, RunOutline,
};
use crate::pptx::chart::{C, DEFAULT_COLORS};
use crate::pptx::{Node, table_theme::SlideTheme, text_rgb};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

mod pie_surface;
pub(in crate::pptx::chart) mod split_pie;

fn value<T: std::str::FromStr>(node: Node<'_, '_>, name: &str) -> Option<T> {
    child(node, name)?.attribute("val")?.parse().ok()
}

pub(in crate::pptx::chart) fn read(
    kind: ChartKind,
    graph: Node<'_, '_>,
    chart: Node<'_, '_>,
    count: usize,
    series_colors: &[String],
    theme: &SlideTheme,
) -> Option<ChartRadial> {
    if !kind.is_radial() {
        return None;
    }
    let split_pie = split_pie::read(graph, count, theme);
    let count = count + usize::from(split_pie.is_some());
    let vary_colors = child(graph, "varyColors").is_some_and(super::super::chart_bool);
    let palette: Vec<_> = (0..count)
        .map(|index| {
            let index = index % DEFAULT_COLORS.len();
            theme
                .scheme_color(&format!("accent{}", index + 1), &[])
                .unwrap_or_else(|_| DEFAULT_COLORS[index].into())
        })
        .collect();
    let mut explosions = Vec::new();
    let mut outlines = Vec::new();
    let mut point_fills = Vec::new();
    let slice_colors = graph
        .children()
        .filter(|node| node.has_tag_name((C, "ser")))
        .zip(series_colors)
        .map(|(series, series_color)| {
            let mut border = ChartRadialOutlines {
                series: area_border(series, theme),
                ..Default::default()
            };
            let mut paints = ChartRadialPointFills::default();
            let mut explosion = ChartExplosion {
                series: value(series, "explosion").unwrap_or_default(),
                ..Default::default()
            };
            let mut colors = if vary_colors {
                palette.clone()
            } else {
                vec![series_color.clone(); count]
            };
            for point in series
                .children()
                .filter(|node| node.has_tag_name((C, "dPt")))
            {
                if let Some(index) = value::<usize>(point, "idx").filter(|i| *i < count) {
                    if let Some(outline) = area_border(point, theme) {
                        border.points.insert(index, outline);
                    }
                    if let Some(fill) = area_fill(point, theme) {
                        colors[index] = series_palette_color(&fill);
                        if is_series_fill_override(&fill) {
                            paints.points.insert(index, fill);
                        }
                    }
                    if let Some(displacement) = value(point, "explosion") {
                        explosion.points.insert(index, displacement);
                    }
                }
            }
            explosions.push(explosion);
            outlines.push(border);
            point_fills.push(paints);
            colors
        })
        .collect();
    trim_explosions(&mut explosions);
    let pie_projection = graph.has_tag_name((C, "pie3DChart")).then(|| {
        let view = child(chart, "view3D");
        let defaults = ChartPieProjection::default();
        ChartPieProjection {
            elevation: view
                .and_then(|node| value(node, "rotX"))
                .unwrap_or(defaults.elevation),
            rotation: view
                .and_then(|node| value(node, "rotY"))
                .unwrap_or(defaults.rotation),
            depth: view
                .and_then(|node| value(node, "depthPercent"))
                .unwrap_or(defaults.depth),
        }
    });
    let mut radial = ChartRadial {
        first_slice_angle: value(graph, "firstSliceAng").unwrap_or(0),
        hole_size: (kind == ChartKind::Doughnut).then(|| value(graph, "holeSize").unwrap_or(50)),
        pie_projection,
        split_pie,
        slice_colors,
        auto_title: child(chart, "title").is_some_and(|title| child(title, "tx").is_none())
            && !child(chart, "autoTitleDeleted").is_some_and(super::super::chart_bool),
        explosions,
        outlines,
        point_fills,
        pie_surfaces: pie_projection.map(|_| pie_surface::read(graph, count, theme)),
    };
    radial.trim_outlines();
    radial.trim_point_fills();
    Some(radial)
}

pub(crate) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let lower = key.to_ascii_lowercase();
    if split_pie::cli(patch, &lower, value)? || pie_surface::cli_property(patch, &lower, value)? {
        return Ok(true);
    }
    if let Some((number, property)) = lower
        .strip_prefix("slice")
        .and_then(|part| part.rsplit_once('.'))
        && matches!(property, "outline" | "fill")
    {
        let (ring, point) = number.split_once('.').unwrap_or(("1", number));
        let ring = ordinal(ring)?;
        let point = ordinal(point)?;
        let key = if property == "outline" {
            "sliceOutlineEdits"
        } else {
            "sliceFillEdits"
        };
        let rings = patch.entry(key).or_insert_with(|| json!({}));
        let edits = rings
            .as_object_mut()
            .context("扇区描边设置无效")?
            .entry(ring.to_string())
            .or_insert_with(|| json!({}));
        ensure!(
            edits
                .as_object_mut()
                .context("扇区描边设置无效")?
                .insert(point.to_string(), json!(value))
                .is_none(),
            "扇区样式设置重复"
        );
        return Ok(true);
    }
    let (key, value) = match lower.as_str() {
        "firstsliceangle" | "sliceangle" => ("firstSliceAngle", json!(value.parse::<u16>()?)),
        "holesize" => ("holeSize", json!(value.parse::<u8>()?)),
        "pieelevation" => ("pieElevation", json!(value.parse::<i8>()?)),
        "pierotation" => ("pieRotation", json!(value.parse::<u16>()?)),
        "piedepth" => ("pieDepth", json!(value.parse::<u16>()?)),
        "explosion" | "explode" => ("explosion", json!(value.parse::<u32>()?)),
        _ => {
            let Some(path) = lower
                .strip_suffix(".explosion")
                .or_else(|| lower.strip_suffix(".explode"))
            else {
                return Ok(false);
            };
            let (ring, point) = if let Some(series) = path.strip_prefix("series") {
                let (ring, point) = series
                    .split_once('.')
                    .map_or((series, None), |(ring, point)| (ring, Some(point)));
                (ordinal(ring)?, point)
            } else if path.starts_with("point") {
                (0, Some(path))
            } else {
                return Ok(false);
            };
            let point = point
                .map(|point| {
                    ordinal(
                        point
                            .strip_prefix("point")
                            .context("扇区属性需要 point 编号")?,
                    )
                })
                .transpose()?;
            append_explosion(
                patch,
                ring,
                point,
                if value == "auto" {
                    Value::Null
                } else {
                    json!(value.parse::<u32>()?)
                },
            )?;
            return Ok(true);
        }
    };
    ensure!(
        patch.insert(key.into(), value).is_none(),
        "图表属性 {key} 重复"
    );
    Ok(true)
}

fn ordinal(number: &str) -> Result<usize> {
    number
        .parse::<usize>()?
        .checked_sub(1)
        .context("系列和扇区编号从 1 开始")
}

fn append_explosion(
    patch: &mut Map<String, Value>,
    ring: usize,
    point: Option<usize>,
    value: Value,
) -> Result<()> {
    let rings = patch
        .entry("explosionEdits")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .unwrap();
    let ring = rings
        .entry(ring.to_string())
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .unwrap();
    let key = point.map_or_else(|| "series".into(), |point| point.to_string());
    ensure!(ring.insert(key, value).is_none(), "扇区分离属性重复");
    Ok(())
}

fn trim_explosions(explosions: &mut Vec<ChartExplosion>) {
    let len = explosions
        .iter()
        .rposition(|ring| ring.series != 0 || !ring.points.is_empty());
    explosions.truncate(len.map_or(0, |index| index + 1));
}

pub(in crate::pptx::chart) fn edit(
    radial: Option<&mut ChartRadial>,
    patch: &mut Map<String, Value>,
) -> Result<()> {
    let angle = patch.remove("firstSliceAngle");
    let hole = patch.remove("holeSize");
    let rings = patch.remove("sliceColors");
    let explosion = patch.remove("explosion");
    let explosion_edits = patch.remove("explosionEdits");
    let elevation = patch.remove("pieElevation");
    let rotation = patch.remove("pieRotation");
    let depth = patch.remove("pieDepth");
    let outlines = patch.remove("sliceOutlineEdits");
    let fills = patch.remove("sliceFillEdits");
    let surfaces = patch.remove("sliceSurfaceEdits");
    let split_edit = patch.remove("splitPieEdit");
    if angle.is_none()
        && hole.is_none()
        && rings.is_none()
        && explosion.is_none()
        && explosion_edits.is_none()
        && elevation.is_none()
        && rotation.is_none()
        && depth.is_none()
        && outlines.is_none()
        && fills.is_none()
        && surfaces.is_none()
        && split_edit.is_none()
    {
        return Ok(());
    }
    let radial = radial.ok_or_else(|| anyhow::anyhow!("扇区样式适用于饼图和圆环图"))?;
    if let Some(value) = split_edit {
        let count = radial
            .slice_colors
            .first()
            .map_or(0, |ring| ring.len().saturating_sub(1));
        split_pie::edit(
            radial
                .split_pie
                .as_mut()
                .context("此设置仅适用于拆分饼图")?,
            count,
            value,
        )?;
    }
    if let Some(edits) = surfaces {
        let count = radial.slice_colors[0].len();
        let surfaces = radial
            .pie_surfaces
            .as_mut()
            .context("轮廓和侧壁样式仅适用于三维饼图")?;
        pie_surface::edit(surfaces, count, edits)?;
    }
    if let Some(outlines) = outlines {
        let edits: BTreeMap<usize, BTreeMap<usize, String>> = serde_json::from_value(outlines)?;
        radial
            .outlines
            .resize_with(radial.slice_colors.len(), Default::default);
        for (ring, fields) in edits {
            let points = radial.slice_colors.get(ring).context("圆环编号越界")?.len();
            let ring = &mut radial.outlines[ring];
            for (point, value) in fields {
                ensure!(point < points, "扇区编号越界");
                let change = border_from_cli(&value)?;
                let next = if change.is_null() {
                    None
                } else {
                    let previous = ring.points.get(&point).or(ring.series.as_ref()).cloned();
                    gridlines::edit_outline(previous, change)?
                };
                if let Some(next) = next {
                    ring.points.insert(point, next);
                } else {
                    ring.points.remove(&point);
                }
            }
        }
        radial.trim_outlines();
    }
    if elevation.is_some() || rotation.is_some() || depth.is_some() {
        let view = radial
            .pie_projection
            .as_mut()
            .context("三维视图设置需要三维饼图")?;
        if let Some(elevation) = elevation {
            let elevation: i8 = serde_json::from_value(elevation)?;
            ensure!((-90..=90).contains(&elevation), "仰角须在 -90 到 90 度之间");
            view.elevation = elevation;
        }
        if let Some(rotation) = rotation {
            let rotation: u16 = serde_json::from_value(rotation)?;
            ensure!(rotation <= 360, "旋转须在 0 到 360 度之间");
            view.rotation = rotation % 360;
        }
        if let Some(depth) = depth {
            let depth: u16 = serde_json::from_value(depth)?;
            ensure!((20..=2000).contains(&depth), "厚度须在 20% 到 2000% 之间");
            view.depth = depth;
        }
    }
    if let Some(angle) = angle {
        ensure!(
            radial.pie_projection.is_none(),
            "三维饼图的扇区方向由旋转设置控制"
        );
        ensure!(radial.split_pie.is_none(), "拆分饼图按拆分结果确定扇区方向");
        let angle: u16 = serde_json::from_value(angle)?;
        ensure!(angle <= 360, "首扇区角度须在 0 到 360 之间");
        radial.first_slice_angle = angle % 360;
    }
    if let Some(hole) = hole {
        let hole: u8 = serde_json::from_value(hole)?;
        ensure!(radial.hole_size.is_some(), "内孔大小仅适用于圆环图");
        ensure!((10..=90).contains(&hole), "内孔大小须在 10 到 90 之间");
        radial.hole_size = Some(hole);
    }
    if let Some(rings) = rings {
        let rings: Vec<Vec<String>> = serde_json::from_value(rings)?;
        ensure!(
            rings.len() == radial.slice_colors.len()
                && rings
                    .iter()
                    .zip(&radial.slice_colors)
                    .all(|(a, b)| a.len() == b.len()),
            "扇区颜色与图表数据不匹配"
        );
        for (ring, patch) in rings.into_iter().enumerate() {
            for (point, color) in patch.into_iter().enumerate() {
                let color = text_rgb(&color)?;
                if color != radial.slice_colors[ring][point] {
                    radial.set_slice_color(ring, point, color);
                }
            }
        }
    }
    if let Some(fills) = fills {
        let edits: BTreeMap<usize, BTreeMap<usize, Value>> = serde_json::from_value(fills)?;
        radial
            .point_fills
            .resize_with(radial.slice_colors.len(), Default::default);
        for (ring, fields) in edits {
            let count = radial.slice_colors.get(ring).context("圆环编号越界")?.len();
            for (point, value) in fields {
                ensure!(point < count, "扇区编号越界");
                let fill = match value {
                    Value::String(value) => {
                        chart_fill_from_cli(&value)?.context("恢复实色时请指定颜色")?
                    }
                    value => {
                        let mut pattern: crate::document::PatternFill =
                            serde_json::from_value(value)?;
                        pattern.normalize()?;
                        ChartFill::Pattern(pattern)
                    }
                };
                radial.set_slice_color(ring, point, series_palette_color(&fill));
                if is_series_fill_override(&fill) {
                    radial.point_fills[ring].points.insert(point, fill);
                }
            }
        }
    }
    radial.trim_point_fills();
    if explosion.is_some() || explosion_edits.is_some() {
        radial
            .explosions
            .resize_with(radial.slice_colors.len(), ChartExplosion::default);
        let displacement = |value: Value| -> Result<u32> {
            let percent = serde_json::from_value::<u32>(value)?;
            ensure!(percent <= 400, "扇区分离须在 0 到 400 之间");
            Ok(percent)
        };
        if let Some(value) = explosion {
            let percent = displacement(value)?;
            for ring in &mut radial.explosions {
                ring.series = percent;
                ring.points.clear();
            }
        }
        if let Some(edits) = explosion_edits {
            let edits: BTreeMap<usize, Map<String, Value>> = serde_json::from_value(edits)?;
            for (index, edits) in edits {
                let ring = radial
                    .explosions
                    .get_mut(index)
                    .context("扇区分离的系列编号越界")?;
                for (key, value) in edits {
                    if key == "series" {
                        ring.series = displacement(value)?;
                        continue;
                    }
                    let point = key.parse::<usize>()?;
                    ensure!(point < radial.slice_colors[index].len(), "扇区编号越界");
                    if value.is_null() {
                        ring.points.remove(&point);
                    } else {
                        ring.points.insert(point, displacement(value)?);
                    }
                }
            }
        }
        trim_explosions(&mut radial.explosions);
    }
    Ok(())
}

pub(in crate::pptx::chart) fn solid_fill(color: &str) -> ChartFill {
    ChartFill::Paint(Paint {
        color: Some(color.to_owned()),
        ..Default::default()
    })
}

pub(in crate::pptx::chart) fn point_markup(
    index: usize,
    fill: Option<&ChartFill>,
    explosion: Option<u32>,
    outline: Option<&RunOutline>,
    surface: Option<&crate::document::ChartPieSurface>,
) -> Result<String> {
    let properties = point_properties(fill, outline, surface)?;
    Ok(format!(
        r#"<c:dPt xmlns:c="{C}"><c:idx val="{index}"/>{}{properties}</c:dPt>"#,
        explosion_markup(explosion)
    ))
}

fn point_properties(
    fill: Option<&ChartFill>,
    outline: Option<&RunOutline>,
    surface: Option<&crate::document::ChartPieSurface>,
) -> Result<String> {
    let color = fill.map_or_else(String::new, fill_markup);
    let line = outline
        .map(gridlines::line_xml)
        .transpose()?
        .unwrap_or_default();
    let surface = surface.map_or_else(String::new, pie_surface::markup);
    if color.is_empty() && line.is_empty() && surface.is_empty() {
        Ok(String::new())
    } else {
        Ok(format!(
            r#"<c:spPr xmlns:c="{C}">{color}{line}{surface}</c:spPr>"#
        ))
    }
}

pub(in crate::pptx::chart) fn explosion_markup(value: Option<u32>) -> String {
    value.map_or_else(String::new, |value| {
        format!(r#"<c:explosion val="{value}"/>"#)
    })
}

pub(in crate::pptx::chart) fn projection_markup(view: ChartPieProjection) -> String {
    format!(
        r#"<c:view3D xmlns:c="{C}"><c:rotX val="{}"/><c:rotY val="{}"/><c:depthPercent val="{}"/></c:view3D>"#,
        view.elevation, view.rotation, view.depth
    )
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    chart: Node<'_, '_>,
    graph: Node<'_, '_>,
    before: &ChartRadial,
    after: &ChartRadial,
) -> Result<()> {
    if let (Some(before), Some(after)) = (&before.split_pie, &after.split_pie) {
        split_pie::update(edits, xml, graph, before, after)?;
    }
    if let (Some(before), Some(after)) = (before.pie_projection, after.pie_projection)
        && before != after
    {
        if let Some(view) = child(chart, "view3D") {
            for (key, following, old, next) in [
                (
                    "rotX",
                    &[
                        "hPercent",
                        "rotY",
                        "depthPercent",
                        "rAngAx",
                        "perspective",
                        "extLst",
                    ][..],
                    i32::from(before.elevation),
                    i32::from(after.elevation),
                ),
                (
                    "rotY",
                    &["depthPercent", "rAngAx", "perspective", "extLst"][..],
                    i32::from(before.rotation),
                    i32::from(after.rotation),
                ),
                (
                    "depthPercent",
                    &["rAngAx", "perspective", "extLst"][..],
                    i32::from(before.depth),
                    i32::from(after.depth),
                ),
            ] {
                if old != next {
                    edits.scalar(xml, view, key, following, Some(next.to_string()))?;
                }
            }
        } else {
            edits.insert(
                xml,
                chart,
                &["floor", "sideWall", "backWall", "plotArea"],
                projection_markup(after),
            )?;
        }
    }
    if before.first_slice_angle != after.first_slice_angle {
        edits.scalar(
            xml,
            graph,
            "firstSliceAng",
            &["holeSize", "extLst"],
            Some(after.first_slice_angle.to_string()),
        )?;
    }
    if before.hole_size.is_some() != after.hole_size.is_some() {
        let old_name = graph.tag_name().name();
        let new_name = if after.hole_size.is_some() {
            "doughnutChart"
        } else {
            "pieChart"
        };
        let range = graph.range();
        let element = &xml[range.clone()];
        let opening_name = element[1..]
            .split(|c: char| c.is_whitespace() || c == '>')
            .next()
            .context("缺少图表开始标签")?;
        let opening_start = range.start + 1 + opening_name.len() - old_name.len();
        let closing = element.rfind("</").context("缺少图表结束标签")?;
        let closing_start = range.start + closing + 2 + opening_name.len() - old_name.len();
        for start in [opening_start, closing_start] {
            edits
                .spans
                .push((start..start + old_name.len(), new_name.into()));
        }
    }
    if before.hole_size != after.hole_size {
        edits.scalar(
            xml,
            graph,
            "holeSize",
            &["extLst"],
            after.hole_size.map(|size| size.to_string()),
        )?;
    }
    Ok(())
}

pub(super) fn update_series(
    edits: &mut ChartXmlEdits,
    xml: &str,
    graph: Node<'_, '_>,
    before: &ChartRadial,
    after: &ChartRadial,
) -> Result<()> {
    if before.slice_colors != after.slice_colors
        || before.explosions != after.explosions
        || before.outlines != after.outlines
        || before.point_fills != after.point_fills
        || before.pie_surfaces != after.pie_surfaces
    {
        for (ring, (series, (colors_before, colors_after))) in graph
            .children()
            .filter(|node| node.has_tag_name((C, "ser")))
            .zip(before.slice_colors.iter().zip(&after.slice_colors))
            .enumerate()
        {
            let old = before.explosions.get(ring);
            let new = after.explosions.get(ring);
            let old_outlines = before.outlines.get(ring);
            let new_outlines = after.outlines.get(ring);
            let old_fills = before.point_fills.get(ring);
            let new_fills = after.point_fills.get(ring);
            let before_pie = before.pie_surfaces.as_ref();
            let after_pie = after.pie_surfaces.as_ref();
            let previous_series = old.map_or(0, |ring| ring.series);
            let next_series = new.map_or(0, |ring| ring.series);
            if previous_series != next_series {
                edits.scalar(
                    xml,
                    series,
                    "explosion",
                    &["dPt", "dLbls", "cat", "val", "extLst"],
                    (next_series > 0).then(|| next_series.to_string()),
                )?;
            }
            let points: BTreeMap<_, _> = series
                .children()
                .filter(|node| node.has_tag_name((C, "dPt")))
                .filter_map(|node| Some((value::<usize>(node, "idx")?, node)))
                .collect();
            for (index, (before, after)) in colors_before.iter().zip(colors_after).enumerate() {
                let old = old.and_then(|ring| ring.points.get(&index)).copied();
                let new = new.and_then(|ring| ring.points.get(&index)).copied();
                let previous_fill = old_fills.and_then(|ring| ring.points.get(&index));
                let target_fill = new_fills.and_then(|ring| ring.points.get(&index));
                let solid = solid_fill(after);
                let fill = (before != after || previous_fill != target_fill)
                    .then(|| target_fill.unwrap_or(&solid));
                let previous_outline = old_outlines.and_then(|ring| ring.points.get(&index));
                let next_outline = new_outlines.and_then(|ring| ring.points.get(&index));
                let previous_surface = before_pie.and_then(|surface| surface.points.get(&index));
                let next_surface = after_pie.and_then(|surface| surface.points.get(&index));
                if fill.is_none()
                    && old == new
                    && previous_outline == next_outline
                    && previous_surface == next_surface
                {
                    continue;
                }
                if let Some(&point) = points.get(&index) {
                    if old != new {
                        edits.scalar(
                            xml,
                            point,
                            "explosion",
                            &["spPr", "pictureOptions", "extLst"],
                            new.map(|value| value.to_string()),
                        )?;
                    }
                    if let Some(props) = child(point, "spPr") {
                        if let Some(fill) = fill {
                            update_area_fill(edits, xml, props, Some(fill))?;
                        }
                        if previous_outline != next_outline {
                            gridlines::update_line(
                                edits,
                                xml,
                                props,
                                previous_outline,
                                next_outline,
                            )?;
                        }
                        if previous_surface != next_surface {
                            pie_surface::update(edits, xml, props, previous_surface, next_surface)?;
                        }
                    } else if fill.is_some() || next_outline.is_some() || next_surface.is_some() {
                        edits.insert(
                            xml,
                            point,
                            &["pictureOptions", "extLst"],
                            point_properties(fill, next_outline, next_surface)?,
                        )?;
                    }
                } else {
                    edits.insert(
                        xml,
                        series,
                        &["dLbls", "cat", "val", "extLst"],
                        point_markup(index, fill, new, next_outline, next_surface)?,
                    )?;
                }
            }
        }
    }
    Ok(())
}
