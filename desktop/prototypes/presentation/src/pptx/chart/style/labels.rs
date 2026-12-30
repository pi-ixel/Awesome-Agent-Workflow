use super::{C, ChartXmlEdits, child, drawing, insert, plain_text, typography};
use crate::{
    document::{
        ChartFill, ChartKind, ChartLabelGroup, ChartLabelSettings, ChartLabelTextBox, ChartLabels,
        ChartLeaderStroke, ChartNumberFormat, ChartPointLabel, ChartSeries, ChartTextFont,
        PatternFill,
    },
    pptx::{Document, Node, chart::chart_bool, table_theme::SlideTheme},
};
use anyhow::{Result, ensure};
use serde_json::{Map, Value, json};
mod point;

const C15: &str = "http://schemas.microsoft.com/office/drawing/2012/chart";
const LEADERS: &str = "{CE6537A1-D6FC-4f65-9D91-7224C49458BB}";

const ORDER: &[&str] = &[
    "dLbl",
    "idx",
    "delete",
    "layout",
    "tx",
    "numFmt",
    "spPr",
    "txPr",
    "dLblPos",
    "showLegendKey",
    "showVal",
    "showCatName",
    "showSerName",
    "showPercent",
    "showBubbleSize",
    "separator",
    "showLeaderLines",
    "leaderLines",
    "extLst",
];

pub(in crate::pptx::chart) fn position(raw: &str) -> Result<Option<String>> {
    let native = match raw {
        "" | "default" => return Ok(None),
        "bestFit" | "best" | "auto" => "bestFit",
        "center" | "ctr" => "ctr",
        "insideEnd" | "inside" | "inEnd" => "inEnd",
        "insideBase" | "base" | "inBase" => "inBase",
        "outsideEnd" | "outside" | "outEnd" => "outEnd",
        "top" | "t" => "t",
        "bottom" | "b" => "b",
        "left" | "l" => "l",
        "right" | "r" => "r",
        _ => anyhow::bail!("无法识别数据标签位置"),
    };
    Ok(Some(native.into()))
}

pub(crate) fn cli_property(
    options: &mut Map<String, Value>,
    key: &str,
    value: &str,
) -> Result<bool> {
    if point::cli_property(options, key, value)? {
        return Ok(true);
    }
    let (key, value) = match key {
        "labelGroup" => ("labelGroup", json!(value)),
        "dataLabels" => (
            "dataLabels",
            json!(match value {
                "true" => vec!["value"],
                "false" | "none" => vec![],
                "all" => vec!["value", "category", "series"],
                _ => value.split(',').map(str::trim).collect(),
            }),
        ),
        "labelPos" | "labelposition" => ("labelPos", json!(position(value)?)),
        "labelFill" => ("labelFill", json!(value)),
        "labelBorder" => ("labelBorder", super::border_from_cli(value)?),
        key if key.eq_ignore_ascii_case("leaderlines")
            || key.eq_ignore_ascii_case("showLeaderLines") =>
        {
            ("leaderLines", json!(value.parse::<bool>()?))
        }
        "dataLabels.separator" => ("labelSeparator", json!(value)),
        "dataLabels.separatorMode" => ("labelSeparator", cli_separator_mode(value)?),
        "dataLabels.legendKey" => (
            "labelLegendKey",
            if value == "inherit" {
                Value::Null
            } else {
                json!(value.parse::<bool>()?)
            },
        ),
        "dataLabels.numFmt" => ("labelNumberFormat", cli_number_format(value)),
        "labelFont" => {
            let mut parts = value.splitn(4, ':').map(str::trim);
            let mut font = Map::new();
            if let Some(size) = parts.next().filter(|part| !part.is_empty()) {
                let size = size.trim_end_matches("pt").trim().parse::<f64>()?;
                ensure!(
                    (1. ..=400.).contains(&size),
                    "数据标签字号须在 1 到 400 pt 之间"
                );
                font.insert("size".into(), json!((size * 100.).round() as u32));
            }
            if let Some(color) = parts.next().filter(|part| !part.is_empty()) {
                font.insert("color".into(), json!(color));
            }
            if let Some(bold) = parts.next().filter(|part| !part.is_empty()) {
                font.insert("bold".into(), json!(bold.parse::<bool>()?));
            }
            if let Some(face) = parts.next().filter(|part| !part.is_empty()) {
                font.insert("face".into(), json!((face != "auto").then_some(face)));
            }
            ensure!(!font.is_empty(), "请填写数据标签字号、颜色、粗体或字体名称");
            ("labelFont", Value::Object(font))
        }
        _ => return Ok(false),
    };
    ensure!(
        options.insert(key.into(), value).is_none(),
        "数据标签属性 {key} 重复"
    );
    Ok(true)
}

fn cli_number_format(value: &str) -> Value {
    json!(ChartNumberFormat {
        code: if value == "source" { "General" } else { value }.into(),
        source_linked: value == "source",
    })
}

fn cli_separator_mode(value: &str) -> Result<Value> {
    ensure!(value == "inherit", "分隔符模式必须为 inherit");
    Ok(Value::Null)
}

fn take_separator(options: &mut Map<String, Value>, key: &str) -> Result<Option<Option<String>>> {
    let separator: Option<Option<String>> = options
        .remove(key)
        .map(serde_json::from_value)
        .transpose()?;
    if let Some(Some(value)) = &separator {
        ensure!(
            value.split('\r').all(plain_text) && value.encode_utf16().count() <= 255,
            "数据标签分隔符无效"
        );
    }
    Ok(separator)
}

fn take_number_format(
    options: &mut Map<String, Value>,
    key: &str,
) -> Result<Option<Option<ChartNumberFormat>>> {
    let number_format: Option<Option<ChartNumberFormat>> = options
        .remove(key)
        .map(serde_json::from_value)
        .transpose()?;
    if let Some(Some(format)) = &number_format {
        ensure!(
            !format.code.is_empty()
                && plain_text(&format.code)
                && format.code.encode_utf16().count() <= 255,
            "数据标签的数字格式代码无效"
        );
    }
    Ok(number_format)
}

pub(super) fn edit_series_format(
    labels: &mut ChartLabels,
    index: usize,
    mut options: Map<String, Value>,
) -> Result<()> {
    let separator = take_separator(&mut options, "labelSeparator")?;
    let format = take_number_format(&mut options, "labelNumberFormat")?;
    let legend_key = take_legend_key(&mut options)?;
    ensure!(options.is_empty(), "无法识别系列标签格式");
    if separator.as_ref().is_some_and(Option::is_some)
        || format.as_ref().is_some_and(Option::is_some)
        || legend_key.as_ref().is_some_and(Option::is_some)
        || ((separator.is_some() || format.is_some() || legend_key.is_some())
            && labels.series.contains_key(&index))
    {
        let defaults = &labels.chart.settings;
        let group = labels
            .series
            .entry(index)
            .or_insert_with(|| series_label_group(defaults));
        if let Some(separator) = separator {
            group.settings.separator = separator;
        }
        if let Some(format) = format {
            group.settings.number_format = format;
        }
        if let Some(legend_key) = legend_key {
            group.settings.legend_key = legend_key;
        }
    }
    Ok(())
}

fn take_legend_key(options: &mut Map<String, Value>) -> Result<Option<Option<bool>>> {
    Ok(options
        .remove("labelLegendKey")
        .map(serde_json::from_value)
        .transpose()?)
}

fn series_label_group(defaults: &ChartLabelSettings) -> ChartLabelGroup {
    // 让 PowerPoint 保留原来的标签显示范围。
    ChartLabelGroup {
        settings: ChartLabelSettings {
            legend_key: defaults.legend_key,
            value: Some(defaults.value.unwrap_or(false)),
            category: Some(defaults.category.unwrap_or(false)),
            series: Some(defaults.series.unwrap_or(false)),
            percent: defaults.percent,
            bubble_size: defaults.bubble_size,
            deleted: defaults.deleted,
            ..Default::default()
        },
        ..Default::default()
    }
}

pub(crate) fn edit<T: std::borrow::Borrow<ChartSeries>>(
    labels: &mut ChartLabels,
    series: &[T],
    kind: ChartKind,
    synthetic_point: bool,
    options: &mut Map<String, Value>,
) -> Result<()> {
    let radial = kind.is_radial();
    if let Some(value) = options.remove("leaderLines") {
        ensure!(radial, "标签引线适用于饼图和圆环图");
        let show = Some(serde_json::from_value::<bool>(value)?);
        labels.chart.leader_lines = show;
        for group in labels.series.values_mut() {
            if group.leader_lines.is_some() {
                group.leader_lines = show;
            }
        }
    }
    if let Some(content) = options.remove("dataLabels") {
        let fields: Vec<String> = serde_json::from_value(content)?;
        ensure!(
            fields.iter().all(|field| matches!(
                field.as_str(),
                "value" | "category" | "series" | "legendKey"
            ) || radial && field == "percent"
                || kind == ChartKind::Bubble && field == "bubbleSize"),
            "数据标签支持 value、category、series、legendKey，饼图和圆环图支持 percent，气泡图支持 bubbleSize"
        );
        let ons = &mut labels.chart.settings;
        if ons.legend_key.is_some() || fields.iter().any(|field| field == "legendKey") {
            ons.legend_key = Some(fields.iter().any(|field| field == "legendKey"));
        }
        ons.value = Some(fields.iter().any(|field| field == "value"));
        ons.category = Some(fields.iter().any(|field| field == "category"));
        ons.series = Some(fields.iter().any(|field| field == "series"));
        if radial {
            ons.percent = Some(fields.iter().any(|field| field == "percent"));
        }
        if kind == ChartKind::Bubble {
            ons.bubble_size = Some(fields.iter().any(|field| field == "bubbleSize"));
        }
        if !fields.is_empty() {
            ons.deleted = None;
        }
    }
    let requested_position = options
        .remove("labelPos")
        .map(serde_json::from_value::<Option<String>>)
        .transpose()?;
    let requested_position = requested_position
        .map(|value| value.as_deref().map_or(Ok(None), position))
        .transpose()?;
    ensure!(
        !kind.is_area() || !matches!(requested_position, Some(Some(_))),
        "面积图标签使用自动定位"
    );
    let separator = take_separator(options, "labelSeparator")?;
    let number_format = take_number_format(options, "labelNumberFormat")?;
    if let Some(legend_key) = take_legend_key(options)? {
        labels.chart.settings.legend_key = legend_key;
    }
    if let Some(fill) = options.remove("labelFill") {
        labels.chart.settings.fill = match fill {
            Value::Null => None,
            Value::String(value) => super::chart_fill_from_cli(&value)?,
            value => {
                let mut pattern: PatternFill = serde_json::from_value(value)?;
                pattern.normalize()?;
                Some(ChartFill::Pattern(pattern))
            }
        }
        .map(Box::new);
    }
    if let Some(border) = options.remove("labelBorder") {
        labels.chart.settings.border = if border.is_null() {
            None
        } else {
            let border = if let Value::String(text) = &border {
                super::border_from_cli(text)?
            } else {
                border
            };
            if border.is_null() {
                None
            } else {
                super::gridlines::edit_outline(
                    labels.chart.settings.border.as_deref().cloned(),
                    border,
                )?
                .map(Box::new)
            }
        };
    }
    let font_patch = options.remove("labelFont");
    let mut font = ChartTextFont::default();
    let edit_face = font_patch
        .as_ref()
        .is_some_and(|patch| patch.get("face").is_some());
    if let Some(patch) = font_patch {
        typography::merge(&mut font, &patch)?;
    }
    ensure!(
        font.size.is_none_or(|size| (100..=40000).contains(&size)),
        "数据标签字号须在 1 到 400 pt 之间"
    );
    if let Some(separator) = separator {
        labels.chart.settings.separator = separator;
    }
    if let Some(format) = number_format {
        labels.chart.settings.number_format = format;
    }
    for group in std::iter::once(&mut labels.chart).chain(labels.series.values_mut()) {
        if let Some(value) = &requested_position {
            group.settings.position.clone_from(value);
        }
        let current = &mut group.settings.font;
        current.size = font.size.or(current.size);
        current.bold = font.bold.or(current.bold);
        if let Some(color) = &font.color {
            current.color = Some(color.clone());
        }
        if edit_face {
            current.face.clone_from(&font.face);
        }
    }
    if let Some(points) = options.remove("pointLabels") {
        point::edit(labels, series, points, kind.is_area(), synthetic_point)?;
    }
    Ok(())
}

fn settings(node: Node<'_, '_>, theme: &SlideTheme) -> ChartLabelSettings {
    let flag = |name| child(node, name).map(chart_bool);
    ChartLabelSettings {
        legend_key: flag("showLegendKey"),
        value: flag("showVal"),
        category: flag("showCatName"),
        series: flag("showSerName"),
        percent: flag("showPercent"),
        bubble_size: flag("showBubbleSize"),
        deleted: flag("delete"),
        position: child(node, "dLblPos")
            .and_then(|node| node.attribute("val"))
            .map(str::to_owned),
        separator: child(node, "separator").map(|node| node.text().unwrap_or_default().to_owned()),
        number_format: super::read_number_format(node),
        fill: super::area_fill(node, theme).map(Box::new),
        border: super::area_border(node, theme).map(Box::new),
        font: typography::read(Some(node), theme),
    }
}

fn group(parent: Node<'_, '_>, theme: &SlideTheme, radial: bool) -> Option<ChartLabelGroup> {
    let panel = child(parent, "dLbls")?;
    let points = panel
        .children()
        .filter(|node| node.has_tag_name((C, "dLbl")))
        .filter_map(|node| {
            let index = child(node, "idx")?.attribute("val")?.parse().ok()?;
            let settings = settings(node, theme);
            let text_runs = super::text::read_title_runs(Some(node), &settings.font, theme);
            let rich = child(node, "tx").and_then(|tx| child(tx, "rich"));
            let text_box = rich
                .and_then(|rich| drawing(rich, "bodyPr"))
                .filter(|body| {
                    ["lIns", "tIns", "rIns", "bIns", "anchor", "wrap"]
                        .iter()
                        .any(|&attribute| body.has_attribute(attribute))
                })
                .map(|body| {
                    let body = crate::pptx::geometry::text_body_from(std::iter::once(body));
                    ChartLabelTextBox {
                        insets: body.insets,
                        anchor: body.anchor,
                        wrap: body.wrap,
                    }
                });
            Some((
                index,
                ChartPointLabel {
                    settings,
                    text: super::text::read(node),
                    text_runs,
                    text_box,
                    layout: point::read_layout(node),
                },
            ))
        })
        .collect();
    Some(ChartLabelGroup {
        settings: settings(panel, theme),
        points,
        leader_lines: radial
            .then(|| {
                child(panel, "showLeaderLines")
                    .or_else(|| leader_extension(panel, "showLeaderLines"))
            })
            .flatten()
            .map(chart_bool),
        leader_stroke: radial
            .then(|| child(panel, "leaderLines").or_else(|| leader_extension(panel, "leaderLines")))
            .flatten()
            .and_then(|lines| child(lines, "spPr"))
            .and_then(|properties| drawing(properties, "ln"))
            .map(|line| ChartLeaderStroke {
                color: if drawing(line, "noFill").is_some() {
                    "none".into()
                } else {
                    drawing(line, "solidFill")
                        .and_then(|fill| theme.color(fill))
                        .unwrap_or_else(|| "#202124".into())
                },
                width: line
                    .attribute("w")
                    .and_then(|width| width.parse::<u32>().ok())
                    .map(|width| f64::from(width) / 9525.),
            }),
    })
}

fn leader_extension<'a, 'i>(panel: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    child(panel, "extLst")?
        .children()
        .filter(|ext| ext.has_tag_name((C, "ext")) && ext.attribute("uri") == Some(LEADERS))
        .flat_map(|ext| ext.children())
        .find(|node| node.has_tag_name((C15, name)))
}

pub(in crate::pptx::chart) fn read(graph: Node<'_, '_>, theme: &SlideTheme) -> ChartLabels {
    let radial = matches!(
        graph.tag_name().name(),
        "pieChart" | "pie3DChart" | "doughnutChart" | "ofPieChart"
    );
    ChartLabels {
        chart: group(graph, theme, radial).unwrap_or_default(),
        series: graph
            .children()
            .filter(|item| item.has_tag_name((C, "ser")))
            .enumerate()
            .filter_map(|(index, series)| Some((index, group(series, theme, radial)?)))
            .collect(),
    }
}

fn following(name: &str) -> &'static [&'static str] {
    &ORDER[ORDER.iter().position(|key| *key == name).unwrap() + 1..]
}

fn update_panel(
    edits: &mut ChartXmlEdits,
    xml: &str,
    panel: Node<'_, '_>,
    before: &ChartLabelSettings,
    after: &ChartLabelSettings,
) -> Result<()> {
    if before.deleted != after.deleted {
        edits.scalar(
            xml,
            panel,
            "delete",
            following("delete"),
            after.deleted.map(|value| u8::from(value).to_string()),
        )?;
    }
    if before.number_format != after.number_format {
        let number_format = after
            .number_format
            .as_ref()
            .map(super::number_format_markup);
        edits.node(
            xml,
            panel,
            child(panel, "numFmt"),
            following("numFmt"),
            number_format,
        )?;
    }
    super::update_area_properties(
        edits,
        xml,
        panel,
        following("spPr"),
        (before.fill.as_deref(), before.border.as_deref()),
        (after.fill.as_deref(), after.border.as_deref()),
    )?;
    if before.font != after.font {
        typography::update(
            edits,
            xml,
            panel,
            following("txPr"),
            (None, &before.font),
            (None, &after.font),
        )?;
    }
    if before.position != after.position {
        edits.scalar(
            xml,
            panel,
            "dLblPos",
            following("dLblPos"),
            after.position.clone(),
        )?;
    }
    for (name, old, new) in [
        ("showLegendKey", before.legend_key, after.legend_key),
        ("showVal", before.value, after.value),
        ("showCatName", before.category, after.category),
        ("showSerName", before.series, after.series),
        ("showPercent", before.percent, after.percent),
        ("showBubbleSize", before.bubble_size, after.bubble_size),
    ] {
        if old != new {
            edits.scalar(
                xml,
                panel,
                name,
                following(name),
                new.map(|value| u8::from(value).to_string()),
            )?;
        }
    }
    if before.separator != after.separator {
        let text = after.separator.as_deref().map(|value| {
            let contents = insert::escape(value)
                .replace('>', "&gt;")
                .replace('\r', "&#13;");
            format!(r#"<c:separator xmlns:c="{C}" xml:space="preserve">{contents}</c:separator>"#)
        });
        edits.node(
            xml,
            panel,
            child(panel, "separator"),
            following("separator"),
            text,
        )?;
    }
    Ok(())
}

fn update_group(
    edits: &mut ChartXmlEdits,
    xml: &str,
    panel: Node<'_, '_>,
    before: &ChartLabelGroup,
    after: &ChartLabelGroup,
) -> Result<()> {
    if before.points != after.points {
        let nodes: std::collections::BTreeMap<usize, _> = panel
            .children()
            .filter(|node| node.has_tag_name((C, "dLbl")))
            .filter_map(|node| Some((child(node, "idx")?.attribute("val")?.parse().ok()?, node)))
            .collect();
        for (&index, value) in &after.points {
            let previous = before.points.get(&index);
            if previous == Some(value) {
                continue;
            }
            if let (Some(&node), Some(previous)) = (nodes.get(&index), previous) {
                point::update(edits, xml, node, previous, value)?;
            } else {
                edits.insert(xml, panel, following("dLbl"), point::markup(index, value)?)?;
            }
        }
        for (&index, node) in &nodes {
            if !after.points.contains_key(&index) {
                edits.spans.push((node.range(), String::new()));
            }
        }
    }
    update_panel(edits, xml, panel, &before.settings, &after.settings)?;
    if before.leader_lines != after.leader_lines {
        let value = after.leader_lines.map(|show| u8::from(show).to_string());
        edits.scalar(
            xml,
            panel,
            "showLeaderLines",
            following("showLeaderLines"),
            value.clone(),
        )?;
        if let Some(extension) = leader_extension(panel, "showLeaderLines") {
            let markup = value
                .map(|value| format!(r#"<c15:showLeaderLines xmlns:c15="{C15}" val="{value}"/>"#));
            edits.node(
                xml,
                extension.parent().unwrap(),
                Some(extension),
                &[],
                markup,
            )?;
        }
    }
    Ok(())
}

pub(crate) fn new_labels(group: &ChartLabelGroup) -> Result<String> {
    let defaults = ChartLabelGroup::default();
    if *group == defaults {
        return Ok(String::new());
    }
    let xml = format!(r#"<c:dLbls xmlns:c="{C}"/>"#);
    let doc = Document::parse(&xml)?;
    let mut edits = ChartXmlEdits::default();
    update_group(&mut edits, &xml, doc.root_element(), &defaults, group)?;
    Ok(edits.write(xml))
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    graph: Node<'_, '_>,
    before: &ChartLabels,
    after: &ChartLabels,
) -> Result<()> {
    if before.chart != after.chart {
        if let Some(panel) = child(graph, "dLbls") {
            update_group(edits, xml, panel, &before.chart, &after.chart)?;
        } else {
            edits.insert(
                xml,
                graph,
                &[
                    "gapWidth",
                    "gapDepth",
                    "overlap",
                    "serLines",
                    "dropLines",
                    "hiLowLines",
                    "upDownBars",
                    "marker",
                    "smooth",
                    "bubble3D",
                    "bubbleScale",
                    "showNegBubbles",
                    "sizeRepresents",
                    "axId",
                    "firstSliceAng",
                    "holeSize",
                    "extLst",
                ],
                new_labels(&after.chart)?,
            )?;
        }
    }
    for (index, series) in graph
        .children()
        .filter(|item| item.has_tag_name((C, "ser")))
        .enumerate()
    {
        let previous = before.series.get(&index);
        let current = after.series.get(&index);
        if previous == current {
            continue;
        }
        let panel = child(series, "dLbls");
        match (panel, current) {
            (Some(panel), Some(current)) => {
                update_group(
                    edits,
                    xml,
                    panel,
                    previous.unwrap_or(&ChartLabelGroup::default()),
                    current,
                )?;
            }
            (None, Some(current)) => {
                edits.insert(
                    xml,
                    series,
                    &[
                        "trendline",
                        "errBars",
                        "cat",
                        "val",
                        "smooth",
                        "shape",
                        "extLst",
                    ],
                    new_labels(current)?,
                )?;
            }
            (Some(panel), None) => edits.spans.push((panel.range(), String::new())),
            (None, None) => {}
        }
    }
    Ok(())
}
