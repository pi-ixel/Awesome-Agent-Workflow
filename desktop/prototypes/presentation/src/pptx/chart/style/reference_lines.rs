use super::{A, C, ChartXmlEdits, child, drawing, plot};
use crate::{
    document::{ChartData, ChartKind, ChartReferenceLine, LineDash, Paint, RunOutline},
    pptx::{Document, Node, insert, table_theme::SlideTheme, text_outline},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};

const MARKER: &str = "urn:aaw:chart-reference-line";
const BAR_MARKER: &str = "urn:aaw:bar-reference-line";
const SCATTER_X_MARKER: &str = "urn:aaw:scatter-x-reference-line";

fn outline<'a, 'i>(series: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    drawing(child(series, "spPr")?, "ln")
}

fn literal_values<'a>(
    series: Node<'a, '_>,
    slot: &str,
) -> Option<impl Iterator<Item = Option<f64>> + 'a> {
    Some(
        child(child(series, slot)?, "numLit")?
            .children()
            .filter(|point| point.has_tag_name((C, "pt")))
            .map(|point| super::super::numeric_cell(child(point, "v")).ok().flatten()),
    )
}

fn marker_uri<'a, 'i>(series: Node<'a, 'i>) -> Option<&'a str> {
    child(series, "extLst")?
        .children()
        .filter(|node| node.has_tag_name((C, "ext")))
        .filter_map(|node| node.attribute("uri"))
        .find(|uri| matches!(*uri, MARKER | BAR_MARKER | SCATTER_X_MARKER))
}

fn constant(series: Node<'_, '_>) -> Option<f64> {
    let group = series.parent()?;
    let slot = if group.has_tag_name((C, "scatterChart")) {
        if marker_uri(series) == Some(SCATTER_X_MARKER) || bar_overlay(group) {
            "xVal"
        } else {
            "yVal"
        }
    } else {
        "val"
    };
    let mut points = literal_values(series, slot)?;
    let first = points.next()??;
    points.all(|value| value == Some(first)).then_some(first)
}

fn bar_overlay(group: Node<'_, '_>) -> bool {
    if !group.has_tag_name((C, "scatterChart")) {
        return false;
    }
    let Some(area) = group.parent() else {
        return false;
    };
    let axes = super::super::axis_ids(group);
    if axes.len() != 2 {
        return false;
    }
    area.children()
        .filter(|node| node.has_tag_name((C, "barChart")))
        .any(|bar| {
            child(bar, "barDir").and_then(|dir| dir.attribute("val")) == Some("bar")
                && super::axes::axis(area, bar, true)
                    .and_then(|axis| child(axis, "axId"))
                    .and_then(|axis| axis.attribute("val"))
                    == Some(axes[0])
        })
}

pub(in crate::pptx::chart) fn is_reference(series: Node<'_, '_>) -> bool {
    let Some(group) = series.parent() else {
        return false;
    };
    if !reference_group(group) {
        return false;
    }
    let marked = marker_uri(series).is_some();
    // OfficeCLI has no extension marker. Its overlays use literal values without a category source.
    let legacy = (group.has_tag_name((C, "lineChart"))
        || (bar_overlay(group)
            && literal_values(series, "yVal")
                .is_some_and(|values| values.eq([Some(0.), Some(1.)]))))
        && child(series, "cat").is_none()
        && child(series, "tx").and_then(|tx| child(tx, "v")).is_some()
        && child(series, "marker")
            .and_then(|marker| child(marker, "symbol"))
            .and_then(|symbol| symbol.attribute("val"))
            == Some("none")
        && outline(series).is_some_and(|line| drawing(line, "prstDash").is_some())
        && ["dLbls", "trendline", "errBars"]
            .iter()
            .all(|name| child(series, name).is_none());
    (marked || legacy) && constant(series).is_some()
}

fn reference_group(group: Node<'_, '_>) -> bool {
    group.has_tag_name((C, "lineChart")) || group.has_tag_name((C, "scatterChart"))
}

pub(in crate::pptx::chart) fn overlay_only(group: Node<'_, '_>) -> bool {
    reference_group(group)
        && group
            .children()
            .filter(|node| node.has_tag_name((C, "ser")))
            .next()
            .is_some()
        && group
            .children()
            .filter(|node| node.has_tag_name((C, "ser")))
            .all(is_reference)
}

pub(in crate::pptx::chart) fn read(
    area: Node<'_, '_>,
    theme: &SlideTheme,
) -> Vec<ChartReferenceLine> {
    area.children()
        .filter(|node| reference_group(*node))
        .flat_map(|node| node.children())
        .filter(|series| series.has_tag_name((C, "ser")) && is_reference(*series))
        .filter_map(|series| {
            Some(ChartReferenceLine {
                value: constant(series)?,
                label: super::super::name_node(series)?
                    .text()
                    .unwrap_or_default()
                    .into(),
                outline: outline(series)
                    .map(|line| text_outline::read(line, theme, true))
                    .unwrap_or_default(),
                on_x_axis: marker_uri(series) == Some(SCATTER_X_MARKER),
            })
        })
        .collect()
}

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    if !matches!(
        key.to_ascii_lowercase().as_str(),
        "referenceline" | "refline" | "targetline"
    ) {
        return Ok(false);
    }
    ensure!(
        patch
            .insert("referenceLineEdit".into(), json!(value))
            .is_none(),
        "重复的参考线设置"
    );
    Ok(true)
}

pub(in crate::pptx::chart) fn parse(
    kind: ChartKind,
    source: &str,
) -> Result<Vec<ChartReferenceLine>> {
    if matches!(
        source.trim().to_ascii_lowercase().as_str(),
        "" | "none" | "false"
    ) {
        return Ok(Vec::new());
    }
    ensure!(
        kind.is_bar()
            || kind.is_line()
            || kind.is_area()
            || matches!(kind, ChartKind::Stock | ChartKind::Scatter),
        "此图表暂不支持参考线"
    );
    source
        .split(';')
        .map(|spec| {
            let fields: Vec<_> = spec.splitn(5, ':').map(str::trim).collect();
            let coordinate = fields[0];
            let on_x_axis = coordinate.starts_with("x=");
            ensure!(
                !on_x_axis || kind == ChartKind::Scatter,
                "X 轴参考线仅适用于散点图"
            );
            let value: f64 = coordinate
                .strip_prefix("x=")
                .unwrap_or(coordinate)
                .trim()
                .parse()?;
            ensure!(value.is_finite(), "参考值须为有限数值");
            let color = fields
                .get(1)
                .copied()
                .filter(|color| !color.is_empty())
                .unwrap_or("FF0000")
                .trim_start_matches('#');
            ensure!(
                color.len() == 6 && color.bytes().all(|ch| ch.is_ascii_hexdigit()),
                "参考线颜色须为六位十六进制"
            );
            let mut width = 1.5;
            let mut label = format!("Ref ({value})");
            let mut dash = LineDash::Dash;
            if let Some(third) = fields.get(2) {
                match fields.as_slice() {
                    [_, _, width_text, dash_text, name] => {
                        if !width_text.is_empty() {
                            width = width_text.parse()?;
                        }
                        dash = LineDash::parse(dash_text)?;
                        label = (*name).to_owned();
                    }
                    [_, _, _, dash_text] => {
                        dash = LineDash::parse(dash_text)?;
                        if let Ok(parsed) = third.parse::<f64>() {
                            width = parsed;
                        } else {
                            label = (*third).to_owned();
                        }
                    }
                    _ => label = (*third).to_owned(),
                }
            }
            ensure!(
                width.is_finite() && width > 0. && width <= 100.,
                "参考线宽度须在 0–100 pt 之间"
            );
            ensure!(super::super::plain_text(&label), "参考线名称含无效字符");
            Ok(ChartReferenceLine {
                value,
                label,
                on_x_axis,
                outline: RunOutline {
                    width: Some((width * 12700.).round() as u32),
                    paint: Some(Paint {
                        color: Some(format!("#{}", color.to_ascii_uppercase())),
                        ..Default::default()
                    }),
                    dash,
                    ..Default::default()
                },
            })
        })
        .collect()
}

fn scatter_ends(
    area: Node<'_, '_>,
    graph: Node<'_, '_>,
    data: &ChartData,
    along_y: bool,
) -> [f64; 2] {
    let scale = super::axes::axis(area, graph, along_y).and_then(|axis| child(axis, "scaling"));
    let bound = |name| super::super::number(scale.and_then(|scale| child(scale, name)));
    let log = bound("logBase").filter(|base| (2. ..=1000.).contains(base));
    let values = data
        .series
        .iter()
        .enumerate()
        .flat_map(|(index, series)| {
            if along_y {
                series.values.as_slice()
            } else {
                data.x_values
                    .as_ref()
                    .and_then(|series| series.get(index))
                    .map(Vec::as_slice)
                    .unwrap_or_default()
            }
        })
        .flatten()
        .copied()
        .filter(|value| log.is_none() || *value > 0.);
    let low = bound("min")
        .or_else(|| values.clone().reduce(f64::min))
        .unwrap_or_else(|| if log.is_some() { 1. } else { 0. });
    let high = bound("max")
        .or_else(|| values.reduce(f64::max))
        .unwrap_or(low);
    if low < high {
        [low, high]
    } else if bound("max").is_some() {
        let start = if log.is_some() {
            high / 1.1
        } else {
            high - high.abs().max(1.) * 0.1
        };
        [start, high]
    } else {
        let end = if log.is_some() {
            low * 1.1
        } else {
            low + low.abs().max(1.) * 0.1
        };
        [low, end]
    }
}

fn literal(slot: &str, values: impl ExactSizeIterator<Item = f64>) -> String {
    let count = values.len();
    let points: String = values
        .enumerate()
        .map(|(index, value)| format!(r#"<c:pt idx="{index}"><c:v>{value}</c:v></c:pt>"#))
        .collect();
    format!(
        r#"<c:{slot} xmlns:c="{C}"><c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="{count}"/>{points}</c:numLit></c:{slot}>"#
    )
}

pub(in crate::pptx::chart) fn update_scatter_endpoints(
    edits: &mut ChartXmlEdits,
    area: Node<'_, '_>,
    graph: Node<'_, '_>,
    data: &ChartData,
) {
    for series in graph
        .children()
        .filter(|node| node.has_tag_name((C, "ser")) && is_reference(*node))
    {
        let along_y = marker_uri(series) == Some(SCATTER_X_MARKER);
        let slot = if along_y { "yVal" } else { "xVal" };
        if let Some(node) = child(series, slot) {
            edits.spans.push((
                node.range(),
                literal(slot, scatter_ends(area, graph, data, along_y).into_iter()),
            ));
        }
    }
}

pub(in crate::pptx::chart) fn write(
    xml: String,
    before: &[ChartReferenceLine],
    after: &[ChartReferenceLine],
    data: &ChartData,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (kind, area, graph) = plot(doc.root())?;
    let scatter = kind == ChartKind::Scatter;
    let horizontal_bar = kind.is_horizontal();
    let group_name = if scatter || horizontal_bar {
        "scatterChart"
    } else {
        "lineChart"
    };
    let primary_axes = super::super::axis_ids(graph);
    let mut edits = ChartXmlEdits::default();
    let mut target = None;
    for group in area.children().filter(|node| reference_group(*node)) {
        let on_primary = if horizontal_bar {
            bar_overlay(group) && overlay_only(group)
        } else {
            group.has_tag_name((C, group_name)) && super::super::axis_ids(group) == primary_axes
        };
        if overlay_only(group) && (!on_primary || after.is_empty()) {
            edits.spans.push((group.range(), String::new()));
            if bar_overlay(group)
                && let Some(y) = super::super::axis_ids(group).get(1)
            {
                let shared = area.children().any(|node| {
                    node != group
                        && node.tag_name().name().ends_with("Chart")
                        && super::super::axis_ids(node).contains(y)
                });
                if !shared && let Some(axis) = find_axis(area, y) {
                    edits.spans.push((axis.range(), String::new()));
                }
            }
            continue;
        }
        if on_primary && target.is_none() {
            target = Some(group);
        }
        for series in group
            .children()
            .filter(|node| node.has_tag_name((C, "ser")) && is_reference(*node))
        {
            edits.spans.push((series.range(), String::new()));
        }
    }
    if after.is_empty() {
        return Ok(edits.write(xml));
    }
    ensure!(primary_axes.len() == 2, "参考线缺少主坐标轴");
    let real_series = super::super::ordered_series(area, graph);
    let real_order = real_series
        .iter()
        .filter_map(|series| {
            child(*series, "order")?
                .attribute("val")?
                .parse::<u32>()
                .ok()
        })
        .max()
        .map_or(0, |index| index.saturating_add(1));
    let next_id = real_series
        .iter()
        .filter_map(|series| child(*series, "idx")?.attribute("val")?.parse::<u32>().ok())
        .max()
        .map_or(0, |index| index.saturating_add(1));
    let mut markup = String::new();
    for (index, line) in after.iter().enumerate() {
        let id = next_id
            .checked_add(u32::try_from(index)?)
            .context("参考线编号超出范围")?;
        let order = real_order
            .checked_add(u32::try_from(index)?)
            .context("参考线顺序超出范围")?;
        let label = insert::escape(&line.label);
        let mut stroke = super::gridlines::line_xml(&line.outline)?;
        if line.outline.dash == LineDash::Solid && line.outline.dash_pattern.is_none() {
            stroke = stroke.replace("</a:ln>", r#"<a:prstDash val="solid"/></a:ln>"#);
        }
        let marker = if horizontal_bar {
            BAR_MARKER
        } else if line.on_x_axis {
            SCATTER_X_MARKER
        } else {
            MARKER
        };
        let values = if horizontal_bar {
            literal("xVal", [line.value; 2].into_iter())
                + &literal("yVal", [0., 1.].into_iter())
                + r#"<c:smooth val="0"/>"#
        } else if scatter {
            let extent = scatter_ends(area, graph, data, line.on_x_axis);
            let (x, y) = if line.on_x_axis {
                ([line.value; 2], extent)
            } else {
                (extent, [line.value; 2])
            };
            literal("xVal", x.into_iter())
                + &literal("yVal", y.into_iter())
                + r#"<c:smooth val="0"/>"#
        } else {
            literal(
                "val",
                std::iter::repeat_n(line.value, data.categories.len()),
            )
        };
        markup.push_str(&format!(r#"<c:ser xmlns:c="{C}" xmlns:a="{A}"><c:idx val="{id}"/><c:order val="{order}"/><c:tx><c:v>{label}</c:v></c:tx><c:spPr>{stroke}</c:spPr><c:marker><c:symbol val="none"/></c:marker>{values}<c:extLst><c:ext uri="{marker}"><aaw:referenceLine xmlns:aaw="urn:aaw:chart-reference"/></c:ext></c:extLst></c:ser>"#));
    }
    if let Some(target) = target {
        edits.insert(
            &xml,
            target,
            &[
                "dLbls",
                "dropLines",
                "hiLowLines",
                "upDownBars",
                "marker",
                "smooth",
                "axId",
                "extLst",
            ],
            markup,
        )?;
    } else if horizontal_bar {
        let value = super::axes::axis(area, graph, true)
            .and_then(|axis| child(axis, "axId"))
            .and_then(|axis| axis.attribute("val"))
            .context("参考线缺少条形图数值轴")?;
        let helper = (1..)
            .map(|index: u32| index.to_string())
            .find(|index| find_axis(area, index).is_none())
            .context("没有可用坐标轴编号")?;
        let series = format!(
            r#"<c:scatterChart xmlns:c="{C}"><c:scatterStyle val="line"/><c:varyColors val="0"/>{markup}<c:axId val="{value}"/><c:axId val="{helper}"/></c:scatterChart>"#
        );
        let axis = format!(
            r#"<c:valAx xmlns:c="{C}" xmlns:a="{A}"><c:axId val="{helper}"/><c:scaling><c:orientation val="minMax"/><c:max val="1"/><c:min val="0"/></c:scaling><c:delete val="0"/><c:axPos val="r"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="none"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr><c:crossAx val="{value}"/><c:crosses val="max"/><c:crossBetween val="midCat"/></c:valAx>"#
        );
        edits.insert(
            &xml,
            area,
            &[
                "catAx", "dateAx", "valAx", "serAx", "dTable", "spPr", "extLst",
            ],
            series,
        )?;
        edits.insert(&xml, area, &["dTable", "spPr", "extLst"], axis)?;
    } else {
        let axes: String = primary_axes
            .into_iter()
            .map(|id| super::scalar("axId", id))
            .collect();
        let line = format!(
            r#"<c:lineChart xmlns:c="{C}"><c:grouping val="standard"/><c:varyColors val="0"/>{markup}<c:marker val="0"/>{axes}</c:lineChart>"#
        );
        edits.insert(
            &xml,
            area,
            &[
                "catAx", "dateAx", "valAx", "serAx", "dTable", "spPr", "extLst",
            ],
            line,
        )?;
    }
    Ok(edits.write(xml))
}

fn find_axis<'a, 'i>(area: Node<'a, 'i>, id: &str) -> Option<Node<'a, 'i>> {
    area.children().find(|axis| {
        axis.tag_name().namespace() == Some(C)
            && axis.tag_name().name().ends_with("Ax")
            && child(*axis, "axId").and_then(|node| node.attribute("val")) == Some(id)
    })
}
