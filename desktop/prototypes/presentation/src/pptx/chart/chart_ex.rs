use super::{
    Assignments, CellValue, ChartRequest, DataPlan, Document, Node, SlideTheme, XmlEdits, insert,
    style, workbook,
};
use crate::document::{Chart, ChartData, ChartFill, ChartKind, ChartSeries, ChartStyle, Paint};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

pub(in crate::pptx) const CX: &str = "http://schemas.microsoft.com/office/drawing/2014/chartex";
const CX1: &str = "http://schemas.microsoft.com/office/drawing/2015/9/8/chartex";
const CX2: &str = "http://schemas.microsoft.com/office/drawing/2015/10/21/chartex";
const CS: &str = "http://schemas.microsoft.com/office/drawing/2012/chartStyle";
const TITLE_DEFAULT: &str = "图表标题";
pub(super) const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

pub(in crate::pptx) fn child<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|node| node.has_tag_name((CX, name)))
}

pub(in crate::pptx) fn choice_frame<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    if !node.has_tag_name((crate::pptx::MC, "AlternateContent")) {
        return None;
    }
    let choice = node.children().find(|branch| {
        branch.has_tag_name((crate::pptx::MC, "Choice"))
            && branch.attribute("Requires").is_some_and(|requires| {
                requires.split_whitespace().all(|prefix| {
                    matches!(
                        branch.lookup_namespace_uri(Some(prefix)),
                        Some(CX | CX1 | CX2)
                    )
                })
            })
    })?;
    choice.children().find(|frame| {
        frame.has_tag_name((crate::pptx::P, "graphicFrame"))
            && crate::pptx::named(*frame, "graphicData")
                .and_then(|data| child(data, "chart"))
                .is_some()
    })
}

pub(in crate::pptx) fn chart_style(kind: ChartKind) -> String {
    // MS-ODRAWXML CT_ChartStyle requires all style entries in this order.
    let sections = [
        "axisTitle",
        "categoryAxis",
        "chartArea",
        "dataLabel",
        "dataLabelCallout",
        "dataPoint",
        "dataPoint3D",
        "dataPointLine",
        "dataPointMarker",
        "dataPointWireframe",
        "dataTable",
        "downBar",
        "dropLine",
        "errorBar",
        "floor",
        "gridlineMajor",
        "gridlineMinor",
        "hiLoLine",
        "leaderLine",
        "legend",
        "plotArea",
        "plotArea3D",
        "seriesAxis",
        "seriesLine",
        "title",
        "trendline",
        "trendlineLabel",
        "upBar",
        "valueAxis",
        "wall",
    ];
    let line = r#"<a:ln w="9525"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="15000"/><a:lumOff val="85000"/></a:schemeClr></a:solidFill></a:ln>"#;
    let dark = r#"<a:schemeClr val="tx1"/>"#;
    let label =
        r#"<a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr>"#;
    let waterfall = kind == ChartKind::Waterfall;
    let id = match kind {
        ChartKind::Waterfall => 395,
        ChartKind::Treemap => 410,
        ChartKind::Sunburst => 381,
        ChartKind::Histogram | ChartKind::Pareto => 366,
        ChartKind::BoxWhisker => 406,
        _ => 419,
    };
    let mut xml = format!(r#"<cs:chartStyle xmlns:cs="{CS}" xmlns:a="{A}" id="{id}">"#);
    for section in sections {
        let (font, size, shape) = match section {
            "chartArea" => (
                dark,
                1330,
                format!(r#"<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>{line}"#),
            ),
            "categoryAxis" => (label, 1197, line.to_owned()),
            "dataLabel" => (label, 1197, String::new()),
            "valueAxis" | "legend" if waterfall => (label, 1197, String::new()),
            "gridlineMajor" | "gridlineMinor" if waterfall => (label, 0, line.to_owned()),
            "dataPoint" => (
                dark,
                0,
                r#"<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>"#.into(),
            ),
            "title" => (label, 1862, String::new()),
            _ => (dark, 0, String::new()),
        };
        let modifiers = if matches!(section, "chartArea" | "plotArea") {
            r#" mods="allowNoFillOverride allowNoLineOverride""#
        } else {
            ""
        };
        let fill = if section == "dataPoint" {
            r#"<cs:fillRef idx="0"><cs:styleClr val="auto"/></cs:fillRef>"#
        } else {
            r#"<cs:fillRef idx="0"/>"#
        };
        xml.push_str(&format!(r#"<cs:{section}{modifiers}><cs:lnRef idx="0"/>{fill}<cs:effectRef idx="0"/><cs:fontRef idx="minor">{font}</cs:fontRef>"#));
        if !shape.is_empty() {
            xml.push_str(&format!("<cs:spPr>{shape}</cs:spPr>"));
        }
        if size != 0 {
            xml.push_str(&format!(r#"<cs:defRPr sz="{size}"/>"#));
        }
        xml.push_str(&format!("</cs:{section}>"));
    }
    xml.push_str("</cs:chartStyle>");
    xml
}

pub(in crate::pptx) fn color_style(style: &ChartStyle) -> String {
    let colors = if let Some(hierarchy) = &style.hierarchy {
        super::hierarchy::palette_markup(&hierarchy.palette)
    } else {
        (0..6)
            .map(|index| {
                if let Some(model) = &style.waterfall
                    && index < 3
                {
                    super::waterfall::role_markup(&model.role_fills, index)
                } else {
                    format!(r#"<a:schemeClr val="accent{}"/>"#, index + 1)
                }
            })
            .collect()
    };
    format!(
        r#"<cs:colorStyle xmlns:cs="{CS}" xmlns:a="{A}" meth="cycle" id="10">{colors}<cs:variation/></cs:colorStyle>"#
    )
}

struct ChartExSeries<'a, 'i> {
    kind: ChartKind,
    space: Node<'a, 'i>,
    chart: Node<'a, 'i>,
    plot: Node<'a, 'i>,
    series: Node<'a, 'i>,
    companion: Option<Node<'a, 'i>>,
    categories: Option<Node<'a, 'i>>,
    values: Node<'a, 'i>,
}

impl<'a, 'i> ChartExSeries<'a, 'i> {
    fn new(space: Node<'a, 'i>) -> Result<Self> {
        let chart = child(space, "chart").context("缺少 ChartEx 图表")?;
        let plot = child(chart, "plotArea").context("缺少 ChartEx 绘图区")?;
        let region = child(plot, "plotAreaRegion").context("缺少 ChartEx 绘图区域")?;
        let mut series = region
            .children()
            .filter(|node| node.has_tag_name((CX, "series")));
        let item = series.next().context("缺少 ChartEx 数据系列")?;
        let companion = series.next();
        let kind = match item.attribute("layoutId") {
            Some("funnel") => ChartKind::Funnel,
            Some("waterfall") => ChartKind::Waterfall,
            Some("treemap") => ChartKind::Treemap,
            Some("sunburst") => ChartKind::Sunburst,
            Some("clusteredColumn")
                if companion.is_some_and(|node| {
                    node.attribute("layoutId") == Some("paretoLine")
                        && node.attribute("ownerIdx") == Some("0")
                        && child(node, "dataId").is_none()
                }) =>
            {
                ChartKind::Pareto
            }
            Some("clusteredColumn")
                if child(item, "layoutPr")
                    .and_then(|node| child(node, "binning"))
                    .is_some() =>
            {
                ChartKind::Histogram
            }
            _ => anyhow::bail!("暂未呈现此 ChartEx 图表类型"),
        };
        ensure!(
            series.next().is_none() && (companion.is_none() || kind == ChartKind::Pareto),
            "暂未呈现多系列 ChartEx 图表"
        );
        let id = child(item, "dataId")
            .and_then(|node| node.attribute("val"))
            .context("缺少漏斗图数据 ID")?;
        let data = child(space, "chartData")
            .and_then(|container| {
                container.children().find(|node| {
                    node.has_tag_name((CX, "data")) && node.attribute("id") == Some(id)
                })
            })
            .context("未找到漏斗图数据")?;
        let dimension = |name, ty| {
            data.children()
                .find(|node| node.has_tag_name((CX, name)) && node.attribute("type") == Some(ty))
        };
        Ok(Self {
            kind,
            space,
            chart,
            plot,
            series: item,
            companion,
            categories: dimension("strDim", "cat"),
            values: dimension(
                "numDim",
                if kind.is_hierarchical() {
                    "size"
                } else {
                    "val"
                },
            )
            .context("ChartEx 图表缺少数值缓存")?,
        })
    }

    fn series_text(&self) -> Option<Node<'a, 'i>> {
        child(self.series, "tx").and_then(|node| child(node, "txData"))
    }

    fn axis(&self) -> Option<Node<'a, 'i>> {
        self.plot
            .children()
            .find(|node| node.has_tag_name((CX, "axis")) && child(*node, "catScaling").is_some())
    }
}

pub(super) fn cache<'a, 'i>(dimension: Node<'a, 'i>) -> Result<Vec<Option<Node<'a, 'i>>>> {
    level_cache(child(dimension, "lvl").context("ChartEx 图表缺少缓存级别")?)
}

fn level_cache<'a, 'i>(level: Node<'a, 'i>) -> Result<Vec<Option<Node<'a, 'i>>>> {
    let count = level
        .attribute("ptCount")
        .context("漏斗图缺少缓存点数")?
        .parse::<usize>()?;
    ensure!((1..=10000).contains(&count), "漏斗图缓存点数超出范围");
    let mut points = vec![None; count];
    for point in level
        .children()
        .filter(|node| node.has_tag_name((CX, "pt")))
    {
        let index = point
            .attribute("idx")
            .context("漏斗图缺少缓存索引")?
            .parse::<usize>()?;
        ensure!(
            points
                .get_mut(index)
                .context("漏斗图缓存索引越界")?
                .replace(point)
                .is_none(),
            "漏斗图缓存索引重复"
        );
    }
    Ok(points)
}

fn hierarchy_cache<'a, 'i>(dimension: Node<'a, 'i>) -> Result<Vec<Vec<Option<Node<'a, 'i>>>>> {
    dimension
        .children()
        .filter(|node| node.has_tag_name((CX, "lvl")))
        .map(level_cache)
        .collect()
}

pub(super) fn value(point: Option<Node<'_, '_>>) -> Result<Option<f64>> {
    let Some(text) = point
        .and_then(|node| node.text())
        .filter(|text| !text.trim().is_empty())
    else {
        return Ok(None);
    };
    let value: f64 = text.trim().parse()?;
    ensure!(value.is_finite(), "漏斗图数据必须使用有限数值");
    Ok(Some(value))
}

pub(super) fn area_fill(parent: Node<'_, '_>, theme: &SlideTheme) -> Option<ChartFill> {
    let node = style::fill(child(parent, "spPr")?)?;
    if node.has_tag_name((A, "pattFill")) {
        return crate::pptx::pattern::read(node, theme, None)
            .ok()
            .map(ChartFill::Pattern);
    }
    crate::pptx::geometry::read_paint(Some(node), theme, None, true)
        .ok()
        .map(ChartFill::Paint)
}

pub(super) fn read(space: Node<'_, '_>, theme: &SlideTheme) -> Result<Chart> {
    if super::box_whisker::is_box(space) {
        return super::box_whisker::read(space, theme);
    }
    let graph = ChartExSeries::new(space)?;
    let values = cache(graph.values)?
        .into_iter()
        .map(value)
        .collect::<Result<Vec<_>>>()?;
    let hierarchy_paths = if graph.kind.is_hierarchical() {
        Some(if let Some(dimension) = graph.categories {
            super::hierarchy::paths(&hierarchy_cache(dimension)?, values.len())?
        } else {
            super::implicit_categories(values.len())
                .map(|label| vec![label])
                .collect()
        })
    } else {
        None
    };
    let categories = if let Some(paths) = &hierarchy_paths {
        super::hierarchy::leaves(paths)?
    } else if let Some(dimension) = graph.categories {
        cache(dimension)?
            .into_iter()
            .map(|point| point.and_then(|node| node.text()).unwrap_or("").to_owned())
            .collect()
    } else {
        super::implicit_categories(values.len()).collect()
    };
    let name = graph
        .series_text()
        .and_then(|node| child(node, "v"))
        .and_then(|node| node.text())
        .unwrap_or("")
        .to_owned();
    let model = ChartRequest {
        kind: graph.kind,
        data: super::ChartEdit {
            categories: Some(categories),
            hierarchy_paths,
            data: Some(vec![ChartSeries { name, values }]),
            ..Default::default()
        },
        ..Default::default()
    }
    .model()?;
    let mut chart = model.model;
    chart.implicit_categories = graph.categories.is_none();
    chart.can_edit_data = child(graph.space, "chartData")
        .and_then(|node| child(node, "externalData"))
        .is_none()
        && std::iter::once(graph.values)
            .chain(graph.categories)
            .chain(graph.series_text())
            .all(|node| child(node, "f").is_none());
    read_title(graph.chart, graph.kind, &mut chart.style);
    let series_fill = area_fill(graph.series, theme);
    if !graph.kind.is_hierarchical() {
        chart.style.funnel_series_explicit_fill = Some(series_fill.is_some());
        if let Some(fill) = &series_fill {
            chart.style.colors[0] = style::series_palette_color(fill);
            if style::is_series_fill_override(fill) {
                chart.style.series_fills.insert(0, fill.clone());
            }
        }
    }
    chart.style.chart_fill = area_fill(graph.space, theme);
    chart.style.plot_fill = area_fill(graph.plot, theme);
    for point in graph
        .series
        .children()
        .filter(|node| node.has_tag_name((CX, "dataPt")))
    {
        if let Some(index) = point
            .attribute("idx")
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|&index| {
                index
                    < if graph.kind.is_hierarchical() {
                        chart.data.hierarchy_nodes.len()
                    } else {
                        chart.data.categories.len()
                    }
            })
            && let Some(fill) = area_fill(point, theme)
        {
            chart.style.funnel_point_fills.insert(index, fill);
        }
    }
    read_labels(&mut chart.style, graph.series, graph.kind);
    if graph.kind == ChartKind::Waterfall {
        super::waterfall::read(
            &mut chart.style,
            graph.chart,
            graph.plot,
            graph.series,
            chart.data.categories.len(),
        );
        return Ok(chart);
    }
    if graph.kind.is_hierarchical() {
        super::hierarchy::read(
            graph.kind,
            &mut chart.style,
            graph.chart,
            graph.series,
            series_fill,
        );
        return Ok(chart);
    }
    if graph.kind.is_statistical() {
        super::statistical::read(
            graph.kind,
            &mut chart.style,
            graph.chart,
            graph.plot,
            graph.series,
            graph.companion,
            graph.categories.is_some(),
            theme,
        );
        return Ok(chart);
    }
    let axis = graph.axis();
    chart.style.axes.category_hidden =
        axis.is_some_and(|axis| matches!(axis.attribute("hidden"), Some("1" | "true")));
    chart.style.funnel_category_labels =
        Some(axis.and_then(|axis| child(axis, "tickLabels")).is_some());
    chart.style.funnel_gap = Some(
        axis.and_then(|axis| child(axis, "catScaling"))
            .and_then(|scaling| scaling.attribute("gapWidth"))
            .and_then(|text| text.parse().ok())
            .unwrap_or(0.06),
    );
    Ok(chart)
}

pub(super) fn read_labels(style: &mut ChartStyle, series: Node<'_, '_>, kind: ChartKind) {
    let labels = &mut style.data_labels.chart.settings;
    let label_panel = child(series, "dataLabels");
    if kind != ChartKind::Funnel {
        labels.position = label_panel
            .and_then(|node| node.attribute("pos"))
            .and_then(|position| style::labels::position(position).ok().flatten());
    }
    if let Some(visibility) = label_panel.and_then(|node| child(node, "visibility")) {
        let flag = |key| {
            visibility
                .attribute(key)
                .map(|value| matches!(value, "1" | "true"))
        };
        labels.value = flag("value");
        labels.category = flag("categoryName");
        labels.series = flag("seriesName");
    }
}

pub(super) fn read_title(chart: Node<'_, '_>, kind: ChartKind, style: &mut ChartStyle) {
    if let Some(title) = child(chart, "title") {
        let text = child(title, "tx")
            .and_then(|node| child(node, "txData"))
            .and_then(|node| child(node, "v"))
            .and_then(|node| node.text())
            .map(str::to_owned)
            .or_else(|| {
                child(title, "tx")
                    .and_then(|node| child(node, "rich"))
                    .map(|rich| {
                        rich.children()
                            .filter(|node| node.has_tag_name((A, "p")))
                            .map(|paragraph| {
                                paragraph
                                    .descendants()
                                    .filter(|node| node.has_tag_name((A, "t")))
                                    .filter_map(|node| node.text())
                                    .collect::<String>()
                            })
                            .collect::<Vec<_>>()
                            .join("\n")
                    })
            });
        style.title = text.unwrap_or_else(|| {
            if kind != ChartKind::Funnel {
                String::new()
            } else {
                TITLE_DEFAULT.to_owned()
            }
        });
        style.title_overlay = matches!(title.attribute("overlay"), Some("1" | "true"));
    }
}

pub(super) fn escape(text: &str) -> String {
    insert::escape(text).replace('>', "&gt;")
}

pub(super) fn formulas<'a>(node: Node<'a, '_>) -> Option<&'a str> {
    child(node, "f")
        .and_then(|node| node.text())
        .filter(|value| !value.trim().is_empty())
}

pub(super) fn update_level<T: ToString + PartialEq>(
    edits: &mut XmlEdits,
    xml: &str,
    level: Node<'_, '_>,
    points: &[Option<Node<'_, '_>>],
    previous: &[Option<T>],
    next: &[Option<T>],
) -> Result<()> {
    for (index, ((node, old), new)) in points.iter().zip(previous).zip(next).enumerate() {
        if old == new {
            continue;
        }
        match (*node, new) {
            (Some(node), Some(text)) => super::set_cache_text(edits, xml, node, &text.to_string())?,
            (Some(node), None) => edits.spans.push((node.range(), String::new())),
            (None, Some(text)) => edits.insert_before(
                xml,
                level,
                points[index + 1..]
                    .iter()
                    .flatten()
                    .next()
                    .copied()
                    .or_else(|| child(level, "extLst")),
                format!(
                    r#"<cx:pt xmlns:cx="{CX}" idx="{index}">{}</cx:pt>"#,
                    escape(&text.to_string())
                ),
            )?,
            (None, None) => {}
        }
    }
    Ok(())
}

pub(super) fn plan_data(xml: &str, root: Node<'_, '_>, data: &ChartData) -> Result<DataPlan> {
    if super::box_whisker::is_box(root) {
        return super::box_whisker::plan_data(xml, root, data);
    }
    let graph = ChartExSeries::new(root)?;
    let values = cache(graph.values)?;
    super::validate_data(data, values.len(), 1)?;
    let mut edits = XmlEdits::default();
    let mut cells = Assignments::new();
    let series = &data.series[0];
    let previous = values
        .iter()
        .copied()
        .map(value)
        .collect::<Result<Vec<_>>>()?;
    update_level(
        &mut edits,
        xml,
        child(graph.values, "lvl").context("ChartEx 图表缺少数值缓存")?,
        &values,
        &previous,
        &series.values,
    )?;
    if let Some(formula) = formulas(graph.values) {
        workbook::assign(
            &mut cells,
            formula,
            previous
                .into_iter()
                .zip(series.values.iter().copied())
                .map(|(old, new)| (CellValue::Number(old), CellValue::Number(new)))
                .collect(),
        )?;
    }
    if let Some(category) = graph.categories {
        if let Some(paths) = &data.hierarchy_paths {
            let levels = hierarchy_cache(category)?;
            let count = paths.len();
            let original = super::hierarchy::paths(&levels, count)?;
            let depth = levels.len();
            let native_points: Vec<_> = graph
                .series
                .children()
                .filter(|node| node.has_tag_name((CX, "dataPt")))
                .filter_map(|node| {
                    let index = node.attribute_node("idx")?;
                    Some((index.value().parse::<usize>().ok()?, index))
                })
                .collect();
            let mapped = super::hierarchy::remap_indices(
                &super::hierarchy::nodes(&original),
                &data.hierarchy_nodes,
                native_points.iter().map(|(index, _)| *index),
            )?;
            for (index, attribute) in native_points {
                if let Some(&next) = mapped.get(&index)
                    && next != index
                {
                    edits
                        .spans
                        .push((attribute.range_value(), next.to_string()));
                }
            }
            ensure!(
                super::hierarchy::max_depth(paths) <= depth,
                "层级路径超出原始工作表级别数"
            );
            let dimensions = child(category, "f")
                .and_then(|source| {
                    source.text().map(|formula| {
                        workbook::hierarchy_columns(
                            formula,
                            depth,
                            count,
                            source.attribute("dir") == Some("row"),
                        )
                    })
                })
                .transpose()?;
            fn lookup(path: &[String], depth: usize) -> &str {
                path.get(depth).map_or("", String::as_str)
            }
            for (level, points) in levels.iter().rev().enumerate() {
                let previous: Vec<_> = points
                    .iter()
                    .map(|point| point.map(|node| node.text().unwrap_or("").to_owned()))
                    .collect();
                let next: Vec<_> = paths
                    .iter()
                    .zip(&original)
                    .zip(&previous)
                    .map(|((path, old), raw)| {
                        let label = lookup(path, level);
                        let preserved = lookup(old, level) == label;
                        if preserved {
                            raw.clone()
                        } else {
                            Some(label.to_owned())
                        }
                    })
                    .collect();
                update_level(
                    &mut edits,
                    xml,
                    points
                        .first()
                        .and_then(|point| *point)
                        .and_then(|point| point.parent())
                        .or_else(|| {
                            category
                                .children()
                                .filter(|node| node.has_tag_name((CX, "lvl")))
                                .nth(depth - level - 1)
                        })
                        .context("缺少图表层级级别")?,
                    points,
                    &previous,
                    &next,
                )?;
                if let Some(dimensions) = &dimensions {
                    workbook::assign(
                        &mut cells,
                        &dimensions[level],
                        previous
                            .into_iter()
                            .zip(next)
                            .map(|(old, new)| {
                                (
                                    CellValue::Text(old.unwrap_or_default()),
                                    CellValue::Text(new.unwrap_or_default()),
                                )
                            })
                            .collect(),
                    )?;
                }
            }
        } else {
            let points = cache(category)?;
            let previous: Vec<_> = points
                .iter()
                .map(|point| point.and_then(|node| node.text()).map(str::to_owned))
                .collect();
            ensure!(
                previous.len() == data.categories.len(),
                "漏斗图类别数量不匹配"
            );
            let next: Vec<_> = previous
                .iter()
                .zip(&data.categories)
                .map(|(old, new)| {
                    if old.is_none() && new.is_empty() {
                        None
                    } else {
                        Some(new.clone())
                    }
                })
                .collect();
            update_level(
                &mut edits,
                xml,
                child(category, "lvl").context("ChartEx 图表缺少类别缓存")?,
                &points,
                &previous,
                &next,
            )?;
            if let Some(formula) = formulas(category) {
                workbook::assign(
                    &mut cells,
                    formula,
                    previous
                        .into_iter()
                        .zip(next)
                        .map(|(old, new)| {
                            (
                                CellValue::Text(old.unwrap_or_default()),
                                CellValue::Text(new.unwrap_or_default()),
                            )
                        })
                        .collect(),
                )?;
            }
        }
    } else {
        ensure!(
            data.categories
                .iter()
                .cloned()
                .eq(super::implicit_categories(values.len())),
            "漏斗图没有类别来源，不能更改默认类别编号"
        );
    }
    if let Some(text) = graph.series_text() {
        let node = child(text, "v").context("缺少漏斗图系列名称")?;
        super::set_cache_text(&mut edits, xml, node, &series.name)?;
        if let Some(formula) = formulas(text) {
            workbook::assign(
                &mut cells,
                formula,
                vec![(
                    CellValue::Text(node.text().unwrap_or("").into()),
                    CellValue::Text(series.name.clone()),
                )],
            )?;
        }
    } else if !series.name.is_empty() {
        ensure!(
            child(graph.series, "tx").is_none(),
            "暂未编辑此系列名称类型"
        );
        edits.insert_before(
            xml,
            graph.series,
            graph.series.first_element_child(),
            series_markup(&series.name, None),
        )?;
    }
    Ok(DataPlan {
        edits,
        cells,
        style_sources: Default::default(),
    })
}

pub(super) fn properties(fill: &ChartFill) -> String {
    format!(
        r#"<cx:spPr xmlns:cx="{CX}">{}</cx:spPr>"#,
        style::fill_markup(fill)
    )
}

pub(super) fn solid(color: &str) -> ChartFill {
    ChartFill::Paint(Paint {
        color: Some(color.to_owned()),
        ..Default::default()
    })
}

pub(super) fn title_markup(title: &str, overlay: bool) -> String {
    let paragraphs: String = title
        .split('\n')
        .map(|line| format!(r#"<a:p><a:r><a:t>{}</a:t></a:r></a:p>"#, escape(line)))
        .collect();
    format!(
        r#"<cx:title xmlns:cx="{CX}" xmlns:a="{A}" pos="t" align="ctr" overlay="{}"><cx:tx><cx:rich><a:bodyPr/><a:lstStyle/>{paragraphs}</cx:rich></cx:tx></cx:title>"#,
        u8::from(overlay)
    )
}

pub(super) fn series_markup(name: &str, column: Option<&str>) -> String {
    let formula = column
        .map(|column| format!("<cx:f>Sheet1!${column}$1</cx:f>"))
        .unwrap_or_default();
    format!(
        r#"<cx:tx xmlns:cx="{CX}"><cx:txData>{formula}<cx:v>{}</cx:v></cx:txData></cx:tx>"#,
        escape(name)
    )
}

pub(super) fn label_position_markup(style: &ChartStyle) -> String {
    style
        .data_labels
        .chart
        .settings
        .position
        .as_ref()
        .map(|position| format!(r#" pos="{position}""#))
        .unwrap_or_default()
}

pub(super) fn read_legend(style: &mut ChartStyle, chart: Node<'_, '_>) {
    let legend = child(chart, "legend");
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
}

pub(super) fn edit_legend(style: &mut ChartStyle, options: &mut Map<String, Value>) -> Result<()> {
    if let Some(legend) = options.remove("legend") {
        style.legend = if legend.is_null() {
            None
        } else {
            style::legend_position(legend.as_str().context("无效 ChartEx 图例位置")?)?
        };
    }
    if let Some(overlay) = options.remove("legendOverlay") {
        style.legend_overlay = serde_json::from_value(overlay)?;
    }
    style.legend_overlay &= style.legend.is_some();
    Ok(())
}

pub(super) fn legend_markup(style: &ChartStyle) -> String {
    style
        .legend
        .as_deref()
        .map(|position| {
            format!(
                r#"<cx:legend xmlns:cx="{CX}" pos="{position}" align="ctr" overlay="{}"/>"#,
                u8::from(style.legend_overlay)
            )
        })
        .unwrap_or_default()
}

pub(super) fn update_legend(
    edits: &mut XmlEdits,
    xml: &str,
    chart: Node<'_, '_>,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<()> {
    if before.legend != after.legend || before.legend_overlay != after.legend_overlay {
        if let (Some(legend), Some(position)) = (child(chart, "legend"), &after.legend) {
            crate::pptx::patch_attributes(
                legend,
                xml,
                [
                    ("pos", Some(position.clone())),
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
    Ok(())
}

pub(super) fn visibility(style: &ChartStyle) -> String {
    let labels = &style.data_labels.chart.settings;
    let attrs: String = [
        ("seriesName", labels.series),
        ("categoryName", labels.category),
        ("value", labels.value),
    ]
    .into_iter()
    .filter_map(|(name, val)| val.map(|value| format!(r#" {name}="{}""#, u8::from(value))))
    .collect();
    if attrs.is_empty() {
        attrs
    } else {
        format!(r#"<cx:visibility xmlns:cx="{CX}"{attrs}/>"#)
    }
}

pub(super) fn author(chart: &Chart) -> Result<String> {
    if chart.kind == ChartKind::BoxWhisker {
        return super::box_whisker::author(chart);
    }
    let style = &chart.style;
    let series = &chart.data.series[0];
    let count = series.values.len();
    let end = count + 1;
    let paths = chart.data.hierarchy_paths.as_deref();
    let depth = paths.map(super::hierarchy::max_depth).unwrap_or(1);
    let category_column = workbook::column_label(depth);
    let value_column = workbook::column_label(if chart.implicit_categories {
        1
    } else {
        depth + 1
    });
    let mut category_levels = String::new();
    for level in (0..depth).rev() {
        category_levels.push_str(&format!(r#"<cx:lvl ptCount="{count}">"#));
        for (index, category) in chart.data.categories.iter().enumerate() {
            let text = paths.map_or(category.as_str(), |paths| {
                paths[index].get(level).map_or("", String::as_str)
            });
            category_levels.push_str(&format!(r#"<cx:pt idx="{index}">{}</cx:pt>"#, escape(text)));
        }
        category_levels.push_str("</cx:lvl>");
    }
    let category_cache = if chart.implicit_categories {
        String::new()
    } else {
        let direction = if paths.is_some() { r#" dir="col""# } else { "" };
        format!(
            r#"<cx:strDim type="cat"><cx:f{direction}>Sheet1!$A$2:${category_column}${end}</cx:f>{category_levels}</cx:strDim>"#
        )
    };
    let dimension = if paths.is_some() { "size" } else { "val" };
    let values: String = series
        .values
        .iter()
        .enumerate()
        .filter_map(|(index, value)| {
            value.map(|value| format!(r#"<cx:pt idx="{index}">{value}</cx:pt>"#))
        })
        .collect();
    let title = if style.title.is_empty() {
        String::new()
    } else {
        title_markup(&style.title, style.title_overlay)
    };
    let name = series_markup(&series.name, Some(&value_column));
    let series_fill = if let Some(hierarchy) = &style.hierarchy {
        hierarchy
            .series_fill
            .as_ref()
            .map(properties)
            .unwrap_or_default()
    } else if style.funnel_series_explicit_fill == Some(true) {
        style
            .series_fills
            .get(&0)
            .map(properties)
            .unwrap_or_else(|| properties(&solid(&style.colors[0])))
    } else {
        String::new()
    };
    let point_fills = style
        .hierarchy
        .as_ref()
        .map(|model| &model.point_fills)
        .or_else(|| style.waterfall.as_ref().map(|model| &model.point_fills))
        .unwrap_or(&style.funnel_point_fills);
    let points: String = point_fills
        .iter()
        .map(|(index, fill)| {
            format!(
                r#"<cx:dataPt idx="{index}">{}</cx:dataPt>"#,
                properties(fill)
            )
        })
        .collect();
    let visibility = visibility(style);
    let position = label_position_markup(style);
    let data_labels = if visibility.is_empty() && position.is_empty() {
        String::new()
    } else {
        format!("<cx:dataLabels{position}>{visibility}</cx:dataLabels>")
    };
    let plot_fill = style.plot_fill.as_ref().map(properties).unwrap_or_default();
    let chart_fill = style
        .chart_fill
        .as_ref()
        .map(properties)
        .unwrap_or_default();
    let tick_labels = if style.funnel_category_labels == Some(false) {
        ""
    } else {
        "<cx:tickLabels/>"
    };
    let gap = style.funnel_gap.unwrap_or(0.06);
    let (layout, axes, legend) = if chart.kind == ChartKind::Waterfall {
        super::waterfall::markup(style)
    } else if chart.kind.is_hierarchical() {
        (
            super::hierarchy::markup(style),
            String::new(),
            legend_markup(style),
        )
    } else {
        (
            String::new(),
            format!(r#"<cx:axis id="1"><cx:catScaling gapWidth="{gap}"/>{tick_labels}</cx:axis>"#),
            String::new(),
        )
    };
    let (layout, axes, legend) = if chart.kind.is_statistical() {
        super::statistical::markup(chart.kind, style)
    } else {
        (layout, axes, legend)
    };
    let (axis_id, companion) = if chart.kind == ChartKind::Pareto {
        (
            r#"<cx:axisId val="1"/>"#,
            super::statistical::companion(style)?,
        )
    } else {
        ("", String::new())
    };
    let layout_id = match chart.kind {
        ChartKind::Waterfall => "waterfall",
        ChartKind::Treemap => "treemap",
        ChartKind::Sunburst => "sunburst",
        ChartKind::Histogram | ChartKind::Pareto => "clusteredColumn",
        _ => "funnel",
    };
    let series_id = uuid::Uuid::new_v4()
        .hyphenated()
        .to_string()
        .to_ascii_uppercase();
    Ok(format!(
        r#"<cx:chartSpace xmlns:cx="{CX}" xmlns:a="{A}" xmlns:r="{r}"><cx:chartData><cx:externalData r:id="rId1"/><cx:data id="0">{category_cache}<cx:numDim type="{dimension}"><cx:f>Sheet1!${value_column}$2:${value_column}${end}</cx:f><cx:lvl ptCount="{count}" formatCode="General">{values}</cx:lvl></cx:numDim></cx:data></cx:chartData><cx:chart>{title}<cx:plotArea><cx:plotAreaRegion><cx:series layoutId="{layout_id}" uniqueId="{{{series_id}}}">{name}{series_fill}{points}{data_labels}<cx:dataId val="0"/>{layout}{axis_id}</cx:series>{companion}</cx:plotAreaRegion>{axes}{plot_fill}</cx:plotArea>{legend}</cx:chart>{chart_fill}</cx:chartSpace>"#,
        r = super::R
    ))
}

pub(super) fn parse_fill(value: Value) -> Result<Option<ChartFill>> {
    match value {
        Value::Null => Ok(None),
        Value::String(value) => style::chart_fill_from_cli(&value),
        value => {
            let mut pattern: crate::document::PatternFill = serde_json::from_value(value)?;
            pattern.normalize()?;
            Ok(Some(ChartFill::Pattern(pattern)))
        }
    }
}

pub(super) fn edit_point_fills(
    fills: &mut BTreeMap<usize, ChartFill>,
    count: usize,
    edits: Value,
) -> Result<()> {
    let edits: BTreeMap<usize, Value> = serde_json::from_value(edits)?;
    for (point, value) in edits {
        ensure!(point < count, "图表点编号越界");
        if let Some(fill) = parse_fill(value)? {
            fills.insert(point, fill);
        } else {
            fills.remove(&point);
        }
    }
    Ok(())
}

pub(super) fn edit_style(
    kind: ChartKind,
    before: &ChartStyle,
    data: &ChartData,
    mut patch: Map<String, Value>,
) -> Result<ChartStyle> {
    let mut next = before.clone();
    let waterfall = before.waterfall.is_some();
    let hierarchical = before.hierarchy.is_some();
    if waterfall {
        super::waterfall::edit(&mut next, data.categories.len(), &mut patch)?;
    }
    if hierarchical {
        super::hierarchy::edit(&mut next, data.hierarchy_nodes.len(), &mut patch)?;
    }
    if kind.is_statistical() {
        super::statistical::edit(kind, &mut next, &mut patch)?;
    }
    if kind == ChartKind::BoxWhisker {
        super::box_whisker::edit(&mut next, &mut patch)?;
    }
    if let Some(title) = patch.remove("title") {
        let title: String = serde_json::from_value(title)?;
        ensure!(super::plain_text(&title), "漏斗图标题文字无效");
        next.title = title;
    }
    if let Some(overlay) = patch.remove("titleOverlay") {
        next.title_overlay = serde_json::from_value(overlay)?;
    }
    next.title_overlay &= !next.title.is_empty();
    if let Some(colors) = patch.remove("colors") {
        let colors: Vec<String> = serde_json::from_value(colors)?;
        if kind == ChartKind::BoxWhisker {
            super::box_whisker::edit_colors(&mut next, colors)?;
        } else if let Some(model) = &mut next.hierarchy {
            model.palette = super::hierarchy::palette(&colors)?;
        } else {
            ensure!(!waterfall, "瀑布图使用单独的颜色设置");
            ensure!(colors.len() == 1, "漏斗图须指定一个系列颜色");
            next.colors[0] = crate::pptx::text_rgb(&colors[0])?;
            next.series_fills.remove(&0);
            next.funnel_series_explicit_fill = Some(true);
        }
    }
    if let Some(fills) = patch.remove("areaFillEdits") {
        let edits: Map<String, Value> = serde_json::from_value(fills)?;
        let effective = edits
            .get("0")
            .or_else(|| edits.get("all"))
            .cloned()
            .map(parse_fill)
            .transpose()?;
        if kind == ChartKind::BoxWhisker {
            super::box_whisker::edit_fills(&mut next, edits)?;
        } else if let Some(model) = &mut next.hierarchy {
            ensure!(
                edits.keys().all(|key| matches!(key.as_str(), "all" | "0")),
                "层级图仅使用一个系列填充"
            );
            if let Some(fill) = effective {
                model.series_fill = fill;
            }
        } else {
            ensure!(!waterfall, "瀑布图使用单独的颜色设置");
            style::edit_series_fills(&mut next, ChartKind::Funnel, edits)?;
            if let Some(fill) = effective {
                next.funnel_series_explicit_fill = Some(fill.is_some());
                if fill.is_none() {
                    next.colors[0] = super::default_series_color(0);
                }
            }
        }
    }
    if let Some(value) = patch.remove("funnelCategoryLabels") {
        next.funnel_category_labels = Some(serde_json::from_value(value)?);
    }
    if let Some(value) = patch.remove("funnelGap") {
        let gap: f64 = serde_json::from_value(value)?;
        ensure!((0. ..=1.).contains(&gap), "漏斗图间隔须在 0 到 1 之间");
        next.funnel_gap = Some(gap);
    }
    if let Some(edits) = patch.remove("funnelPointFillEdits") {
        ensure!(!waterfall && !hierarchical, "请使用当前图表的点填充设置");
        edit_point_fills(&mut next.funnel_point_fills, data.categories.len(), edits)?;
    }
    for (key, fill) in [
        ("chartFill", &mut next.chart_fill),
        ("plotFill", &mut next.plot_fill),
    ] {
        if let Some(value) = patch.remove(key) {
            *fill = parse_fill(value)?;
        }
    }
    if let Some(value) = patch.remove("dataLabels") {
        let fields: Vec<String> = serde_json::from_value(value)?;
        ensure!(
            fields
                .iter()
                .all(|field| matches!(field.as_str(), "value" | "category" | "series")),
            "ChartEx 数据标签支持数值、类别和系列"
        );
        let settings = &mut next.data_labels.chart.settings;
        if waterfall
            && !fields.is_empty()
            && settings.position.is_none()
            && settings.value.is_none()
            && settings.category.is_none()
            && settings.series.is_none()
        {
            settings.position = Some("outEnd".into());
        }
        settings.value = Some(fields.iter().any(|field| field == "value"));
        settings.category = Some(fields.iter().any(|field| field == "category"));
        settings.series = Some(fields.iter().any(|field| field == "series"));
    }
    if let Some(position) = patch.remove("labelPos") {
        ensure!(
            waterfall || hierarchical || kind.is_statistical(),
            "漏斗图标签使用自动定位"
        );
        let value: Option<String> = serde_json::from_value(position)?;
        next.data_labels.chart.settings.position = value
            .as_deref()
            .map(style::labels::position)
            .transpose()?
            .flatten();
    }
    ensure!(patch.is_empty(), "此 ChartEx 图表不支持该样式设置");
    Ok(next)
}

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let lower = key.to_ascii_lowercase();
    let (name, value) = match lower.as_str() {
        "fill" => ("areaFillEdits", json!({"0": value})),
        "funnelgap" => ("funnelGap", json!(value.parse::<f64>()?)),
        "funnelcategorylabels" => (
            "funnelCategoryLabels",
            json!(style::line_guide_enabled(value)?),
        ),
        _ => {
            let Some(point) = lower
                .strip_prefix("funnelpoint")
                .and_then(|point| point.strip_suffix(".fill"))
            else {
                return Ok(false);
            };
            let index = point
                .parse::<usize>()?
                .checked_sub(1)
                .context("漏斗图点编号从 1 开始")?;
            let points = patch
                .entry("funnelPointFillEdits")
                .or_insert_with(|| json!({}))
                .as_object_mut()
                .context("漏斗图点填充设置无效")?;
            ensure!(
                points.insert(index.to_string(), json!(value)).is_none(),
                "漏斗图点填充设置重复"
            );
            return Ok(true);
        }
    };
    ensure!(
        patch.insert(name.into(), value).is_none(),
        "漏斗图样式设置重复"
    );
    Ok(true)
}

pub(super) fn replace(
    edits: &mut XmlEdits,
    xml: &str,
    parent: Node<'_, '_>,
    name: &str,
    following: &[&str],
    markup: String,
) -> Result<()> {
    if let Some(node) = child(parent, name) {
        edits.spans.push((node.range(), markup));
    } else if !markup.is_empty() {
        let next = parent
            .children()
            .find(|node| node.is_element() && following.contains(&node.tag_name().name()));
        edits.insert_before(xml, parent, next, markup)?;
    }
    Ok(())
}

pub(super) fn update_fill(
    edits: &mut XmlEdits,
    xml: &str,
    parent: Node<'_, '_>,
    following: &[&str],
    fill: Option<&ChartFill>,
) -> Result<()> {
    if let Some(props) = child(parent, "spPr") {
        let current = style::fill(props);
        if let Some(current) = current {
            edits.spans.push((
                current.range(),
                fill.map(style::fill_markup).unwrap_or_default(),
            ));
        } else if let Some(fill) = fill {
            let next = props.children().find(|node| {
                node.is_element()
                    && matches!(
                        node.tag_name().name(),
                        "ln" | "effectLst" | "effectDag" | "scene3d" | "sp3d" | "extLst"
                    )
            });
            edits.insert_before(xml, props, next, style::fill_markup(fill))?;
        }
    } else {
        replace(
            edits,
            xml,
            parent,
            "spPr",
            following,
            fill.map(properties).unwrap_or_default(),
        )?;
    }
    Ok(())
}

pub(super) fn update_outline(
    edits: &mut XmlEdits,
    xml: &str,
    properties: Node<'_, '_>,
    markup: String,
) -> Result<()> {
    if let Some(line) = style::drawing(properties, "ln") {
        edits.spans.push((line.range(), markup));
    } else if !markup.is_empty() {
        let following = properties.children().find(|node| {
            node.is_element()
                && matches!(
                    node.tag_name().name(),
                    "effectLst" | "effectDag" | "scene3d" | "sp3d" | "extLst"
                )
        });
        edits.insert_before(xml, properties, following, markup)?;
    }
    Ok(())
}

pub(super) fn update_title(
    edits: &mut XmlEdits,
    xml: &str,
    chart: Node<'_, '_>,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<()> {
    let Some(title) = child(chart, "title") else {
        return replace(
            edits,
            xml,
            chart,
            "title",
            &["plotArea"],
            title_markup(&after.title, after.title_overlay),
        );
    };
    if after.title.is_empty() {
        return replace(edits, xml, chart, "title", &["plotArea"], String::new());
    }
    if before.title_overlay != after.title_overlay {
        crate::pptx::patch_attributes(
            title,
            xml,
            [("overlay", Some(u8::from(after.title_overlay).to_string()))],
            &mut edits.spans,
        )?;
    }
    if before.title == after.title {
        return Ok(());
    }
    let tx = child(title, "tx");
    let rich = tx.and_then(|node| child(node, "rich"));
    let mut runs = rich
        .into_iter()
        .flat_map(|rich| rich.descendants())
        .filter(|node| node.has_tag_name((A, "t")));
    if let Some(run) = runs.next()
        && runs.next().is_none()
        && !after.title.contains('\n')
    {
        return super::set_cache_text(edits, xml, run, &after.title);
    }
    let markup = title_markup(&after.title, after.title_overlay);
    let new = Document::parse(&markup)?;
    let replacement = child(new.root_element(), "tx").context("缺少漏斗图标题内容")?;
    let fragment = format!(
        r#"<cx:tx xmlns:cx="{CX}" xmlns:a="{A}">{}</cx:tx>"#,
        &markup[replacement
            .first_element_child()
            .context("缺少漏斗图标题文本")?
            .range()]
    );
    replace(
        edits,
        xml,
        title,
        "tx",
        &["spPr", "txPr", "extLst"],
        fragment,
    )
}

pub(super) fn update_labels(
    edits: &mut XmlEdits,
    xml: &str,
    series: Node<'_, '_>,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<()> {
    if before.data_labels != after.data_labels {
        let visibility = visibility(after);
        let previous_position = &before.data_labels.chart.settings.position;
        let position = &after.data_labels.chart.settings.position;
        if let Some(labels) = child(series, "dataLabels") {
            if previous_position != position {
                crate::pptx::patch_attributes(
                    labels,
                    xml,
                    [("pos", position.clone())],
                    &mut edits.spans,
                )?;
            }
            if visibility != self::visibility(before) {
                replace(
                    edits,
                    xml,
                    labels,
                    "visibility",
                    &["separator", "extLst"],
                    visibility,
                )?;
            }
        } else if !visibility.is_empty() || position.is_some() {
            let position = label_position_markup(after);
            replace(
                edits,
                xml,
                series,
                "dataLabels",
                &["dataId", "layoutPr", "axisId", "extLst"],
                format!(r#"<cx:dataLabels xmlns:cx="{CX}"{position}>{visibility}</cx:dataLabels>"#),
            )?;
        }
    }
    Ok(())
}

pub(super) fn update_style(xml: String, before: &ChartStyle, after: &ChartStyle) -> Result<String> {
    let doc = Document::parse(&xml)?;
    if super::box_whisker::is_box(doc.root_element()) {
        return super::box_whisker::update_style(&xml, doc.root_element(), before, after);
    }
    let graph = ChartExSeries::new(doc.root_element())?;
    let mut edits = XmlEdits::default();
    if before.title != after.title || before.title_overlay != after.title_overlay {
        update_title(&mut edits, &xml, graph.chart, before, after)?;
    }
    if before.colors != after.colors
        || before.series_fills != after.series_fills
        || before.funnel_series_explicit_fill != after.funnel_series_explicit_fill
    {
        let base = solid(&after.colors[0]);
        let fill = (after.funnel_series_explicit_fill == Some(true))
            .then(|| after.series_fills.get(&0).unwrap_or(&base));
        update_fill(
            &mut edits,
            &xml,
            graph.series,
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
            fill,
        )?;
    }
    if before.chart_fill != after.chart_fill {
        update_fill(
            &mut edits,
            &xml,
            graph.space,
            &["txPr", "clrMapOvr", "fmtOvrs", "printSettings", "extLst"],
            after.chart_fill.as_ref(),
        )?;
    }
    if before.plot_fill != after.plot_fill {
        update_fill(
            &mut edits,
            &xml,
            graph.plot,
            &["extLst"],
            after.plot_fill.as_ref(),
        )?;
    }
    let points_before = before
        .hierarchy
        .as_ref()
        .map(|model| &model.point_fills)
        .or_else(|| before.waterfall.as_ref().map(|model| &model.point_fills))
        .unwrap_or(&before.funnel_point_fills);
    let points_after = after
        .hierarchy
        .as_ref()
        .map(|model| &model.point_fills)
        .or_else(|| after.waterfall.as_ref().map(|model| &model.point_fills))
        .unwrap_or(&after.funnel_point_fills);
    if points_before != points_after {
        let existing: BTreeMap<_, _> = graph
            .series
            .children()
            .filter(|node| node.has_tag_name((CX, "dataPt")))
            .filter_map(|node| Some((node.attribute("idx")?.parse::<usize>().ok()?, node)))
            .collect();
        for (&point, fill) in points_after {
            if points_before.get(&point) == Some(fill) {
                continue;
            }
            if let Some(&node) = existing.get(&point) {
                update_fill(&mut edits, &xml, node, &["extLst"], Some(fill))?;
            } else {
                let next = graph.series.children().find(|node| {
                    node.is_element()
                        && matches!(
                            node.tag_name().name(),
                            "dataLabels" | "dataId" | "layoutPr" | "axisId" | "extLst"
                        )
                });
                edits.insert_before(
                    &xml,
                    graph.series,
                    next,
                    format!(
                        r#"<cx:dataPt xmlns:cx="{CX}" idx="{point}">{}</cx:dataPt>"#,
                        properties(fill)
                    ),
                )?;
            }
        }
        for point in points_before
            .keys()
            .filter(|point| !points_after.contains_key(point))
        {
            if let Some(&node) = existing.get(point) {
                update_fill(&mut edits, &xml, node, &["extLst"], None)?;
            }
        }
    }
    update_labels(&mut edits, &xml, graph.series, before, after)?;
    if before.funnel_category_labels != after.funnel_category_labels
        || before.funnel_gap != after.funnel_gap
    {
        let axis = graph.axis().context("漏斗图缺少类别轴")?;
        if before.funnel_category_labels != after.funnel_category_labels {
            let visible = after.funnel_category_labels == Some(true);
            let markup = if visible {
                format!(r#"<cx:tickLabels xmlns:cx="{CX}"/>"#)
            } else {
                String::new()
            };
            replace(
                &mut edits,
                &xml,
                axis,
                "tickLabels",
                &["numFmt", "spPr", "txPr", "units", "extLst"],
                markup,
            )?;
        }
        if before.funnel_gap != after.funnel_gap {
            let scaling = child(axis, "catScaling").context("漏斗图缺少类别轴设置")?;
            let gap = after.funnel_gap.unwrap_or(0.06);
            crate::pptx::patch_attributes(
                scaling,
                &xml,
                [("gapWidth", Some(gap.to_string()))],
                &mut edits.spans,
            )?;
        }
    }
    if graph.kind == ChartKind::Waterfall {
        super::waterfall::update_native(
            &mut edits,
            &xml,
            graph.chart,
            graph.plot,
            graph.series,
            before,
            after,
        )?;
    }
    if graph.kind.is_hierarchical() {
        super::hierarchy::update(&mut edits, &xml, graph.chart, graph.series, before, after)?;
    }
    if graph.kind.is_statistical() {
        super::statistical::update(
            &mut edits,
            &xml,
            graph.chart,
            graph.plot,
            graph.series,
            graph.companion,
            before,
            after,
        )?;
    }
    Ok(edits.write(xml))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chart_ex_selects_both_office_compatibility_generations() -> Result<()> {
        for capability in [CX1, CX2] {
            let xml = format!(
                r#"<mc:AlternateContent xmlns:mc="{}" xmlns:p="{}" xmlns:a="{A}" xmlns:cx="{CX}"><mc:Choice xmlns:cap="{capability}" Requires="cap"><p:graphicFrame><a:graphic><a:graphicData><cx:chart/></a:graphicData></a:graphic></p:graphicFrame></mc:Choice><mc:Fallback/></mc:AlternateContent>"#,
                crate::pptx::MC,
                crate::pptx::P
            );
            let doc = Document::parse(&xml)?;
            assert!(choice_frame(doc.root_element()).is_some());
        }
        Ok(())
    }

    #[test]
    fn chart_ex_funnel_native_authoring_keeps_style_and_title_runs() -> Result<()> {
        let request: ChartRequest = serde_json::from_value(json!({
            "kind":"funnel", "title":"Pipeline",
            "data":{"categories":["First","Next","Last"], "series":{"1":{"name":"Stages","values":[90,null,28]}}},
            "funnelOptions":{"funnelGap":0.12,"funnelPointFillEdits":{"2":"C26B22"}}
        }))?;
        let chart = request.model()?.model;
        let xml = author(&chart)?;
        let reopened = super::super::read_chart(&xml, &SlideTheme::default())?;
        let expected = serde_json::to_value(&chart.style)?;
        let actual = serde_json::to_value(&reopened.style)?;
        for (key, value) in expected.as_object().unwrap() {
            assert_eq!(actual.get(key), Some(value), "{key}");
        }
        assert!(chart.same_content(&reopened));
        let styled_title = xml.replace("<a:r><a:t>Pipeline", r#"<a:r><a:rPr b="1"/><a:t>Pipeline"#);
        let overlay = edit_style(
            reopened.kind,
            &reopened.style,
            &reopened.data,
            serde_json::from_value(json!({"titleOverlay":true}))?,
        )?;
        let saved = update_style(styled_title.clone(), &reopened.style, &overlay)?;
        assert_eq!(
            saved,
            styled_title.replacen(r#"overlay="0""#, r#"overlay="1""#, 1)
        );
        let renamed = edit_style(
            reopened.kind,
            &overlay,
            &reopened.data,
            serde_json::from_value(json!({"title":"New title"}))?,
        )?;
        assert!(
            update_style(saved, &overlay, &renamed)?.contains(r#"<a:rPr b="1"/><a:t>New title"#)
        );
        assert_eq!(reopened.style.funnel_series_explicit_fill, Some(false));
        let explicit = edit_style(
            reopened.kind,
            &reopened.style,
            &reopened.data,
            serde_json::from_value(json!({"colors":["#4472C4"]}))?,
        )?;
        let saved = update_style(xml, &reopened.style, &explicit)?;
        let explicit_chart = super::super::read_chart(&saved, &SlideTheme::default())?;
        assert_eq!(explicit_chart.style.funnel_series_explicit_fill, Some(true));
        assert_eq!(explicit_chart.style.colors, reopened.style.colors);
        for reset in [json!("auto"), Value::Null] {
            let inherited = edit_style(
                reopened.kind,
                &explicit,
                &reopened.data,
                serde_json::from_value(json!({"areaFillEdits":{"0":reset}}))?,
            )?;
            let restored = update_style(saved.clone(), &explicit, &inherited)?;
            assert_eq!(
                super::super::read_chart(&restored, &SlideTheme::default())?.style,
                reopened.style
            );
        }
        Ok(())
    }
}
