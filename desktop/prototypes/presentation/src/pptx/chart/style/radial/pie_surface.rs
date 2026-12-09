use super::{C, ordinal, value};
use crate::document::{ChartPieSurface, ChartPieSurfaces, Paint};
use crate::pptx::{self, Node, geometry, table_theme::SlideTheme, text_rgb};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

use super::super::{ChartXmlEdits, child, drawing};

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

fn read_surface(node: Node<'_, '_>, theme: &SlideTheme) -> ChartPieSurface {
    let Some(surface) = child(node, "spPr").and_then(|props| drawing(props, "sp3d")) else {
        return ChartPieSurface::default();
    };
    let color = |tag| {
        drawing(surface, tag).and_then(|paint| geometry::solid_paint(paint, theme, None).ok())
    };
    ChartPieSurface {
        contour_width: surface
            .attribute("contourW")
            .and_then(|width| width.parse().ok()),
        contour_color: color("contourClr"),
        extrusion_color: color("extrusionClr"),
    }
}

pub(super) fn read(graph: Node<'_, '_>, count: usize, theme: &SlideTheme) -> ChartPieSurfaces {
    let Some(series) = child(graph, "ser") else {
        return ChartPieSurfaces::default();
    };
    ChartPieSurfaces {
        series: read_surface(series, theme),
        points: series
            .children()
            .filter(|node| node.has_tag_name((C, "dPt")))
            .filter_map(|node| {
                let index = value::<usize>(node, "idx").filter(|index| *index < count)?;
                let surface = read_surface(node, theme);
                (surface != ChartPieSurface::default()).then_some((index, surface))
            })
            .collect(),
    }
}

pub(super) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let Some((number, property)) = key
        .strip_prefix("slice")
        .and_then(|part| part.rsplit_once('.'))
        .filter(|(_, property)| matches!(*property, "contour" | "extrusion"))
    else {
        return Ok(false);
    };
    let (ring, point) = number.split_once('.').unwrap_or(("1", number));
    ensure!(ordinal(ring)? == 0, "三维饼图只有一个系列");
    let point = ordinal(point)?.to_string();
    let edits = patch
        .entry("sliceSurfaceEdits")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("扇区三维设置无效")?
        .entry(point)
        .or_insert_with(|| json!({}));
    ensure!(
        edits
            .as_object_mut()
            .context("扇区三维设置无效")?
            .insert(property.into(), json!(value))
            .is_none(),
        "扇区三维属性重复"
    );
    Ok(true)
}

fn solid(value: &str) -> Result<Paint> {
    Ok(Paint {
        color: Some(text_rgb(value)?),
        ..Default::default()
    })
}

pub(super) fn edit(surfaces: &mut ChartPieSurfaces, count: usize, edits: Value) -> Result<()> {
    let edits: BTreeMap<usize, BTreeMap<String, String>> = serde_json::from_value(edits)?;
    for (index, settings) in edits {
        ensure!(index < count, "扇区编号越界");
        let surface = surfaces.points.entry(index).or_default();
        for (property, value) in settings {
            match property.as_str() {
                "contour" => {
                    let (width, color) = match value.as_str() {
                        "auto" => (None, None),
                        "none" => (Some(0), None),
                        value => {
                            let (color, width) =
                                value.split_once(':').context("三维轮廓需要颜色:宽度")?;
                            let width: f64 = width.trim_end_matches("pt").parse()?;
                            ensure!(
                                (0. ..=1584.).contains(&width),
                                "三维轮廓宽度须在 0 到 1584 pt 之间"
                            );
                            (Some((width * 12700.).round() as u32), Some(solid(color)?))
                        }
                    };
                    surface.contour_width = width;
                    surface.contour_color = color;
                }
                "extrusion" => {
                    surface.extrusion_color =
                        (value != "auto").then(|| solid(&value)).transpose()?;
                }
                _ => anyhow::bail!("未知扇区三维属性"),
            }
        }
        if *surface == ChartPieSurface::default() {
            surfaces.points.remove(&index);
        }
    }
    Ok(())
}

fn paint_markup(tag: &str, paint: &Paint) -> Option<String> {
    let color = paint.color.as_deref()?;
    let content = geometry::color_xml(color, paint.opacity, paint.binding.as_ref());
    Some(format!(r#"<a:{tag} xmlns:a="{A}">{content}</a:{tag}>"#))
}

pub(super) fn markup(surface: &ChartPieSurface) -> String {
    let width = surface
        .contour_width
        .map_or_else(String::new, |width| format!(r#" contourW="{width}""#));
    let extrusion = surface
        .extrusion_color
        .as_ref()
        .and_then(|paint| paint_markup("extrusionClr", paint))
        .unwrap_or_default();
    let contour = surface
        .contour_color
        .as_ref()
        .and_then(|paint| paint_markup("contourClr", paint))
        .unwrap_or_default();
    format!(r#"<a:sp3d xmlns:a="{A}"{width}>{extrusion}{contour}</a:sp3d>"#)
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    props: Node<'_, '_>,
    before: Option<&ChartPieSurface>,
    after: Option<&ChartPieSurface>,
) -> Result<()> {
    let Some(node) = drawing(props, "sp3d") else {
        if let Some(after) = after {
            edits.insert(xml, props, &["extLst"], markup(after))?;
        }
        return Ok(());
    };
    let empty = ChartPieSurface::default();
    let before = before.unwrap_or(&empty);
    let after = after.unwrap_or(&empty);
    if before.contour_width != after.contour_width {
        pptx::patch_attributes(
            node,
            xml,
            [(
                "contourW",
                after.contour_width.map(|width| width.to_string()),
            )],
            &mut edits.spans,
        )?;
    }
    for (tag, following, previous, next) in [
        (
            "extrusionClr",
            &["contourClr", "extLst"][..],
            &before.extrusion_color,
            &after.extrusion_color,
        ),
        (
            "contourClr",
            &["extLst"][..],
            &before.contour_color,
            &after.contour_color,
        ),
    ] {
        if previous != next {
            edits.node(
                xml,
                node,
                drawing(node, tag),
                following,
                next.as_ref().and_then(|paint| paint_markup(tag, paint)),
            )?;
        }
    }
    Ok(())
}
