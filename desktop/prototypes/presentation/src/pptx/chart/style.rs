use super::xml_edit::XmlEdits as ChartXmlEdits;
use super::{C, author, child, legend_index, line_groups, ordered_series, plain_text, plot};
use crate::{
    document::{
        ChartBubble, ChartCombination, ChartData, ChartFill, ChartKind, ChartLabelGroup,
        ChartLineDash, ChartLineStyle, ChartNumberFormat, ChartStyle, LineDash, Paint, PatternFill,
        RunOutline, normalize_dash_pattern,
    },
    pptx::{Document, Node, insert, text_rgb, text_span},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const STROKE_TAIL: &[&str] = &["effectLst", "effectDag", "scene3d", "sp3d", "extLst"];
const LINE_GUIDES: [&str; 2] = ["dropLines", "hiLowLines"];
const LINE_GUIDE_STROKES: [&str; 2] = ["dropLineStroke", "hiLowLineStroke"];
pub(crate) mod axes;
pub(crate) mod bar_3d;
pub(super) mod bar_borders;
pub(crate) use bar_borders::cli_property as series_border_property;
pub(crate) mod bar_points;
pub(super) mod bubbles;
pub(crate) mod color_rule;
pub(crate) mod data_table;
pub(crate) mod error_bars;
pub(crate) mod gridlines;
pub(crate) mod labels;
pub(crate) mod layout;
pub(super) mod point_markers;
pub(crate) mod radial;
pub(crate) mod reference_lines;
pub(crate) mod secondary;
pub(crate) mod series_shadows;
pub(crate) mod text;
pub(crate) mod text_effects;
pub(crate) mod trendlines;
pub(crate) mod typography;
pub(crate) mod up_down;

pub(super) fn drawing<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|node| node.has_tag_name((A, name)))
}

fn read_number_format(parent: Node<'_, '_>) -> Option<ChartNumberFormat> {
    let format = child(parent, "numFmt")?;
    Some(ChartNumberFormat {
        code: format.attribute("formatCode")?.into(),
        source_linked: !matches!(
            format.attribute("sourceLinked"),
            Some("0" | "false" | "off")
        ),
    })
}

fn number_format_markup(format: &ChartNumberFormat) -> String {
    let code = insert::escape(&format.code)
        .replace('\n', "&#10;")
        .replace('\t', "&#9;");
    let linked = u8::from(format.source_linked);
    format!(r#"<c:numFmt xmlns:c="{C}" formatCode="{code}" sourceLinked="{linked}"/>"#)
}

pub(crate) fn legend_position(value: &str) -> Result<Option<String>> {
    let position = match value {
        "bottom" | "b" | "true" => Some("b"),
        "top" | "t" => Some("t"),
        "left" | "l" => Some("l"),
        "right" | "r" => Some("r"),
        "topRight" | "tr" => Some("tr"),
        "none" | "false" => None,
        _ => anyhow::bail!("无法识别图例位置"),
    };
    Ok(position.map(str::to_owned))
}

pub(crate) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    if bar_3d::cli_property(patch, key, value)? {
        return Ok(true);
    }
    if layout::title_cli(patch, key, value)? {
        return Ok(true);
    }
    if color_rule::cli(patch, key, value)? {
        return Ok(true);
    }
    if error_bars::cli(patch, key, value)? {
        return Ok(true);
    }
    if trendlines::cli(patch, key, value)? {
        return Ok(true);
    }
    if reference_lines::cli(patch, key, value)? {
        return Ok(true);
    }
    if data_table::cli(patch, key, value)? {
        return Ok(true);
    }
    if bar_borders::cli_property(patch, key, value)? {
        return Ok(true);
    }
    if bar_points::cli_property(patch, key, value)? {
        return Ok(true);
    }
    if let Some(slot) = series_fill_slot(key)? {
        let changes = patch.entry("areaFillEdits").or_insert_with(|| json!({}));
        insert_series_fill(
            changes.as_object_mut().context("图表系列填充无效")?,
            slot,
            value,
        )?;
        return Ok(true);
    }
    if text::title_font_property(patch, key, value)? || text::cli_run_property(patch, key, value)? {
        return Ok(true);
    }
    if text_effects::cli_property(patch, key, value) {
        return Ok(true);
    }
    if series_shadows::cli_property(patch, key, value)? {
        return Ok(true);
    }
    if let Some((index, property)) = key
        .strip_prefix("series")
        .and_then(|key| key.split_once('.'))
        && matches!(property, "axis" | "type")
    {
        let index = index.parse::<usize>().context("折线系列编号无效")?;
        let changes = patch
            .entry(if property == "axis" {
                "seriesAxes"
            } else {
                "seriesTypes"
            })
            .or_insert_with(|| json!({}));
        let changes = changes.as_object_mut().context("折线坐标轴设置无效")?;
        ensure!(
            changes.insert(index.to_string(), json!(value)).is_none(),
            "折线坐标轴设置重复"
        );
        return Ok(true);
    }
    let mut secondary = Map::new();
    if secondary::cli_property(&mut secondary, key, value)? {
        let edits = patch
            .entry("secondaryAxisEdits")
            .or_insert_with(|| Value::Object(Map::new()))
            .as_object_mut()
            .context("次坐标轴设置无效")?;
        for (key, value) in secondary {
            ensure!(edits.insert(key, value).is_none(), "次坐标轴设置重复");
        }
        return Ok(true);
    }
    if bubble_cli_property(patch, key, value)? {
        return Ok(true);
    }
    if up_down::cli_property(patch, key, value)? {
        return Ok(true);
    }
    if line_cli_property(patch, key, value)? {
        return Ok(true);
    }
    if labels::cli_property(patch, key, value)? {
        return Ok(true);
    }
    if axes::cli_property(patch, key, value)? {
        return Ok(true);
    }
    if gridlines::cli_property(patch, key, value)? {
        return Ok(true);
    }
    if key.eq_ignore_ascii_case("grouping") {
        let grouping = match value.to_ascii_lowercase().as_str() {
            "clustered" => "clustered",
            "standard" => "standard",
            "stacked" => "stacked",
            "percentstacked" => "percentStacked",
            _ => anyhow::bail!("未知图表堆积方式"),
        };
        ensure!(
            patch.insert("grouping".into(), json!(grouping)).is_none(),
            "图表堆积方式重复"
        );
        return Ok(true);
    }
    if key.eq_ignore_ascii_case("chartType") {
        let value = value.to_ascii_lowercase();
        if matches!(value.as_str(), "pieofpie" | "barofpie") {
            return radial::cli_property(patch, "splitPieKind", &value);
        }
        let key = match value.as_str() {
            "column" | "bar" => "barDirection",
            "pie" | "doughnut" => "radialKind",
            "radar" | "radarmarker" | "radarfilled" => "radarKind",
            _ => anyhow::bail!("支持切换柱形图、条形图、饼图、圆环图和雷达图样式"),
        };
        ensure!(
            patch.insert(key.into(), json!(value)).is_none(),
            "图表类型重复"
        );
        return Ok(true);
    }
    if super::hierarchy::cli(patch, key, value)?
        || super::waterfall::cli(patch, key, value)?
        || super::statistical::cli(patch, key, value)?
        || super::box_whisker::cli(patch, key, value)?
        || super::chart_ex::cli(patch, key, value)?
        || radial::cli_property(patch, key, value)?
    {
        return Ok(true);
    }
    let optional_number = |text: &str| -> Result<Value> {
        if matches!(text, "" | "auto" | "none") {
            return Ok(Value::Null);
        }
        let value: f64 = text.parse()?;
        ensure!(value.is_finite(), "图表样式需要有限数值");
        Ok(json!(value))
    };
    let (key, value) = match key {
        "title" => ("title", json!(value)),
        "titleOverlay" | "titleoverlay" | "title.overlay" => {
            ("titleOverlay", json!(value.parse::<bool>()?))
        }
        "lineAxis" => ("lineAxis", json!(value)),
        "legend" => ("legend", json!(legend_position(value)?)),
        "legendFont" | "legendfont" | "legend.font" => ("legendFont", typography::from_cli(value)?),
        "legendOverlay" | "legend.overlay" => ("legendOverlay", json!(value.parse::<bool>()?)),
        "legendLayout" => ("legendLayout", json!(layout::from_cli(value)?)),
        "plotLayout" => ("plotLayout", json!(layout::from_cli(value)?)),
        "plotFill" | "plotAreaFill" => ("plotFill", json!(value)),
        "chartFill" | "chartAreaFill" => ("chartFill", json!(value)),
        "plotVisOnly" | "plotvisonly" | "plotVisibleOnly" | "plotvisibleonly" => {
            ("plotVisibleOnly", json!(value.parse::<bool>()?))
        }
        "roundedCorners" | "roundedcorners" => ("roundedCorners", json!(value.parse::<bool>()?)),
        "dropLines" => ("dropLines", json!(line_guide_enabled(value)?)),
        "hiLowLines" => ("hiLowLines", json!(line_guide_enabled(value)?)),
        "dropLineStroke" => ("dropLineStroke", json!(value)),
        "hiLowLineStroke" => ("hiLowLineStroke", json!(value)),
        "serlines" | "serieslines" | "serLines" | "seriesLines" => {
            ("seriesLinesEnabled", json!(line_guide_enabled(value)?))
        }
        "seriesLineStroke" | "serLineStroke" => ("seriesLineStroke", json!(value)),
        "plotBorder" | "plotborder" | "plotarea.border" => {
            ("plotBorderStyle", border_from_cli(value)?)
        }
        "chartBorder" | "chartborder" | "chartarea.border" | "chartArea.border" => {
            ("chartBorderStyle", border_from_cli(value)?)
        }
        "hiddenLegendEntries" => (
            "hiddenLegendEntries",
            json!(legend_entries_from_cli(value)?),
        ),
        "scatterStyle" => ("scatterStyle", json!(author::scatter_preset(value)?)),
        "colors" => (
            "colors",
            json!(value.split(',').map(str::trim).collect::<Vec<_>>()),
        ),
        "axisMin" | "min" => ("axisMin", optional_number(value)?),
        "axisMax" | "max" => ("axisMax", optional_number(value)?),
        "majorUnit" => ("majorUnit", optional_number(value)?),
        "minorUnit" => ("minorUnit", optional_number(value)?),
        "gapWidth" | "gapwidth" => ("gapWidth", json!(value.parse::<u16>()?)),
        "overlap" => (
            "overlap",
            if value == "auto" {
                Value::Null
            } else {
                json!(value.parse::<i16>()?)
            },
        ),
        "gridlines" | "majorGridlines" | "minorGridlines" => (
            if key == "minorGridlines" {
                "minorGridlines"
            } else {
                "gridlines"
            },
            match value {
                "none" | "false" => json!(false),
                "true" => json!(true),
                _ => anyhow::bail!("网格线属性需要 true 或 false"),
            },
        ),
        _ => return Ok(false),
    };
    ensure!(
        patch.insert(key.into(), value).is_none(),
        "图表样式 {key} 重复"
    );
    Ok(true)
}

pub(crate) fn line_cli_property(
    patch: &mut Map<String, Value>,
    key: &str,
    value: &str,
) -> Result<bool> {
    let boolean = || match value {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => anyhow::bail!("折线选项需要 true 或 false"),
    };
    let (key, value) = match key {
        "smooth" => ("smooth", json!(boolean()?)),
        "showMarker" | "showMarkers" => ("showMarkers", json!(boolean()?)),
        "markercolor" | "markerColor" | "marker.color" => ("markerColor", json!(text_rgb(value)?)),
        "markersize" | "markerSize" | "marker.size" => ("markerSize", json!(value.parse::<u8>()?)),
        "markerBorder" | "marker.border" => ("markerBorder", border_from_cli(value)?),
        "lineColor" => ("lineColor", json!(value)),
        "lineWidth" => {
            let width = if value == "auto" {
                None
            } else {
                let points = value.strip_suffix("pt").unwrap_or(value).parse::<f64>()?;
                ensure!(
                    (0. ..=1584.).contains(&points),
                    "系列线宽须在 0 到 1584 pt 之间"
                );
                Some((points * 12700.).round() as u32)
            };
            ("lineWidth", json!(width))
        }
        "lineDash" => ("lineDash", json!(LineDash::parse(value)?)),
        "lineDashPattern" => {
            let lengths = value
                .split(',')
                .map(|value| value.trim().parse::<f64>())
                .collect::<Result<Vec<_>, _>>()?;
            ensure!(
                lengths.len().is_multiple_of(2),
                "虚线长度要按线段和间隔成对填写"
            );
            let mut pattern = lengths
                .chunks_exact(2)
                .map(|pair| [pair[0], pair[1]])
                .collect::<Vec<_>>();
            normalize_dash_pattern(&mut pattern)?;
            ("lineDash", json!(pattern))
        }
        "marker" | "markers" => {
            let mut options = value.splitn(3, ':');
            let symbol = options.next().unwrap();
            let size = options.next().map(str::parse::<u8>).transpose()?;
            let color = options.next().map(text_rgb).transpose()?;
            ("marker", json!({"symbol":symbol,"size":size,"color":color}))
        }
        _ => return Ok(false),
    };
    ensure!(
        patch.insert(key.into(), value).is_none(),
        "折线样式 {key} 重复"
    );
    Ok(true)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct MarkerEdit {
    symbol: String,
    size: Option<u8>,
    color: Option<String>,
}

pub(super) fn validate_3d_line_strokes(options: &Map<String, Value>) -> Result<()> {
    ensure!(
        ![
            "marker",
            "showMarkers",
            "markerColor",
            "markerSize",
            "markerBorder",
            "smooth",
            "lineStyles"
        ]
        .iter()
        .any(|key| options.contains_key(*key)),
        "三维折线图不使用二维标记或平滑曲线"
    );
    Ok(())
}

pub(super) fn edit_lines(
    lines: &mut [ChartLineStyle],
    options: &mut Map<String, Value>,
) -> Result<()> {
    let marker: Option<MarkerEdit> = options
        .remove("marker")
        .map(serde_json::from_value)
        .transpose()?;
    let smooth: Option<bool> = options
        .remove("smooth")
        .map(serde_json::from_value)
        .transpose()?;
    let show: Option<bool> = options
        .remove("showMarkers")
        .map(serde_json::from_value)
        .transpose()?;
    let color: Option<String> = options
        .remove("markerColor")
        .map(serde_json::from_value)
        .transpose()?;
    let size: Option<u8> = options
        .remove("markerSize")
        .map(serde_json::from_value)
        .transpose()?;
    let series = options.remove("lineStyles");
    let border = options.remove("markerBorder");
    let dash: Option<ChartLineDash> = options
        .remove("lineDash")
        .map(serde_json::from_value)
        .transpose()?;
    let width = options
        .remove("lineWidth")
        .map(serde_json::from_value::<Option<u32>>)
        .transpose()?;
    if marker.is_none()
        && smooth.is_none()
        && show.is_none()
        && color.is_none()
        && size.is_none()
        && series.is_none()
        && border.is_none()
        && width.is_none()
        && dash.is_none()
    {
        return Ok(());
    }
    ensure!(!lines.is_empty(), "标记选项适用于折线图和轮廓雷达图");
    ensure!(
        marker
            .as_ref()
            .is_none_or(|marker| marker.symbol != "picture"),
        "图片标记须来自原文稿"
    );
    if let Some(series) = series {
        let items: Vec<ChartLineStyle> = serde_json::from_value(series)?;
        ensure!(items.len() == lines.len(), "折线样式数量与系列不一致");
        ensure!(
            items.iter().zip(&*lines).all(
                |(edited, original)| edited.symbol != "picture" || original.symbol == "picture"
            ),
            "图片标记须来自原文稿"
        );
        for (line, mut edited) in lines.iter_mut().zip(items) {
            edited.marker_fill = if edited.color == line.color {
                line.marker_fill.take()
            } else {
                None
            };
            edited.marker_outline = line.marker_outline.take();
            *line = edited;
        }
    }
    for line in lines {
        if let Some(width) = width {
            line.width = Some(width);
        }
        if let Some(dash) = &dash {
            line.dash = Some(dash.clone());
        }
        if let Some(ChartLineDash::Custom(pattern)) = &mut line.dash {
            normalize_dash_pattern(pattern)?;
        }
        ensure!(
            line.width.flatten().is_none_or(|w| w <= 1584 * 12700),
            "系列线宽须在 0 到 1584 pt 之间"
        );
        if let Some(marker) = &marker {
            line.symbol.clone_from(&marker.symbol);
            if let Some(size) = marker.size {
                line.size = size;
            }
            if let Some(color) = &marker.color {
                line.color = Some(color.clone());
                line.marker_fill = None;
            }
        }
        match show {
            Some(false) => line.symbol = "none".into(),
            Some(true) if line.symbol == "none" => line.symbol = "auto".into(),
            _ => {}
        }
        if let Some(smooth) = smooth {
            line.smooth = smooth;
        }
        if let Some(color) = &color {
            line.color = Some(color.clone());
            line.marker_fill = None;
        }
        if let Some(size) = size {
            line.size = size;
        }
        if let Some(border) = &border {
            let border = if let Some(text) = border.as_str() {
                border_from_cli(text)?
            } else {
                border.clone()
            };
            line.marker_outline = if border.is_null() {
                None
            } else {
                gridlines::edit_outline(line.marker_outline.take(), border)?
            };
        }
        ensure!(
            matches!(
                line.symbol.as_str(),
                "auto"
                    | "circle"
                    | "diamond"
                    | "square"
                    | "triangle"
                    | "star"
                    | "x"
                    | "plus"
                    | "dash"
                    | "dot"
                    | "none"
                    | "picture"
            ),
            "无法识别图表标记形状"
        );
        ensure!(
            (2..=72).contains(&line.size),
            "标记尺寸须在 2 到 72 pt 之间"
        );
        line.color = line.color.as_deref().map(text_rgb).transpose()?;
    }
    Ok(())
}

pub(crate) fn edit(
    before: &ChartStyle,
    kind: ChartKind,
    data: &ChartData,
    input: &str,
) -> Result<ChartStyle> {
    let mut patch: Map<String, Value> = serde_json::from_str(input)?;
    if kind.is_chart_ex() {
        return super::chart_ex::edit_style(kind, before, data, patch);
    }
    ensure!(
        patch.get("plotVisibleOnly").is_none_or(Value::is_boolean),
        "可见单元格设置需要 true 或 false"
    );
    ensure!(
        before.bar_3d.is_none()
            || ![
                "overlap",
                "seriesLines",
                "seriesLinesEnabled",
                "seriesLineStroke",
                "referenceLineEdit"
            ]
            .iter()
            .any(|key| patch.contains_key(*key)),
        "三维柱条图不使用二维系列重叠、系列线或参考线"
    );
    ensure!(
        !patch.contains_key("area3D") && !patch.contains_key("line3D"),
        "请使用三维视角设置字段"
    );
    if before.area_3d.is_some() {
        bar_3d::validate_non_bar_edits(&patch)?;
        ensure!(
            !patch.contains_key("referenceLineEdit"),
            "三维面积图不使用二维参考线"
        );
    }
    if before.line_3d.is_some() {
        bar_3d::validate_non_bar_edits(&patch)?;
        validate_3d_line_strokes(&patch)?;
        ensure!(
            ![
                "grouping",
                "hiLowLines",
                "hiLowLineStroke",
                "upDownBars",
                "upDownGapWidth",
                "upBarFill",
                "downBarFill",
                "upBarBorder",
                "downBarBorder",
                "referenceLineEdit",
                "errorBarEdits",
                "xErrorBarEdits",
                "trendlineEdits",
                "trendlineLabelEdits"
            ]
            .iter()
            .any(|key| patch.contains_key(*key)),
            "三维折线图不使用二维堆积、高低线、涨跌柱、误差线、趋势线或参考线"
        );
    }
    ensure!(
        !patch.contains_key("groupingKind"),
        "请使用 grouping 设置图表堆积方式"
    );
    let source_kind = kind;
    let kind = if let Some(grouping) = patch.remove("grouping") {
        ensure!(
            before.combination.is_none(),
            "组合图的堆积方式需按系列组设置"
        );
        kind.with_grouping(grouping.as_str().context("缺少堆积方式")?)
            .context("此图表不支持所选堆积方式")?
    } else {
        kind
    };
    let kind = if let Some(direction) = patch.remove("barDirection") {
        ensure!(before.combination.is_none(), "组合图不支持调整柱条方向");
        let horizontal = match direction.as_str() {
            Some("bar") => true,
            Some("column") => false,
            _ => anyhow::bail!("柱条方向需要 column 或 bar"),
        };
        kind.with_bar_direction(horizontal)
            .context("方向切换适用于柱形图和条形图")?
    } else {
        kind
    };
    let mut radial = before.radial.clone();
    let kind = if let Some(value) = patch.remove("radialKind") {
        let radial = radial.as_mut().context("图表类型切换适用于饼图和圆环图")?;
        ensure!(
            radial.pie_projection.is_none() && radial.split_pie.is_none(),
            "三维和拆分饼图保留原生图表类型"
        );
        match value.as_str() {
            Some("pie") => {
                ensure!(
                    data.series.len() == 1,
                    "饼图仅支持一个系列，请先处理多余系列"
                );
                radial.hole_size = None;
                ChartKind::Pie
            }
            Some("doughnut") => {
                radial.hole_size.get_or_insert(50);
                ChartKind::Doughnut
            }
            _ => anyhow::bail!("图表类型需要 pie 或 doughnut"),
        }
    } else {
        kind
    };
    let kind = if let Some(value) = patch.remove("radarKind") {
        ensure!(kind.radar_style().is_some(), "雷达图样式只能用于雷达图");
        match value.as_str() {
            Some("radar") => ChartKind::Radar,
            Some("radarmarker") => ChartKind::RadarMarker,
            Some("radarfilled") => ChartKind::RadarFilled,
            _ => anyhow::bail!("未知雷达图样式"),
        }
    } else {
        kind
    };
    ensure!(
        !patch.contains_key("radarColors") && !patch.contains_key("radarStrokePaints"),
        "请使用 colors 编辑系列颜色"
    );
    let color_rule = patch.remove("colorRule");
    let title_layout = layout::edit_title(&before.title_layout, &mut patch)?;
    ensure!(!patch.contains_key("pointMarkers"), "请使用标记编辑属性");
    ensure!(!patch.contains_key("combination"), "请使用组合图样式选项");
    let mut combination = before.combination.clone();
    if let Some(value) = patch.remove("lineAxis") {
        let combination = combination.as_mut().context("折线坐标轴切换适用于组合图")?;
        ensure!(
            !combination.stock_prices,
            "成交量股票图的价格使用独立坐标轴"
        );
        ensure!(
            combination.secondary_lines.is_none(),
            "分属主次轴的折线组暂不支持整组切换"
        );
        match value.as_str() {
            Some("primary") => combination.secondary_axis = None,
            Some("secondary") => {
                if combination.secondary_axis.is_none() {
                    combination.secondary_axis = Some(secondary::new_axis(Map::new())?);
                }
            }
            _ => anyhow::bail!("折线坐标轴需要 primary 或 secondary"),
        }
    }
    let series_axes = patch.remove("seriesAxes");
    let series_types = patch.remove("seriesTypes");
    let series_lines = patch.remove("seriesLineEdits");
    let secondary_edits = patch.remove("secondaryAxisEdits");
    let column_count = combination.as_ref().map(|combo| combo.column_count);
    let mut lines = before.line_styles.clone();
    if source_kind != kind && kind.radar_style().is_some() {
        if kind == ChartKind::Radar {
            for line in &mut lines {
                line.symbol = "none".into();
            }
        } else if kind == ChartKind::RadarMarker && lines.iter().all(|line| line.symbol == "none") {
            for line in &mut lines {
                line.symbol = "auto".into();
            }
        }
    }
    let mut scatter = before.scatter.clone();
    if let Some(value) = patch.remove("scatterStyle") {
        ensure!(kind == ChartKind::Scatter, "连接样式仅适用于散点图");
        let preset = author::scatter_preset(value.as_str().context("缺少散点图样式")?)?;
        let scatter = scatter.as_mut().context("只有散点图支持散点样式")?;
        if scatter.preset != preset {
            scatter.preset = preset.into();
            scatter.connect.fill(preset != "marker");
            for line in &mut lines {
                if matches!(preset, "line" | "smooth") {
                    line.symbol = "none".into();
                } else if line.symbol == "none" {
                    line.symbol = "circle".into();
                }
                line.smooth = preset.starts_with("smooth");
            }
        }
    }
    axes::edit_scatter_axis(scatter.as_mut(), &mut patch)?;
    if let Some(combo) = &combination {
        let mut strokes: Vec<_> = lines
            .iter()
            .enumerate()
            .filter_map(|(index, line)| combo.line_index(index).is_some().then_some(line.clone()))
            .collect();
        edit_lines(&mut strokes, &mut patch)?;
        for (line, updated) in lines
            .iter_mut()
            .enumerate()
            .filter_map(|(index, line)| combo.line_index(index).is_some().then_some(line))
            .zip(strokes)
        {
            *line = updated;
        }
    } else {
        edit_lines(&mut lines, &mut patch)?;
    }
    let mut radar_outline_edits = BTreeMap::new();
    if let Some(edits) = series_lines {
        for (number, mut options) in
            serde_json::from_value::<BTreeMap<usize, Map<String, Value>>>(edits)?
        {
            if before.line_3d.is_some() {
                validate_3d_line_strokes(&options)?;
            }
            let index = number.checked_sub(1).context("图表系列编号从 1 开始")?;
            ensure!(
                combination
                    .as_ref()
                    .is_none_or(|combo| combo.line_index(index).is_some()),
                "请选择图表中的折线系列"
            );
            if let Some(color) = options.remove("lineColor") {
                ensure!(kind.radar_style().is_some(), "此属性适用于雷达图的系列描边");
                let paint = chart_fill_from_cli(color.as_str().context("系列描边颜色无效")?)?;
                let Some(ChartFill::Paint(paint)) = paint else {
                    anyhow::bail!("雷达图描边需要实色、渐变或 none");
                };
                radar_outline_edits.insert(index, paint);
            }
            let line = lines.get_mut(index).context("此图表系列没有标记样式")?;
            edit_lines(std::slice::from_mut(line), &mut options)?;
            ensure!(options.is_empty(), "无法识别系列标记样式");
        }
    }
    ensure!(
        kind.is_line()
            || column_count.is_some()
            || scatter.is_some()
            || lines.iter().all(|style| !style.smooth),
        "平滑曲线适用于折线图和散点图"
    );
    ensure!(!patch.contains_key("scatter"), "请使用散点样式字段");
    let mut data_labels = before.data_labels.clone();
    let group = patch.remove("labelGroup");
    let line_edits = patch.remove("lineLabelEdits");
    let secondary_line_edits = patch.remove("secondaryLineLabelEdits");
    let series_label_edits = patch.remove("seriesLabelEdits");
    match group.as_ref().map(Value::as_str) {
        None | Some(Some("columns")) => {
            ensure!(
                group.is_none() || column_count.is_some(),
                "标签组选项适用于组合图"
            );
            let series: Vec<_> = data
                .series
                .iter()
                .enumerate()
                .filter_map(|(index, series)| {
                    combination
                        .as_ref()
                        .is_none_or(|combo| combo.column_index(index).is_some())
                        .then_some(series)
                })
                .collect();
            let synthetic_point = radial
                .as_ref()
                .is_some_and(|radial| radial.split_pie.is_some());
            labels::edit(&mut data_labels, &series, kind, synthetic_point, &mut patch)?;
        }
        Some(Some("lines" | "secondaryLines")) => {
            let combination = combination.as_mut().context("标签组选项适用于组合图")?;
            edit_line_labels(
                combination,
                data,
                group.as_ref().and_then(Value::as_str) == Some("secondaryLines"),
                &mut patch,
            )?;
        }
        _ => anyhow::bail!("数据标签组需要 columns、lines 或 secondaryLines"),
    }
    for (options, right) in [(line_edits, false), (secondary_line_edits, true)] {
        if let Some(options) = options {
            let combination = combination.as_mut().context("折线标签组选项适用于组合图")?;
            let mut edits = serde_json::from_value(options)?;
            edit_line_labels(combination, data, right, &mut edits)?;
            ensure!(edits.is_empty(), "无法识别折线数据标签样式");
        }
    }
    if let Some(options) = series_types {
        let combination = combination
            .as_mut()
            .context("系列类型切换适用于柱形＋折线组合图")?;
        ensure!(!combination.stock_prices, "成交量股票图的系列角色固定");
        secondary::edit_series_types(combination, &mut data_labels, &mut lines, options)?;
    }
    if let Some(options) = series_axes {
        let combination = combination.as_mut().context("折线坐标轴切换适用于组合图")?;
        ensure!(
            !combination.stock_prices,
            "成交量股票图的价格使用独立坐标轴"
        );
        secondary::edit_line_assignments(combination, data.series.len(), options)?;
    }
    if let Some(edits) = series_label_edits {
        for (number, options) in
            serde_json::from_value::<BTreeMap<usize, Map<String, Value>>>(edits)?
        {
            let index = number.checked_sub(1).context("图表系列编号从 1 开始")?;
            ensure!(index < data.series.len(), "图表系列编号越界");
            let (line_group, index) = series_label_location(combination.as_ref(), index);
            let target = match (line_group, combination.as_mut()) {
                (Some(true), Some(combo)) => {
                    &mut combo
                        .secondary_lines
                        .as_mut()
                        .context("次轴折线组不完整")?
                        .labels
                }
                (Some(false), Some(combo)) => &mut combo.line_labels,
                _ => &mut data_labels,
            };
            labels::edit_series_format(target, index, options)?;
        }
    }
    if let Some(font) = patch.get("axisFont")
        && let Some(axis) = combination
            .as_mut()
            .and_then(|combo| combo.secondary_axis.as_mut())
    {
        axes::edit(
            &mut axis.axes,
            ChartKind::Line,
            &mut Map::from_iter([("axisFont".into(), font.clone())]),
        )?;
    }
    secondary::edit_visibility(combination.as_mut(), &patch, before.axis_layout.as_ref())?;
    if let Some(options) = secondary_edits {
        let combo = combination.as_mut().context("此图表没有次坐标轴")?;
        let secondary = combo
            .secondary_axis
            .as_mut()
            .context("此图表没有次坐标轴")?;
        secondary::edit(secondary, options, before.axis_layout.as_ref())?;
        ensure!(
            !combo.stock_prices || secondary.category.is_none(),
            "成交量和价格共用横轴标签"
        );
    }
    let mut chart_axes = before.axes.clone();
    ensure!(
        before.category_date_scale.is_none() || !patch.contains_key("categoryMinorTickMark"),
        "日期轴次刻度线使用 dateMinorTickMark"
    );
    ensure!(
        before.category_date_scale.is_none() || !patch.contains_key("categoryLabelSkip"),
        "标签显示间隔仅适用于文本类别轴"
    );
    axes::edit(&mut chart_axes, kind, &mut patch)?;
    if chart_axes.value_format.as_ref() == Some(&axes::default_format(kind)) {
        chart_axes.value_format = None;
    }
    let mut axis_layout = before.axis_layout.clone();
    if let Some(layout) = axis_layout.as_mut()
        && source_kind.default_blank_display() != kind.default_blank_display()
    {
        layout.blank_display = kind.default_blank_display();
    }
    axes::edit_layout(
        axis_layout.as_mut(),
        &mut chart_axes,
        scatter.as_mut(),
        kind,
        &mut patch,
    )?;
    radial::edit(radial.as_mut(), &mut patch)?;
    if let Some(radial) = radial.as_mut()
        && patch.contains_key("title")
    {
        radial.auto_title = false;
    }
    ensure!(
        !kind.is_radial()
            || [
                "axisMin",
                "axisMax",
                "bounds",
                "majorUnit",
                "gridlines",
                "minorUnit",
                "minorGridlines",
                "gapWidth"
            ]
            .iter()
            .all(|key| !patch.contains_key(*key)),
        "饼图和圆环图不使用坐标轴或柱宽间距"
    );
    let mut style = serde_json::to_value(before)?;
    let mut bar_view = before.bar_3d.clone();
    let mut area_view = before.area_3d.clone();
    let mut line_view = before.line_3d.clone();
    bar_3d::edit(
        bar_view
            .as_mut()
            .or(area_view.as_mut())
            .or(line_view.as_mut()),
        &mut patch,
        data.series.len(),
    )?;
    if let Some(view) = &mut bar_view
        && source_kind.grouping() != kind.grouping()
    {
        view.depth_series = false;
    }
    if let Some(view) = area_view.as_mut() {
        let depth_series = kind == ChartKind::Area;
        if depth_series != view.depth_series {
            view.depth_series = depth_series;
            view.series_axis_hidden = false;
            view.series_labels_hidden = false;
            view.reverse_series = false;
        }
    }
    bar_3d::edit_series_axis(area_view.as_mut().or(line_view.as_mut()), &mut patch)?;
    style["bar3D"] = json!(bar_view);
    style["area3D"] = json!(area_view);
    style["line3D"] = json!(line_view);
    ensure!(!patch.contains_key("bubble"), "请使用气泡缩放字段");
    let mut bubble = before.bubble.clone();
    edit_bubble(bubble.as_mut(), data, &mut patch)?;
    style["bubble"] = json!(bubble);
    ensure!(
        !patch.contains_key("categoryDateScale"),
        "请使用日期刻度字段"
    );
    let mut date_scale = before.category_date_scale.clone();
    axes::edit_date_axis(&mut date_scale, &mut patch)?;
    style["categoryDateScale"] = json!(date_scale);
    ensure!(!patch.contains_key("lineGuides"), "请使用折线辅助线开关");
    let guides = LINE_GUIDES.map(|key| patch.remove(key));
    let strokes = LINE_GUIDE_STROKES.map(|key| patch.remove(key));
    let stock_prices = before
        .combination
        .as_ref()
        .filter(|combo| combo.stock_prices);
    let guide_kind = if stock_prices.is_some() {
        ChartKind::Stock
    } else {
        kind
    };
    let mut lines_visible = before.line_guides.clone();
    for (index, (enabled, stroke)) in guides.into_iter().zip(strokes).enumerate() {
        let enabled = enabled
            .map(|value| value.as_bool().context("图表辅助线开关需要布尔值"))
            .transpose()?;
        let stroke: Option<String> = stroke.map(serde_json::from_value).transpose()?;
        edit_line_guide(
            &mut lines_visible[index],
            guide_kind,
            index,
            enabled,
            stroke.as_deref(),
        )?;
    }
    style["lineGuides"] = json!(lines_visible);
    let mut series_lines = before.series_lines.clone();
    edit_series_lines(&mut series_lines, kind, &mut patch)?;
    style["seriesLines"] = json!(series_lines);
    style["upDownBars"] = json!(up_down::edit(
        before.up_down_bars.clone(),
        guide_kind,
        data.series.len() - stock_prices.map_or(0, |combo| combo.column_count),
        &mut patch,
    )?);
    let mut bounds = before.bounds;
    for (index, key) in ["axisMin", "axisMax"].into_iter().enumerate() {
        if let Some(value) = patch.remove(key) {
            ensure!(!patch.contains_key("bounds"), "坐标轴范围重复");
            bounds[index] = serde_json::from_value(value)?;
        }
    }
    style["bounds"] = json!(bounds);
    let mut radar_colors = before.radar_colors.clone();
    let mut radar_stroke_paints = before.radar_stroke_paints.clone();
    let mut palette_colors = before.colors.clone();
    if source_kind.radar_color_slot() != kind.radar_color_slot() {
        let slot = kind.radar_color_slot();
        for (index, (paints, color)) in radar_colors.iter_mut().zip(&mut palette_colors).enumerate()
        {
            if slot == 1
                && let Some(fill) = before.series_fills.get(&index)
            {
                *color = series_palette_color(fill);
            } else if slot == 0
                && let Some(paint) = radar_stroke_paints.get(&index)
            {
                *color = radar_stroke_palette(paint, paints[1].as_deref());
            } else if let Some(paint) = &paints[slot] {
                color.clone_from(paint);
            } else if paints[1 - slot].is_some()
                || slot == 1 && radar_stroke_paints.contains_key(&index)
            {
                paints[slot] = Some(color.clone());
            }
        }
    }
    let variant_colors = palette_colors.clone();
    if let Some(colors) = patch.remove("colors") {
        let colors: Vec<String> = serde_json::from_value(colors)?;
        let count = if kind.is_radial() {
            data.categories.len()
        } else {
            before.colors.len()
        };
        ensure!(
            !colors.is_empty() && colors.len() <= count,
            "图表颜色数量无效"
        );
        let colors = colors
            .iter()
            .map(|color| text_rgb(color))
            .collect::<Result<Vec<_>>>()?;
        if let Some(radial) = radial.as_mut() {
            for ring in &mut radial.slice_colors {
                ring[..colors.len()].clone_from_slice(&colors);
            }
        } else {
            for (index, color) in colors.iter().enumerate() {
                if palette_colors[index] != *color {
                    if let Some(paints) = radar_colors.get_mut(index) {
                        paints[kind.radar_color_slot()] = Some(color.clone());
                        if kind != ChartKind::RadarFilled {
                            radar_stroke_paints.remove(&index);
                        }
                    }
                    palette_colors[index].clone_from(color);
                }
            }
        }
    }
    for (index, paint) in radar_outline_edits {
        let colors = radar_colors.get_mut(index).context("雷达图系列超出范围")?;
        colors[0] = paint.color.clone();
        if kind != ChartKind::RadarFilled {
            palette_colors[index] = radar_stroke_palette(&paint, colors[1].as_deref());
        }
        if is_radar_stroke_override(&paint) {
            radar_stroke_paints.insert(index, paint);
        } else {
            radar_stroke_paints.remove(&index);
        }
    }
    style["colors"] = json!(palette_colors);
    style["radarColors"] = json!(radar_colors);
    style["radarStrokePaints"] = json!(radar_stroke_paints);
    if let Some(legend) = patch.get_mut("legend") {
        if let Some(raw) = legend.as_str() {
            *legend = json!(legend_position(raw)?);
        }
    }
    ensure!(
        kind.is_bar() || !patch.contains_key("gapWidth"),
        "柱宽间距适用于柱形图和条形图"
    );
    ensure!(
        kind.is_bar() || !patch.contains_key("overlap"),
        "系列重叠适用于柱形图和条形图"
    );
    for key in ["plotLayout", "legendLayout"] {
        if let Some(value) = patch.get(key) {
            layout::validate(&serde_json::from_value(value.clone())?)?;
        }
    }
    for key in ["plotFill", "chartFill"] {
        if let Some(value) = patch.get_mut(key)
            && !value.is_null()
        {
            let fill = if let Some(text) = value.as_str() {
                chart_fill_from_cli(text)?
            } else {
                let mut pattern: PatternFill = serde_json::from_value(value.clone())?;
                pattern.normalize()?;
                Some(ChartFill::Pattern(pattern))
            };
            *value = json!(fill);
        }
    }
    for (key, edit, prior) in [
        ("plotBorder", "plotBorderStyle", &before.plot_border),
        ("chartBorder", "chartBorderStyle", &before.chart_border),
    ] {
        ensure!(!patch.contains_key(key), "请使用图表边框样式字段");
        if let Some(group) = patch.remove(edit) {
            style[key] = json!(if group.is_null() {
                None
            } else {
                gridlines::edit_outline(prior.clone(), group)?
            });
        }
    }
    ensure!(
        !patch.contains_key("valueGridlines"),
        "请使用网格线样式字段"
    );
    let legend_font = patch.remove("legendFont");
    let title_font = patch.remove("titleFont");
    let title_glow = patch.remove("titleGlow");
    let title_shadow = patch.remove("titleShadow");
    let title_runs = patch.remove("titleRunText");
    let title_run_font = patch.remove("titleRunFont");
    let title_run_effect = patch.remove("titleRunEffect");
    ensure!(
        !patch.contains_key("titleScopedFonts") && !patch.contains_key("titleScopedEffects"),
        "请使用标题区间样式属性"
    );
    ensure!(
        title_runs.is_none() || !patch.contains_key("title"),
        "请分别修改整段标题和标题区间"
    );
    ensure!(
        !patch.contains_key("titleEffects"),
        "请使用标题发光或阴影属性"
    );
    ensure!(!patch.contains_key("titleRuns"), "标题区间由 PPTX 解析");
    let mut gridline_edits = ["majorGridlineStyle", "minorGridlineStyle"]
        .into_iter()
        .filter_map(|key| patch.remove(key).map(|value| (key.into(), value)))
        .collect();
    let area_fills = patch.remove("areaFillEdits");
    let point_fills = patch.remove("barPointFillEdits");
    let invert_all = patch.remove("invertIfNeg");
    let invert_series = patch.remove("barInvertEdits");
    let negative_colors = patch.remove("barNegativeColorEdits");
    let error_bar_edits = patch.remove("errorBarEdits");
    let x_error_bar_edits = patch.remove("xErrorBarEdits");
    let trendline_edits = patch.remove("trendlineEdits");
    let trendline_label_edits = patch.remove("trendlineLabelEdits");
    ensure!(!patch.contains_key("trendlines"), "请使用趋势线编辑属性");
    let data_table_edits = patch.remove("dataTableEdits");
    let reference_edit = patch.remove("referenceLineEdit");
    ensure!(
        !patch.contains_key("referenceLines"),
        "请使用参考线编辑属性"
    );
    ensure!(!patch.contains_key("dataTable"), "请使用图表数据表编辑属性");
    ensure!(
        !patch.contains_key("errorBars") && !patch.contains_key("xErrorBars"),
        "请使用误差线编辑属性"
    );
    let bar_borders = patch.remove("barBorderEdits");
    let shadow_edits = patch.remove("seriesShadowEdits");
    ensure!(
        !patch.contains_key("seriesShadows")
            && !patch.contains_key("seriesMarkerShadows")
            && !patch.contains_key("seriesPointShadows"),
        "请使用系列阴影编辑属性"
    );
    ensure!(
        !patch.contains_key("areaSeriesFills"),
        "请使用图表系列填充属性"
    );
    ensure!(!patch.contains_key("barPointFills"), "请使用单点填充属性");
    ensure!(
        !patch.contains_key("barInverted")
            && !patch.contains_key("barPointInverted")
            && !patch.contains_key("barNegativeColors"),
        "请使用柱条系列负值反色属性"
    );
    ensure!(!patch.contains_key("barBorders"), "请使用系列描边属性");
    let overlap_supplied = patch.contains_key("overlap");
    style.as_object_mut().unwrap().extend(patch);
    let mut style: ChartStyle = serde_json::from_value(style)?;
    if kind.is_bar() && style.bar_3d.is_none() && !overlap_supplied {
        match (source_kind.grouping(), kind.grouping()) {
            ("clustered", "stacked" | "percentStacked") => style.overlap = Some(100),
            ("stacked" | "percentStacked", "clustered") => style.overlap = None,
            _ => {}
        }
    }
    style.grouping_kind = combination
        .is_none()
        .then(|| kind.editable_variant())
        .flatten();
    style.combination = combination;
    if let Some(combo) = &style.combination {
        style
            .series_fills
            .retain(|index, _| combo.column_index(*index).is_some());
        style
            .bar_point_fills
            .retain(|index, _| combo.column_index(*index).is_some());
    }
    if style.line_3d.is_none() && (kind.radar_style().is_none() || kind == ChartKind::RadarFilled) {
        style
            .series_fills
            .retain(|index, _| style.colors.get(*index) == variant_colors.get(*index));
    }
    if let Some(fills) = area_fills {
        edit_series_fills(&mut style, kind, serde_json::from_value(fills)?)?;
    }
    if let Some(fills) = point_fills {
        bar_points::edit(&mut style, kind, data, fills)?;
    }
    bar_borders::retain_supported(&mut style, kind);
    bar_points::edit_inversion(
        &mut style,
        kind,
        data.series.len(),
        invert_all,
        invert_series,
    )?;
    bar_points::edit_negative_colors(&mut style, kind, data.series.len(), negative_colors)?;
    if let Some(edits) = error_bar_edits {
        error_bars::edit(&mut style, kind, data, edits, error_bars::Axis::Value)?;
    }
    if let Some(edits) = x_error_bar_edits {
        error_bars::edit(&mut style, kind, data, edits, error_bars::Axis::X)?;
    }
    if let Some(edits) = trendline_edits {
        trendlines::edit(&mut style, kind, data.series.len(), edits)?;
    }
    if let Some(edits) = trendline_label_edits {
        trendlines::edit_labels(&mut style, data.series.len(), edits)?;
    }
    if let Some(spec) = reference_edit {
        style.reference_lines =
            reference_lines::parse(kind, spec.as_str().context("参考线设置须为字符串")?)?;
    }
    if let Some(edits) = data_table_edits {
        data_table::edit(&mut style.data_table, kind, edits)?;
    }
    if let Some(edits) = bar_borders {
        bar_borders::edit(&mut style, kind, data, edits)?;
    }
    if let Some(edits) = shadow_edits {
        series_shadows::edit(&mut style, kind, data.series.len(), &edits)?;
    }
    style.title = style.title.replace("\r\n", "\n").replace('\r', "\n");
    if title_runs.is_some() || title_run_font.is_some() || title_run_effect.is_some() {
        ensure!(
            !radial.as_ref().is_some_and(|radial| radial.auto_title),
            "请先关闭自动图表标题"
        );
    }
    if let Some(changes) = title_runs {
        text::edit_runs(&mut style, changes)?;
    }
    if style.title.split('\n').count() != before.title.split('\n').count() || style.title.is_empty()
    {
        ensure!(
            title_run_font.is_none() && title_run_effect.is_none(),
            "请先应用整段标题，再设置区间样式"
        );
        style.title_scoped_fonts.clear();
        style.title_scoped_effects.clear();
    }
    if let Some(font) = title_run_font {
        text::edit_scoped_fonts(&mut style, font)?;
    }
    if let Some(effects) = title_run_effect {
        text_effects::edit_scoped(&mut style, effects)?;
    }
    if style.title.is_empty() {
        ensure!(
            title_font.is_none() && title_glow.is_none() && title_shadow.is_none(),
            "请先填写图表标题"
        );
        if !before.title.is_empty() {
            style.title_font = Default::default();
            style.title_effects = Default::default();
        }
    } else {
        if before.title.is_empty() && before.title_font == Default::default() {
            style.title_font = text::default_title_font();
        }
        if let Some(font) = title_font {
            typography::merge(&mut style.title_font, &font)?;
        }
        text_effects::edit(
            &mut style.title_effects,
            title_glow.as_ref(),
            title_shadow.as_ref(),
        )?;
    }
    if let Some(font) = legend_font {
        ensure!(style.legend.is_some(), "请先启用图例");
        typography::merge(&mut style.legend_font, &font)?;
    }
    normalize_legend_entries(&mut style, kind, data)?;
    gridlines::edit(&mut style, kind, &mut gridline_edits)?;
    style.line_styles = lines;
    style.data_labels = data_labels;
    style.axes = chart_axes;
    style.axis_layout = axis_layout;
    style.radial = radial;
    style.scatter = scatter;
    ensure!(plain_text(&style.title), "图表标题无效");
    ensure!(
        style
            .bounds
            .iter()
            .flatten()
            .all(|number| number.is_finite()),
        "坐标轴需要有限数值"
    );
    if let [Some(min), Some(max)] = style.bounds {
        ensure!(min < max, "坐标轴上限须大于下限");
    }
    axes::validate_scale(&style.axes, style.bounds)?;
    ensure!(
        style
            .major_unit
            .is_none_or(|step| step.is_finite() && step > 0.),
        "主刻度须为正数"
    );
    ensure!(
        style
            .minor_unit
            .is_none_or(|step| step.is_finite() && step > 0.),
        "次刻度须为正数"
    );
    ensure!(
        style.gap_width.fract() == 0. && (0. ..=500.).contains(&style.gap_width),
        "柱宽间距须为 0 到 500 的整数"
    );
    ensure!(
        style
            .overlap
            .is_none_or(|value| (-100..=100).contains(&value)),
        "系列重叠须为 -100 到 100 的整数"
    );
    color_rule::apply(&mut style, kind, data, color_rule.as_ref())?;
    style.title_layout = title_layout;
    if style.title.is_empty() && !style.radial.as_ref().is_some_and(|chart| chart.auto_title) {
        style.title_overlay = false;
        style.title_layout = None;
    }
    Ok(style)
}

fn series_label_location(combo: Option<&ChartCombination>, index: usize) -> (Option<bool>, usize) {
    if let Some(combo) = combo {
        if let Some(line) = combo.line_index(index) {
            let (right, slot) = combo.line_label_slot(line);
            return (Some(right), slot);
        }
        return (None, combo.column_index(index).unwrap_or(index));
    }
    (None, index)
}

pub(crate) fn read_series_labels(style: &ChartStyle, index: usize) -> Option<&ChartLabelGroup> {
    let (line_group, index) = series_label_location(style.combination.as_ref(), index);
    let labels = match (line_group, style.combination.as_ref()) {
        (Some(true), Some(combo)) => &combo.secondary_lines.as_ref()?.labels,
        (Some(false), Some(combo)) => &combo.line_labels,
        _ => &style.data_labels,
    };
    labels.series.get(&index)
}

fn edit_line_labels(
    combination: &mut ChartCombination,
    data: &ChartData,
    right: bool,
    patch: &mut Map<String, Value>,
) -> Result<()> {
    let series: Vec<_> = data
        .series
        .iter()
        .enumerate()
        .filter_map(|(index, series)| combination.line_index(index).is_some().then_some(series))
        .collect();
    if let Some(secondary) = &mut combination.secondary_lines {
        let series: Vec<_> = series
            .iter()
            .enumerate()
            .filter_map(|(index, &series)| {
                (secondary.indices.contains(&index) == right).then_some(series)
            })
            .collect();
        let labels = if right {
            &mut secondary.labels
        } else {
            &mut combination.line_labels
        };
        labels::edit(labels, &series, ChartKind::Line, false, patch)
    } else {
        ensure!(!right, "此图表只有一个折线组，请使用 lines");
        labels::edit(
            &mut combination.line_labels,
            &series,
            ChartKind::Line,
            false,
            patch,
        )
    }
}

pub(super) fn read_bubble(graph: Node<'_, '_>, theme: &super::SlideTheme) -> ChartBubble {
    let (series_styles, point_styles) = bubbles::read(graph, theme);
    ChartBubble {
        scale: child(graph, "bubbleScale")
            .and_then(|node| node.attribute("val")?.parse().ok())
            .unwrap_or(100),
        size_is_width: child(graph, "sizeRepresents").and_then(|node| node.attribute("val"))
            == Some("w"),
        show_negative: child(graph, "showNegBubbles").is_some_and(super::chart_bool),
        three_dimensional: child(graph, "bubble3D").is_some_and(super::chart_bool),
        series_styles,
        point_styles,
    }
}

pub(crate) fn bubble_cli_property(
    patch: &mut Map<String, Value>,
    key: &str,
    value: &str,
) -> Result<bool> {
    let (key, value) = match key {
        "bubbleScale" | "bubblescale" => ("bubbleScale", json!(value.parse::<u16>()?)),
        "showNegBubbles" | "shownegbubbles" => {
            ("showNegBubbles", json!(line_guide_enabled(value)?))
        }
        "bubble3D" | "bubble3d" => ("bubble3D", json!(line_guide_enabled(value)?)),
        "sizeRepresents" | "sizerepresents" => {
            ("sizeRepresents", json!(value.to_ascii_lowercase()))
        }
        _ => return bubbles::cli_property(patch, key, value),
    };
    ensure!(patch.insert(key.into(), value).is_none(), "气泡设置重复");
    Ok(true)
}

pub(super) fn edit_bubble(
    bubble: Option<&mut ChartBubble>,
    data: &ChartData,
    patch: &mut Map<String, Value>,
) -> Result<()> {
    let scale = patch.remove("bubbleScale");
    let negative = patch.remove("showNegBubbles");
    let size = patch.remove("sizeRepresents");
    let styles = patch.remove("bubblePointStyles");
    let shape = patch.remove("bubble3D");
    let series = patch.remove("bubbleSeries3D");
    if [&scale, &negative, &size, &styles, &shape, &series]
        .iter()
        .all(|value| value.is_none())
    {
        return Ok(());
    }
    let bubble = bubble.context("此设置仅适用于气泡图")?;
    if let Some(scale) = scale {
        bubble.scale = serde_json::from_value(scale)?;
        ensure!(bubble.scale <= 300, "气泡大小比例须在 0 到 300% 之间");
    }
    if let Some(negative) = negative {
        bubble.show_negative = serde_json::from_value(negative)?;
    }
    if let Some(size) = size {
        bubble.size_is_width = match size.as_str() {
            Some("area") => false,
            Some("width" | "w") => true,
            _ => anyhow::bail!("气泡大小须按面积或宽度计算"),
        };
    }
    bubbles::edit_series(bubble, data.series.len(), shape, series)?;
    if let Some(styles) = styles {
        bubbles::edit(bubble, data, styles)?;
    }
    Ok(())
}

fn bubble_properties(bubble: &ChartBubble) -> [String; 3] {
    [
        bubble.scale.to_string(),
        u8::from(bubble.show_negative).to_string(),
        if bubble.size_is_width { "w" } else { "area" }.into(),
    ]
}

const BUBBLE_KEYS: [&str; 5] = [
    "bubbleScale",
    "showNegBubbles",
    "sizeRepresents",
    "axId",
    "extLst",
];

pub(super) fn bubble_markup(bubble: &ChartBubble) -> String {
    BUBBLE_KEYS
        .into_iter()
        .zip(bubble_properties(bubble))
        .map(|(tag, value)| scalar(tag, &value))
        .collect()
}

pub(crate) fn legend_entries_from_cli(value: &str) -> Result<Vec<usize>> {
    if value.is_empty() || value == "none" {
        return Ok(Vec::new());
    }
    value
        .split(',')
        .map(|value| {
            value
                .trim()
                .parse::<usize>()?
                .checked_sub(1)
                .context("图例序号从 1 开始")
        })
        .collect()
}

pub(super) fn normalize_legend_entries(
    style: &mut ChartStyle,
    kind: ChartKind,
    data: &ChartData,
) -> Result<()> {
    let count = if kind.is_radial() {
        data.categories.len()
    } else {
        data.series.len()
    };
    ensure!(
        style
            .hidden_legend_entries
            .iter()
            .all(|&index| index < count),
        "图例序号超出范围"
    );
    if style.legend.is_none() {
        style.hidden_legend_entries.clear();
        style.legend_font = Default::default();
        style.legend_overlay = false;
        style.legend_layout = None;
    } else if let Some(layout) = style.legend_layout.as_mut() {
        layout.inner = false;
    }
    style.hidden_legend_entries.sort_unstable();
    style.hidden_legend_entries.dedup();
    Ok(())
}

pub(super) fn deleted_legend_entry(index: usize) -> String {
    format!(
        r#"<c:legendEntry xmlns:c="{C}"><c:idx val="{index}"/><c:delete val="1"/></c:legendEntry>"#
    )
}

fn update_legend(
    edits: &mut ChartXmlEdits,
    xml: &str,
    chart: Node<'_, '_>,
    graph: Node<'_, '_>,
    kind: ChartKind,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<()> {
    let legend = child(chart, "legend");
    let Some(position) = after.legend.as_deref() else {
        if let Some(legend) = legend {
            edits.spans.push((legend.range(), String::new()));
        }
        return Ok(());
    };
    let series_indices: Vec<_> = ordered_series(graph.parent().context("缺少绘图区")?, graph)
        .into_iter()
        .enumerate()
        .map(|(index, node)| legend_index(node).unwrap_or(index))
        .collect();
    let native_index = |index| {
        if kind.is_radial() {
            Some(index)
        } else {
            series_indices.get(index).copied()
        }
    };
    let tail = &["layout", "overlay", "spPr", "txPr", "extLst"];
    if let Some(legend) = legend {
        if before.legend != after.legend {
            edits.scalar(
                xml,
                legend,
                "legendPos",
                &["legendEntry", "layout", "overlay", "spPr", "txPr", "extLst"],
                Some(position.into()),
            )?;
        }
        for &index in before
            .hidden_legend_entries
            .iter()
            .chain(&after.hidden_legend_entries)
        {
            let was_hidden = before.hidden_legend_entries.contains(&index);
            let hidden = after.hidden_legend_entries.contains(&index);
            if was_hidden == hidden {
                continue;
            }
            let index = native_index(index).context("缺少图例关联的系列")?;
            let entries = legend.children().filter(|entry| {
                entry.has_tag_name((C, "legendEntry")) && legend_index(*entry) == Some(index)
            });
            let mut found = false;
            for entry in entries {
                found = true;
                edits.scalar(
                    xml,
                    entry,
                    "delete",
                    &["txPr", "extLst"],
                    hidden.then(|| "1".into()),
                )?;
            }
            if hidden && !found {
                edits.insert(xml, legend, tail, deleted_legend_entry(index))?;
            }
        }
        if before.legend_layout != after.legend_layout {
            layout::update(edits, xml, legend, after.legend_layout.as_ref())?;
        }
        if before.legend_overlay != after.legend_overlay {
            edits.scalar(
                xml,
                legend,
                "overlay",
                &["spPr", "txPr", "extLst"],
                Some(u8::from(after.legend_overlay).to_string()),
            )?;
        }
        if before.legend_font != after.legend_font {
            typography::update(
                edits,
                xml,
                legend,
                &["extLst"],
                (None, &before.legend_font),
                (None, &after.legend_font),
            )?;
        }
    } else {
        let entries: String = after
            .hidden_legend_entries
            .iter()
            .map(|&index| {
                Ok(deleted_legend_entry(
                    native_index(index).context("缺少图例关联的系列")?,
                ))
            })
            .collect::<Result<_>>()?;
        let layout = layout::element_markup(after.legend_layout.as_ref());
        let font = typography::markup(None, &after.legend_font);
        edits.insert(
            xml,
            chart,
            &["plotVisOnly", "dispBlanksAs", "showDLblsOverMax", "extLst"],
            format!(
                r#"<c:legend xmlns:c="{C}">{}{entries}{layout}<c:overlay val="{}"/>{font}</c:legend>"#,
                scalar("legendPos", position),
                u8::from(after.legend_overlay),
            ),
        )?;
    }
    Ok(())
}

impl ChartXmlEdits {
    fn insert(
        &mut self,
        xml: &str,
        parent: Node<'_, '_>,
        following: &[&str],
        value: String,
    ) -> Result<()> {
        let after = parent
            .children()
            .find(|node| node.is_element() && following.contains(&node.tag_name().name()));
        self.insert_before(xml, parent, after, value)
    }

    fn node(
        &mut self,
        xml: &str,
        parent: Node<'_, '_>,
        node: Option<Node<'_, '_>>,
        following: &[&str],
        value: Option<String>,
    ) -> Result<()> {
        if let Some(node) = node {
            self.spans.push((node.range(), value.unwrap_or_default()));
        } else if let Some(value) = value {
            self.insert(xml, parent, following, value)?;
        }
        Ok(())
    }

    fn scalar(
        &mut self,
        xml: &str,
        parent: Node<'_, '_>,
        name: &str,
        following: &[&str],
        value: Option<String>,
    ) -> Result<()> {
        let node = child(parent, name);
        if let (Some(attr), Some(value)) = (
            node.and_then(|node| node.attribute_node("val")),
            value.as_ref(),
        ) {
            self.spans.push((attr.range_value(), value.clone()));
        } else {
            self.node(
                xml,
                parent,
                node,
                following,
                value.map(|value| scalar(name, &value)),
            )?;
        }
        Ok(())
    }
}

fn scalar(name: &str, value: &str) -> String {
    let value = insert::escape(value).replace('\'', "&apos;");
    format!(r#"<c:{name} xmlns:c="{C}" val="{value}"/>"#)
}

pub(super) fn rounded_corners(space: Node<'_, '_>) -> bool {
    child(space, "roundedCorners")
        .is_some_and(|node| matches!(node.attribute("val"), None | Some("1" | "true")))
}

pub(super) fn fill<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    node.children().find(|node| {
        node.tag_name().namespace() == Some(A)
            && matches!(
                node.tag_name().name(),
                "noFill" | "solidFill" | "gradFill" | "blipFill" | "pattFill" | "grpFill"
            )
    })
}

pub(crate) fn line_guide_enabled(value: &str) -> Result<bool> {
    match value {
        "true" | "1" => Ok(true),
        "false" | "0" | "none" => Ok(false),
        _ => anyhow::bail!("图表辅助线开关需要 true 或 false"),
    }
}

pub(super) fn edit_line_guide(
    guide: &mut Option<RunOutline>,
    kind: ChartKind,
    index: usize,
    enabled: Option<bool>,
    stroke: Option<&str>,
) -> Result<()> {
    if enabled.is_none() && stroke.is_none() {
        return Ok(());
    }
    ensure!(
        kind.is_line() || kind == ChartKind::Stock || index == 0 && kind.is_area(),
        "此图表类型不支持该辅助线"
    );
    edit_guide_outline(guide, enabled, stroke)
}

pub(super) fn edit_series_lines(
    guide: &mut Option<RunOutline>,
    kind: ChartKind,
    patch: &mut Map<String, Value>,
) -> Result<()> {
    ensure!(!patch.contains_key("seriesLines"), "请使用系列线编辑属性");
    let enabled = patch
        .remove("seriesLinesEnabled")
        .map(serde_json::from_value)
        .transpose()?;
    let stroke: Option<String> = patch
        .remove("seriesLineStroke")
        .map(serde_json::from_value)
        .transpose()?;
    if enabled.is_none() && stroke.is_none() {
        return Ok(());
    }
    ensure!(
        kind.is_bar() && kind.grouping() != "clustered",
        "系列线适用于堆积柱形图和条形图"
    );
    edit_guide_outline(guide, enabled, stroke.as_deref())
}

fn edit_guide_outline(
    guide: &mut Option<RunOutline>,
    enabled: Option<bool>,
    stroke: Option<&str>,
) -> Result<()> {
    if enabled == Some(false) {
        ensure!(stroke.is_none(), "关闭辅助线时不能修改描边");
        *guide = None;
    } else if let Some(stroke) = stroke {
        let properties = border_from_cli(stroke)?;
        *guide = Some(if properties.is_null() {
            RunOutline::default()
        } else {
            gridlines::edit_outline(guide.take(), properties)?.unwrap_or_default()
        });
    } else {
        guide.get_or_insert_with(Default::default);
    }
    Ok(())
}

pub(super) fn read_line_guides(
    graph: Node<'_, '_>,
    theme: &super::SlideTheme,
) -> [Option<crate::document::RunOutline>; 2] {
    LINE_GUIDES.map(|key| read_line_guide(graph, key, theme))
}

pub(super) fn read_line_guide(
    graph: Node<'_, '_>,
    key: &str,
    theme: &super::SlideTheme,
) -> Option<RunOutline> {
    let guide = child(graph, key)?;
    Some(
        child(guide, "spPr")
            .and_then(|p| drawing(p, "ln"))
            .map(|line| crate::pptx::text_outline::read(line, theme, true))
            .unwrap_or_default(),
    )
}

pub(super) fn line_guide_markup(key: &str, outline: &RunOutline) -> Result<String> {
    if outline == &crate::document::RunOutline::default() {
        Ok(format!(r#"<c:{key} xmlns:c="{C}"/>"#))
    } else {
        Ok(format!(
            r#"<c:{key} xmlns:c="{C}"><c:spPr>{}</c:spPr></c:{key}>"#,
            gridlines::line_xml(outline)?
        ))
    }
}

pub(super) fn line_guides_markup(style: &ChartStyle) -> Result<String> {
    style
        .line_guides
        .iter()
        .enumerate()
        .filter_map(|(index, guide)| {
            guide
                .as_ref()
                .map(|outline| line_guide_markup(LINE_GUIDES[index], outline))
        })
        .collect()
}

pub(super) fn area_fill(parent: Node<'_, '_>, theme: &super::SlideTheme) -> Option<ChartFill> {
    let node = child(parent, "spPr").and_then(crate::pptx::geometry::paint_node)?;
    if node.has_tag_name("pattFill") {
        crate::pptx::pattern::read(node, theme, None).map(ChartFill::Pattern)
    } else {
        crate::pptx::geometry::read_paint(Some(node), theme, None, true).map(ChartFill::Paint)
    }
    .ok()
}

pub(crate) fn series_fill_slot(key: &str) -> Result<Option<String>> {
    let slot = match key {
        "areaFill" | "area.fill" | "seriesFill" => "all".into(),
        _ => {
            let Some(index) = key
                .strip_prefix("series")
                .and_then(|key| key.strip_suffix(".fill"))
            else {
                return Ok(None);
            };
            index
                .parse::<usize>()?
                .checked_sub(1)
                .context("系列编号从 1 开始")?
                .to_string()
        }
    };
    Ok(Some(slot))
}

pub(crate) fn insert_series_fill(
    changes: &mut Map<String, Value>,
    slot: String,
    value: &str,
) -> Result<()> {
    ensure!(
        changes.insert(slot, json!(value)).is_none(),
        "图表系列填充重复"
    );
    Ok(())
}

pub(super) fn is_series_fill_override(fill: &ChartFill) -> bool {
    match fill {
        ChartFill::Paint(paint) => {
            paint.gradient.is_some() || paint.color.is_none() || paint.opacity != 1.
        }
        ChartFill::Pattern(_) => true,
    }
}

pub(super) fn series_palette_color(fill: &ChartFill) -> String {
    match fill {
        ChartFill::Paint(paint) => paint
            .color
            .as_ref()
            .or_else(|| {
                paint
                    .gradient
                    .as_ref()?
                    .stops
                    .first()
                    .map(|stop| &stop.color)
            })
            .cloned(),
        ChartFill::Pattern(pattern) => pattern.foreground.color.clone(),
    }
    .unwrap_or_else(|| "#000000".into())
}

pub(super) fn edit_series_fills(
    style: &mut ChartStyle,
    kind: ChartKind,
    mut edits: Map<String, Value>,
) -> Result<()> {
    let supported: std::collections::BTreeSet<_> = (0..style.colors.len())
        .filter(|&index| style.supports_series_fill(kind, index))
        .collect();
    ensure!(
        !supported.is_empty(),
        "系列填充适用于柱形图、条形图、面积图、三维折线图和填充雷达图"
    );
    let parse = |value: Value| -> Result<Option<ChartFill>> {
        match value {
            Value::Null => Ok(None),
            Value::String(text) => chart_fill_from_cli(&text),
            value => {
                let mut pattern: PatternFill = serde_json::from_value(value)?;
                pattern.normalize()?;
                Ok(Some(ChartFill::Pattern(pattern)))
            }
        }
    };
    let global = edits.remove("all").map(parse).transpose()?;
    let mut apply = |index: usize, fill: Option<ChartFill>| -> Result<()> {
        ensure!(supported.contains(&index), "此系列不支持填充");
        let color = style
            .colors
            .get_mut(index)
            .context("图表系列编号超出范围")?;
        style.series_fills.remove(&index);
        if let Some(fill) = fill {
            if style.line_3d.is_none() {
                *color = series_palette_color(&fill);
            }
            if style.line_3d.is_some() || is_series_fill_override(&fill) {
                style.series_fills.insert(index, fill);
            }
        }
        if kind == ChartKind::RadarFilled
            && let Some(paints) = style.radar_colors.get_mut(index)
        {
            paints[1] = if let Some(ChartFill::Paint(paint)) = style.series_fills.get(&index) {
                paint.color.clone()
            } else if style.series_fills.contains_key(&index) {
                None
            } else {
                Some(color.clone())
            };
        }
        Ok(())
    };
    if let Some(fill) = global {
        for index in supported.iter().copied() {
            apply(index, fill.clone())?;
        }
    }
    for (index, value) in edits {
        apply(index.parse()?, parse(value)?)?;
    }
    Ok(())
}

pub(crate) fn chart_fill_from_cli(value: &str) -> Result<Option<ChartFill>> {
    match value {
        "auto" => Ok(None),
        "none" => Ok(Some(ChartFill::Paint(Paint::default()))),
        value if value.starts_with("pattern:") => {
            let mut pattern = crate::parse_pattern(&value["pattern:".len()..])?;
            pattern.normalize()?;
            Ok(Some(ChartFill::Pattern(pattern)))
        }
        value if value.contains('-') || value.contains(';') || value.starts_with('{') => {
            let shorthand;
            let value = if !value.starts_with('{')
                && let Some((colors, angle)) = value.rsplit_once(':')
            {
                shorthand = format!("{};{angle}", colors.replace('-', ";"));
                shorthand.as_str()
            } else {
                value
            };
            let mut gradient: crate::document::Gradient =
                serde_json::from_value(crate::parse_gradient(value)?)?;
            gradient.normalize_with_linear_tile(true)?;
            Ok(Some(ChartFill::Paint(Paint {
                gradient: Some(gradient),
                ..Paint::default()
            })))
        }
        color => Ok(Some(ChartFill::Paint(Paint {
            color: Some(text_rgb(color)?),
            ..Paint::default()
        }))),
    }
}

pub(crate) fn border_from_cli(value: &str) -> Result<Value> {
    if value == "auto" {
        return Ok(Value::Null);
    }
    let mut parts = value.split(':');
    let mut outline = json!({ "color": parts.next().unwrap_or_default() });
    if let Some(width) = parts.next() {
        let width: f64 = width.trim_end_matches("pt").parse()?;
        ensure!(
            (0. ..=1584.).contains(&width),
            "图表边框宽度须在 0 到 1584 pt 之间"
        );
        outline["width"] = json!(width);
    }
    if let Some(dash) = parts.next() {
        outline["dash"] = json!(dash);
    }
    ensure!(parts.next().is_none(), "图表边框格式为 颜色[:宽度[:线型]]");
    Ok(outline)
}

pub(super) fn area_border(parent: Node<'_, '_>, theme: &super::SlideTheme) -> Option<RunOutline> {
    child(parent, "spPr")
        .and_then(|properties| drawing(properties, "ln"))
        .map(|line| crate::pptx::text_outline::read(line, theme, true))
}

pub(super) fn area_properties_markup(
    fill: Option<&ChartFill>,
    border: Option<&RunOutline>,
) -> Result<String> {
    let fill = fill.map_or_else(String::new, fill_markup);
    let line = border
        .map(gridlines::line_xml)
        .transpose()?
        .unwrap_or_default();
    Ok(if fill.is_empty() && line.is_empty() {
        String::new()
    } else {
        format!(r#"<c:spPr xmlns:c="{C}">{fill}{line}</c:spPr>"#)
    })
}

pub(super) fn fill_markup(fill: &ChartFill) -> String {
    let ns = format!(r#" xmlns:a="{A}""#);
    match fill {
        ChartFill::Paint(paint) => crate::pptx::geometry::paint_xml(paint, &ns),
        ChartFill::Pattern(pattern) => crate::pptx::pattern::xml(pattern, &ns),
    }
}

fn update_area_fill(
    edits: &mut ChartXmlEdits,
    xml: &str,
    properties: Node<'_, '_>,
    fill_after: Option<&ChartFill>,
) -> Result<()> {
    edits.node(
        xml,
        properties,
        fill(properties),
        &["ln", "effectLst", "effectDag", "scene3d", "sp3d", "extLst"],
        fill_after.map(fill_markup),
    )
}

fn update_area_properties(
    edits: &mut ChartXmlEdits,
    xml: &str,
    area: Node<'_, '_>,
    following: &[&str],
    (old_fill, old_border): (Option<&ChartFill>, Option<&RunOutline>),
    (fill, border): (Option<&ChartFill>, Option<&RunOutline>),
) -> Result<()> {
    if old_fill == fill && old_border == border {
        return Ok(());
    }
    if let Some(properties) = child(area, "spPr") {
        if old_fill != fill {
            update_area_fill(edits, xml, properties, fill)?;
        }
        if old_border != border {
            gridlines::update_line(edits, xml, properties, old_border, border)?;
        }
    } else {
        let properties = area_properties_markup(fill, border)?;
        if !properties.is_empty() {
            edits.insert(xml, area, following, properties)?;
        }
    }
    Ok(())
}

fn series_markup(
    edits: &mut ChartXmlEdits,
    xml: &str,
    series: Node<'_, '_>,
    kind: ChartKind,
    after: &str,
    connected: Option<bool>,
    fill_change: Option<Option<&ChartFill>>,
) -> Result<()> {
    let rgb = after.strip_prefix('#').context("缺少系列颜色")?;
    ensure!(
        rgb.len() == 6 && rgb.bytes().all(|b| b.is_ascii_hexdigit()),
        "系列颜色无效"
    );
    let paint = format!(r#"<a:solidFill xmlns:a="{A}"><a:srgbClr val="{rgb}"/></a:solidFill>"#);
    let stroke_fill = if connected == Some(false) {
        format!(r#"<a:noFill xmlns:a="{A}"/>"#)
    } else {
        paint.clone()
    };
    let line = kind.uses_series_stroke() && kind != ChartKind::Stock;
    if let Some(properties) = child(series, "spPr") {
        if let Some(fill_change) = fill_change {
            update_area_fill(edits, xml, properties, fill_change)?;
        } else if !line || connected == Some(false) {
            edits.node(
                xml,
                properties,
                fill(properties),
                &["ln", "effectLst", "effectDag", "scene3d", "sp3d", "extLst"],
                Some(paint.clone()),
            )?;
        }
        if line {
            if let Some(stroke) = drawing(properties, "ln") {
                edits.node(
                    xml,
                    stroke,
                    fill(stroke),
                    &[
                        "prstDash", "custDash", "round", "bevel", "miter", "headEnd", "tailEnd",
                        "extLst",
                    ],
                    Some(stroke_fill.clone()),
                )?;
            } else {
                edits.insert(
                    xml,
                    properties,
                    STROKE_TAIL,
                    format!(r#"<a:ln xmlns:a="{A}">{stroke_fill}</a:ln>"#),
                )?;
            }
        }
    } else {
        let contents = if line {
            let fill = fill_change.flatten().map_or_else(
                || {
                    if connected == Some(false) {
                        paint.clone()
                    } else {
                        String::new()
                    }
                },
                fill_markup,
            );
            format!(r#"{fill}<a:ln xmlns:a="{A}">{stroke_fill}</a:ln>"#)
        } else {
            paint.clone()
        };
        edits.insert(
            xml,
            series,
            &[
                "invertIfNegative",
                "marker",
                "dPt",
                "dLbls",
                "trendline",
                "errBars",
                "cat",
                "val",
                "xVal",
                "yVal",
                "smooth",
                "shape",
                "extLst",
            ],
            format!(r#"<c:spPr xmlns:c="{C}">{contents}</c:spPr>"#),
        )?;
    }
    Ok(())
}

fn marker_fill(color: &str) -> Result<String> {
    let color = text_rgb(color)?;
    Ok(format!(
        r#"<a:solidFill xmlns:a="{A}"><a:srgbClr val="{}"/></a:solidFill>"#,
        &color[1..]
    ))
}

pub(super) fn radar_stroke_palette(paint: &Paint, area: Option<&str>) -> String {
    paint
        .color
        .as_deref()
        .or_else(|| {
            paint
                .gradient
                .as_ref()?
                .stops
                .first()
                .map(|stop| stop.color.as_str())
        })
        .or(area)
        .unwrap_or("#000000")
        .to_owned()
}

fn is_radar_stroke_override(paint: &Paint) -> bool {
    paint.gradient.is_some() || paint.color.is_none() || paint.opacity != 1.
}

pub(super) fn radar_stroke_override(
    line: Node<'_, '_>,
    theme: &super::SlideTheme,
) -> Option<Paint> {
    let paint = crate::pptx::geometry::paint_node(line)?;
    if !matches!(paint.tag_name().name(), "solidFill" | "gradFill" | "noFill") {
        return None;
    }
    crate::pptx::geometry::read_paint(Some(paint), theme, None, true)
        .ok()
        .filter(is_radar_stroke_override)
}

fn update_radar_colors(
    edits: &mut ChartXmlEdits,
    xml: &str,
    series: Node<'_, '_>,
    (before, old_fill, old_stroke): (&[Option<String>; 2], Option<&ChartFill>, Option<&Paint>),
    (after, new_fill, new_stroke): (&[Option<String>; 2], Option<&ChartFill>, Option<&Paint>),
) -> Result<()> {
    if before == after && old_fill == new_fill && old_stroke == new_stroke {
        return Ok(());
    }
    let [stroke, area] = after
        .each_ref()
        .map(|paint| paint.as_deref().map(marker_fill).transpose());
    let stroke = new_stroke
        .map(|paint| crate::pptx::geometry::paint_xml(paint, &format!(r#" xmlns:a="{A}""#)))
        .or(stroke?);
    let area = new_fill.map(fill_markup).or(area?);
    if let Some(properties) = child(series, "spPr") {
        if old_fill != new_fill || new_fill.is_none() && before[1] != after[1] {
            edits.node(
                xml,
                properties,
                fill(properties),
                &["ln", "effectLst", "extLst"],
                area,
            )?;
        }
        if old_stroke != new_stroke || new_stroke.is_none() && before[0] != after[0] {
            if let Some(line) = drawing(properties, "ln") {
                edits.node(
                    xml,
                    line,
                    fill(line),
                    &["prstDash", "custDash", "round", "bevel", "extLst"],
                    stroke,
                )?;
            } else if let Some(stroke) = stroke {
                edits.insert(
                    xml,
                    properties,
                    &["effectLst", "extLst"],
                    format!(r#"<a:ln xmlns:a="{A}">{stroke}</a:ln>"#),
                )?;
            }
        }
    } else {
        let line = stroke.map_or_else(String::new, |paint| {
            format!(r#"<a:ln xmlns:a="{A}">{paint}</a:ln>"#)
        });
        edits.insert(
            xml,
            series,
            &["marker", "dPt", "dLbls", "cat", "val", "extLst"],
            format!(
                r#"<c:spPr xmlns:c="{C}">{}{line}</c:spPr>"#,
                area.unwrap_or_default()
            ),
        )?;
    }
    Ok(())
}

fn marker_fill_xml(line: &ChartLineStyle) -> Result<Option<String>> {
    if let Some(fill) = &line.marker_fill {
        return Ok(Some(fill_markup(fill)));
    }
    line.color.as_deref().map(marker_fill).transpose()
}

pub(super) fn native_marker(line: &ChartLineStyle) -> Result<String> {
    let mut body = scalar("symbol", &line.symbol) + &scalar("size", &line.size.to_string());
    let mut properties = marker_fill_xml(line)?.unwrap_or_default();
    if let Some(outline) = &line.marker_outline {
        properties.push_str(&gridlines::line_xml(outline)?);
    }
    if !properties.is_empty() {
        body += &format!("<c:spPr>{properties}</c:spPr>");
    }
    Ok(format!(r#"<c:marker xmlns:c="{C}">{body}</c:marker>"#))
}

fn line_markup(
    edits: &mut ChartXmlEdits,
    xml: &str,
    series: Node<'_, '_>,
    before: &ChartLineStyle,
    after: &ChartLineStyle,
    enable_markers: bool,
) -> Result<()> {
    let change_symbol = before.symbol != after.symbol || (enable_markers && after.symbol == "none");
    let change_fill = before.color != after.color || before.marker_fill != after.marker_fill;
    let change_outline = before.marker_outline != after.marker_outline;
    if change_symbol || before.size != after.size || change_fill || change_outline {
        if let Some(marker) = child(series, "marker") {
            if change_symbol {
                edits.scalar(
                    xml,
                    marker,
                    "symbol",
                    &["size", "spPr", "extLst"],
                    Some(after.symbol.clone()),
                )?;
            }
            if before.size != after.size {
                edits.scalar(
                    xml,
                    marker,
                    "size",
                    &["spPr", "extLst"],
                    Some(after.size.to_string()),
                )?;
            }
            if let Some(properties) = child(marker, "spPr") {
                if change_fill {
                    edits.node(
                        xml,
                        properties,
                        fill(properties),
                        &["ln", "effectLst", "effectDag", "scene3d", "sp3d", "extLst"],
                        marker_fill_xml(after)?,
                    )?;
                }
                if change_outline {
                    gridlines::update_line(
                        edits,
                        xml,
                        properties,
                        before.marker_outline.as_ref(),
                        after.marker_outline.as_ref(),
                    )?;
                }
            } else if change_fill || change_outline {
                let mut body = marker_fill_xml(after)?.unwrap_or_default();
                if let Some(outline) = &after.marker_outline {
                    body.push_str(&gridlines::line_xml(outline)?);
                }
                if !body.is_empty() {
                    edits.insert(
                        xml,
                        marker,
                        &["extLst"],
                        format!(r#"<c:spPr xmlns:c="{C}">{body}</c:spPr>"#),
                    )?;
                }
            }
        } else {
            edits.insert(
                xml,
                series,
                &[
                    "dPt",
                    "dLbls",
                    "trendline",
                    "errBars",
                    "cat",
                    "val",
                    "xVal",
                    "yVal",
                    "smooth",
                    "extLst",
                ],
                native_marker(after)?,
            )?;
        }
    }
    if before.smooth != after.smooth {
        edits.scalar(
            xml,
            series,
            "smooth",
            &["extLst"],
            Some(u8::from(after.smooth).to_string()),
        )?;
    }
    Ok(())
}

pub(super) fn read_series_dash(properties: Option<Node<'_, '_>>) -> ChartLineDash {
    use crate::pptx::geometry::{dash_child, read_dash_pattern};
    let dash = properties
        .and_then(|node| drawing(node, "ln"))
        .and_then(dash_child);
    if let Some(dash) = dash {
        if dash.has_tag_name((A, "custDash"))
            && let Ok(pattern) = read_dash_pattern(dash)
        {
            return ChartLineDash::Custom(pattern);
        }
        if let Some(value) = dash.attribute("val")
            && let Ok(preset) = LineDash::parse(value)
        {
            return ChartLineDash::Preset(preset);
        }
    }
    ChartLineDash::Preset(LineDash::Solid)
}

fn series_outline(line: &ChartLineStyle) -> RunOutline {
    let mut outline = RunOutline {
        width: line.width.flatten(),
        ..Default::default()
    };
    match &line.dash {
        Some(ChartLineDash::Preset(dash)) => outline.dash = *dash,
        Some(ChartLineDash::Custom(pattern)) => outline.dash_pattern = Some(pattern.clone()),
        None => {}
    }
    outline
}

pub(super) fn series_dash_xml(line: &ChartLineStyle) -> Result<String> {
    Ok(
        gridlines::dash_xml(&series_outline(line), &format!(r#" xmlns:a="{A}""#))?
            .unwrap_or_default(),
    )
}

pub(super) fn write_series_strokes(
    xml: String,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<String> {
    if before
        .line_styles
        .iter()
        .map(|line| (line.width, &line.dash))
        .eq(after
            .line_styles
            .iter()
            .map(|line| (line.width, &line.dash)))
    {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (kind, plot_area, graph) = plot(doc.root())?;
    let mut edits = ChartXmlEdits::default();
    for (index, ((original, target), node)) in before
        .line_styles
        .iter()
        .zip(&after.line_styles)
        .zip(ordered_series(plot_area, graph))
        .enumerate()
    {
        if original.width == target.width && original.dash == target.dash {
            continue;
        }
        if !kind.uses_series_stroke()
            && kind.radar_style().is_none()
            && node.parent() == Some(graph)
        {
            continue;
        }
        let width = target.width.flatten();
        let properties = child(node, "spPr");
        if let Some(properties) = properties.filter(|node| drawing(*node, "ln").is_some()) {
            gridlines::update_line(
                &mut edits,
                &xml,
                properties,
                Some(&series_outline(original)),
                Some(&series_outline(target)),
            )?;
        } else {
            let dash = series_dash_xml(target)?;
            if width.is_none() && dash.is_empty() {
                continue;
            }
            let no_fill = if after
                .scatter
                .as_ref()
                .is_some_and(|scatter| !scatter.connect[index])
            {
                "<a:noFill/>"
            } else {
                ""
            };
            let width = width.map_or_else(String::new, |width| format!(r#" w="{width}""#));
            let stroke = format!(r#"<a:ln xmlns:a="{A}"{width}>{no_fill}{dash}</a:ln>"#);
            if let Some(properties) = properties {
                edits.insert(&xml, properties, STROKE_TAIL, stroke)?;
            } else {
                edits.insert(
                    &xml,
                    node,
                    &[
                        "marker",
                        "dPt",
                        "invertIfNegative",
                        "pictureOptions",
                        "dLbls",
                        "trendline",
                        "errBars",
                        "cat",
                        "val",
                        "xVal",
                        "yVal",
                        "smooth",
                        "extLst",
                    ],
                    format!(r#"<c:spPr xmlns:c="{C}">{stroke}</c:spPr>"#),
                )?;
            }
        }
    }
    Ok(edits.write(xml))
}

pub(super) fn update(xml: String, before: &ChartStyle, after: &ChartStyle) -> Result<String> {
    let doc = Document::parse(&xml)?;
    let (kind, plot, graph) = plot(doc.root())?;
    let [primary_lines, secondary_lines] = line_groups(plot, graph);
    let line_graph = primary_lines.or(secondary_lines);
    let guide_graph = line_graph
        .filter(|node| node.has_tag_name((C, "stockChart")))
        .unwrap_or(graph);
    let chart = child(doc.root_element(), "chart").context("缺少图表内容")?;
    let mut edits = ChartXmlEdits::default();
    if before.plot_visible_only != after.plot_visible_only {
        edits.scalar(
            &xml,
            chart,
            "plotVisOnly",
            &["dispBlanksAs", "showDLblsOverMax", "extLst"],
            after
                .plot_visible_only
                .map(|visible| u8::from(visible).to_string()),
        )?;
    }
    if let (Some(before), Some(after)) = (&before.bar_3d, &after.bar_3d) {
        bar_3d::update_series(&mut edits, &xml, graph, before, after)?;
    }
    let target_kind = after.grouping_kind.unwrap_or(kind);
    if target_kind != kind && kind.radar_style().is_some() {
        let variant = target_kind
            .radar_style()
            .context("目标类型需要雷达图样式")?;
        edits.scalar(
            &xml,
            graph,
            "radarStyle",
            &["varyColors", "ser", "dLbls", "axId", "extLst"],
            Some(variant.into()),
        )?;
    } else if target_kind != kind {
        let target = target_kind;
        let directional_kind = if kind.is_horizontal() == target.is_horizontal() {
            kind
        } else {
            kind.with_bar_direction(target.is_horizontal())
                .context("方向切换适用于柱形图和条形图")?
        };
        ensure!(
            before.combination.is_none()
                && directional_kind.with_grouping(target.grouping()) == Some(target),
            "目标堆积方式与图表类型不匹配"
        );
        if directional_kind != kind {
            let direction = if target.is_horizontal() { "bar" } else { "col" };
            edits.scalar(
                &xml,
                graph,
                "barDir",
                &["grouping", "varyColors", "ser"],
                Some(direction.into()),
            )?;
            axes::update_bar_direction(&mut edits, &xml, plot, graph, target.is_horizontal())?;
        }
        if target.grouping() != kind.grouping() {
            edits.scalar(
                &xml,
                graph,
                "grouping",
                &["varyColors", "ser", "dLbls", "axId", "extLst"],
                Some(target.grouping().to_string()),
            )?;
        }
    }
    if let Some(line) = secondary_lines.or(primary_lines) {
        secondary::update_group(&mut edits, &xml, plot, graph, line, before, after)?;
    }
    if let (Some(before), Some(after)) = (&before.bubble, &after.bubble) {
        bubbles::update(&mut edits, &xml, graph, before, after)?;
        for (index, (old, value)) in bubble_properties(before)
            .into_iter()
            .zip(bubble_properties(after))
            .enumerate()
        {
            if old != value {
                edits.scalar(
                    &xml,
                    graph,
                    BUBBLE_KEYS[index],
                    &BUBBLE_KEYS[index + 1..],
                    Some(value),
                )?;
            }
        }
    }
    if let (Some(before), Some(after)) = (&before.category_date_scale, &after.category_date_scale)
        && before != after
    {
        axes::update_date_axis(&mut edits, &xml, plot, graph, before, after)?;
    }
    for (index, key) in LINE_GUIDES.iter().enumerate() {
        if before.line_guides[index] != after.line_guides[index] {
            let following = if index == 0 {
                &[
                    "hiLowLines",
                    "upDownBars",
                    "marker",
                    "smooth",
                    "gapDepth",
                    "axId",
                    "extLst",
                ][..]
            } else {
                &["upDownBars", "marker", "smooth", "axId", "extLst"][..]
            };
            let node = child(guide_graph, key);
            let previous = before.line_guides[index].as_ref();
            let next = after.line_guides[index].as_ref();
            if let (Some(node), Some(previous), Some(next)) = (node, previous, next) {
                let default = RunOutline::default();
                update_area_properties(
                    &mut edits,
                    &xml,
                    node,
                    &[],
                    (None, (previous != &default).then_some(previous)),
                    (None, (next != &default).then_some(next)),
                )?;
                continue;
            }
            edits.node(
                &xml,
                guide_graph,
                node,
                following,
                next.map(|guide| line_guide_markup(key, guide))
                    .transpose()?,
            )?;
        }
    }
    up_down::update(
        &mut edits,
        &xml,
        guide_graph,
        before.up_down_bars.as_ref(),
        after.up_down_bars.as_ref(),
    )?;
    if before.rounded_corners != after.rounded_corners {
        edits.scalar(
            &xml,
            doc.root_element(),
            "roundedCorners",
            &["style", "clrMapOvr", "pivotSource", "protection", "chart"],
            Some(if after.rounded_corners { "1" } else { "0" }.into()),
        )?;
    }
    update_area_properties(
        &mut edits,
        &xml,
        doc.root_element(),
        &[
            "txPr",
            "externalData",
            "printSettings",
            "userShapes",
            "extLst",
        ],
        (before.chart_fill.as_ref(), before.chart_border.as_ref()),
        (after.chart_fill.as_ref(), after.chart_border.as_ref()),
    )?;
    if before.plot_layout != after.plot_layout {
        layout::update(&mut edits, &xml, plot, after.plot_layout.as_ref())?;
    }
    update_area_properties(
        &mut edits,
        &xml,
        plot,
        &["extLst"],
        (before.plot_fill.as_ref(), before.plot_border.as_ref()),
        (after.plot_fill.as_ref(), after.plot_border.as_ref()),
    )?;
    if let (Some(before), Some(after)) = (&before.radial, &after.radial) {
        radial::update_series(&mut edits, &xml, graph, before, after)?;
    }
    if before.data_labels != after.data_labels {
        labels::update(
            &mut edits,
            &xml,
            graph,
            &before.data_labels,
            &after.data_labels,
        )?;
    }
    if let (Some(line), Some(before), Some(after)) =
        (line_graph, &before.combination, &after.combination)
        && before.line_labels != after.line_labels
    {
        labels::update(
            &mut edits,
            &xml,
            line,
            &before.line_labels,
            &after.line_labels,
        )?;
    }
    if let (Some(line), Some(old), Some(next)) = (
        secondary_lines,
        before
            .combination
            .as_ref()
            .and_then(|combo| combo.secondary_lines.as_ref()),
        after
            .combination
            .as_ref()
            .and_then(|combo| combo.secondary_lines.as_ref()),
    ) && old.labels != next.labels
    {
        labels::update(&mut edits, &xml, line, &old.labels, &next.labels)?;
    }
    let auto_title = |style: &ChartStyle| {
        style
            .radial
            .as_ref()
            .is_some_and(|radial| radial.auto_title)
    };
    let title_changed = before.title != after.title || auto_title(before) != auto_title(after);
    if title_changed
        || before.title_font != after.title_font
        || before.title_runs != after.title_runs
    {
        let title = child(chart, "title");
        let chart_tail = &[
            "pivotFmts",
            "view3D",
            "floor",
            "sideWall",
            "backWall",
            "plotArea",
        ];
        if after.title.is_empty() {
            edits.node(&xml, chart, title, &[], None)?;
        } else if let Some(title) = title {
            text::update_title(&mut edits, &xml, title, before, after)?;
        } else {
            let mut following = vec!["autoTitleDeleted"];
            following.extend(chart_tail);
            let overlay = if after.title_overlay {
                r#"<c:overlay val="1"/>"#
            } else {
                ""
            };
            let layout = layout::element_markup(after.title_layout.as_ref());
            edits.insert(
                &xml,
                chart,
                &following,
                format!(
                    r#"<c:title xmlns:c="{C}">{}{layout}{overlay}</c:title>"#,
                    text::title_markup(&after.title, &after.title_font, &after.title_effects)
                ),
            )?;
        }
        if title_changed {
            edits.scalar(
                &xml,
                chart,
                "autoTitleDeleted",
                chart_tail,
                Some(u8::from(after.title.is_empty()).to_string()),
            )?;
        }
    }
    if before.title_layout != after.title_layout
        && (!after.title.is_empty() || (auto_title(after) && !title_changed))
        && let Some(title) = child(chart, "title")
    {
        layout::update(&mut edits, &xml, title, after.title_layout.as_ref())?;
    }
    if before.title_overlay != after.title_overlay
        && (!after.title.is_empty() || (auto_title(after) && !title_changed))
        && let Some(title) = child(chart, "title")
    {
        edits.scalar(
            &xml,
            title,
            "overlay",
            &["spPr", "txPr", "extLst"],
            Some(u8::from(after.title_overlay).to_string()),
        )?;
    }
    if before.legend != after.legend
        || before.legend_overlay != after.legend_overlay
        || before.legend_font != after.legend_font
        || before.legend_layout != after.legend_layout
        || before.hidden_legend_entries != after.hidden_legend_entries
    {
        update_legend(&mut edits, &xml, chart, graph, kind, before, after)?;
    }
    if let (Some(before), Some(after)) = (&before.radial, &after.radial) {
        radial::update(&mut edits, &xml, chart, graph, before, after)?;
    }
    let before_connections = before
        .scatter
        .as_ref()
        .map(|scatter| scatter.connect.as_slice());
    let after_connections = after
        .scatter
        .as_ref()
        .map(|scatter| scatter.connect.as_slice());
    if let (Some(before), Some(after)) = (&before.scatter, &after.scatter) {
        if before.preset != after.preset {
            edits.scalar(
                &xml,
                graph,
                "scatterStyle",
                &["varyColors", "ser", "dLbls", "axId", "extLst"],
                Some(author::scatter_preset(&after.preset)?.into()),
            )?;
        }
        let prior = axes::Scale::from(before);
        let next = axes::Scale::from(after);
        if prior != next
            || before.x_major_unit != after.x_major_unit
            || before.x_minor_unit != after.x_minor_unit
            || before.x_gridlines != after.x_gridlines
            || before.x_minor_gridlines != after.x_minor_gridlines
            || before.x_gridline_styles != after.x_gridline_styles
        {
            let axis = axes::axis(plot, graph, false).context("图表缺少横轴")?;
            axes::update_scale(&mut edits, &xml, axis, prior, next)?;
            if before.x_major_unit != after.x_major_unit {
                edits.scalar(
                    &xml,
                    axis,
                    "majorUnit",
                    &["minorUnit", "dispUnits", "extLst"],
                    after.x_major_unit.map(|value| value.to_string()),
                )?;
            }
            if before.x_minor_unit != after.x_minor_unit {
                edits.scalar(
                    &xml,
                    axis,
                    "minorUnit",
                    &["dispUnits", "extLst"],
                    after.x_minor_unit.map(|value| value.to_string()),
                )?;
            }
            gridlines::update(
                &mut edits,
                &xml,
                axis,
                (
                    [before.x_gridlines, before.x_minor_gridlines],
                    &before.x_gridline_styles,
                ),
                (
                    [after.x_gridlines, after.x_minor_gridlines],
                    &after.x_gridline_styles,
                ),
            )?;
        }
    }
    if kind.radar_style().is_some() {
        for (index, ((old, new), series)) in before
            .radar_colors
            .iter()
            .zip(&after.radar_colors)
            .zip(ordered_series(plot, graph))
            .enumerate()
        {
            update_radar_colors(
                &mut edits,
                &xml,
                series,
                (
                    old,
                    before.series_fills.get(&index),
                    before.radar_stroke_paints.get(&index),
                ),
                (
                    new,
                    after.series_fills.get(&index),
                    after.radar_stroke_paints.get(&index),
                ),
            )?;
        }
    } else if before.colors != after.colors
        || before_connections != after_connections
        || before.series_fills != after.series_fills
    {
        let series = ordered_series(plot, graph);
        ensure!(series.len() == after.colors.len(), "系列颜色与图表不匹配");
        for (index, (series, (prior_color, color))) in series
            .into_iter()
            .zip(before.colors.iter().zip(&after.colors))
            .enumerate()
        {
            let prior = before_connections.map(|connections| connections[index]);
            let connected = after_connections.map(|connections| connections[index]);
            let old_fill = before.series_fills.get(&index);
            let fill = after.series_fills.get(&index);
            let is_line_3d = after.line_3d.is_some();
            if is_line_3d && prior_color != color {
                series_markup(
                    &mut edits,
                    &xml,
                    series,
                    kind,
                    color,
                    connected,
                    (old_fill != fill).then_some(fill),
                )?;
            } else if old_fill != fill && (fill.is_some() || is_line_3d) {
                update_area_properties(
                    &mut edits,
                    &xml,
                    series,
                    &[
                        "dPt",
                        "dLbls",
                        "trendline",
                        "errBars",
                        "cat",
                        "val",
                        "extLst",
                    ],
                    (old_fill, None),
                    (fill, None),
                )?;
            } else if fill.is_none()
                && (prior_color != color || prior != connected || old_fill.is_some())
            {
                let kind = super::graph_kind(series.parent().context("图表系列缺少图组")?)?;
                series_markup(&mut edits, &xml, series, kind, color, connected, None)?;
            }
        }
    }
    if before.bar_point_fills != after.bar_point_fills {
        bar_points::update(
            &mut edits,
            &xml,
            plot,
            graph,
            &before.bar_point_fills,
            &after.bar_point_fills,
        )?;
    }
    if before.line_styles != after.line_styles
        || (kind != target_kind && kind.radar_style().is_some())
    {
        let series = ordered_series(plot, graph);
        ensure!(
            (kind.uses_series_stroke() || kind.radar_style().is_some() || line_graph.is_some())
                && series.len() == after.line_styles.len()
                && series.len() == before.line_styles.len(),
            "折线样式数量与系列不一致"
        );
        let groups = if line_graph.is_some() {
            [primary_lines, secondary_lines]
        } else {
            [Some(graph), None]
        };
        for stroke_graph in groups.into_iter().flatten() {
            let members = || {
                series
                    .iter()
                    .copied()
                    .enumerate()
                    .filter(|(_, node)| node.parent() == Some(stroke_graph))
                    .map(|(index, node)| {
                        (node, &before.line_styles[index], &after.line_styles[index])
                    })
            };
            let enable_markers = (kind.is_line() || line_graph.is_some())
                && child(stroke_graph, "marker").is_some_and(|marker| !super::chart_bool(marker))
                && members()
                    .any(|(_, before, after)| before.symbol == "none" && after.symbol != "none");
            if enable_markers {
                edits.scalar(
                    &xml,
                    stroke_graph,
                    "marker",
                    &["smooth", "axId", "extLst"],
                    Some("1".into()),
                )?;
            }
            for (series, before, after) in members() {
                if kind != target_kind
                    && kind.radar_style().is_some()
                    && child(series, "marker").is_none()
                {
                    let mut projected = before.clone();
                    projected.symbol = if target_kind == ChartKind::RadarMarker {
                        "auto"
                    } else {
                        "none"
                    }
                    .into();
                    line_markup(&mut edits, &xml, series, &projected, after, enable_markers)?;
                } else {
                    line_markup(&mut edits, &xml, series, before, after, enable_markers)?;
                }
            }
        }
    }
    let value_scale = |style: &ChartStyle| axes::Scale {
        bounds: style.bounds,
        reverse: style.axes.reverse_values,
        log_base: style.axes.log_base,
    };
    let prior = value_scale(before);
    let next = value_scale(after);
    if prior != next
        || before.gridlines != after.gridlines
        || before.minor_gridlines != after.minor_gridlines
        || before.value_gridlines != after.value_gridlines
    {
        let axis = axes::axis(plot, graph, true).context("图表缺少数值轴")?;
        axes::update_scale(&mut edits, &xml, axis, prior, next)?;
        gridlines::update(
            &mut edits,
            &xml,
            axis,
            (
                [before.gridlines, before.minor_gridlines],
                &before.value_gridlines,
            ),
            (
                [after.gridlines, after.minor_gridlines],
                &after.value_gridlines,
            ),
        )?;
    }
    if before.axes != after.axes || kind != target_kind {
        axes::update(
            &mut edits,
            &xml,
            plot,
            graph,
            (kind, target_kind),
            &before.axes,
            &after.axes,
        )?;
    }
    if before.axis_layout != after.axis_layout
        && let (Some(before), Some(after)) = (&before.axis_layout, &after.axis_layout)
    {
        axes::update_layout(&mut edits, &xml, chart, plot, graph, before, after)?;
    }
    if before.major_unit != after.major_unit {
        let axis = axes::axis(plot, graph, true).context("图表缺少数值轴")?;
        edits.scalar(
            &xml,
            axis,
            "majorUnit",
            &["minorUnit", "dispUnits", "extLst"],
            after.major_unit.map(|num| num.to_string()),
        )?;
    }
    if before.minor_unit != after.minor_unit {
        let axis = axes::axis(plot, graph, true).context("图表缺少数值轴")?;
        edits.scalar(
            &xml,
            axis,
            "minorUnit",
            &["dispUnits", "extLst"],
            after.minor_unit.map(|num| num.to_string()),
        )?;
    }
    if before.gap_width != after.gap_width {
        ensure!(kind.is_bar(), "柱宽间距适用于柱形图和条形图");
        edits.scalar(
            &xml,
            graph,
            "gapWidth",
            &["gapDepth", "shape", "overlap", "serLines", "axId", "extLst"],
            Some(after.gap_width.to_string()),
        )?;
    }
    if let (Some(before), Some(after)) = (&before.bar_3d, &after.bar_3d) {
        bar_3d::update(&mut edits, &xml, chart, graph, before, after)?;
    }
    if let (Some(before), Some(after)) = (
        before.area_3d.as_ref().or(before.line_3d.as_ref()),
        after.area_3d.as_ref().or(after.line_3d.as_ref()),
    ) {
        bar_3d::update(&mut edits, &xml, chart, graph, before, after)?;
        bar_3d::update_series_axis(&mut edits, &xml, plot, graph, before, after)?;
    }
    if before.overlap != after.overlap {
        edits.scalar(
            &xml,
            graph,
            "overlap",
            &["serLines", "axId", "extLst"],
            after.overlap.map(|value| value.to_string()),
        )?;
    }
    if before.series_lines != after.series_lines {
        let previous = before.series_lines.as_ref();
        let next = after.series_lines.as_ref();
        let node = child(graph, "serLines");
        if let (Some(node), Some(previous), Some(next)) = (node, previous, next) {
            let default = RunOutline::default();
            update_area_properties(
                &mut edits,
                &xml,
                node,
                &[],
                (None, (previous != &default).then_some(previous)),
                (None, (next != &default).then_some(next)),
            )?;
        } else {
            edits.node(
                &xml,
                graph,
                node,
                &["axId", "extLst"],
                next.map(|guide| line_guide_markup("serLines", guide))
                    .transpose()?,
            )?;
        }
    }
    Ok(edits.write(xml))
}
