use super::{
    C, ChartXmlEdits, area_fill, border_from_cli, chart_fill_from_cli, child, drawing, fill_markup,
    gridlines, line_guide_enabled, scalar, update_area_fill,
};
use crate::{
    document::{ChartBubble, ChartBubblePointStyle, ChartData},
    pptx::{Node, table_theme::SlideTheme, text_outline},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

fn series_nodes<'a, 'input>(graph: Node<'a, 'input>) -> impl Iterator<Item = Node<'a, 'input>> {
    graph
        .children()
        .filter(|node| node.has_tag_name((C, "ser")))
}

pub(in crate::pptx::chart) fn point_nodes<'a, 'input>(
    series: Node<'a, 'input>,
) -> impl Iterator<Item = (usize, Node<'a, 'input>)> {
    series
        .children()
        .filter(|node| node.has_tag_name((C, "dPt")))
        .filter_map(|node| Some((child(node, "idx")?.attribute("val")?.parse().ok()?, node)))
}

pub(super) fn point_key(series: usize, point: usize) -> String {
    format!("{}.{}", series + 1, point + 1)
}

pub(super) fn indices(key: &str) -> Option<(usize, usize)> {
    let (series, point) = key.split_once('.')?;
    Some((
        series.parse::<usize>().ok()?.checked_sub(1)?,
        point.parse::<usize>().ok()?.checked_sub(1)?,
    ))
}

fn read_style(node: Node<'_, '_>, theme: &SlideTheme) -> ChartBubblePointStyle {
    ChartBubblePointStyle {
        fill: area_fill(node, theme),
        outline: child(node, "spPr")
            .and_then(|props| drawing(props, "ln"))
            .map(|line| text_outline::read(line, theme, true)),
        three_dimensional: child(node, "bubble3D").map(super::super::chart_bool),
    }
}

pub(super) fn read(
    graph: Node<'_, '_>,
    theme: &SlideTheme,
) -> (
    Vec<ChartBubblePointStyle>,
    BTreeMap<String, ChartBubblePointStyle>,
) {
    let mut points = BTreeMap::new();
    let mut series: Vec<_> = series_nodes(graph)
        .enumerate()
        .map(|(index, node)| {
            for (point, node) in point_nodes(node) {
                let style = read_style(node, theme);
                if style != ChartBubblePointStyle::default() {
                    points.insert(point_key(index, point), style);
                }
            }
            ChartBubblePointStyle {
                fill: None,
                ..read_style(node, theme)
            }
        })
        .collect();
    while series.last() == Some(&ChartBubblePointStyle::default()) {
        series.pop();
    }
    (series, points)
}

pub(super) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    if let Some(series) = key
        .strip_prefix("bubbleSeries")
        .and_then(|key| key.strip_suffix(".threeD"))
    {
        let series = series
            .parse::<usize>()
            .ok()
            .filter(|&index| index > 0)
            .context("气泡系列从 1 开始编号")?;
        let values = patch
            .entry("bubbleSeries3D")
            .or_insert_with(|| Value::Object(Map::new()));
        let previous = values
            .as_object_mut()
            .context("气泡系列设置无效")?
            .insert(series.to_string(), Value::String(value.to_owned()));
        ensure!(previous.is_none(), "气泡系列设置重复");
        return Ok(true);
    }
    let Some(path) = key.strip_prefix("bubblePoint") else {
        return Ok(false);
    };
    let (target, field) = path
        .rsplit_once('.')
        .context("气泡属性格式为 bubblePoint系列.点.fill、.outline 或 .threeD")?;
    let (series, point) = indices(target).context("气泡系列和点从 1 开始编号")?;
    ensure!(
        matches!(field, "fill" | "outline" | "threeD"),
        "未知气泡外观属性"
    );
    let fields = patch
        .entry("bubblePointStyles")
        .or_insert_with(|| Value::Object(Map::new()));
    let edit = fields
        .as_object_mut()
        .context("气泡外观设置无效")?
        .entry(point_key(series, point))
        .or_insert_with(|| Value::Object(Map::new()));
    let old = edit
        .as_object_mut()
        .context("气泡外观设置无效")?
        .insert(field.into(), Value::String(value.into()));
    ensure!(old.is_none(), "气泡外观设置重复");
    Ok(true)
}

fn dimension(value: &str) -> Result<Option<bool>> {
    if value == "auto" {
        Ok(None)
    } else {
        line_guide_enabled(value).map(Some)
    }
}

pub(super) fn edit_series(
    bubble: &mut ChartBubble,
    count: usize,
    all: Option<Value>,
    series: Option<Value>,
) -> Result<()> {
    if let Some(all) = all {
        let enabled: bool = serde_json::from_value(all)?;
        bubble
            .series_styles
            .resize_with(count, ChartBubblePointStyle::default);
        for style in &mut bubble.series_styles {
            style.three_dimensional = Some(enabled);
        }
    }
    if let Some(series) = series {
        let values: BTreeMap<usize, String> = serde_json::from_value(series)?;
        for (index, value) in values {
            ensure!((1..=count).contains(&index), "气泡系列超出范围");
            if bubble.series_styles.len() < index {
                bubble
                    .series_styles
                    .resize_with(index, ChartBubblePointStyle::default);
            }
            bubble.series_styles[index - 1].three_dimensional = dimension(&value)?;
        }
    }
    while bubble.series_styles.last() == Some(&ChartBubblePointStyle::default()) {
        bubble.series_styles.pop();
    }
    Ok(())
}

pub(super) fn edit(bubble: &mut ChartBubble, data: &ChartData, patch: Value) -> Result<()> {
    let edits: BTreeMap<String, BTreeMap<String, String>> = serde_json::from_value(patch)?;
    for (key, fields) in edits {
        let (series, point) = indices(&key).context("气泡系列和点从 1 开始编号")?;
        ensure!(
            data.bubble_sizes
                .as_ref()
                .and_then(|sizes| sizes.get(series))
                .is_some_and(|sizes| point < sizes.len()),
            "气泡系列或点超出范围"
        );
        let key = point_key(series, point);
        let mut next = bubble.point_styles.get(&key).cloned().unwrap_or_default();
        for (field, value) in fields {
            match field.as_str() {
                "fill" => next.fill = chart_fill_from_cli(&value)?,
                "outline" if value == "auto" => next.outline = None,
                "outline" => {
                    next.outline = gridlines::edit_outline(next.outline, border_from_cli(&value)?)?;
                }
                "threeD" => next.three_dimensional = dimension(&value)?,
                _ => anyhow::bail!("未知气泡外观属性"),
            }
        }
        if next == ChartBubblePointStyle::default() {
            bubble.point_styles.remove(&key);
        } else {
            bubble.point_styles.insert(key, next);
        }
    }
    Ok(())
}

fn properties(style: &ChartBubblePointStyle) -> Result<String> {
    let fill = style.fill.as_ref().map_or_else(String::new, fill_markup);
    let line = style
        .outline
        .as_ref()
        .map(gridlines::line_xml)
        .transpose()?
        .unwrap_or_default();
    Ok(format!(r#"<c:spPr xmlns:c="{C}">{fill}{line}</c:spPr>"#))
}

fn point_markup(point: usize, style: &ChartBubblePointStyle) -> Result<String> {
    let properties = properties(style)?;
    let shape = style.three_dimensional.map_or_else(String::new, |value| {
        scalar("bubble3D", &u8::from(value).to_string())
    });
    Ok(format!(
        r#"<c:dPt xmlns:c="{C}"><c:idx val="{point}"/>{shape}{properties}</c:dPt>"#
    ))
}

pub(in crate::pptx::chart) fn series_markup(
    bubble: Option<&ChartBubble>,
    series: usize,
) -> Result<String> {
    let Some(bubble) = bubble else {
        return Ok(String::new());
    };
    let mut points: Vec<_> = bubble
        .point_styles
        .iter()
        .filter_map(|(key, style)| {
            let (index, point) = indices(key)?;
            (index == series).then_some((point, style))
        })
        .collect();
    points.sort_by_key(|(point, _)| *point);
    points
        .into_iter()
        .map(|(point, style)| point_markup(point, style))
        .collect()
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    graph: Node<'_, '_>,
    before: &ChartBubble,
    after: &ChartBubble,
) -> Result<()> {
    let defaults = ChartBubblePointStyle::default();
    let series: Vec<_> = series_nodes(graph).collect();
    for (index, &node) in series.iter().enumerate() {
        let old = before
            .series_styles
            .get(index)
            .and_then(|style| style.three_dimensional);
        let next = after
            .series_styles
            .get(index)
            .and_then(|style| style.three_dimensional);
        if old != next {
            edits.scalar(
                xml,
                node,
                "bubble3D",
                &["extLst"],
                next.map(|value| u8::from(value).to_string()),
            )?;
        }
    }
    let changed: std::collections::BTreeSet<_> = before
        .point_styles
        .keys()
        .chain(after.point_styles.keys())
        .filter_map(|key| indices(key))
        .collect();
    for (index, point_index) in changed {
        let key = point_key(index, point_index);
        let old = before.point_styles.get(&key).unwrap_or(&defaults);
        let next = after.point_styles.get(&key).unwrap_or(&defaults);
        if old == next {
            continue;
        }
        let series = *series.get(index).context("缺少气泡系列")?;
        if let Some((_, point)) = point_nodes(series).find(|(idx, _)| *idx == point_index) {
            if old.three_dimensional != next.three_dimensional {
                edits.scalar(
                    xml,
                    point,
                    "bubble3D",
                    &["explosion", "spPr", "pictureOptions", "extLst"],
                    next.three_dimensional
                        .map(|value| u8::from(value).to_string()),
                )?;
            }
            if let Some(props) = child(point, "spPr") {
                if old.fill != next.fill {
                    update_area_fill(edits, xml, props, next.fill.as_ref())?;
                }
                if old.outline != next.outline {
                    gridlines::update_line(
                        edits,
                        xml,
                        props,
                        old.outline.as_ref(),
                        next.outline.as_ref(),
                    )?;
                }
            } else if next.fill.is_some() || next.outline.is_some() {
                edits.insert(xml, point, &["pictureOptions", "extLst"], properties(next)?)?;
            }
        } else {
            edits.insert(
                xml,
                series,
                &[
                    "dLbls",
                    "trendline",
                    "errBars",
                    "xVal",
                    "yVal",
                    "bubbleSize",
                    "bubble3D",
                    "extLst",
                ],
                point_markup(point_index, next)?,
            )?;
        }
    }
    Ok(())
}
