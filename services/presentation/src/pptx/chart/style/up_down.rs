use super::*;
use crate::document::ChartUpDownBars;

const KEY: &str = "upDownBars";
const WIDTH: &str = "upDownGapWidth";
const TAGS: [&str; 2] = ["upBars", "downBars"];
const FILLS: [&str; 2] = ["upBarFill", "downBarFill"];
const BORDERS: [&str; 2] = ["upBarBorder", "downBarBorder"];

pub(crate) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let value = match key {
        KEY => json!(line_guide_enabled(value)?),
        WIDTH if value == "auto" => Value::Null,
        WIDTH => json!(value.parse::<u16>()?),
        "upBarFill" | "downBarFill" | "upBarBorder" | "downBarBorder" => json!(value),
        _ => return Ok(false),
    };
    ensure!(patch.insert(key.into(), value).is_none(), "涨跌柱设置重复");
    Ok(true)
}

pub(in crate::pptx::chart) fn edit(
    before: Option<ChartUpDownBars>,
    kind: ChartKind,
    series: usize,
    patch: &mut Map<String, Value>,
) -> Result<Option<ChartUpDownBars>> {
    let visible = patch.remove(KEY);
    let width = patch.remove(WIDTH);
    let fills = FILLS.map(|key| patch.remove(key));
    let borders = BORDERS.map(|key| patch.remove(key));
    let styles_changed = width.is_some() || fills.iter().chain(&borders).any(Option::is_some);
    if visible.is_none() && !styles_changed {
        return Ok(before);
    }
    if let Some(value) = visible
        && !value.as_bool().context("涨跌柱开关需要布尔值")?
    {
        ensure!(!styles_changed, "关闭涨跌柱时不能修改样式");
        return Ok(None);
    }
    ensure!(
        (kind.is_line() && series > 1) || (kind == ChartKind::Stock && series == 4),
        "涨跌柱需要至少两个系列的二维折线图，或包含开盘价的四系列股票图"
    );
    let mut result = before.unwrap_or_default();
    if let Some(width) = width {
        result.gap_width = serde_json::from_value(width)?;
        ensure!(
            result.gap_width.is_none_or(|n| n <= 500),
            "涨跌柱间距须在 0 到 500 之间"
        );
    }
    for (index, fill) in fills.into_iter().enumerate() {
        if let Some(fill) = fill {
            result.fills[index] =
                chart_fill_from_cli(fill.as_str().context("涨跌柱填充需要颜色")?)?;
        }
    }
    for (index, border) in borders.into_iter().enumerate() {
        if let Some(border) = border {
            let spec = border_from_cli(border.as_str().context("涨跌柱边框格式无效")?)?;
            result.borders[index] = if spec.is_null() {
                None
            } else {
                gridlines::edit_outline(result.borders[index].take(), spec)?
            };
        }
    }
    Ok(Some(result))
}

pub(in crate::pptx::chart) fn read(
    graph: Node<'_, '_>,
    theme: &crate::pptx::table_theme::SlideTheme,
) -> Option<ChartUpDownBars> {
    let node = child(graph, KEY)?;
    Some(ChartUpDownBars {
        gap_width: child(node, "gapWidth").and_then(|n| n.attribute("val")?.parse().ok()),
        fills: TAGS.map(|key| area_fill(child(node, key)?, theme)),
        borders: TAGS.map(|key| {
            let line = drawing(child(child(node, key)?, "spPr")?, "ln")?;
            Some(crate::pptx::text_outline::read(line, theme, true))
        }),
    })
}

fn bar_markup(index: usize, bars: &ChartUpDownBars) -> Result<String> {
    let name = TAGS[index];
    let properties =
        area_properties_markup(bars.fills[index].as_ref(), bars.borders[index].as_ref())?;
    Ok(if properties.is_empty() {
        String::new()
    } else {
        format!(r#"<c:{name} xmlns:c="{C}">{properties}</c:{name}>"#)
    })
}

pub(in crate::pptx::chart) fn markup(bars: &ChartUpDownBars) -> Result<String> {
    let gap = bars
        .gap_width
        .map(|width| scalar("gapWidth", &width.to_string()))
        .unwrap_or_default();
    let up = bar_markup(0, bars)?;
    let down = bar_markup(1, bars)?;
    Ok(format!(
        r#"<c:{KEY} xmlns:c="{C}">{gap}{up}{down}</c:{KEY}>"#
    ))
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    graph: Node<'_, '_>,
    before: Option<&ChartUpDownBars>,
    after: Option<&ChartUpDownBars>,
) -> Result<()> {
    if before == after {
        return Ok(());
    }
    let node = child(graph, KEY);
    if let (Some(node), Some(before), Some(after)) = (node, before, after) {
        if before.gap_width != after.gap_width {
            edits.scalar(
                xml,
                node,
                "gapWidth",
                &["upBars", "downBars", "extLst"],
                after.gap_width.map(|width| width.to_string()),
            )?;
        }
        for (index, key) in TAGS.iter().enumerate() {
            let prior = (before.fills[index].as_ref(), before.borders[index].as_ref());
            let next = (after.fills[index].as_ref(), after.borders[index].as_ref());
            if prior == next {
                continue;
            }
            if let Some(bar) = child(node, key) {
                update_area_properties(edits, xml, bar, &["extLst"], prior, next)?;
            } else {
                let bar = bar_markup(index, after)?;
                if !bar.is_empty() {
                    let following = if index == 0 {
                        &["downBars", "extLst"][..]
                    } else {
                        &["extLst"][..]
                    };
                    edits.insert(xml, node, following, bar)?;
                }
            }
        }
        Ok(())
    } else {
        edits.node(
            xml,
            graph,
            node,
            &["marker", "smooth", "axId", "extLst"],
            after.map(markup).transpose()?,
        )
    }
}
