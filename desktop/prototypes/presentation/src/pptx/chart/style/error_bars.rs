use super::{C, ChartXmlEdits, child, drawing, ordered_series, plot};
use crate::{
    document::{
        ChartData, ChartErrorBar, ChartErrorDirection as Direction, ChartErrorKind as Kind,
        ChartKind, ChartStyle,
    },
    pptx::{Document, Node, table_theme::SlideTheme, text_outline},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn supports(kind: ChartKind) -> bool {
    kind.is_bar() || kind.is_line() || kind.is_area() || kind.is_xy()
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Axis {
    X,
    Value,
}

fn axis_bar<'a, 'i>(series: Node<'a, 'i>, axis: Axis) -> Option<Node<'a, 'i>> {
    series.children().find(|node| {
        node.has_tag_name((C, "errBars"))
            && (child(*node, "errDir").and_then(|dir| dir.attribute("val")) == Some("x"))
                == (axis == Axis::X)
    })
}

fn read_points(bar: Node<'_, '_>, field: &str) -> Vec<Option<f64>> {
    use super::super::{cache, numeric_cell, points};
    cache(bar, field)
        .and_then(|(cache, _)| points(cache))
        .and_then(|points| points.into_iter().map(numeric_cell).collect())
        .unwrap_or_default()
}

pub(in crate::pptx::chart) fn read(
    series: Node<'_, '_>,
    theme: &SlideTheme,
    axis: Axis,
) -> Option<ChartErrorBar> {
    let bar = axis_bar(series, axis)?;
    let value = |name| child(bar, name).and_then(|node| node.attribute("val"));
    let kind = match value("errValType")? {
        "fixedVal" => Kind::Fixed,
        "percentage" => Kind::Percent,
        "stdDev" => Kind::StandardDeviation,
        "stdErr" => Kind::StandardError,
        "cust" => Kind::Custom,
        _ => return None,
    };
    let amount = if matches!(kind, Kind::StandardError | Kind::Custom) {
        1.
    } else {
        value("val")?.parse::<f64>().ok()?
    };
    let direction = match value("errBarType")? {
        "both" => Direction::Both,
        "plus" => Direction::Plus,
        "minus" => Direction::Minus,
        _ => return None,
    };
    (amount.is_finite() && amount >= 0.).then(|| ChartErrorBar {
        kind,
        amount,
        direction,
        cap: !child(bar, "noEndCap").is_some_and(super::super::chart_bool),
        positive: read_points(bar, "plus"),
        negative: read_points(bar, "minus"),
        outline: child(bar, "spPr")
            .and_then(|props| drawing(props, "ln"))
            .map(|line| text_outline::read(line, theme, true)),
    })
}

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let key = key.to_ascii_lowercase();
    let (slot, property) = if let Some((slot, property)) = key.split_once('.') {
        let Some(slot) = slot.strip_prefix("series") else {
            return Ok(false);
        };
        (slot, property)
    } else {
        ("all", key.as_str())
    };
    let field = match property {
        "errbars" | "errorbars" => "errorBarEdits",
        "xerrbars" | "xerrorbars" => "xErrorBarEdits",
        _ => return Ok(false),
    };
    let values = patch
        .entry(field)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("无效误差线设置")?;
    ensure!(
        values.insert(slot.into(), json!(value)).is_none(),
        "重复的误差线设置"
    );
    Ok(true)
}

fn parse_points(values: &str) -> Result<Vec<Option<f64>>> {
    if values.trim().is_empty() {
        return Ok(Vec::new());
    }
    values
        .split(',')
        .map(|field| {
            let field = field.trim();
            if field.is_empty() {
                return Ok(None);
            }
            let number: f64 = field.parse()?;
            ensure!(
                number.is_finite() && (0. ..=1e12).contains(&number),
                "误差线数值超出范围"
            );
            Ok(Some(number))
        })
        .collect()
}

fn parse(input: &str) -> Result<Option<ChartErrorBar>> {
    let input = input.to_ascii_lowercase();
    if input == "none" {
        return Ok(None);
    }
    let mut parts = input.split(':');
    let kind = match parts.next() {
        Some("fixed" | "fixedvalue" | "fixedval") => Kind::Fixed,
        Some("percent" | "percentage" | "pct") => Kind::Percent,
        Some("stddev" | "standarddeviation") => Kind::StandardDeviation,
        Some("stderr" | "standarderror") => Kind::StandardError,
        Some("custom" | "cust") => Kind::Custom,
        _ => bail!("误差线类型应为 fixed、percent、stddev、stderr、custom 或 none"),
    };
    let default = match kind {
        Kind::Percent => 5.,
        _ => 1.,
    };
    let input_value = parts.next();
    let (amount, positive, negative) = if kind == Kind::Custom {
        let (positive, negative) = input_value
            .and_then(|input| input.split_once('|'))
            .context("自定义误差线使用 正向值列表|负向值列表")?;
        (1., parse_points(positive)?, parse_points(negative)?)
    } else {
        (
            input_value
                .map(str::parse::<f64>)
                .transpose()?
                .unwrap_or(default),
            Vec::new(),
            Vec::new(),
        )
    };
    ensure!(
        amount.is_finite()
            && (0. ..=1e12).contains(&amount)
            && (kind != Kind::StandardError || amount == 1.),
        "误差线数值超出范围"
    );
    let direction = match parts.next() {
        None | Some("both") => Direction::Both,
        Some("plus") => Direction::Plus,
        Some("minus") => Direction::Minus,
        _ => bail!("误差线方向应为 both、plus 或 minus"),
    };
    let cap = match parts.next() {
        None | Some("cap") => true,
        Some("nocap") => false,
        _ => bail!("误差线端帽应为 cap 或 noCap"),
    };
    ensure!(parts.next().is_none(), "误差线使用 类型:数值:方向:端帽");
    Ok(Some(ChartErrorBar {
        kind,
        amount,
        direction,
        cap,
        positive,
        negative,
        outline: None,
    }))
}

pub(in crate::pptx::chart) fn edit(
    style: &mut ChartStyle,
    kind: ChartKind,
    data: &ChartData,
    input: Value,
    axis: Axis,
) -> Result<()> {
    let bars = match axis {
        Axis::X => {
            ensure!(kind.is_xy(), "X 轴误差线仅适用于散点图和气泡图");
            &mut style.x_error_bars
        }
        Axis::Value => {
            ensure!(supports(kind), "此图表不支持数值误差线");
            &mut style.error_bars
        }
    };
    let count = data.series.len();
    for (key, specification) in serde_json::from_value::<BTreeMap<String, String>>(input)? {
        let bar = parse(&specification)?;
        let indices = if key == "all" {
            0..count
        } else {
            let index = key
                .parse::<usize>()?
                .checked_sub(1)
                .context("系列编号从 1 开始")?;
            ensure!(index < count, "系列编号超出范围");
            index..index + 1
        };
        for index in indices {
            if let Some(mut next) = bar.clone() {
                let old = bars.get(&index);
                if next.kind == Kind::Custom {
                    let points = data.series[index].values.len();
                    for (values, previous) in [
                        (&next.positive, old.map(|bar| &bar.positive)),
                        (&next.negative, old.map(|bar| &bar.negative)),
                    ] {
                        ensure!(
                            values.is_empty() || values.len() == points || previous == Some(values),
                            "每个自定义误差列表应包含 {points} 个位置"
                        );
                    }
                    ensure!(
                        !next.positive.is_empty()
                            || !next.negative.is_empty()
                            || old.is_some_and(|bar| bar.kind == Kind::Custom),
                        "请至少填写一个自定义误差列表"
                    );
                }
                next.outline = old.and_then(|old| old.outline.clone());
                bars.insert(index, next);
            } else {
                bars.remove(&index);
            }
        }
    }
    Ok(())
}

fn values(bar: &ChartErrorBar) -> [(&'static str, Option<String>); 4] {
    let direction = match bar.direction {
        Direction::Both => "both",
        Direction::Plus => "plus",
        Direction::Minus => "minus",
    };
    let kind = match bar.kind {
        Kind::Fixed => "fixedVal",
        Kind::Percent => "percentage",
        Kind::StandardDeviation => "stdDev",
        Kind::StandardError => "stdErr",
        Kind::Custom => "cust",
    };
    [
        ("errBarType", Some(direction.into())),
        ("errValType", Some(kind.into())),
        ("noEndCap", Some(u8::from(!bar.cap).to_string())),
        (
            "val",
            (!matches!(bar.kind, Kind::StandardError | Kind::Custom))
                .then(|| bar.amount.to_string()),
        ),
    ]
}

fn point_markup(field: &str, values: &[Option<f64>]) -> Option<String> {
    if values.is_empty() {
        return None;
    }
    let points: String = values
        .iter()
        .enumerate()
        .filter_map(|(index, value)| {
            value.map(|value| format!(r#"<c:pt idx="{index}"><c:v>{value}</c:v></c:pt>"#))
        })
        .collect();
    let count = values.len();
    Some(format!(
        r#"<c:{field}><c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="{count}"/>{points}</c:numLit></c:{field}>"#
    ))
}

pub(in crate::pptx::chart) fn markup(bar: &ChartErrorBar, bar_chart: bool, axis: Axis) -> String {
    let axis = match axis {
        Axis::X => r#"<c:errDir val="x"/>"#,
        Axis::Value if bar_chart => "",
        Axis::Value => r#"<c:errDir val="y"/>"#,
    };
    let options: String = values(bar)
        .into_iter()
        .filter_map(|(name, value)| value.map(|value| format!(r#"<c:{name} val="{value}"/>"#)))
        .collect();
    let points: String = [
        point_markup("plus", &bar.positive),
        point_markup("minus", &bar.negative),
    ]
    .into_iter()
    .flatten()
    .collect();
    format!(r#"<c:errBars xmlns:c="{C}">{axis}{options}{points}</c:errBars>"#)
}

pub(in crate::pptx::chart) fn write(
    xml: String,
    before: &BTreeMap<usize, ChartErrorBar>,
    after: &BTreeMap<usize, ChartErrorBar>,
    axis: Axis,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (_, area, graph) = plot(doc.root())?;
    let series = ordered_series(area, graph);
    let mut edits = ChartXmlEdits::default();
    for index in before
        .keys()
        .chain(after.keys())
        .copied()
        .collect::<BTreeSet<_>>()
    {
        let next = after.get(&index);
        if before.get(&index) == next {
            continue;
        }
        let series = *series.get(index).context("误差线系列已更改")?;
        let node = axis_bar(series, axis);
        match (node, next) {
            (Some(node), Some(next)) => {
                for (name, value) in values(next) {
                    let following: &[&str] = match name {
                        "errBarType" => &[
                            "errValType",
                            "noEndCap",
                            "plus",
                            "minus",
                            "val",
                            "spPr",
                            "extLst",
                        ],
                        "errValType" => &["noEndCap", "plus", "minus", "val", "spPr", "extLst"],
                        "noEndCap" => &["plus", "minus", "val", "spPr", "extLst"],
                        _ => &["spPr", "extLst"],
                    };
                    edits.scalar(&xml, node, name, following, value)?;
                }
                let old = before.get(&index).filter(|bar| bar.kind == Kind::Custom);
                for (field, following, values, previous) in [
                    (
                        "plus",
                        &["minus", "val", "spPr", "extLst"][..],
                        &next.positive,
                        old.map(|bar| &bar.positive),
                    ),
                    (
                        "minus",
                        &["val", "spPr", "extLst"][..],
                        &next.negative,
                        old.map(|bar| &bar.negative),
                    ),
                ] {
                    if next.kind == Kind::Custom && previous == Some(values) {
                        continue;
                    }
                    edits.node(
                        &xml,
                        node,
                        child(node, field),
                        following,
                        point_markup(field, values),
                    )?;
                }
            }
            _ => {
                let is_bar = series
                    .parent()
                    .is_some_and(|parent| parent.has_tag_name((C, "barChart")));
                if axis == Axis::X
                    && node.is_none()
                    && let (Some(bar), Some(y)) = (next, axis_bar(series, Axis::Value))
                {
                    edits.insert_before(&xml, series, Some(y), markup(bar, is_bar, axis))?;
                    continue;
                }
                edits.node(
                    &xml,
                    series,
                    node,
                    &[
                        "cat",
                        "val",
                        "xVal",
                        "yVal",
                        "bubbleSize",
                        "smooth",
                        "shape",
                        "extLst",
                    ],
                    next.map(|bar| markup(bar, is_bar, axis)),
                )?;
            }
        }
    }
    Ok(edits.write(xml))
}
