use super::{Node, SlideTheme, XmlEdits, chart_ex, style};
use crate::document::{
    ChartBinMode, ChartKind, ChartStatistical, ChartStatisticalMode, ChartStyle,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};

const CX: &str = chart_ex::CX;
use chart_ex::{child, replace};

pub(super) fn defaults(kind: ChartKind) -> ChartStatistical {
    ChartStatistical {
        mode: if kind == ChartKind::Pareto {
            ChartStatisticalMode::Category
        } else {
            ChartStatisticalMode::Bins
        },
        bin_mode: ChartBinMode::Auto,
        interval_closed: "r".into(),
        bin_count: None,
        bin_width: None,
        underflow: None,
        overflow: None,
        category_source: false,
        category_labels: true,
        value_labels: true,
        line: None,
    }
}

pub(super) fn infer_mode(
    model: &mut ChartStatistical,
    kind: ChartKind,
    options: &Map<String, Value>,
) -> Result<()> {
    if let Some(mode) = options.get("statisticalMode") {
        model.mode = serde_json::from_value(mode.clone())?;
    } else if [
        "binMode",
        "binCount",
        "binWidth",
        "intervalClosed",
        "underflow",
        "overflow",
    ]
    .iter()
    .any(|key| options.contains_key(*key))
    {
        model.mode = ChartStatisticalMode::Bins;
    }
    ensure!(
        model.mode == ChartStatisticalMode::Bins || kind == ChartKind::Pareto,
        "只有帕累托图支持按类别聚合"
    );
    Ok(())
}

pub(super) fn axis<'a, 'i>(
    plot: Node<'a, 'i>,
    scaling: &str,
    preferred: &str,
) -> Option<Node<'a, 'i>> {
    let mut candidates = plot
        .children()
        .filter(|node| node.has_tag_name((CX, "axis")) && child(*node, scaling).is_some());
    let first = candidates.next()?;
    std::iter::once(first)
        .chain(candidates)
        .find(|node| node.attribute("id") == Some(preferred))
        .or(Some(first))
}

pub(super) fn number(node: Option<Node<'_, '_>>, key: &str) -> Option<f64> {
    node?
        .attribute(key)?
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
}

fn flag(node: Node<'_, '_>, key: &str) -> bool {
    matches!(node.attribute(key), Some("1" | "true"))
}

pub(super) fn read_axes(style: &mut ChartStyle, plot: Node<'_, '_>) -> (bool, bool) {
    let category = axis(plot, "catScaling", "0");
    let value = axis(plot, "valScaling", "1");
    let shown =
        |axis: Option<Node<'_, '_>>| axis.and_then(|node| child(node, "tickLabels")).is_some();
    style.axes.category_hidden = category.is_some_and(|node| flag(node, "hidden"));
    style.axes.value_hidden = value.is_some_and(|node| flag(node, "hidden"));
    let scale = value.and_then(|node| child(node, "valScaling"));
    style.bounds = [number(scale, "min"), number(scale, "max")];
    style.major_unit = number(scale, "majorUnit");
    style.minor_unit = number(scale, "minorUnit");
    style.gridlines = value
        .and_then(|node| child(node, "majorGridlines"))
        .is_some();
    style.minor_gridlines = value
        .and_then(|node| child(node, "minorGridlines"))
        .is_some();
    (shown(category), shown(value))
}

pub(super) fn read(
    kind: ChartKind,
    style: &mut ChartStyle,
    chart: Node<'_, '_>,
    plot: Node<'_, '_>,
    series: Node<'_, '_>,
    companion: Option<Node<'_, '_>>,
    category_source: bool,
    theme: &SlideTheme,
) {
    let mut model = defaults(kind);
    let layout = child(series, "layoutPr");
    if let Some(binning) = layout.and_then(|node| child(node, "binning")) {
        model.mode = ChartStatisticalMode::Bins;
        let setting =
            |name| child(binning, name).and_then(|node| node.attribute("val").or(node.text()));
        model.bin_count = setting("binCount").and_then(|value| value.parse().ok());
        model.bin_width = setting("binSize")
            .and_then(|value| value.parse::<f64>().ok())
            .filter(|n| n.is_finite());
        model.bin_mode = if model.bin_count.is_some() {
            ChartBinMode::Count
        } else if model.bin_width.is_some() {
            ChartBinMode::Width
        } else {
            ChartBinMode::Auto
        };
        if binning.attribute("intervalClosed") == Some("l") {
            model.interval_closed = "l".into();
        }
        model.underflow = number(Some(binning), "underflow");
        model.overflow = number(Some(binning), "overflow");
    } else if kind == ChartKind::Pareto {
        model.mode = ChartStatisticalMode::Category;
    }
    model.category_source = category_source;
    (model.category_labels, model.value_labels) = read_axes(style, plot);
    model.line = companion
        .and_then(|node| child(node, "spPr"))
        .and_then(|node| style::drawing(node, "ln"))
        .map(|line| crate::pptx::text_outline::read(line, theme, true));
    chart_ex::read_legend(style, chart);
    style.statistical = Some(Box::new(model));
}

pub(super) fn edit(
    kind: ChartKind,
    style: &mut ChartStyle,
    options: &mut Map<String, Value>,
) -> Result<()> {
    let model = style.statistical.as_mut().context("缺少统计图设置")?;
    infer_mode(model, kind, options)?;
    edit_settings(model, options)?;
    let mut line = Map::new();
    for (key, name) in [
        ("paretoLineColor", "color"),
        ("paretoLineWidth", "width"),
        ("paretoLineDash", "dash"),
    ] {
        if let Some(value) = options.remove(key) {
            line.insert(name.into(), value);
        }
    }
    if !line.is_empty() {
        ensure!(kind == ChartKind::Pareto, "只有帕累托图支持累计线");
        if line.get("color").and_then(Value::as_str) == Some("auto") {
            line.insert("color".into(), Value::Null);
        }
        model.line = style::gridlines::edit_outline(model.line.take(), Value::Object(line))?;
    }
    for (key, target) in [
        ("statisticalCategoryLabels", &mut model.category_labels),
        ("statisticalValueLabels", &mut model.value_labels),
    ] {
        if let Some(value) = options.remove(key) {
            *target = serde_json::from_value(value)?;
        }
    }
    edit_axes(style, options)?;
    chart_ex::edit_legend(style, options)
}

pub(super) fn edit_axes(style: &mut ChartStyle, options: &mut Map<String, Value>) -> Result<()> {
    for (key, target) in [
        ("gridlines", &mut style.gridlines),
        ("minorGridlines", &mut style.minor_gridlines),
    ] {
        if let Some(value) = options.remove(key) {
            *target = serde_json::from_value(value)?;
        }
    }
    for (key, hidden) in [
        ("categoryAxisVisible", &mut style.axes.category_hidden),
        ("valueAxisVisible", &mut style.axes.value_hidden),
    ] {
        if let Some(value) = options.remove(key) {
            *hidden = !serde_json::from_value::<bool>(value)?;
        }
    }
    let [min, max] = &mut style.bounds;
    for (key, target) in [
        ("axisMin", min),
        ("axisMax", max),
        ("majorUnit", &mut style.major_unit),
        ("minorUnit", &mut style.minor_unit),
    ] {
        if let Some(value) = options.remove(key) {
            *target = serde_json::from_value(value)?;
        }
    }
    ensure!(
        !matches!(style.bounds, [Some(min), Some(max)] if min >= max)
            && [style.major_unit, style.minor_unit]
                .into_iter()
                .flatten()
                .all(|value| value > 0.),
        "统计图坐标轴范围或刻度无效"
    );
    Ok(())
}

fn edit_settings(model: &mut ChartStatistical, options: &mut Map<String, Value>) -> Result<()> {
    options.remove("statisticalMode");
    let mode: Option<ChartBinMode> = options
        .remove("binMode")
        .map(serde_json::from_value)
        .transpose()?;
    let count: Option<Option<u32>> = options
        .remove("binCount")
        .map(serde_json::from_value)
        .transpose()?;
    let width: Option<Option<f64>> = options
        .remove("binWidth")
        .map(serde_json::from_value)
        .transpose()?;
    ensure!(
        !(count.flatten().is_some() && width.flatten().is_some()),
        "分箱数量和宽度不能同时设置"
    );
    let mode = mode.or_else(|| {
        if count.is_some() {
            Some(
                count
                    .flatten()
                    .map_or(ChartBinMode::Auto, |_| ChartBinMode::Count),
            )
        } else {
            width.map(|value| value.map_or(ChartBinMode::Auto, |_| ChartBinMode::Width))
        }
    });
    let interval = options.remove("intervalClosed");
    let underflow = options.remove("underflow");
    let overflow = options.remove("overflow");
    if model.mode == ChartStatisticalMode::Category {
        ensure!(model.category_source, "按类别聚合需要原始类别数据");
        ensure!(
            mode.is_none() && interval.is_none() && underflow.is_none() && overflow.is_none(),
            "按类别聚合不使用分箱设置"
        );
        model.bin_count = None;
        model.bin_width = None;
        model.underflow = None;
        model.overflow = None;
        model.interval_closed = "r".into();
        model.bin_mode = ChartBinMode::Auto;
        return Ok(());
    }
    if let Some(mode) = mode {
        model.bin_mode = mode;
    }
    model.bin_count = if model.bin_mode == ChartBinMode::Count {
        let value = count
            .unwrap_or(model.bin_count)
            .context("分箱数量模式需要数量")?;
        ensure!((1..=10000).contains(&value), "分箱数量须在 1 到 10000 之间");
        Some(value)
    } else {
        ensure!(count.flatten().is_none(), "分箱数量须与数量模式一致");
        None
    };
    model.bin_width = if model.bin_mode == ChartBinMode::Width {
        let value = width
            .unwrap_or(model.bin_width)
            .context("分箱宽度模式需要宽度")?;
        ensure!(value > 0. && value.is_finite(), "分箱宽度须为有限正数");
        Some(value)
    } else {
        ensure!(width.flatten().is_none(), "分箱宽度须与宽度模式一致");
        None
    };
    if let Some(interval) = interval {
        let value = interval.as_str().context("无效分箱区间边界")?;
        ensure!(matches!(value, "l" | "r"), "分箱区间边界须为 l 或 r");
        model.interval_closed = value.into();
    }
    if let Some(underflow) = underflow {
        model.underflow = serde_json::from_value(underflow)?;
    }
    if let Some(overflow) = overflow {
        model.overflow = serde_json::from_value(overflow)?;
    }
    ensure!(
        !matches!((model.underflow, model.overflow), (Some(min), Some(max)) if min >= max),
        "分箱下溢阈值须小于上溢阈值"
    );
    Ok(())
}

fn binning(
    model: &ChartStatistical,
    original: Option<(Node<'_, '_>, &ChartStatistical)>,
) -> String {
    if model.mode == ChartStatisticalMode::Category {
        return format!(r#"<cx:aggregation xmlns:cx="{CX}"/>"#);
    }
    let attr = |key, value: Option<f64>, previous: fn(&ChartStatistical) -> Option<f64>| {
        value
            .map(|value| value.to_string())
            .or_else(|| {
                let (node, old) = original?;
                (previous(old).is_none() && node.attribute(key) == Some("auto"))
                    .then(|| "auto".into())
            })
            .map_or_else(String::new, |value| format!(r#" {key}="{value}""#))
    };
    let interval = &model.interval_closed;
    let underflow = attr("underflow", model.underflow, |model| model.underflow);
    let overflow = attr("overflow", model.overflow, |model| model.overflow);
    // PowerPoint expects the val attribute for explicit bins, including on its own ChartEx parts.
    let size = match model.bin_mode {
        ChartBinMode::Auto => String::new(),
        ChartBinMode::Count => model
            .bin_count
            .map(|n| format!(r#"<cx:binCount val="{n}"/>"#))
            .unwrap_or_default(),
        ChartBinMode::Width => model
            .bin_width
            .map(|n| format!(r#"<cx:binSize val="{n}"/>"#))
            .unwrap_or_default(),
    };
    format!(
        r#"<cx:binning xmlns:cx="{CX}" intervalClosed="{interval}"{underflow}{overflow}>{size}</cx:binning>"#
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

pub(super) fn markup(kind: ChartKind, style: &ChartStyle) -> (String, String, String) {
    let model = style.statistical.as_ref().expect("统计图设置");
    let layout = format!("<cx:layoutPr>{}</cx:layoutPr>", binning(model, None));
    let mut axes = axes_markup(style, 0., model.category_labels, model.value_labels);
    if kind == ChartKind::Pareto {
        axes.push_str(r#"<cx:axis id="2"><cx:valScaling min="0" max="1"/><cx:units unit="percentage"/><cx:tickLabels/></cx:axis>"#);
    }
    (layout, axes, chart_ex::legend_markup(style))
}

pub(super) fn axes_markup(
    style: &ChartStyle,
    gap: f64,
    category_labels: bool,
    value_labels: bool,
) -> String {
    let tag = |name, enabled| {
        if enabled {
            format!("<cx:{name}/>")
        } else {
            String::new()
        }
    };
    let hidden = |value| if value { r#" hidden="1""# } else { "" };
    let attr: String = scalars(style)
        .into_iter()
        .filter_map(|(key, value)| value.map(|value| format!(r#" {key}="{value}""#)))
        .collect();
    format!(
        r#"<cx:axis id="0"{}><cx:catScaling gapWidth="{gap}"/>{}</cx:axis><cx:axis id="1"{}><cx:valScaling{attr}/>{}{}{}</cx:axis>"#,
        hidden(style.axes.category_hidden),
        tag("tickLabels", category_labels),
        hidden(style.axes.value_hidden),
        tag("majorGridlines", style.gridlines),
        tag("minorGridlines", style.minor_gridlines),
        tag("tickLabels", value_labels)
    )
}

pub(super) fn companion(style: &ChartStyle) -> Result<String> {
    let line = style
        .statistical
        .as_ref()
        .and_then(|model| model.line.as_ref())
        .map(style::gridlines::line_xml)
        .transpose()?
        .map(|line| format!("<cx:spPr>{line}</cx:spPr>"))
        .unwrap_or_default();
    let id = uuid::Uuid::new_v4()
        .hyphenated()
        .to_string()
        .to_ascii_uppercase();
    Ok(format!(
        r#"<cx:series layoutId="paretoLine" ownerIdx="0" uniqueId="{{{id}}}">{line}<cx:axisId val="2"/></cx:series>"#
    ))
}

pub(super) fn update(
    edits: &mut XmlEdits,
    xml: &str,
    chart: Node<'_, '_>,
    plot: Node<'_, '_>,
    series: Node<'_, '_>,
    companion: Option<Node<'_, '_>>,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<()> {
    let old = before.statistical.as_deref().context("缺少原统计图设置")?;
    let next = after.statistical.as_ref().context("缺少统计图设置")?;
    if (
        old.mode,
        old.bin_mode,
        old.bin_count,
        old.bin_width,
        old.interval_closed.as_str(),
        old.underflow,
        old.overflow,
    ) != (
        next.mode,
        next.bin_mode,
        next.bin_count,
        next.bin_width,
        next.interval_closed.as_str(),
        next.underflow,
        next.overflow,
    ) {
        let layout = child(series, "layoutPr");
        let original = layout
            .and_then(|node| child(node, "binning"))
            .map(|node| (node, old));
        let markup = binning(next, original);
        if let Some(layout) = layout {
            let name = if child(layout, "aggregation").is_some() {
                "aggregation"
            } else {
                "binning"
            };
            replace(
                edits,
                xml,
                layout,
                name,
                &["geography", "statistics", "subtotals", "extLst"],
                markup,
            )?;
        } else {
            replace(
                edits,
                xml,
                series,
                "layoutPr",
                &["axisId", "extLst"],
                format!(r#"<cx:layoutPr xmlns:cx="{CX}">{markup}</cx:layoutPr>"#),
            )?;
        }
    }
    if old.line != next.line {
        let line_series = companion.context("缺少帕累托累计线")?;
        let line = next
            .line
            .as_ref()
            .map(style::gridlines::line_xml)
            .transpose()?
            .unwrap_or_default();
        if let Some(properties) = child(line_series, "spPr") {
            chart_ex::update_outline(edits, xml, properties, line)?;
        } else if !line.is_empty() {
            replace(
                edits,
                xml,
                line_series,
                "spPr",
                &[
                    "valueColors",
                    "valueColorPositions",
                    "dataPt",
                    "dataLabels",
                    "dataId",
                    "layoutPr",
                    "axisId",
                    "extLst",
                ],
                format!(r#"<cx:spPr xmlns:cx="{CX}">{line}</cx:spPr>"#),
            )?;
        }
    }
    update_axes(
        edits,
        xml,
        plot,
        before,
        after,
        [old.category_labels, old.value_labels],
        [next.category_labels, next.value_labels],
    )?;
    chart_ex::update_legend(edits, xml, chart, before, after)
}

pub(super) fn update_axes(
    edits: &mut XmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    before: &ChartStyle,
    after: &ChartStyle,
    previous: [bool; 2],
    labels: [bool; 2],
) -> Result<()> {
    let category = axis(plot, "catScaling", "0");
    let value = axis(plot, "valScaling", "1");
    for (axis, old, next) in [
        (
            category,
            before.axes.category_hidden,
            after.axes.category_hidden,
        ),
        (value, before.axes.value_hidden, after.axes.value_hidden),
    ] {
        if old != next {
            crate::pptx::patch_attributes(
                axis.context("统计图缺少坐标轴")?,
                xml,
                [("hidden", next.then(|| "1".into()))],
                &mut edits.spans,
            )?;
        }
    }
    let updates: Vec<_> = scalars(before)
        .into_iter()
        .zip(scalars(after))
        .filter_map(|((_, old), (key, next))| {
            (old != next).then(|| (key, next.map(|n| n.to_string())))
        })
        .collect();
    if !updates.is_empty() {
        let scale = value
            .and_then(|node| child(node, "valScaling"))
            .context("统计图缺少数值刻度")?;
        crate::pptx::patch_attributes(scale, xml, updates, &mut edits.spans)?;
    }
    let ordered = [
        "majorGridlines",
        "minorGridlines",
        "majorTickMarks",
        "minorTickMarks",
        "tickLabels",
        "numFmt",
        "spPr",
        "txPr",
        "units",
        "extLst",
    ];
    for (axis, index, was, enabled) in [
        (value, 0, before.gridlines, after.gridlines),
        (value, 1, before.minor_gridlines, after.minor_gridlines),
        (value, 4, previous[1], labels[1]),
        (category, 4, previous[0], labels[0]),
    ] {
        if was != enabled {
            let name = ordered[index];
            let markup = if enabled {
                format!(r#"<cx:{name} xmlns:cx="{CX}"/>"#)
            } else {
                String::new()
            };
            replace(
                edits,
                xml,
                axis.context("统计图缺少坐标轴")?,
                name,
                &ordered[index + 1..],
                markup,
            )?;
        }
    }
    Ok(())
}

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let key = key.to_ascii_lowercase();
    let name = match key.as_str() {
        "statisticalmode" => "statisticalMode",
        "binmode" => "binMode",
        "bincount" => "binCount",
        "binwidth" | "binsize" => "binWidth",
        "intervalclosed" => "intervalClosed",
        "underflow" => "underflow",
        "overflow" => "overflow",
        "statisticalcategorylabels" => "statisticalCategoryLabels",
        "statisticalvaluelabels" => "statisticalValueLabels",
        "paretolinecolor" => "paretoLineColor",
        "paretolinewidth" => "paretoLineWidth",
        "paretolinedash" => "paretoLineDash",
        _ => return Ok(false),
    };
    let parsed = match name {
        "binCount" if value != "auto" => json!(value.parse::<u32>()?),
        "binWidth" | "underflow" | "overflow" | "paretoLineWidth" if value != "auto" => {
            let value: f64 = value.strip_suffix("pt").unwrap_or(value).parse()?;
            ensure!(value.is_finite(), "统计图数值须为有限数值");
            json!(value)
        }
        "binCount" | "binWidth" | "underflow" | "overflow" | "paretoLineWidth"
        | "paretoLineColor"
            if value == "auto" =>
        {
            Value::Null
        }
        "statisticalCategoryLabels" | "statisticalValueLabels" => json!(value.parse::<bool>()?),
        "intervalClosed" if value.eq_ignore_ascii_case("left") => json!("l"),
        "intervalClosed" if value.eq_ignore_ascii_case("right") => json!("r"),
        _ => json!(value),
    };
    ensure!(
        patch.insert(name.into(), parsed).is_none(),
        "统计图属性重复"
    );
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::document::ChartSeries;
    use crate::pptx::chart::{ChartEdit, ChartRequest, Document};

    #[test]
    fn statistical_histogram_saves_native_bins_without_replacing_samples() -> Result<()> {
        let original = ChartRequest {
            kind: ChartKind::Histogram,
            data: ChartEdit {
                data: Some(vec![ChartSeries {
                    name: "Observations".into(),
                    values: vec![Some(-5.), Some(0.), None, Some(5.), Some(10.)],
                }]),
                ..Default::default()
            },
            statistical_options: serde_json::from_value(json!({
                "binWidth": 5, "intervalClosed": "l", "underflow": -5, "overflow": 10,
            }))?,
            ..Default::default()
        }
        .model()?
        .model;
        let xml = chart_ex::author(&original)?;
        assert!(xml.contains(r#"<cx:binSize val="5"/>"#) && !xml.contains("<cx:strDim"));
        assert!(xml.contains("Sheet1!$A$2:$A$6"));
        let theme = SlideTheme::default();
        let root = Document::parse(&xml)?;
        let opened = chart_ex::read(root.root_element(), &theme)?;
        assert_eq!(opened.kind, ChartKind::Histogram);
        assert_eq!(opened.data, original.data);
        assert!(opened.implicit_categories);
        let changed = chart_ex::edit_style(
            opened.kind,
            &opened.style,
            &opened.data,
            serde_json::from_value(json!({"binCount":4, "overflow":null, "majorUnit":2}))?,
        )?;
        let patched = chart_ex::update_style(xml, &opened.style, &changed)?;
        assert!(patched.contains(r#"<cx:binCount val="4"/>"#) && !patched.contains("overflow="));
        let updated = Document::parse(&patched)?;
        let readback = chart_ex::read(updated.root_element(), &theme)?;
        assert_eq!(readback.style.statistical, changed.statistical);
        assert_eq!(readback.style.major_unit, Some(2.));
        assert_eq!(readback.data, opened.data);
        let mut edited = readback.data.clone();
        edited.series[0].values[2] = Some(4.);
        let workbook = chart_ex::plan_data(&patched, updated.root_element(), &edited)?;
        assert!(!workbook.cells.is_empty());
        let with_sample = workbook.edits.write(patched);
        let updated = Document::parse(&with_sample)?;
        assert_eq!(chart_ex::read(updated.root_element(), &theme)?.data, edited);
        Ok(())
    }

    #[test]
    fn statistical_pareto_keeps_duplicates_and_native_derived_companion() -> Result<()> {
        let original = ChartRequest {
            kind: ChartKind::Pareto,
            data: ChartEdit {
                categories: Some(vec!["Alpha".into(), "Beta".into(), "Alpha".into()]),
                data: Some(vec![ChartSeries {
                    name: "Observations".into(),
                    values: vec![Some(7.), Some(13.), Some(-3.)],
                }]),
                ..Default::default()
            },
            statistical_options: serde_json::from_value(json!({
                "paretoLineColor":"B754A7", "paretoLineDash":"dash", "paretoLineWidth":2.5,
            }))?,
            ..Default::default()
        }
        .model()?
        .model;
        let xml = chart_ex::author(&original)?;
        assert!(xml.contains(r#"layoutId="paretoLine" ownerIdx="0""#));
        assert!(xml.contains(r#"<cx:axisId val="2"/>"#));
        assert_eq!(xml.matches("<cx:dataId").count(), 1);
        let theme = SlideTheme::default();
        let root = Document::parse(&xml)?;
        let opened = chart_ex::read(root.root_element(), &theme)?;
        assert_eq!(opened.kind, ChartKind::Pareto);
        assert_eq!(opened.data, original.data);
        let model = opened.style.statistical.as_ref().unwrap();
        assert_eq!(model.mode, ChartStatisticalMode::Category);
        assert_eq!(model.line.as_ref().unwrap().width, Some(31750));
        let changed = chart_ex::edit_style(
            opened.kind,
            &opened.style,
            &opened.data,
            serde_json::from_value(
                json!({"statisticalMode":"bins", "binCount":3, "paretoLineColor":"366B99"}),
            )?,
        )?;
        let patched = chart_ex::update_style(xml, &opened.style, &changed)?;
        assert!(!patched.contains("<cx:aggregation"));
        let updated = Document::parse(&patched)?;
        let readback = chart_ex::read(updated.root_element(), &theme)?;
        assert_eq!(readback.style.statistical, changed.statistical);
        assert_eq!(readback.data, opened.data);
        Ok(())
    }
}
