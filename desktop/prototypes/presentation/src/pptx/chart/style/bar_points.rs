use super::{
    C, ChartXmlEdits, area_fill, bubbles, chart_fill_from_cli, child, fill_markup, ordered_series,
    plot, update_area_fill,
};
use crate::{
    document::{ChartData, ChartFill, ChartKind, ChartStyle, Paint, PaintBinding},
    pptx::{Document, Node, geometry, table_theme::SlideTheme, theme},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

type PointFills = BTreeMap<usize, BTreeMap<usize, ChartFill>>;
type PointInversions = BTreeMap<usize, BTreeMap<usize, bool>>;
const INVERT_COLOR_URI: &str = "{6F2FDCE9-48DA-4B69-8628-5D25D57E5C99}";
const C14: &str = "http://schemas.microsoft.com/office/drawing/2007/8/2/chart";

fn color_extension<'a, 'input>(list: Node<'a, 'input>) -> Option<Node<'a, 'input>> {
    list.children().find(|node| {
        node.has_tag_name((C, "ext"))
            && node
                .attribute("uri")
                .is_some_and(|uri| uri.eq_ignore_ascii_case(INVERT_COLOR_URI))
    })
}

fn color_properties<'a, 'input>(extension: Node<'a, 'input>) -> Option<Node<'a, 'input>> {
    extension
        .children()
        .find(|node| node.has_tag_name((C14, "invertSolidFillFmt")))?
        .children()
        .find(|node| node.has_tag_name((C14, "spPr")))
}

pub(in crate::pptx::chart) fn read_negative_color(
    series: Node<'_, '_>,
    theme: &SlideTheme,
) -> Option<Paint> {
    let positive = child(series, "spPr").and_then(geometry::paint_node)?;
    if !positive.has_tag_name("solidFill") {
        return None;
    }
    let properties = color_properties(color_extension(child(series, "extLst")?)?)?;
    let solid = geometry::paint_node(properties).filter(|node| node.has_tag_name("solidFill"))?;
    geometry::read_paint(Some(solid), theme, None, true)
        .ok()
        .filter(|paint| paint.color.is_some())
}

fn extension_markup(paint: &Paint) -> String {
    let fill = fill_markup(&ChartFill::Paint(paint.clone()));
    format!(
        r#"<c:ext xmlns:c="{C}" uri="{INVERT_COLOR_URI}"><c14:invertSolidFillFmt xmlns:c14="{C14}"><c14:spPr>{fill}</c14:spPr></c14:invertSolidFillFmt></c:ext>"#
    )
}

pub(in crate::pptx::chart) fn color_markup(paint: &Paint) -> String {
    format!(
        r#"<c:extLst xmlns:c="{C}">{}</c:extLst>"#,
        extension_markup(paint)
    )
}

pub(in crate::pptx::chart) fn read_series(
    series: Node<'_, '_>,
    theme: &SlideTheme,
) -> BTreeMap<usize, ChartFill> {
    bubbles::point_nodes(series)
        .filter_map(|(index, node)| Some((index, area_fill(node, theme)?)))
        .collect()
}

pub(crate) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    if key.eq_ignore_ascii_case("invertIfNeg") || key.eq_ignore_ascii_case("invertIfNegative") {
        patch.insert("invertIfNeg".into(), json!(value.parse::<bool>()?));
        return Ok(true);
    }
    if key.eq_ignore_ascii_case("negativeColor") {
        patch.insert("barNegativeColorEdits".into(), json!({ "all": value }));
        return Ok(true);
    }
    let Some(key) = key.strip_prefix("barPoint") else {
        return Ok(false);
    };
    let target = key
        .strip_suffix(".fill")
        .context("单点填充格式为 barPoint系列.点.fill")?;
    let (series, point) = bubbles::indices(target).context("系列和数据点从 1 开始编号")?;
    let edits = patch
        .entry("barPointFillEdits")
        .or_insert_with(|| json!({}));
    ensure!(
        edits
            .as_object_mut()
            .context("单点填充设置无效")?
            .insert(format!("{}.{}", series + 1, point + 1), json!(value))
            .is_none(),
        "单点填充重复"
    );
    Ok(true)
}

fn solid_positive(style: &ChartStyle, index: usize) -> bool {
    style.series_fills.get(&index).is_none_or(|fill| {
        matches!(fill, ChartFill::Paint(paint) if paint.color.is_some() && paint.gradient.is_none())
    })
}

pub(in crate::pptx::chart) fn edit_negative_colors(
    style: &mut ChartStyle,
    kind: ChartKind,
    count: usize,
    edits: Option<Value>,
) -> Result<()> {
    if style.bar_negative_colors.is_empty() && edits.is_none() {
        return Ok(());
    }
    let columns: BTreeSet<_> = (0..count)
        .filter(|&index| style.is_bar_series(kind, index))
        .collect();
    let solid: BTreeSet<_> = columns
        .iter()
        .copied()
        .filter(|&index| solid_positive(style, index))
        .collect();
    style
        .bar_negative_colors
        .retain(|index, _| solid.contains(index));
    let Some(edits) = edits else { return Ok(()) };
    for (key, input) in serde_json::from_value::<BTreeMap<String, String>>(edits)? {
        let series = if key == "all" {
            ensure!(!columns.is_empty(), "此图表没有柱条系列");
            columns.iter().copied().collect::<Vec<_>>()
        } else {
            let index = key
                .parse::<usize>()?
                .checked_sub(1)
                .context("系列编号从 1 开始")?;
            ensure!(columns.contains(&index), "负值颜色仅适用于柱条系列");
            vec![index]
        };
        for index in series {
            if input.eq_ignore_ascii_case("auto") {
                style.bar_negative_colors.remove(&index);
                continue;
            }
            ensure!(solid.contains(&index), "设置负值颜色需要实色系列填充");
            let color = theme::color(&input).context("负值颜色需要六位 RGB 或 auto")?;
            style.bar_negative_colors.insert(
                index,
                Paint {
                    color: Some(color),
                    opacity: 1.,
                    ..Default::default()
                },
            );
            style.bar_inverted.insert(index);
        }
    }
    Ok(())
}

pub(in crate::pptx::chart) fn write_negative_colors(
    xml: String,
    before: &ChartStyle,
    after: &ChartStyle,
    theme: &SlideTheme,
) -> Result<String> {
    if before.bar_negative_colors == after.bar_negative_colors {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (_, plot, graph) = plot(doc.root())?;
    let series = ordered_series(plot, graph);
    let mut edits = ChartXmlEdits::default();
    let indices = before
        .bar_negative_colors
        .keys()
        .chain(after.bar_negative_colors.keys())
        .copied()
        .collect::<BTreeSet<_>>();
    for index in indices {
        let next = after.bar_negative_colors.get(&index);
        if before.bar_negative_colors.get(&index) == next {
            continue;
        }
        let series = *series.get(index).context("柱条系列已更改")?;
        let list = child(series, "extLst");
        let extension = list.and_then(color_extension);
        if let Some(paint) = next {
            let props = child(series, "spPr");
            if props.and_then(geometry::paint_node).is_none() {
                let color = after.colors.get(index).context("缺少柱条系列颜色")?.clone();
                let name = format!("accent{}", index % 6 + 1);
                let binding = (theme.scheme_color(&name, &[]).ok().as_ref() == Some(&color))
                    .then_some(PaintBinding::Scheme {
                        name,
                        tones: Vec::new(),
                    });
                let positive = ChartFill::Paint(Paint {
                    color: Some(color),
                    opacity: 1.,
                    binding,
                    ..Default::default()
                });
                if let Some(props) = props {
                    update_area_fill(&mut edits, &xml, props, Some(&positive))?;
                } else {
                    edits.insert(
                        &xml,
                        series,
                        &[
                            "invertIfNegative",
                            "pictureOptions",
                            "dPt",
                            "dLbls",
                            "trendline",
                            "errBars",
                            "cat",
                            "val",
                            "shape",
                            "extLst",
                        ],
                        format!(
                            r#"<c:spPr xmlns:c="{C}">{}</c:spPr>"#,
                            fill_markup(&positive)
                        ),
                    )?;
                }
            }
            if let Some(properties) = extension.and_then(color_properties) {
                update_area_fill(
                    &mut edits,
                    &xml,
                    properties,
                    Some(&ChartFill::Paint(paint.clone())),
                )?;
            } else if let Some(list) = list {
                edits.node(&xml, list, extension, &[], Some(extension_markup(paint)))?;
            } else {
                edits.insert(&xml, series, &[], color_markup(paint))?;
            }
        } else if let (Some(list), Some(extension)) = (list, extension) {
            edits.node(&xml, list, Some(extension), &[], None)?;
        }
    }
    Ok(edits.write(xml))
}

pub(in crate::pptx::chart) fn edit_inversion(
    style: &mut ChartStyle,
    kind: ChartKind,
    count: usize,
    all: Option<Value>,
    series: Option<Value>,
) -> Result<()> {
    let columns: BTreeSet<_> = (0..count)
        .filter(|&index| style.is_bar_series(kind, index))
        .collect();
    style.bar_inverted.retain(|index| columns.contains(index));
    style
        .bar_point_inverted
        .retain(|index, _| columns.contains(index));
    if let Some(all) = all {
        ensure!(!columns.is_empty(), "此图表没有柱条系列");
        style.bar_inverted = if serde_json::from_value(all)? {
            columns.clone()
        } else {
            BTreeSet::new()
        };
    }
    if let Some(series) = series {
        for (key, enabled) in serde_json::from_value::<BTreeMap<String, bool>>(series)? {
            let index = key
                .parse::<usize>()?
                .checked_sub(1)
                .context("系列编号从 1 开始")?;
            ensure!(columns.contains(&index), "负值反色仅适用于柱条系列");
            if enabled {
                style.bar_inverted.insert(index);
            } else {
                style.bar_inverted.remove(&index);
            }
        }
    }
    Ok(())
}

pub(in crate::pptx::chart) fn write_inversion(
    xml: String,
    before: &BTreeSet<usize>,
    after: &BTreeSet<usize>,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (_, plot, graph) = plot(doc.root())?;
    let series = ordered_series(plot, graph);
    let mut edits = ChartXmlEdits::default();
    for index in before.symmetric_difference(after) {
        let series = *series.get(*index).context("柱条系列已更改")?;
        edits.scalar(
            &xml,
            series,
            "invertIfNegative",
            &[
                "pictureOptions",
                "dPt",
                "dLbls",
                "trendline",
                "errBars",
                "cat",
                "val",
                "shape",
                "extLst",
            ],
            Some(if after.contains(index) { "1" } else { "0" }.to_owned()),
        )?;
    }
    Ok(edits.write(xml))
}

pub(in crate::pptx::chart) fn edit(
    style: &mut ChartStyle,
    kind: ChartKind,
    data: &ChartData,
    edits: Value,
) -> Result<()> {
    ensure!(kind.is_bar(), "单点填充适用于柱形图和条形图");
    for (key, value) in serde_json::from_value::<BTreeMap<String, String>>(edits)? {
        let (series, point) = bubbles::indices(&key).context("系列和数据点从 1 开始编号")?;
        ensure!(
            style.is_bar_series(kind, series),
            "此系列不支持柱条单点填充"
        );
        ensure!(
            data.series
                .get(series)
                .is_some_and(|s| point < s.values.len()),
            "系列或数据点超出范围"
        );
        if let Some(fill) = chart_fill_from_cli(&value)? {
            set_point_fill(style, series, point, fill);
        } else if let Some(points) = style.bar_point_fills.get_mut(&series) {
            if points.remove(&point).is_some()
                && let Some(inversions) = style.bar_point_inverted.get_mut(&series)
            {
                inversions.remove(&point);
                if inversions.is_empty() {
                    style.bar_point_inverted.remove(&series);
                }
            }
            if points.is_empty() {
                style.bar_point_fills.remove(&series);
            }
        }
    }
    Ok(())
}

pub(super) fn set_point_fill(style: &mut ChartStyle, series: usize, point: usize, fill: ChartFill) {
    style
        .bar_point_fills
        .entry(series)
        .or_default()
        .insert(point, fill);
    style
        .bar_point_inverted
        .entry(series)
        .or_default()
        .insert(point, false);
}

fn point_markup(index: usize, fill: &ChartFill) -> String {
    format!(
        r#"<c:dPt xmlns:c="{C}"><c:idx val="{index}"/><c:invertIfNegative val="0"/><c:spPr>{}</c:spPr></c:dPt>"#,
        fill_markup(fill)
    )
}

pub(in crate::pptx::chart) fn series_markup(fills: &PointFills, series: usize) -> String {
    fills
        .get(&series)
        .into_iter()
        .flatten()
        .map(|(&index, fill)| point_markup(index, fill))
        .collect()
}

pub(in crate::pptx::chart) fn write_point_inversion(
    xml: String,
    before: &PointInversions,
    after: &PointInversions,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (_, plot, graph) = plot(doc.root())?;
    let mut edits = ChartXmlEdits::default();
    for (index, series) in ordered_series(plot, graph).into_iter().enumerate() {
        let old = before.get(&index);
        let next = after.get(&index);
        if old == next {
            continue;
        }
        for (index, point) in bubbles::point_nodes(series) {
            let value = next.and_then(|points| points.get(&index));
            if old.and_then(|points| points.get(&index)) != value {
                edits.scalar(
                    &xml,
                    point,
                    "invertIfNegative",
                    &[
                        "marker",
                        "bubble3D",
                        "explosion",
                        "spPr",
                        "pictureOptions",
                        "extLst",
                    ],
                    value.map(|&enabled| u8::from(enabled).to_string()),
                )?;
            }
        }
    }
    Ok(edits.write(xml))
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    graph: Node<'_, '_>,
    before: &PointFills,
    after: &PointFills,
) -> Result<()> {
    let series = ordered_series(plot, graph);
    let affected: BTreeSet<_> = before.keys().chain(after.keys()).copied().collect();
    for index in affected {
        let old = before.get(&index);
        let next = after.get(&index);
        if old == next {
            continue;
        }
        let series = *series.get(index).context("柱条图系列已更改")?;
        let points: BTreeSet<_> = old
            .into_iter()
            .chain(next)
            .flat_map(|fills| fills.keys().copied())
            .collect();
        for point in points {
            let before_fill = old.and_then(|group| group.get(&point));
            let fill = next.and_then(|group| group.get(&point));
            if before_fill == fill {
                continue;
            }
            if let Some((_, native)) = bubbles::point_nodes(series).find(|(id, _)| *id == point) {
                if let Some(props) = child(native, "spPr") {
                    update_area_fill(edits, xml, props, fill)?;
                } else if let Some(fill) = fill {
                    edits.insert(
                        xml,
                        native,
                        &["pictureOptions", "extLst"],
                        format!(r#"<c:spPr xmlns:c="{C}">{}</c:spPr>"#, fill_markup(fill)),
                    )?;
                }
            } else if let Some(fill) = fill {
                edits.insert(
                    xml,
                    series,
                    &[
                        "dLbls",
                        "trendline",
                        "errBars",
                        "cat",
                        "val",
                        "shape",
                        "extLst",
                    ],
                    point_markup(point, fill),
                )?;
            }
        }
    }
    Ok(())
}
