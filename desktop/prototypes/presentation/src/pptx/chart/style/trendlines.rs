use super::{C, ChartXmlEdits, child, drawing, ordered_series, plot};
use crate::{
    document::{
        ChartKind, ChartStyle, ChartTrendline as Trendline, ChartTrendlineKind as Kind,
        ChartTrendlineLabel,
    },
    pptx::{Document, Node, table_theme::SlideTheme, text_outline},
};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

fn kind(value: &str) -> Option<Kind> {
    Some(match value.to_ascii_lowercase().as_str() {
        "linear" => Kind::Linear,
        "exp" | "exponential" => Kind::Exp,
        "log" | "logarithmic" => Kind::Log,
        "poly" | "polynomial" => Kind::Poly,
        "power" => Kind::Power,
        "movingavg" | "movingaverage" => Kind::MovingAvg,
        _ => return None,
    })
}

fn nodes<'a, 'i>(series: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    series
        .children()
        .filter(|node| node.has_tag_name((C, "trendline")))
}

fn read_label(node: Node<'_, '_>, theme: &SlideTheme) -> ChartTrendlineLabel {
    let text = child(node, "tx").and_then(|tx| {
        if let Some(rich) = child(tx, "rich") {
            return Some(
                rich.children()
                    .filter(|para| para.has_tag_name((super::A, "p")))
                    .map(|para| {
                        para.children()
                            .filter_map(|run| {
                                if run.has_tag_name((super::A, "br")) {
                                    Some("\n")
                                } else {
                                    drawing(run, "t").and_then(|text| text.text())
                                }
                            })
                            .collect::<String>()
                    })
                    .collect::<Vec<_>>()
                    .join("\n"),
            );
        }
        child(child(child(child(tx, "strRef")?, "strCache")?, "pt")?, "v")
            .and_then(|value| value.text())
            .map(str::to_owned)
    });
    let mut font = super::typography::read(Some(node), theme);
    font.face = theme
        .latin_font(font.face.as_deref().unwrap_or("+mn-lt"))
        .map(str::to_owned);
    ChartTrendlineLabel {
        layout: super::layout::read(node),
        number_format: super::read_number_format(node),
        text,
        font,
    }
}

pub(in crate::pptx::chart) fn read(series: Node<'_, '_>, theme: &SlideTheme) -> Vec<Trendline> {
    nodes(series)
        .filter_map(|node| {
            let value = |name| child(node, name).and_then(|field| field.attribute("val"));
            let kind = kind(value("trendlineType")?)?;
            let forward = super::super::number(child(node, "forward")).unwrap_or_default();
            let backward = super::super::number(child(node, "backward")).unwrap_or_default();
            Some(Trendline {
                kind,
                order: (kind == Kind::Poly).then(|| {
                    value("order")
                        .and_then(|raw| raw.parse().ok())
                        .filter(|order| (2..=6).contains(order))
                        .unwrap_or(2)
                }),
                period: (kind == Kind::MovingAvg).then(|| {
                    value("period")
                        .and_then(|raw| raw.parse().ok())
                        .filter(|period| *period >= 2)
                        .unwrap_or(2)
                }),
                forward,
                backward,
                intercept: super::super::number(child(node, "intercept")),
                outline: child(node, "spPr")
                    .and_then(|props| drawing(props, "ln"))
                    .map(|line| text_outline::read(line, theme, true)),
                display_equation: child(node, "dispEq").is_some_and(super::super::chart_bool),
                display_r_squared: child(node, "dispRSqr").is_some_and(super::super::chart_bool),
                label: child(node, "trendlineLbl").map(|label| read_label(label, theme)),
            })
        })
        .collect()
}

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let key = key.to_ascii_lowercase();
    let (slot, property) = match key
        .strip_prefix("series")
        .and_then(|key| key.split_once('.'))
    {
        Some(parts) => parts,
        None => ("all", key.as_str()),
    };
    let label_property = match property {
        "trendline" => None,
        "trendlineequation" => Some("equation"),
        "trendlinersquared" => Some("rSquared"),
        _ => return Ok(false),
    };
    if let Some(property) = label_property {
        let options = patch
            .entry("trendlineLabelEdits")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .context("无效的趋势线标签设置")?;
        let options = options
            .entry(slot)
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .context("无效的系列趋势线标签设置")?;
        ensure!(
            options
                .insert(property.into(), json!(value.parse::<bool>()?))
                .is_none(),
            "重复的趋势线标签设置"
        );
        return Ok(true);
    }
    let edits = patch
        .entry("trendlineEdits")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("无效的趋势线设置")?;
    ensure!(
        edits.insert(slot.into(), json!(value)).is_none(),
        "重复的趋势线设置"
    );
    Ok(true)
}

fn parse(input: &str) -> Result<Option<Trendline>> {
    if input.eq_ignore_ascii_case("none") {
        return Ok(None);
    }
    let fields: Vec<_> = input.split(':').collect();
    let kind = kind(fields[0]).context("不支持的趋势线类型")?;
    let mut line = Trendline {
        kind,
        order: (kind == Kind::Poly).then_some(2),
        period: (kind == Kind::MovingAvg).then_some(2),
        forward: 0.,
        backward: 0.,
        intercept: None,
        outline: None,
        display_equation: false,
        display_r_squared: false,
        label: None,
    };
    let forecast = match fields.as_slice() {
        [_] => &[][..],
        [_, order] if kind == Kind::Poly => {
            let order = order.parse()?;
            ensure!((2..=6).contains(&order), "多项式阶数应为 2–6");
            line.order = Some(order);
            &[][..]
        }
        [_, period] if kind == Kind::MovingAvg => {
            let period = period.parse()?;
            ensure!(period >= 2, "移动平均周期应为 2–255");
            line.period = Some(period);
            &[][..]
        }
        [_, order, _, _] if kind == Kind::Poly => {
            let order = order.parse()?;
            ensure!((2..=6).contains(&order), "多项式阶数应为 2–6");
            line.order = Some(order);
            &fields[2..]
        }
        [_, _, _] if kind != Kind::MovingAvg => &fields[1..],
        _ => bail!("趋势线格式应为 类型、类型:阶数或周期、类型:向前:向后，或 poly:阶数:向前:向后"),
    };
    if let [forward, backward] = forecast {
        line.forward = forward.parse()?;
        line.backward = backward.parse()?;
        ensure!(
            [line.forward, line.backward]
                .iter()
                .all(|value| (0. ..=1e9).contains(value)),
            "趋势线预测长度超出范围"
        );
    }
    Ok(Some(line))
}

pub(in crate::pptx::chart) fn edit(
    style: &mut ChartStyle,
    kind: ChartKind,
    count: usize,
    input: Value,
) -> Result<()> {
    ensure!(
        matches!(
            kind,
            ChartKind::Column
                | ChartKind::Bar
                | ChartKind::Line
                | ChartKind::Area
                | ChartKind::Scatter
                | ChartKind::Bubble
        ),
        "此图表不支持趋势线"
    );
    for (key, specification) in serde_json::from_value::<BTreeMap<String, String>>(input)? {
        let line = parse(&specification)?;
        let indices = indices(&key, count)?;
        for index in indices {
            if let Some(mut next) = line.clone() {
                let lines = style.trendlines.entry(index).or_default();
                if let Some(first) = lines.first_mut() {
                    next.outline = first.outline.clone();
                    if matches!(next.kind, Kind::Linear | Kind::Exp | Kind::Poly) {
                        next.intercept = first.intercept;
                    }
                    if next.kind != Kind::MovingAvg {
                        next.label = first.label.clone();
                        next.display_equation = first.display_equation;
                        next.display_r_squared = first.display_r_squared;
                    }
                    *first = next;
                } else {
                    lines.push(next);
                }
            } else {
                style.trendlines.remove(&index);
            }
        }
    }
    Ok(())
}

fn indices(key: &str, count: usize) -> Result<std::ops::Range<usize>> {
    if key == "all" {
        return Ok(0..count);
    }
    let index = key
        .parse::<usize>()?
        .checked_sub(1)
        .context("系列编号从 1 开始")?;
    ensure!(index < count, "系列编号超出范围");
    Ok(index..index + 1)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LabelEdit {
    equation: Option<bool>,
    r_squared: Option<bool>,
}

pub(in crate::pptx::chart) fn edit_labels(
    style: &mut ChartStyle,
    count: usize,
    input: Value,
) -> Result<()> {
    for (key, label) in serde_json::from_value::<BTreeMap<String, LabelEdit>>(input)? {
        for index in indices(&key, count)? {
            let line = style
                .trendlines
                .get_mut(&index)
                .and_then(|lines| lines.first_mut())
                .context("请先添加趋势线")?;
            ensure!(line.kind != Kind::MovingAvg, "移动平均没有拟合公式或 R²");
            if let Some(value) = label.equation {
                line.display_equation = value;
            }
            if let Some(value) = label.r_squared {
                line.display_r_squared = value;
            }
            if !line.display_equation && !line.display_r_squared {
                line.label = None;
            }
        }
    }
    Ok(())
}

fn values(line: &Trendline) -> [(&'static str, Option<String>); 8] {
    [
        (
            "trendlineType",
            Some(
                match line.kind {
                    Kind::Linear => "linear",
                    Kind::Exp => "exp",
                    Kind::Log => "log",
                    Kind::Poly => "poly",
                    Kind::Power => "power",
                    Kind::MovingAvg => "movingAvg",
                }
                .into(),
            ),
        ),
        ("order", line.order.map(|value| value.to_string())),
        ("period", line.period.map(|value| value.to_string())),
        (
            "forward",
            (line.forward != 0.).then(|| line.forward.to_string()),
        ),
        (
            "backward",
            (line.backward != 0.).then(|| line.backward.to_string()),
        ),
        ("intercept", line.intercept.map(|value| value.to_string())),
        ("dispRSqr", line.display_r_squared.then(|| "1".into())),
        ("dispEq", line.display_equation.then(|| "1".into())),
    ]
}

pub(in crate::pptx::chart) fn markup(line: &Trendline) -> String {
    let options: String = values(line)
        .into_iter()
        .filter_map(|(name, value)| value.map(|value| super::scalar(name, &value)))
        .collect();
    format!(r#"<c:trendline xmlns:c="{C}">{options}</c:trendline>"#)
}

pub(in crate::pptx::chart) fn write(
    xml: String,
    before: &BTreeMap<usize, Vec<Trendline>>,
    after: &BTreeMap<usize, Vec<Trendline>>,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (_, area, graph) = plot(doc.root())?;
    let series = ordered_series(area, graph);
    let mut edits = ChartXmlEdits::default();
    let fields = [
        "trendlineType",
        "order",
        "period",
        "forward",
        "backward",
        "intercept",
        "dispRSqr",
        "dispEq",
        "trendlineLbl",
        "extLst",
    ];
    for index in before
        .keys()
        .chain(after.keys())
        .copied()
        .collect::<BTreeSet<_>>()
    {
        if before.get(&index) == after.get(&index) {
            continue;
        }
        let series = *series.get(index).context("趋势线系列已更改")?;
        let Some(next) = after.get(&index).and_then(|lines| lines.first()) else {
            for node in nodes(series) {
                edits.spans.push((node.range(), String::new()));
            }
            continue;
        };
        if let Some(node) = nodes(series).next() {
            let original = before.get(&index).and_then(|lines| lines.first());
            let previous = original.map(values);
            for (position, (name, value)) in values(next).into_iter().enumerate() {
                if previous
                    .as_ref()
                    .is_some_and(|old| old[position].1 == value)
                {
                    continue;
                }
                edits.scalar(&xml, node, name, &fields[position + 1..], value)?;
            }
            if next.label.is_none()
                && original.is_some_and(|line| line.label.is_some())
                && let Some(label) = child(node, "trendlineLbl")
            {
                edits.spans.push((label.range(), String::new()));
            }
        } else {
            edits.insert(
                &xml,
                series,
                &[
                    "errBars",
                    "cat",
                    "val",
                    "xVal",
                    "yVal",
                    "bubbleSize",
                    "smooth",
                    "shape",
                    "extLst",
                ],
                markup(next),
            )?;
        }
    }
    Ok(edits.write(xml))
}
