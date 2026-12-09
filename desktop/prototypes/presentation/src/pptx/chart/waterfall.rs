use super::{C, Document, Node, SlideTheme, XmlEdits, chart_ex, style};
use crate::document::{
    ChartFill, ChartKind, ChartStyle, ChartWaterfall, ChartWaterfallEncoding, Paint,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const ROLES: [&str; 3] = ["increase", "decrease", "total"];
const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const CX: &str = chart_ex::CX;

pub(super) fn defaults(count: usize) -> ChartWaterfall {
    ChartWaterfall {
        encoding: ChartWaterfallEncoding::ChartEx,
        totals: (0..count)
            .filter(|&index| index == 0 || index == count - 1)
            .collect(),
        connectors: true,
        gap_width: 0.5,
        category_labels: true,
        value_labels: true,
        point_fills: BTreeMap::new(),
        role_fills: BTreeMap::new(),
    }
}

fn axes<'a, 'i>(plot: Node<'a, 'i>) -> (Option<Node<'a, 'i>>, Option<Node<'a, 'i>>) {
    let axis = |scaling| {
        plot.children().find(|node| {
            node.has_tag_name((CX, "axis")) && chart_ex::child(*node, scaling).is_some()
        })
    };
    (axis("catScaling"), axis("valScaling"))
}

fn number(node: Option<Node<'_, '_>>, name: &str) -> Option<f64> {
    node?
        .attribute(name)?
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
}

pub(super) fn read(
    style: &mut ChartStyle,
    chart: Node<'_, '_>,
    plot: Node<'_, '_>,
    series: Node<'_, '_>,
    count: usize,
) {
    let mut model = defaults(count);
    let layout = chart_ex::child(series, "layoutPr");
    model.totals = layout
        .and_then(|node| chart_ex::child(node, "subtotals"))
        .into_iter()
        .flat_map(|node| node.children())
        .filter(|node| node.has_tag_name((CX, "idx")))
        .filter_map(|node| node.attribute("val")?.parse::<usize>().ok())
        .filter(|&index| index < count)
        .collect();
    model.totals.sort_unstable();
    model.totals.dedup();
    model.connectors = !matches!(
        layout
            .and_then(|node| chart_ex::child(node, "visibility"))
            .and_then(|node| node.attribute("connectorLines")),
        Some("0" | "false")
    );
    let (category, value) = axes(plot);
    model.gap_width = number(
        category.and_then(|node| chart_ex::child(node, "catScaling")),
        "gapWidth",
    )
    .unwrap_or(0.5);
    let shown = |axis: Option<Node<'_, '_>>| {
        axis.and_then(|node| chart_ex::child(node, "tickLabels"))
            .is_some()
    };
    model.category_labels = shown(category);
    model.value_labels = shown(value);
    let hidden = |axis: Option<Node<'_, '_>>| {
        axis.is_some_and(|node| matches!(node.attribute("hidden"), Some("1" | "true")))
    };
    style.axes.category_hidden = hidden(category);
    style.axes.value_hidden = hidden(value);
    let scale = value.and_then(|node| chart_ex::child(node, "valScaling"));
    style.bounds = [number(scale, "min"), number(scale, "max")];
    style.major_unit = number(scale, "majorUnit");
    style.minor_unit = number(scale, "minorUnit");
    style.gridlines = value
        .and_then(|node| chart_ex::child(node, "majorGridlines"))
        .is_some();
    style.minor_gridlines = value
        .and_then(|node| chart_ex::child(node, "minorGridlines"))
        .is_some();
    let legend = chart_ex::child(chart, "legend");
    style.legend = legend.map(|node| {
        match node.attribute("pos") {
            Some("l") => "l",
            Some("r") => "r",
            Some("b") => "b",
            Some("tr") => "tr",
            _ => "t",
        }
        .into()
    });
    style.legend_overlay =
        legend.is_some_and(|node| matches!(node.attribute("overlay"), Some("1" | "true")));
    model.point_fills = std::mem::take(&mut style.funnel_point_fills);
    style.funnel_series_explicit_fill = None;
    style.waterfall = Some(model);
}

pub(super) fn detect_stacked(
    kind: ChartKind,
    graph: Node<'_, '_>,
    data: &crate::document::ChartData,
) -> Option<ChartWaterfall> {
    if kind != ChartKind::ColumnStacked
        || !data
            .series
            .iter()
            .map(|series| series.name.as_str())
            .eq(["Base", "Increase", "Decrease"])
    {
        return None;
    }
    let mut series = graph
        .children()
        .filter(|node| node.has_tag_name((C, "ser")));
    let base = super::child(series.next()?, "spPr")?;
    style::drawing(base, "noFill")?;
    style::drawing(style::drawing(base, "ln")?, "noFill")?;
    let increase = series.next()?;
    let last = data.categories.len().checked_sub(1)?;
    let total = increase.children().any(|node| {
        node.has_tag_name((C, "dPt"))
            && super::child(node, "idx")
                .and_then(|node| node.attribute("val"))
                .and_then(|text| text.parse().ok())
                == Some(last)
            && super::child(node, "spPr").and_then(style::fill).is_some()
    });
    if !total {
        let mut running = 0.;
        let continuous = &data.series;
        for ((base, increase), decrease) in continuous[0]
            .values
            .iter()
            .zip(&continuous[1].values)
            .zip(&continuous[2].values)
        {
            let [base, increase, decrease] = [(*base)?, (*increase)?, (*decrease)?];
            let next = running + increase - decrease;
            let expected = if decrease > 0. { next } else { running };
            if increase < 0.
                || decrease < 0.
                || (increase != 0. && decrease != 0.)
                || (base - expected).abs() > 1e-8 * expected.abs().max(1.)
            {
                return None;
            }
            running = next;
        }
    }
    let mut result = defaults(data.categories.len());
    result.encoding = ChartWaterfallEncoding::Stacked;
    result.totals = if total { vec![last] } else { Vec::new() };
    result.connectors = false;
    result.gap_width = number(super::child(graph, "gapWidth"), "val").unwrap_or(150.) / 100.;
    Some(result)
}

fn total_markup(totals: &[usize]) -> String {
    let indices: String = totals
        .iter()
        .map(|idx| format!(r#"<cx:idx val="{idx}"/>"#))
        .collect();
    format!(r#"<cx:subtotals xmlns:cx="{CX}">{indices}</cx:subtotals>"#)
}

fn connector_markup(visible: bool) -> String {
    format!(
        r#"<cx:visibility xmlns:cx="{CX}" connectorLines="{}"/>"#,
        u8::from(visible)
    )
}

fn scalars(style: &ChartStyle) -> [(&'static str, Option<f64>); 4] {
    [
        ("min", style.bounds[0]),
        ("max", style.bounds[1]),
        ("majorUnit", style.major_unit),
        ("minorUnit", style.minor_unit),
    ]
}

fn legend_position(style: &ChartStyle) -> Option<&'static str> {
    style.legend.as_deref().map(|position| match position {
        "l" => "l",
        "r" => "r",
        "b" => "b",
        "tr" => "tr",
        _ => "t",
    })
}

fn legend_markup(style: &ChartStyle) -> String {
    legend_position(style)
        .map(|position| {
            format!(
                r#"<cx:legend xmlns:cx="{CX}" pos="{position}" align="ctr" overlay="{}"/>"#,
                u8::from(style.legend_overlay)
            )
        })
        .unwrap_or_default()
}

pub(super) fn markup(style: &ChartStyle) -> (String, String, String) {
    let model = style.waterfall.as_ref().expect("瀑布图结构");
    let layout = format!(
        "<cx:layoutPr>{}{}</cx:layoutPr>",
        connector_markup(model.connectors),
        total_markup(&model.totals)
    );
    let tick = |visible| if visible { "<cx:tickLabels/>" } else { "" };
    let attr: String = scalars(style)
        .iter()
        .filter_map(|(key, value)| value.map(|value| format!(r#" {key}="{value}""#)))
        .collect();
    let grid = if style.gridlines {
        "<cx:majorGridlines/>"
    } else {
        ""
    };
    let minor = if style.minor_gridlines {
        "<cx:minorGridlines/>"
    } else {
        ""
    };
    let axes = format!(
        r#"<cx:axis id="0"><cx:catScaling gapWidth="{}"/>{}</cx:axis><cx:axis id="1"><cx:valScaling{attr}/>{grid}{minor}{}</cx:axis>"#,
        model.gap_width,
        tick(model.category_labels),
        tick(model.value_labels)
    );
    (layout, axes, legend_markup(style))
}

pub(super) fn edit(
    style: &mut ChartStyle,
    count: usize,
    options: &mut Map<String, Value>,
) -> Result<()> {
    ensure!(
        !options.contains_key("waterfallTotal"),
        "waterfallTotal 仅用于新建瀑布图"
    );
    let model = style.waterfall.as_mut().context("缺少瀑布图设置")?;
    if let Some(totals) = options.remove("waterfallTotals") {
        let mut totals: Vec<usize> = serde_json::from_value(totals)?;
        ensure!(
            totals.iter().all(|&index| index < count),
            "瀑布图汇总点编号越界"
        );
        totals.sort_unstable();
        totals.dedup();
        model.totals = totals;
    }
    for (key, value) in [
        ("waterfallConnectors", &mut model.connectors),
        ("waterfallCategoryLabels", &mut model.category_labels),
        ("waterfallValueLabels", &mut model.value_labels),
        ("gridlines", &mut style.gridlines),
        ("minorGridlines", &mut style.minor_gridlines),
        ("legendOverlay", &mut style.legend_overlay),
    ] {
        if let Some(change) = options.remove(key) {
            *value = serde_json::from_value(change)?;
        }
    }
    if let Some(gap) = options.remove("waterfallGapWidth") {
        let gap = serde_json::from_value(gap)?;
        ensure!((0. ..=5.).contains(&gap), "瀑布图间距须在 0 到 5 之间");
        model.gap_width = gap;
    }
    if let Some(edits) = options.remove("waterfallPointFillEdits") {
        chart_ex::edit_point_fills(&mut model.point_fills, count, edits)?;
    }
    if let Some(edits) = options.remove("waterfallRoleFillEdits") {
        for (role, value) in serde_json::from_value::<Map<String, Value>>(edits)? {
            ensure!(ROLES.contains(&role.as_str()), "瀑布图颜色角色无效");
            let color: Option<String> = serde_json::from_value(value)?;
            match color.as_deref() {
                None | Some("auto") => {
                    model.role_fills.remove(&role);
                }
                Some(color) => {
                    model.role_fills.insert(
                        role,
                        ChartFill::Paint(Paint {
                            color: Some(crate::pptx::text_rgb(color)?),
                            ..Paint::default()
                        }),
                    );
                }
            }
        }
    }
    let [min, max] = &mut style.bounds;
    for (key, value) in [("axisMin", min), ("axisMax", max)] {
        if let Some(change) = options.remove(key) {
            *value = serde_json::from_value(change)?;
        }
    }
    ensure!(
        style.bounds.iter().flatten().all(|value| value.is_finite())
            && !matches!(style.bounds, [Some(min), Some(max)] if min >= max),
        "瀑布图坐标轴范围无效"
    );
    for (key, value) in [
        ("majorUnit", &mut style.major_unit),
        ("minorUnit", &mut style.minor_unit),
    ] {
        if let Some(change) = options.remove(key) {
            *value = serde_json::from_value(change)?;
        }
        ensure!(
            value.is_none_or(|value| value.is_finite() && value > 0.),
            "瀑布图刻度须为正数"
        );
    }
    if let Some(legend) = options.remove("legend") {
        style.legend = if legend.is_null() {
            None
        } else {
            style::legend_position(legend.as_str().context("无效瀑布图图例位置")?)?
        };
    }
    style.legend_overlay &= style.legend.is_some();
    Ok(())
}

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let lower = key.to_ascii_lowercase();
    let (name, parsed) = match lower.as_str() {
        "waterfalltotal" => ("waterfallTotal", json!(style::line_guide_enabled(value)?)),
        "waterfalltotals" => (
            "waterfallTotals",
            json!(if value.is_empty() {
                Vec::new()
            } else {
                value
                    .split(',')
                    .map(|number| ordinal(number.trim()))
                    .collect::<Result<Vec<_>>>()?
            }),
        ),
        "waterfallconnectors" | "waterfallconnectorlines" => (
            "waterfallConnectors",
            json!(style::line_guide_enabled(value)?),
        ),
        "waterfallgapwidth" => ("waterfallGapWidth", json!(value.parse::<f64>()?)),
        "waterfallcategorylabels" => (
            "waterfallCategoryLabels",
            json!(style::line_guide_enabled(value)?),
        ),
        "waterfallvaluelabels" => (
            "waterfallValueLabels",
            json!(style::line_guide_enabled(value)?),
        ),
        "increasecolor" | "decreasecolor" | "totalcolor" => {
            let fills = patch
                .entry("waterfallRoleFillEdits")
                .or_insert_with(|| json!({}))
                .as_object_mut()
                .context("无效瀑布图颜色设置")?;
            ensure!(
                fills
                    .insert(lower.trim_end_matches("color").into(), json!(value))
                    .is_none(),
                "瀑布图颜色重复"
            );
            return Ok(true);
        }
        _ => {
            let Some(point) = lower
                .strip_prefix("waterfallpoint")
                .and_then(|p| p.strip_suffix(".fill"))
            else {
                return Ok(false);
            };
            let fills = patch
                .entry("waterfallPointFillEdits")
                .or_insert_with(|| json!({}))
                .as_object_mut()
                .context("无效瀑布图点填充设置")?;
            ensure!(
                fills
                    .insert(ordinal(point)?.to_string(), json!(value))
                    .is_none(),
                "瀑布图点填充重复"
            );
            return Ok(true);
        }
    };
    ensure!(
        patch.insert(name.into(), parsed).is_none(),
        "瀑布图样式设置重复"
    );
    Ok(true)
}

fn ordinal(value: &str) -> Result<usize> {
    value
        .parse::<usize>()?
        .checked_sub(1)
        .context("瀑布图点编号从 1 开始")
}

pub(super) fn update_native(
    edits: &mut XmlEdits,
    xml: &str,
    chart: Node<'_, '_>,
    plot: Node<'_, '_>,
    series: Node<'_, '_>,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<()> {
    use chart_ex::{child, replace};
    let old = before.waterfall.as_ref().context("缺少原生瀑布图设置")?;
    let new = after.waterfall.as_ref().context("缺少编辑后的瀑布图设置")?;
    if old.totals != new.totals || old.connectors != new.connectors {
        if let Some(layout) = child(series, "layoutPr") {
            if old.connectors != new.connectors {
                if let Some(node) = child(layout, "visibility") {
                    crate::pptx::patch_attributes(
                        node,
                        xml,
                        [("connectorLines", Some(u8::from(new.connectors).to_string()))],
                        &mut edits.spans,
                    )?;
                } else {
                    replace(
                        edits,
                        xml,
                        layout,
                        "visibility",
                        &[
                            "aggregation",
                            "binning",
                            "geography",
                            "statistics",
                            "subtotals",
                            "extLst",
                        ],
                        connector_markup(new.connectors),
                    )?;
                }
            }
            if old.totals != new.totals {
                replace(
                    edits,
                    xml,
                    layout,
                    "subtotals",
                    &["extLst"],
                    total_markup(&new.totals),
                )?;
            }
        } else {
            let markup = format!(
                r#"<cx:layoutPr xmlns:cx="{CX}">{}{}</cx:layoutPr>"#,
                connector_markup(new.connectors),
                total_markup(&new.totals)
            );
            replace(
                edits,
                xml,
                series,
                "layoutPr",
                &["axisId", "extLst"],
                markup,
            )?;
        }
    }
    if before.legend != after.legend || before.legend_overlay != after.legend_overlay {
        if let (Some(legend), Some(position)) = (child(chart, "legend"), legend_position(after)) {
            crate::pptx::patch_attributes(
                legend,
                xml,
                [
                    ("pos", Some(position.into())),
                    ("overlay", Some(u8::from(after.legend_overlay).to_string())),
                ],
                &mut edits.spans,
            )?;
        } else {
            replace(
                edits,
                xml,
                chart,
                "legend",
                &["extLst"],
                legend_markup(after),
            )?;
        }
    }
    let (category, value) = axes(plot);
    if old.gap_width != new.gap_width {
        let scale = category
            .and_then(|node| child(node, "catScaling"))
            .context("缺少瀑布图类别轴")?;
        crate::pptx::patch_attributes(
            scale,
            xml,
            [("gapWidth", Some(new.gap_width.to_string()))],
            &mut edits.spans,
        )?;
    }
    let before_units = scalars(before);
    let after_units = scalars(after);
    if before_units != after_units {
        let scale = value
            .and_then(|node| child(node, "valScaling"))
            .context("缺少瀑布图值轴")?;
        let updates =
            before_units
                .into_iter()
                .zip(after_units)
                .filter_map(|((_, old), (key, new))| {
                    (old != new).then(|| (key, new.map(|value| value.to_string())))
                });
        crate::pptx::patch_attributes(scale, xml, updates, &mut edits.spans)?;
    }
    for (axis, name, old, new, following) in [
        (
            category,
            "tickLabels",
            old.category_labels,
            new.category_labels,
            &["numFmt", "spPr", "txPr", "units", "extLst"][..],
        ),
        (
            value,
            "majorGridlines",
            before.gridlines,
            after.gridlines,
            &[
                "minorGridlines",
                "majorTickMarks",
                "minorTickMarks",
                "tickLabels",
                "numFmt",
                "spPr",
                "txPr",
                "units",
                "extLst",
            ][..],
        ),
        (
            value,
            "minorGridlines",
            before.minor_gridlines,
            after.minor_gridlines,
            &[
                "majorTickMarks",
                "minorTickMarks",
                "tickLabels",
                "numFmt",
                "spPr",
                "txPr",
                "units",
                "extLst",
            ][..],
        ),
        (
            value,
            "tickLabels",
            old.value_labels,
            new.value_labels,
            &["numFmt", "spPr", "txPr", "units", "extLst"][..],
        ),
    ] {
        if old != new {
            let markup = if new {
                format!(r#"<cx:{name} xmlns:cx="{CX}"/>"#)
            } else {
                String::new()
            };
            replace(
                edits,
                xml,
                axis.context("缺少瀑布图坐标轴")?,
                name,
                following,
                markup,
            )?;
        }
    }
    Ok(())
}

pub(super) fn color_nodes<'a, 'i>(root: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    root.children().filter(|node| {
        node.tag_name().namespace() == Some(A)
            && matches!(
                node.tag_name().name(),
                "srgbClr" | "schemeClr" | "sysClr" | "scrgbClr" | "hslClr" | "prstClr"
            )
    })
}

pub(super) fn read_role_fills(
    xml: &str,
    theme: &SlideTheme,
) -> Result<BTreeMap<String, ChartFill>> {
    let doc = Document::parse(xml)?;
    let fills = color_nodes(doc.root_element())
        .zip(ROLES)
        .enumerate()
        .filter_map(|(index, (node, role))| {
            let inherited = node.has_tag_name((A, "schemeClr"))
                && node.attribute("val") == Some(format!("accent{}", index + 1).as_str())
                && node.first_element_child().is_none();
            if inherited {
                return None;
            }
            Some((
                role.into(),
                ChartFill::Paint(theme.paint_color(node, None).ok()?),
            ))
        })
        .collect();
    Ok(fills)
}

pub(super) fn role_markup(fills: &BTreeMap<String, ChartFill>, index: usize) -> String {
    if let Some(ChartFill::Paint(paint)) = fills.get(ROLES[index])
        && let Some(rgb) = &paint.color
    {
        return format!(
            r#"<a:srgbClr xmlns:a="{A}" val="{}"/>"#,
            rgb.trim_start_matches('#')
        );
    }
    format!(r#"<a:schemeClr xmlns:a="{A}" val="accent{}"/>"#, index + 1)
}

pub(super) fn update_roles(
    xml: String,
    before: &BTreeMap<String, ChartFill>,
    after: &BTreeMap<String, ChartFill>,
) -> Result<String> {
    let doc = Document::parse(&xml)?;
    let nodes: Vec<_> = color_nodes(doc.root_element()).take(3).collect();
    ensure!(nodes.len() == 3, "瀑布图颜色样式缺少三种颜色角色");
    let mut edits = XmlEdits::default();
    for (index, role) in ROLES.iter().enumerate() {
        if before.get(*role) != after.get(*role) {
            edits
                .spans
                .push((nodes[index].range(), role_markup(after, index)));
        }
    }
    Ok(edits.write(xml))
}
