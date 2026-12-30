use super::*;
use crate::document::{ChartData, Paint};
use crate::pptx::table_theme::SlideTheme;
use std::collections::{BTreeMap, BTreeSet};

type SeriesBorders = BTreeMap<String, RunOutline>;

fn target(key: &str) -> Option<(usize, Option<usize>)> {
    if key.contains('.') {
        let (series, point) = bubbles::indices(key)?;
        Some((series, Some(point)))
    } else {
        Some((key.parse::<usize>().ok()?.checked_sub(1)?, None))
    }
}

pub(in crate::pptx::chart) fn read(
    borders: &mut SeriesBorders,
    series: Node<'_, '_>,
    theme: &SlideTheme,
    index: usize,
    has_points: bool,
) {
    if let Some(border) = area_border(series, theme) {
        borders.insert((index + 1).to_string(), border);
    }
    for (point, node) in bubbles::point_nodes(series).filter(|_| has_points) {
        if let Some(border) = area_border(node, theme) {
            borders.insert(format!("{}.{}", index + 1, point + 1), border);
        }
    }
}

pub(crate) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let Some(key) = key.strip_suffix(".border") else {
        return Ok(false);
    };
    let Some((key, focused_point)) = key
        .strip_prefix("series")
        .map(|key| (key, false))
        .or_else(|| key.strip_prefix("barPoint").map(|key| (key, true)))
    else {
        return Ok(false);
    };
    let (series, point) = target(key).context("系列和数据点从 1 开始编号")?;
    ensure!(
        point.is_some() == focused_point,
        "请选择系列边框或单点边框语法"
    );
    let key = point.map_or_else(
        || (series + 1).to_string(),
        |p| format!("{}.{}", series + 1, p + 1),
    );
    let edits = patch.entry("barBorderEdits").or_insert_with(|| json!({}));
    ensure!(
        edits
            .as_object_mut()
            .context("系列描边设置无效")?
            .insert(key, json!(value))
            .is_none(),
        "系列描边设置重复"
    );
    Ok(true)
}

pub(super) fn retain_supported(style: &mut ChartStyle, kind: ChartKind) {
    let mut borders = std::mem::take(&mut style.bar_borders);
    borders.retain(|key, _| {
        target(key).is_some_and(|(index, point)| {
            style.is_bar_series(kind, index) || (kind.is_area() && point.is_none())
        })
    });
    style.bar_borders = borders;
}

pub(in crate::pptx::chart) fn edit(
    style: &mut ChartStyle,
    kind: ChartKind,
    data: &ChartData,
    edits: Value,
) -> Result<()> {
    for (key, value) in serde_json::from_value::<BTreeMap<String, String>>(edits)? {
        let (series, point) = target(&key).context("系列和数据点从 1 开始编号")?;
        ensure!(
            style.is_bar_series(kind, series) || (kind.is_area() && point.is_none()),
            "请选择柱条数据点、柱条系列或面积系列"
        );
        let series_data = data.series.get(series).context("系列超出范围")?;
        ensure!(
            point.is_none_or(|point| point < series_data.values.len()),
            "柱条数据点超出范围"
        );
        let key = point.map_or_else(
            || (series + 1).to_string(),
            |p| format!("{}.{}", series + 1, p + 1),
        );
        let spec = border_from_cli(&value)?;
        if spec.is_null() {
            style.bar_borders.remove(&key);
            continue;
        }
        let previous = style.bar_borders.remove(&key);
        if let Some(mut border) = gridlines::edit_outline(previous, spec)? {
            if border
                .paint
                .as_ref()
                .is_some_and(|paint| paint.color.is_none() && paint.gradient.is_none())
            {
                border.paint = Some(Paint::default());
            }
            style.bar_borders.insert(key, border);
        }
    }
    Ok(())
}

pub(in crate::pptx::chart) fn write(
    xml: String,
    before: &SeriesBorders,
    after: &SeriesBorders,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (_, plot_area, graph) = plot(doc.root())?;
    let mut edits = ChartXmlEdits::default();
    let series = ordered_series(plot_area, graph);
    for key in before.keys().chain(after.keys()).collect::<BTreeSet<_>>() {
        let (index, point) = target(key).context("系列描边位置无效")?;
        let series = *series.get(index).context("系列已更改")?;
        let prior = before.get(key);
        let next = after.get(key);
        if prior == next {
            continue;
        }
        let node = match point {
            Some(point) => {
                bubbles::point_nodes(series).find_map(|(id, node)| (id == point).then_some(node))
            }
            None => Some(series),
        };
        if let Some(node) = node {
            if let Some(props) = child(node, "spPr") {
                gridlines::update_line(&mut edits, &xml, props, prior, next)?;
            } else if next.is_some() {
                edits.insert(
                    &xml,
                    node,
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
                    area_properties_markup(None, next)?,
                )?;
            }
        } else if let (Some(point), Some(next)) = (point, next) {
            let properties = area_properties_markup(None, Some(next))?;
            edits.insert(
                &xml,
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
                format!(r#"<c:dPt xmlns:c="{C}"><c:idx val="{point}"/>{properties}</c:dPt>"#),
            )?;
        }
    }
    Ok(edits.write(xml))
}
