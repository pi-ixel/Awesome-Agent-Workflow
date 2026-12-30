use super::{ChartXmlEdits, Node, SlideTheme, border_from_cli, child, gridlines, ordinal};
use crate::document::{
    ChartSplitPie, ChartSplitPieKind as Kind, ChartSplitPieMode as Mode, RunOutline,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};

const ORDER: &[&str] = &[
    "ofPieType",
    "varyColors",
    "ser",
    "dLbls",
    "gapWidth",
    "splitType",
    "splitPos",
    "custSplit",
    "secondPieSize",
    "serLines",
    "extLst",
];

pub(in crate::pptx::chart) fn defaults(kind: Kind) -> ChartSplitPie {
    ChartSplitPie {
        kind,
        mode: Mode::Auto,
        threshold: None,
        indices: Vec::new(),
        gap_width: 150,
        second_size: 75,
        connector: Some(RunOutline::default()),
    }
}

pub(super) fn read(graph: Node<'_, '_>, count: usize, theme: &SlideTheme) -> Option<ChartSplitPie> {
    if !graph.has_tag_name((super::C, "ofPieChart")) {
        return None;
    }
    let val = |name| child(graph, name).and_then(|node| node.attribute("val"));
    let kind = if val("ofPieType") == Some("bar") {
        Kind::BarOfPie
    } else {
        Kind::PieOfPie
    };
    let mut split = defaults(kind);
    split.mode = val("splitType")
        .and_then(|v| serde_json::from_value(json!(v)).ok())
        .unwrap_or_default();
    if matches!(split.mode, Mode::Pos | Mode::Val | Mode::Percent) {
        split.threshold = val("splitPos")
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.is_finite());
    }
    if split.mode == Mode::Cust
        && let Some(custom) = child(graph, "custSplit")
    {
        split.indices = custom
            .children()
            .filter(|node| node.has_tag_name((super::C, "secondPiePt")))
            .filter_map(|node| node.attribute("val")?.parse::<usize>().ok())
            .filter(|index| *index < count)
            .collect();
        split.indices.sort_unstable();
        split.indices.dedup();
    }
    let percent = |name| val(name).and_then(|v| v.trim_end_matches('%').parse().ok());
    split.gap_width = percent("gapWidth").unwrap_or(split.gap_width);
    split.second_size = percent("secondPieSize").unwrap_or(split.second_size);
    split.connector = super::super::read_line_guide(graph, "serLines", theme);
    Some(split)
}

pub(super) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let (name, value) = match key {
        "splitpiekind" => (
            "kind",
            match value.to_ascii_lowercase().as_str() {
                "pieofpie" => json!("pieOfPie"),
                "barofpie" => json!("barOfPie"),
                _ => anyhow::bail!("拆分图类型需要 pieOfPie 或 barOfPie"),
            },
        ),
        "splitpiemode" => ("mode", json!(value.to_ascii_lowercase())),
        "splitpiethreshold" => ("threshold", json!(value.parse::<f64>()?)),
        "splitpieindices" => (
            "indices",
            json!(if value.is_empty() {
                Vec::new()
            } else {
                value
                    .split(',')
                    .map(|index| ordinal(index.trim()))
                    .collect::<Result<Vec<_>>>()?
            }),
        ),
        "splitpiegap" => ("gapWidth", json!(value.parse::<u16>()?)),
        "splitpiesize" => ("secondSize", json!(value.parse::<u16>()?)),
        "splitpieconnector" => ("connector", json!(value)),
        _ => return Ok(false),
    };
    let edits = patch
        .entry("splitPieEdit")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("拆分饼图设置无效")?;
    ensure!(
        edits.insert(name.into(), value).is_none(),
        "拆分饼图属性重复"
    );
    Ok(true)
}

pub(super) fn edit(split: &mut ChartSplitPie, count: usize, value: Value) -> Result<()> {
    let mut options: Map<String, Value> = serde_json::from_value(value)?;
    if let Some(kind) = options.remove("kind") {
        split.kind = serde_json::from_value(kind)?;
    }
    let threshold = options.remove("threshold");
    let indices = options.remove("indices");
    let mode_changed = if let Some(mode) = options.remove("mode") {
        let mode = serde_json::from_value(mode)?;
        let changed = split.mode != mode;
        split.mode = mode;
        changed
    } else {
        false
    };
    if mode_changed || threshold.is_some() {
        split.threshold = match split.mode {
            Mode::Pos | Mode::Val | Mode::Percent => {
                let default = if split.mode == Mode::Pos {
                    count.div_ceil(3) as f64
                } else {
                    0.
                };
                let threshold = threshold
                    .map(serde_json::from_value::<Option<f64>>)
                    .transpose()?
                    .flatten()
                    .unwrap_or(default);
                ensure!(
                    threshold.is_finite()
                        && match split.mode {
                            Mode::Pos =>
                                (0. ..=32000.).contains(&threshold) && threshold.fract() == 0.,
                            Mode::Percent => (0. ..=100.).contains(&threshold),
                            _ => true,
                        },
                    "拆分阈值超出范围"
                );
                Some(threshold)
            }
            _ => {
                ensure!(
                    threshold.is_none_or(|v| v.is_null()),
                    "此拆分模式不使用阈值"
                );
                None
            }
        };
    }
    if let Some(indices) = indices {
        let mut indices: Vec<usize> = serde_json::from_value(indices)?;
        ensure!(
            split.mode == Mode::Cust || indices.is_empty(),
            "仅自定义拆分接受点编号"
        );
        ensure!(
            indices.iter().all(|&index| index < count),
            "自定义拆分点编号超出范围"
        );
        indices.sort_unstable();
        indices.dedup();
        split.indices = indices;
    } else if mode_changed {
        split.indices.clear();
    }
    if let Some(gap) = options.remove("gapWidth") {
        let gap = serde_json::from_value(gap)?;
        ensure!(gap <= 500, "间距须在 0 到 500 之间");
        split.gap_width = gap;
    }
    if let Some(size) = options.remove("secondSize") {
        let size = serde_json::from_value(size)?;
        ensure!(
            (5..=200).contains(&size),
            "第二绘图区大小须在 5 到 200 之间"
        );
        split.second_size = size;
    }
    if let Some(value) = options.remove("connector") {
        split.connector = match value.as_str() {
            Some("off") => None,
            Some("auto") => Some(RunOutline::default()),
            Some(value) => {
                gridlines::edit_outline(split.connector.clone(), border_from_cli(value)?)?
            }
            None if value.is_null() => None,
            None if value.get("paint").is_some() => Some(serde_json::from_value(value)?),
            None => gridlines::edit_outline(split.connector.clone(), value)?,
        };
    }
    ensure!(options.is_empty(), "无法识别拆分饼图设置");
    Ok(())
}

pub(in crate::pptx::chart) fn type_value(kind: Kind) -> &'static str {
    match kind {
        Kind::PieOfPie => "pie",
        Kind::BarOfPie => "bar",
    }
}

fn mode_value(mode: Mode) -> Option<&'static str> {
    match mode {
        Mode::Auto => None,
        Mode::Pos => Some("pos"),
        Mode::Val => Some("val"),
        Mode::Percent => Some("percent"),
        Mode::Cust => Some("cust"),
    }
}

fn custom(split: &ChartSplitPie) -> Option<String> {
    (split.mode == Mode::Cust).then(|| {
        let points: String = split
            .indices
            .iter()
            .map(|index| format!(r#"<c:secondPiePt val="{index}"/>"#))
            .collect();
        format!(
            r#"<c:custSplit xmlns:c="{}">{points}</c:custSplit>"#,
            super::C
        )
    })
}

pub(in crate::pptx::chart) fn markup(split: &ChartSplitPie) -> Result<String> {
    use super::super::{line_guide_markup, scalar};
    let mut xml = scalar("gapWidth", &split.gap_width.to_string());
    if let Some(mode) = mode_value(split.mode) {
        xml.push_str(&scalar("splitType", mode));
    }
    if let Some(threshold) = split.threshold {
        xml.push_str(&scalar("splitPos", &threshold.to_string()));
    }
    if let Some(custom) = custom(split) {
        xml.push_str(&custom);
    }
    xml.push_str(&scalar("secondPieSize", &split.second_size.to_string()));
    if let Some(connector) = &split.connector {
        xml.push_str(&line_guide_markup("serLines", connector)?);
    }
    Ok(xml)
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    graph: Node<'_, '_>,
    before: &ChartSplitPie,
    after: &ChartSplitPie,
) -> Result<()> {
    let scalars = [
        (
            0,
            Some(type_value(before.kind).into()),
            Some(type_value(after.kind).into()),
        ),
        (
            4,
            Some(before.gap_width.to_string()),
            Some(after.gap_width.to_string()),
        ),
        (
            5,
            mode_value(before.mode).map(String::from),
            mode_value(after.mode).map(String::from),
        ),
        (
            6,
            before.threshold.map(|n| n.to_string()),
            after.threshold.map(|n| n.to_string()),
        ),
    ];
    for (index, previous, next) in scalars {
        if previous != next {
            edits.scalar(xml, graph, ORDER[index], &ORDER[index + 1..], next)?;
        }
    }
    if before.indices != after.indices || before.mode != after.mode {
        let next = custom(after);
        if custom(before) != next {
            edits.node(xml, graph, child(graph, "custSplit"), &ORDER[8..], next)?;
        }
    }
    if before.second_size != after.second_size {
        edits.scalar(
            xml,
            graph,
            "secondPieSize",
            &ORDER[9..],
            Some(after.second_size.to_string()),
        )?;
    }
    if before.connector != after.connector {
        let connector = after
            .connector
            .as_ref()
            .map(|line| super::super::line_guide_markup("serLines", line))
            .transpose()?;
        let mut lines = graph
            .children()
            .filter(|node| node.has_tag_name((super::C, "serLines")));
        edits.node(xml, graph, lines.next(), &ORDER[10..], connector)?;
        for line in lines {
            edits.node(xml, graph, Some(line), &[], None)?;
        }
    }
    Ok(())
}
