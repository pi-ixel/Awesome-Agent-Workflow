use super::{
    Document, Node, R, attr, id, insert, named, part, remove, table_theme::SlideTheme, text_span,
};
use crate::document::{
    Chart, ChartData, ChartKind, ChartLineStyle, ChartScatter, ChartSeries, ChartStyle,
    ChartTypography, Edits, Field, Shape,
};
use crate::document::{
    ChartDateScale, ChartDateUnit, ChartSeriesSeed, ChartSeriesStructure, ChartSourceNumberFormat,
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Read},
};
use zip::ZipArchive;

mod author;
mod box_whisker;
pub(super) mod chart_ex;
mod hierarchy;
mod statistical;
pub(crate) mod style;
mod waterfall;
mod workbook;
mod xml_edit;
pub(crate) use author::ChartRequest;
pub(crate) use box_whisker::cli as box_whisker_cli;
pub(crate) use chart_ex::cli as funnel_cli;
pub(crate) use hierarchy::{cli as hierarchy_cli, remap_fills as remap_hierarchy_fills};
pub(crate) use statistical::cli as statistical_cli;
pub(crate) use waterfall::cli as waterfall_cli;
use workbook::{Assignments, CellValue};
use xml_edit::XmlEdits;

pub(super) const C: &str = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const DEFAULT_COLORS: [&str; 6] = [
    "#4472C4", "#ED7D31", "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47",
];

pub(crate) fn default_series_color(index: usize) -> String {
    DEFAULT_COLORS[index % DEFAULT_COLORS.len()].into()
}
type Package<'a> = ZipArchive<Cursor<&'a [u8]>>;

pub(super) fn new_parts(chart: &Chart) -> Result<(String, Vec<u8>)> {
    if chart.kind.is_chart_ex() {
        return Ok((
            chart_ex::author(chart)?,
            workbook::create(&chart.data, chart.implicit_categories)?,
        ));
    }
    let xml = style::bar_borders::write(
        author::chart_xml(chart)?,
        &BTreeMap::new(),
        &chart.style.bar_borders,
    )?;
    let xml = style::series_shadows::write(
        xml,
        &BTreeMap::new(),
        &chart.style.series_shadows,
        &SlideTheme::default(),
    )?;
    Ok((xml, workbook::create(&chart.data, false)?))
}

fn child<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|el| el.has_tag_name((C, name)))
}

pub(super) fn reference<'a, 'i>(frame: Node<'a, 'i>) -> Option<&'a str> {
    let data = named(frame, "graphicData")?;
    child(data, "chart")
        .or_else(|| chart_ex::child(data, "chart"))?
        .attribute((R, "id"))
}

fn part_path(z: &mut Package<'_>, slide: &str, frame: Node<'_, '_>) -> Result<String> {
    let rid = reference(frame).context("图表缺少关系标识")?;
    let kind = if named(frame, "graphicData")
        .and_then(|data| chart_ex::child(data, "chart"))
        .is_some()
    {
        "chartEx"
    } else {
        "chart"
    };
    related(z, slide, Some(rid), kind)?.context("未找到嵌入的图表")
}

fn related(
    z: &mut Package<'_>,
    owner: &str,
    rid: Option<&str>,
    kind: &str,
) -> Result<Option<String>> {
    let mut destinations = targets(z, owner, rid, kind)?;
    ensure!(destinations.len() <= 1, "包中存在重复的 {kind} 关系");
    Ok(destinations.pop())
}

fn targets(z: &mut Package<'_>, owner: &str, rid: Option<&str>, kind: &str) -> Result<Vec<String>> {
    let name = if owner.is_empty() {
        "_rels/.rels".into()
    } else {
        insert::rel_path(owner)?
    };
    if z.index_for_name(&name).is_none() {
        return Ok(Vec::new());
    }
    let xml = part(z, &name)?;
    let doc = Document::parse(&xml)?;
    doc.root_element()
        .children()
        .filter(|node| {
            rid.is_none_or(|rid| node.attribute("Id") == Some(rid))
                && node.attribute("TargetMode") != Some("External")
                && node
                    .attribute("Type")
                    .and_then(|uri| uri.rsplit('/').next())
                    == Some(kind)
        })
        .map(|link| remove::target(owner, link.attribute("Target").context("缺少关系目标")?))
        .collect()
}

fn graphs<'a, 'i>(plot: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    plot.children().filter(|el| {
        el.tag_name().namespace() == Some(C)
            && el.tag_name().name().ends_with("Chart")
            && !style::reference_lines::overlay_only(*el)
    })
}

fn series_nodes<'a, 'i>(graph: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    graph
        .children()
        .filter(|el| el.has_tag_name((C, "ser")) && !style::reference_lines::is_reference(*el))
}

fn axis_ids<'a>(graph: Node<'a, '_>) -> Vec<&'a str> {
    graph
        .children()
        .filter(|node| node.has_tag_name((C, "axId")))
        .filter_map(|node| node.attribute("val"))
        .collect()
}

fn read_category_date_scale(
    category: Option<Node<'_, '_>>,
    axis: Option<Node<'_, '_>>,
    theme: &SlideTheme,
) -> Option<ChartDateScale> {
    category
        .filter(|node| node.has_tag_name((C, "dateAx")))
        .map(|date_axis| {
            let unit = |key| child(date_axis, key).and_then(|node| node.attribute("val"));
            let time_unit = |key| match unit(key) {
                Some("days") => Some(ChartDateUnit::Days),
                Some("months") => Some(ChartDateUnit::Months),
                Some("years") => Some(ChartDateUnit::Years),
                _ => None,
            };
            let base_unit = time_unit("baseTimeUnit").unwrap_or(ChartDateUnit::Days);
            let orientation = child(date_axis, "scaling")
                .and_then(|scale| child(scale, "orientation"))
                .and_then(|node| node.attribute("val"));
            let crossing = axis
                .and_then(|axis| child(axis, "crossBetween"))
                .and_then(|node| node.attribute("val"));
            ChartDateScale {
                base_unit,
                major_time_unit: time_unit("majorTimeUnit").unwrap_or(base_unit),
                major_unit: number(child(date_axis, "majorUnit")).filter(|unit| *unit >= 1.),
                minor_time_unit: time_unit("minorTimeUnit"),
                minor_unit: number(child(date_axis, "minorUnit")).filter(|unit| *unit >= 1.),
                minor_tick_mark: unit("minorTickMark")
                    .and_then(crate::document::ChartTickMark::parse),
                gridlines_enabled: ["majorGridlines", "minorGridlines"]
                    .map(|name| child(date_axis, name).is_some()),
                gridlines: style::gridlines::read(Some(date_axis), theme),
                bounds: ["min", "max"].map(|key| {
                    number(child(date_axis, "scaling").and_then(|scale| child(scale, key)))
                }),
                between_categories: crossing.is_none_or(|value| value == "between"),
                reverse_categories: orientation == Some("maxMin"),
            }
        })
}

fn line_groups<'a, 'i>(plot: Node<'a, 'i>, primary: Node<'a, 'i>) -> [Option<Node<'a, 'i>>; 2] {
    let primary_axis = style::axes::axis(plot, primary, true);
    let (mut normal, mut secondary) = (None, None);
    for line in graphs(plot).filter(|&group| group != primary) {
        if style::axes::axis(plot, line, true) == primary_axis {
            normal = Some(line);
        } else {
            secondary = Some(line);
        }
    }
    [normal, secondary]
}

fn ordered_series<'a, 'i>(plot: Node<'a, 'i>, primary: Node<'a, 'i>) -> Vec<Node<'a, 'i>> {
    let mut series: Vec<_> = series_nodes(primary).collect();
    let lines: Vec<_> = graphs(plot).filter(|&group| group != primary).collect();
    let combination = !lines.is_empty();
    series.extend(lines.into_iter().flat_map(series_nodes));
    if combination {
        series.sort_by_key(|&node| {
            child(node, "order")
                .and_then(|order| order.attribute("val"))
                .and_then(|order| order.parse::<u32>().ok())
                .unwrap_or(u32::MAX)
        });
    }
    series
}

fn plot<'a, 'i>(root: Node<'a, 'i>) -> Result<(ChartKind, Node<'a, 'i>, Node<'a, 'i>)> {
    let plot = named(root, "plotArea").context("图表缺少绘图区")?;
    let mut groups = graphs(plot)
        .take(4)
        .map(|group| Ok((graph_kind(group)?, group)))
        .collect::<Result<Vec<_>>>()?;
    if let [(kind, graph)] = groups.as_slice() {
        return Ok((*kind, plot, *graph));
    }
    let index = groups
        .iter()
        .position(|(kind, _)| *kind == ChartKind::Column)
        .context("暂未呈现此组合图类型")?;
    let (_, columns) = groups.swap_remove(index);
    if let [(ChartKind::Stock, stock)] = groups.as_slice() {
        let volume_axes = axis_ids(columns);
        let price_axes = axis_ids(*stock);
        ensure!(
            series_nodes(columns).count() == 1
                && matches!(series_nodes(*stock).count(), 3 | 4)
                && volume_axes.len() == 2
                && price_axes.len() == 2
                && price_axes.iter().all(|id| !volume_axes.contains(id)),
            "成交量股票图需要一个成交量系列和独立的价格轴"
        );
        let value = style::axes::axis(plot, *stock, true);
        let category = style::axes::axis(plot, *stock, false);
        let volume_category = style::axes::axis(plot, columns, false);
        let reverse = |node: Option<Node<'_, '_>>| {
            node.and_then(|axis| child(child(axis, "scaling")?, "orientation"))
                .and_then(|tag| tag.attribute("val"))
                == Some("maxMin")
        };
        ensure!(
            value
                .and_then(|axis| child(axis, "axPos"))
                .and_then(|pos| pos.attribute("val"))
                == Some("r")
                && category.is_some_and(|axis| child(axis, "delete").is_some_and(chart_bool))
                && volume_category
                    .zip(category)
                    .is_some_and(|(a, b)| a.tag_name() == b.tag_name())
                && reverse(volume_category) == reverse(category),
            "此成交量股票图的轴布局暂未支持"
        );
        return Ok((ChartKind::Column, plot, columns));
    }
    ensure!(
        (1..=2).contains(&groups.len()) && groups.iter().all(|(kind, _)| *kind == ChartKind::Line),
        "暂未呈现此组合图类型"
    );
    let primary_axes = axis_ids(columns);
    let mut axes_seen = std::collections::BTreeSet::new();
    ensure!(primary_axes.len() == 2, "柱形图组缺少坐标轴");
    for (_, line) in groups {
        let line_axes = axis_ids(line);
        ensure!(line_axes.len() == 2, "折线图组缺少坐标轴");
        let value = style::axes::axis(plot, line, true);
        let value_id = value
            .and_then(|axis| child(axis, "axId"))
            .and_then(|node| node.attribute("val"))
            .context("折线图组缺少数值轴")?;
        ensure!(axes_seen.insert(value_id), "暂未呈现同轴上的多个折线图组");
        if primary_axes == line_axes {
            continue;
        }
        let axis_is_linked = |axis: Node<'_, '_>| {
            child(axis, "axId")
                .and_then(|id| id.attribute("val"))
                .is_some_and(|id| line_axes.contains(&id))
        };
        let category = style::axes::axis(plot, line, false).filter(|&axis| axis_is_linked(axis));
        let value = value.filter(|&axis| axis_is_linked(axis));
        let primary_category = style::axes::axis(plot, columns, false);
        let category_reversed = |axis: Option<Node<'_, '_>>| {
            axis.and_then(|axis| child(child(axis, "scaling")?, "orientation"))
                .and_then(|tag| tag.attribute("val"))
                == Some("maxMin")
        };
        ensure!(
            category.is_some_and(|axis| {
                Some(axis) == primary_category
                    || (axis.has_tag_name((C, "dateAx"))
                        && (child(axis, "delete").is_some_and(chart_bool)
                            || child(axis, "axPos").and_then(|node| node.attribute("val"))
                                == Some("t")))
                    || (axis.has_tag_name((C, "catAx"))
                        && if child(axis, "delete").is_some_and(chart_bool) {
                            category_reversed(category) == category_reversed(primary_category)
                        } else {
                            child(axis, "axPos").and_then(|node| node.attribute("val")) == Some("t")
                        })
            }) && value
                .and_then(|axis| child(axis, "axPos"))
                .and_then(|position| position.attribute("val"))
                == Some("r"),
            "此组合图的次轴布局暂未支持"
        );
    }
    Ok((ChartKind::Column, plot, columns))
}

fn graph_kind(graph: Node<'_, '_>) -> Result<ChartKind> {
    let group = child(graph, "grouping").and_then(|el| el.attribute("val"));
    let family = graph.tag_name().name();
    let direction = child(graph, "barDir").and_then(|el| el.attribute("val"));
    let kind = match (family, direction, group) {
        ("barChart" | "bar3DChart", Some("col"), None | Some("clustered" | "standard")) => {
            ChartKind::Column
        }
        ("barChart" | "bar3DChart", Some("col"), Some("stacked")) => ChartKind::ColumnStacked,
        ("barChart" | "bar3DChart", Some("col"), Some("percentStacked")) => {
            ChartKind::ColumnPercentStacked
        }
        ("barChart" | "bar3DChart", Some("bar"), None | Some("clustered" | "standard")) => {
            ChartKind::Bar
        }
        ("barChart" | "bar3DChart", Some("bar"), Some("stacked")) => ChartKind::BarStacked,
        ("barChart" | "bar3DChart", Some("bar"), Some("percentStacked")) => {
            ChartKind::BarPercentStacked
        }
        ("lineChart" | "line3DChart", _, None | Some("standard")) => ChartKind::Line,
        ("lineChart", _, Some("stacked")) => ChartKind::LineStacked,
        ("lineChart", _, Some("percentStacked")) => ChartKind::LinePercentStacked,
        ("areaChart" | "area3DChart", _, None | Some("standard")) => ChartKind::Area,
        ("areaChart" | "area3DChart", _, Some("stacked")) => ChartKind::AreaStacked,
        ("areaChart" | "area3DChart", _, Some("percentStacked")) => ChartKind::AreaPercentStacked,
        ("pieChart" | "pie3DChart" | "ofPieChart", _, _) => ChartKind::Pie,
        ("doughnutChart", _, _) => ChartKind::Doughnut,
        ("scatterChart", _, _) => ChartKind::Scatter,
        ("stockChart", _, _) => ChartKind::Stock,
        ("bubbleChart", _, _) => ChartKind::Bubble,
        ("radarChart", _, _) => {
            match child(graph, "radarStyle").and_then(|node| node.attribute("val")) {
                Some("marker") => ChartKind::RadarMarker,
                Some("filled") => ChartKind::RadarFilled,
                None | Some("standard") => ChartKind::Radar,
                _ => anyhow::bail!("暂未呈现此雷达图样式"),
            }
        }
        _ => anyhow::bail!("暂未呈现此图表样式 {family}"),
    };
    Ok(kind)
}

fn cache<'a, 'i>(series: Node<'a, 'i>, slot: &str) -> Result<(Node<'a, 'i>, bool)> {
    let source = child(series, slot)
        .and_then(|node| node.first_element_child())
        .context("图表系列缺少类别或数据")?;
    match source.tag_name().name() {
        "strLit" | "numLit" => Ok((source, true)),
        "strRef" => Ok((
            child(source, "strCache").context("缺少图表类别缓存")?,
            false,
        )),
        "numRef" => Ok((
            child(source, "numCache").context("缺少图表数值缓存")?,
            false,
        )),
        _ => anyhow::bail!("暂未呈现此图表数据来源"),
    }
}

fn chart_part(z: &mut Package<'_>, path: &str) -> Result<String> {
    let xml = part(z, path)?;
    let doc = Document::parse(&xml)?;
    let references: Vec<_> = doc
        .descendants()
        .filter(|node| node.has_tag_name((C, "ser")))
        .flat_map(|series| {
            series.children().filter(|node| {
                node.tag_name().namespace() == Some(C)
                    && matches!(
                        node.tag_name().name(),
                        "tx" | "cat" | "val" | "xVal" | "yVal" | "bubbleSize"
                    )
            })
        })
        .filter_map(|slot| {
            let source = slot.first_element_child()?;
            let kind = source.tag_name().name();
            let cache = match kind {
                "strRef" => "strCache",
                "numRef" => "numCache",
                "multiLvlStrRef" if slot.has_tag_name((C, "cat")) => "multiLvlStrCache",
                _ => return None,
            };
            if source.tag_name().namespace() != Some(C) || child(source, cache).is_some() {
                return None;
            }
            Some((source, kind, child(source, "f")?.text()?))
        })
        .collect();
    if references.is_empty() {
        return Ok(xml);
    }
    let (_, bytes) = embedded_workbook(z, path, doc.root_element())?;
    let ranges = workbook::read_ranges(
        &bytes,
        references
            .iter()
            .map(|&(_, _, formula)| formula)
            .collect::<BTreeSet<_>>(),
    )?;
    let mut edits = XmlEdits::default();
    for (reference, kind, formula) in references {
        let values = &ranges[formula];
        let numeric = kind == "numRef";
        let cache_tag = if numeric { "numCache" } else { "strCache" };
        let mut cache = format!(
            r#"<{cache_tag} xmlns="{C}">{}<ptCount val="{}"/>"#,
            if numeric {
                "<formatCode>General</formatCode>"
            } else {
                ""
            },
            values.len()
        );
        for (index, value) in values.iter().enumerate() {
            let text = match (numeric, value) {
                (_, CellValue::Number(None)) => continue,
                (true, CellValue::Number(Some(number))) => number.to_string(),
                (false, CellValue::Text(text)) => insert::escape(text).replace('>', "&gt;"),
                _ => anyhow::bail!("图表缓存与工作表数据类型不符"),
            };
            cache.push_str(&format!(r#"<pt idx="{index}"><v>{text}</v></pt>"#));
        }
        cache.push_str(&format!("</{cache_tag}>"));
        if kind == "multiLvlStrRef" {
            // 缺省缓存且引用只跨一行或一列，等价为一级文本类别。
            let formula = insert::escape(formula).replace('>', "&gt;");
            let extensions = child(reference, "extLst").map_or("", |node| &xml[node.range()]);
            edits.spans.push((
                reference.range(),
                format!(r#"<strRef xmlns="{C}"><f>{formula}</f>{cache}{extensions}</strRef>"#),
            ));
        } else {
            edits.insert_before(&xml, reference, child(reference, "extLst"), cache)?;
        }
    }
    Ok(edits.write(xml))
}

fn points<'a, 'i>(node: Node<'a, 'i>) -> Result<Vec<Option<Node<'a, 'i>>>> {
    let count: usize = child(node, "ptCount")
        .and_then(|el| el.attribute("val"))
        .context("图表缓存缺少点数")?
        .parse()?;
    ensure!(count <= 10000, "图表缓存点数超出范围");
    let mut points = vec![None; count];
    for point in node.children().filter(|el| el.has_tag_name((C, "pt"))) {
        let index: usize = point.attribute("idx").context("图表点缺少索引")?.parse()?;
        let value = child(point, "v").context("图表点缺少值")?;
        let slot = points.get_mut(index).context("图表点索引越界")?;
        ensure!(slot.replace(value).is_none(), "图表缓存点重复");
    }
    Ok(points)
}

fn name_node<'a, 'i>(series: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let item = child(series, "tx")?;
    child(item, "v").or_else(|| {
        child(child(item, "strRef")?, "strCache")
            .and_then(|cache| child(cache, "pt"))
            .and_then(|point| child(point, "v"))
    })
}

fn number(node: Option<Node<'_, '_>>) -> Option<f64> {
    node?
        .attribute("val")?
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
}

fn numeric_cell(node: Option<Node<'_, '_>>) -> Result<Option<f64>> {
    node.and_then(|node| node.text())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| {
            let number: f64 = value.parse()?;
            ensure!(number.is_finite(), "图表含非有限数值");
            Ok(number)
        })
        .transpose()
}

fn implicit_categories(count: usize) -> impl Iterator<Item = String> {
    (1..=count).map(|index| index.to_string())
}

fn chart_bool(node: Node<'_, '_>) -> bool {
    !matches!(node.attribute("val"), Some("0" | "false" | "off"))
}

fn chart_text_size(body: Node<'_, '_>) -> Option<f64> {
    const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
    let size = |node: Node<'_, '_>| {
        node.attribute("sz")?
            .parse::<u32>()
            .ok()
            .filter(|sz| (100..=400_000).contains(sz))
            .map(|sz| f64::from(sz) / 75.)
    };
    body.descendants()
        .filter(|node| node.has_tag_name((A, "rPr")))
        .find_map(size)
        .or_else(|| {
            body.descendants()
                .filter(|node| node.has_tag_name((A, "defRPr")))
                .find_map(size)
        })
}

fn legend_index(node: Node<'_, '_>) -> Option<usize> {
    child(node, "idx")?.attribute("val")?.parse().ok()
}

fn source_number_format(
    cache: Node<'_, '_>,
    points: &[Option<Node<'_, '_>>],
) -> ChartSourceNumberFormat {
    ChartSourceNumberFormat {
        code: child(cache, "formatCode")
            .and_then(|node| node.text())
            .map(str::to_owned),
        points: points
            .iter()
            .enumerate()
            .filter_map(|(index, point)| {
                Some((
                    index,
                    (*point)?.parent()?.attribute("formatCode")?.to_owned(),
                ))
            })
            .collect(),
        builtin_points: BTreeMap::new(),
    }
}

fn read_chart(xml: &str, theme: &SlideTheme) -> Result<Chart> {
    let doc = Document::parse(xml)?;
    if doc
        .root_element()
        .has_tag_name((chart_ex::CX, "chartSpace"))
    {
        return chart_ex::read(doc.root_element(), theme);
    }
    let (kind, plot, graph) = plot(doc.root())?;
    let [primary_lines, secondary_lines] = line_groups(plot, graph);
    let line_graph = primary_lines.or(secondary_lines);
    let guide_graph = line_graph
        .filter(|node| node.has_tag_name((C, "stockChart")))
        .unwrap_or(graph);
    let series_nodes = ordered_series(plot, graph);
    ensure!(
        kind != ChartKind::Stock || matches!(series_nodes.len(), 3 | 4),
        "暂未呈现其他系列数量的股票图"
    );
    let combination = line_graph.map(|line| {
        let mut combo = crate::document::ChartCombination {
        column_count: 0,
            stock_prices: line.has_tag_name((C, "stockChart")),
        column_indices: None,
        line_labels: style::labels::read(line, theme),
        secondary_axis: secondary_lines.and_then(|line| style::secondary::read(plot, graph, line, theme)),
        secondary_lines: primary_lines.zip(secondary_lines).map(|(primary, secondary)| {
            let indices = series_nodes.iter().filter(|node| matches!(node.parent(), Some(group) if group == primary || group == secondary))
                .enumerate().filter_map(|(index, node)| (node.parent() == Some(secondary)).then_some(index)).collect();
            crate::document::ChartSecondaryLines {
                indices,
                labels: style::labels::read(secondary, theme),
            }
        }),
        };
        combo.set_columns(series_nodes.iter().enumerate()
            .filter_map(|(index, node)| (node.parent() == Some(graph)).then_some(index)).collect());
        combo
    });
    let mut data = ChartData {
        categories: vec![],
        series: vec![],
        hierarchy_paths: None,
        hierarchy_nodes: Vec::new(),
        box_category_series: Default::default(),
        x_values: None,
        bubble_sizes: (kind == ChartKind::Bubble).then(Vec::new),
    };
    let mut colors = vec![];
    let mut radar_colors = vec![];
    let mut line_styles = vec![];
    let mut source_formats = BTreeMap::new();
    let mut bubble_source_formats = BTreeMap::new();
    let mut category_source_format = None;
    let mut explicit_categories = false;
    let scatter_style = kind.is_xy().then(|| {
        child(graph, "scatterStyle")
            .and_then(|node| node.attribute("val"))
            .unwrap_or("marker")
    });
    let values_slot = if scatter_style.is_some() {
        "yVal"
    } else {
        "val"
    };
    let mut x_values = Vec::new();
    let mut x_groups = Vec::new();
    let mut x_ranges = BTreeMap::new();
    let mut connections = Vec::new();
    let mut series_fills = BTreeMap::new();
    let mut series_shadows = BTreeMap::new();
    let mut series_marker_shadows = BTreeMap::new();
    let mut series_point_shadows = BTreeMap::new();
    let mut radar_stroke_paints = BTreeMap::new();
    let mut bar_point_fills = BTreeMap::new();
    let mut bar_borders = BTreeMap::new();
    let mut bar_inverted = std::collections::BTreeSet::new();
    let mut bar_negative_colors = BTreeMap::new();
    let mut error_bars = BTreeMap::new();
    let mut x_error_bars = BTreeMap::new();
    let mut trendlines = BTreeMap::new();
    let mut bar_point_inverted = BTreeMap::new();
    let mut point_markers = BTreeMap::new();
    let mut can_edit_data = named(doc.root(), "externalData").is_none();
    for &series in &series_nodes {
        let series_group = series.parent().expect("图表系列属于图组");
        let series_kind = graph_kind(series_group)?;
        if style::point_markers::supported(series_kind) {
            let markers = style::point_markers::read(series, theme);
            if !markers.is_empty() {
                point_markers.insert(data.series.len(), markers);
            }
        }
        let (vals, inline_val) = cache(series, values_slot)?;
        let values = points(vals)?;
        let equal_series_count = data
            .series
            .first()
            .is_none_or(|first| first.values.len() == values.len());
        if let Some(style) = scatter_style {
            let (x, inline_x) = cache(series, "xVal")?;
            let index = x_values.len();
            let reference = x
                .parent()
                .and_then(|reference| child(reference, "f"))
                .and_then(|formula| formula.text())
                .and_then(|formula| formula.rsplit_once('!'));
            let group = reference.map_or(index, |(sheet, range)| {
                let sheet = sheet
                    .strip_prefix('\'')
                    .and_then(|sheet| sheet.strip_suffix('\''))
                    .map_or_else(|| sheet.to_owned(), |sheet| sheet.replace("''", "'"));
                let key = (
                    sheet.to_lowercase(),
                    range.to_ascii_uppercase().replace('$', ""),
                );
                *x_ranges.entry(key).or_insert(index)
            });
            x_groups.push(group);
            let x = points(x)?
                .into_iter()
                .map(numeric_cell)
                .collect::<Result<Vec<_>>>()?;
            ensure!(x.len() == values.len(), "散点图的横纵坐标数量不相等");
            x_values.push(x);
            if let Some(sizes) = &mut data.bubble_sizes {
                let (cache, inline_size) = cache(series, "bubbleSize")?;
                let size_points = points(cache)?;
                let format = source_number_format(cache, &size_points);
                if format != ChartSourceNumberFormat::default() {
                    bubble_source_formats.insert(data.series.len(), format);
                }
                let sizes_for_series = size_points
                    .into_iter()
                    .map(numeric_cell)
                    .collect::<Result<Vec<_>>>()?;
                ensure!(
                    sizes_for_series.len() == values.len(),
                    "气泡尺寸数量与坐标数量不一致"
                );
                sizes.push(sizes_for_series);
                can_edit_data &= inline_size;
            }
            let stroke = child(series, "spPr").and_then(|props| style::drawing(props, "ln"));
            connections.push(
                kind != ChartKind::Bubble
                    && stroke.map_or(
                        matches!(style, "line" | "lineMarker" | "smooth" | "smoothMarker"),
                        |stroke| style::drawing(stroke, "noFill").is_none(),
                    ),
            );
            can_edit_data &= equal_series_count && inline_x;
        } else {
            ensure!(equal_series_count, "暂未呈现各系列点数不同的图表");
        }
        let category_source = child(series, "cat").and_then(|node| node.first_element_child());
        let split_implicit = graph.has_tag_name((C, "ofPieChart"))
            && category_source.is_some_and(|node| {
                node.has_tag_name((C, "multiLvlStrRef"))
                    && child(node, "multiLvlStrCache").is_none()
                    && child(node, "f")
                        .and_then(|f| f.text())
                        .is_none_or(|f| f.trim().is_empty())
            });
        if split_implicit {
            can_edit_data = false;
        } else if scatter_style.is_none() && child(series, "cat").is_some() {
            let (cats, inline_cat) = cache(series, "cat")?;
            let labels = points(cats)?;
            let categories: Vec<_> = labels
                .iter()
                .map(|point| point.and_then(|node| node.text()).unwrap_or("").to_owned())
                .collect();
            ensure!(categories.len() == values.len(), "图表类别和数值数量不相等");
            if explicit_categories {
                ensure!(
                    data.categories == categories,
                    "暂未呈现各系列类别不同的图表"
                );
            } else {
                data.categories = categories;
                if matches!(cats.tag_name().name(), "numLit" | "numCache") {
                    category_source_format = Some(source_number_format(cats, &labels));
                }
            }
            explicit_categories = true;
            can_edit_data &= inline_cat
                && (cats.has_tag_name((C, "numLit"))
                    || (cats.has_tag_name((C, "strLit")) && labels.iter().all(Option::is_some)));
        }
        let name = name_node(series)
            .and_then(|node| node.text())
            .unwrap_or("")
            .to_owned();
        let format = source_number_format(vals, &values);
        if format != ChartSourceNumberFormat::default() {
            source_formats.insert(data.series.len(), format);
        }
        let values = values
            .into_iter()
            .map(numeric_cell)
            .collect::<Result<Vec<_>>>()?;
        can_edit_data &= inline_val
            && child(series, "tx")
                .and_then(|node| child(node, "v"))
                .is_some();
        let color_index = colors.len() % 6;
        let line_3d_series = series_group.has_tag_name((C, "line3DChart"));
        let series_fill = (series_kind.is_area()
            || series_kind.is_bar()
            || series_kind.radar_style().is_some()
            || line_3d_series)
            .then(|| style::area_fill(series, theme))
            .flatten()
            .filter(|fill| line_3d_series || style::is_series_fill_override(fill));
        let series_paint = child(series, "spPr").and_then(|props| {
            if series_kind.uses_series_stroke() {
                style::drawing(props, "ln")
                    .and_then(|stroke| style::drawing(stroke, "solidFill"))
                    .or_else(|| {
                        (scatter_style.is_some() || series_kind == ChartKind::Stock)
                            .then(|| style::drawing(props, "solidFill"))
                            .flatten()
                    })
            } else {
                style::drawing(props, "solidFill")
            }
        });
        let radar_color = if series_kind.radar_style().is_some() {
            let properties = child(series, "spPr");
            let stroke = properties.and_then(|node| style::drawing(node, "ln"));
            if let Some(paint) = stroke.and_then(|node| style::radar_stroke_override(node, theme)) {
                radar_stroke_paints.insert(data.series.len(), paint);
            }
            let read = |node| style::drawing(node, "solidFill").and_then(|fill| theme.color(fill));
            let palette = [
                properties
                    .and_then(|node| style::drawing(node, "ln"))
                    .and_then(read),
                properties.and_then(read),
            ];
            let slot = series_kind.radar_color_slot();
            let color = (series_kind == ChartKind::RadarFilled)
                .then(|| series_fill.as_ref().map(style::series_palette_color))
                .flatten()
                .or_else(|| {
                    (slot == 0)
                        .then(|| radar_stroke_paints.get(&data.series.len()))
                        .flatten()
                        .map(|paint| style::radar_stroke_palette(paint, palette[1].as_deref()))
                })
                .or_else(|| palette[slot].clone().or_else(|| palette[1 - slot].clone()));
            radar_colors.push(palette);
            color
        } else {
            None
        };
        colors.push(
            radar_color
                .or_else(|| {
                    series_fill
                        .as_ref()
                        .filter(|_| !line_3d_series)
                        .map(style::series_palette_color)
                        .or_else(|| {
                            series_paint.and_then(|fill| theme.color(fill)).or_else(|| {
                                theme
                                    .scheme_color(&format!("accent{}", color_index + 1), &[])
                                    .ok()
                            })
                        })
                })
                .unwrap_or_else(|| DEFAULT_COLORS[color_index].into()),
        );
        if let Some(fill) = series_fill {
            series_fills.insert(data.series.len(), fill);
        }
        let shadow = style::series_shadows::read(series, theme);
        if let Some(marker) = child(series, "marker")
            .and_then(|marker| style::series_shadows::read(marker, theme))
            .filter(|marker| Some(marker) != shadow.as_ref())
        {
            series_marker_shadows.insert(data.series.len(), marker);
        }
        if series_kind.is_radial() {
            let points =
                style::series_shadows::read_point_overrides(series, theme, shadow.as_ref());
            if !points.is_empty() {
                series_point_shadows.insert(data.series.len(), points);
            }
        }
        if let Some(shadow) = shadow {
            series_shadows.insert(data.series.len(), shadow);
        }
        use style::error_bars::Axis;
        if let Some(bar) = style::error_bars::read(series, theme, Axis::Value) {
            error_bars.insert(data.series.len(), bar);
        }
        if series_kind.is_xy()
            && let Some(bar) = style::error_bars::read(series, theme, Axis::X)
        {
            x_error_bars.insert(data.series.len(), bar);
        }
        let trends = style::trendlines::read(series, theme);
        if !trends.is_empty() {
            trendlines.insert(data.series.len(), trends);
        }
        if series_kind.is_bar() || series_kind.is_area() {
            style::bar_borders::read(
                &mut bar_borders,
                series,
                theme,
                data.series.len(),
                series_kind.is_bar(),
            );
        }
        if series_kind.is_bar() {
            if let Some(color) = style::bar_points::read_negative_color(series, theme) {
                bar_negative_colors.insert(data.series.len(), color);
            }
            if child(series, "invertIfNegative").is_some_and(chart_bool) {
                bar_inverted.insert(data.series.len());
            }
            let fills = style::bar_points::read_series(series, theme);
            let point_inversions: BTreeMap<_, _> = style::bubbles::point_nodes(series)
                .filter_map(|(index, point)| {
                    Some((index, chart_bool(child(point, "invertIfNegative")?)))
                })
                .collect();
            if !point_inversions.is_empty() {
                bar_point_inverted.insert(data.series.len(), point_inversions);
            }
            if !fills.is_empty() {
                bar_point_fills.insert(data.series.len(), fills);
            }
        }
        if series_kind.uses_series_stroke()
            || series_kind.radar_style().is_some()
            || combination.is_some()
        {
            let markers = if series_kind.radar_style().is_some() {
                series_kind == ChartKind::RadarMarker
            } else if let Some(style) = scatter_style {
                matches!(style, "marker" | "lineMarker" | "smoothMarker")
            } else {
                series_kind != ChartKind::Stock
                    && series_kind.uses_series_stroke()
                    && !line_3d_series
                    && child(series_group, "marker").is_none_or(chart_bool)
            };
            let marker = child(series, "marker");
            let symbol = marker
                .and_then(|node| child(node, "symbol"))
                .and_then(|node| node.attribute("val"))
                .unwrap_or(if markers { "auto" } else { "none" });
            line_styles.push(ChartLineStyle {
                symbol: symbol.to_owned(),
                size: marker
                    .and_then(|node| child(node, "size"))
                    .and_then(|node| node.attribute("val"))
                    .and_then(|value| value.parse().ok())
                    .unwrap_or(7),
                color: marker
                    .and_then(|node| child(node, "spPr"))
                    .and_then(|node| style::drawing(node, "solidFill"))
                    .and_then(|fill| theme.color(fill)),
                marker_fill: marker
                    .and_then(|node| style::area_fill(node, theme))
                    .filter(style::is_series_fill_override)
                    .map(Box::new),
                marker_outline: marker
                    .and_then(|node| style::point_markers::read_outline(node, theme)),
                smooth: if let Some(style) = scatter_style {
                    child(series, "smooth").map_or(style.starts_with("smooth"), chart_bool)
                } else {
                    series_kind.is_line()
                        && child(series, "smooth").map_or_else(
                            || {
                                !line_3d_series
                                    && child(series_group, "smooth").is_none_or(chart_bool)
                            },
                            chart_bool,
                        )
                },
                width: Some(
                    child(series, "spPr")
                        .and_then(|properties| style::drawing(properties, "ln"))
                        .and_then(|stroke| stroke.attribute("w"))
                        .and_then(|width| width.parse().ok())
                        .filter(|_| {
                            series_kind.uses_series_stroke() || series_kind.radar_style().is_some()
                        }),
                ),
                dash: Some(style::read_series_dash(
                    (series_kind.radar_style().is_some() || series_kind.uses_series_stroke())
                        .then(|| child(series, "spPr"))
                        .flatten(),
                )),
            });
        }
        data.series.push(ChartSeries { name, values });
    }
    if scatter_style.is_some() {
        let count = data
            .series
            .iter()
            .map(|series| series.values.len())
            .max()
            .unwrap_or_default();
        for series in &mut data.series {
            series.values.resize(count, None);
        }
        data.x_values = Some(x_values);
    }
    if !explicit_categories && let Some(series) = data.series.first() {
        data.categories = implicit_categories(series.values.len()).collect();
    }
    ensure!(
        !data.series.is_empty() && !data.categories.is_empty(),
        "图表缺少数据系列"
    );
    let chart_node = child(doc.root_element(), "chart").context("缺少图表内容")?;
    let title_element = child(chart_node, "title");
    let title = title_element
        .and_then(style::text::read)
        .unwrap_or_default();
    let title_font = style::text::read_title_font(title_element, theme);
    let title_runs = style::text::read_title_runs(title_element, &title_font, theme);
    let legend_node = child(chart_node, "legend");
    let legend = legend_node.map(|node| {
        child(node, "legendPos")
            .and_then(|position| position.attribute("val"))
            .unwrap_or("r")
            .to_owned()
    });
    let deleted: std::collections::BTreeSet<_> = legend_node
        .into_iter()
        .flat_map(|node| node.children())
        .filter(|node| {
            node.has_tag_name((C, "legendEntry")) && child(*node, "delete").is_some_and(chart_bool)
        })
        .filter_map(legend_index)
        .collect();
    let hidden_legend_entries = if kind.is_radial() {
        deleted
            .into_iter()
            .filter(|&i| i < data.categories.len())
            .collect()
    } else {
        series_nodes
            .iter()
            .enumerate()
            .filter_map(|(position, &node)| {
                deleted
                    .contains(&legend_index(node).unwrap_or(position))
                    .then_some(position)
            })
            .collect()
    };
    let axis = style::axes::axis(plot, graph, true);
    let unit_typography = [
        axis,
        secondary_lines.and_then(|line| style::axes::axis(plot, line, true)),
    ]
    .map(|axis| {
        axis.and_then(style::axes::read_unit_typography)
            .unwrap_or_default()
    });
    let default_size = child(doc.root_element(), "txPr").and_then(chart_text_size);
    let typography = ChartTypography {
        title: default_size.map(|size| size * 1.2),
        legend: default_size,
        category: default_size,
        value: default_size,
    };
    let scale = axis.and_then(|node| child(node, "scaling"));
    let radial = style::radial::read(
        kind,
        graph,
        chart_node,
        data.categories.len(),
        &colors,
        theme,
    );
    let category_date_scale =
        read_category_date_scale(style::axes::axis(plot, graph, false), axis, theme);
    let category_date_axis = category_date_scale.is_some();
    let scatter = scatter_style.map(|preset| {
        let x = style::axes::axis(plot, graph, false);
        let scale = x.and_then(|x| child(x, "scaling"));
        ChartScatter {
            preset: preset.into(),
            x_groups,
            x_bounds: ["min", "max"].map(|key| number(scale.and_then(|scale| child(scale, key)))),
            x_major_unit: number(x.and_then(|x| child(x, "majorUnit"))),
            x_minor_unit: number(x.and_then(|x| child(x, "minorUnit"))),
            x_gridlines: x.and_then(|x| child(x, "majorGridlines")).is_some(),
            x_minor_gridlines: x.and_then(|x| child(x, "minorGridlines")).is_some(),
            x_gridline_styles: style::gridlines::read(x, theme),
            x_labels_hidden: x
                .and_then(|axis| child(axis, "tickLblPos"))
                .and_then(|position| position.attribute("val"))
                == Some("none"),
            x_reverse: scale
                .and_then(|scale| child(scale, "orientation"))
                .and_then(|node| node.attribute("val"))
                == Some("maxMin"),
            x_log_base: number(scale.and_then(|scale| child(scale, "logBase")))
                .filter(|base| (2. ..=1000.).contains(base)),
            connect: connections,
        }
    });
    let view_3d = style::bar_3d::read(graph, chart_node)?;
    let (bar_3d, area_3d, line_3d) = if kind.is_area() {
        (None, view_3d, None)
    } else if kind.is_line() {
        (None, None, view_3d)
    } else {
        (view_3d, None, None)
    };
    let waterfall = waterfall::detect_stacked(kind, graph, &data);
    let can_append_categories = waterfall.is_none() && category_resize_supported(plot, graph);
    Ok(Chart {
        placeholder: None,
        kind,
        data,
        series_ids: series_nodes
            .iter()
            .map(|node| legend_index(*node))
            .collect(),
        series_line_widths: series_nodes
            .iter()
            .filter_map(|&series| {
                let width = style::drawing(child(series, "spPr")?, "ln")?.attribute("w")?;
                Some((legend_index(series)?, width.parse().ok()?))
            })
            .collect(),
        series_version: 0,
        added_series: BTreeMap::new(),
        typography: (typography != ChartTypography::default()).then_some(typography),
        default_axis_color: (!doc
            .root_element()
            .descendants()
            .any(|node| node.is_element() && node.tag_name().name() == "style"))
        .then(|| {
            theme
                .scheme_color("tx1", &[])
                .unwrap_or_else(|_| "#202124".into())
        }),
        display_unit_typography: unit_typography
            .iter()
            .any(|item| *item != Default::default())
            .then_some(unit_typography),
        style: ChartStyle {
            bar_3d,
            area_3d,
            line_3d,
            grouping_kind: combination
                .is_none()
                .then(|| kind.editable_variant())
                .flatten(),
            radar_colors,
            combination,
            title,
            plot_visible_only: Some(!matches!(
                child(chart_node, "plotVisOnly").and_then(|node| node.attribute("val")),
                Some("0" | "false")
            )),
            title_overlay: title_element
                .and_then(|title| child(title, "overlay"))
                .is_some_and(chart_bool),
            title_layout: title_element.and_then(style::layout::read),
            title_font,
            title_runs,
            title_scoped_fonts: Default::default(),
            title_scoped_effects: Default::default(),
            title_effects: style::text_effects::read(title_element, theme),
            colors: if kind.is_radial() { vec![] } else { colors },
            series_fills,
            funnel_category_labels: None,
            funnel_series_explicit_fill: None,
            funnel_gap: None,
            funnel_point_fills: Default::default(),
            waterfall,
            hierarchy: None,
            statistical: None,
            box_whisker: None,
            radar_stroke_paints,
            bar_point_fills,
            bar_borders,
            series_shadows,
            series_marker_shadows,
            series_point_shadows,
            bar_inverted,
            bar_negative_colors,
            error_bars,
            x_error_bars,
            trendlines,
            data_table: style::data_table::read(plot, theme),
            reference_lines: style::reference_lines::read(plot, theme),
            bar_point_inverted,
            legend,
            legend_font: style::typography::read(legend_node, theme),
            legend_layout: legend_node.and_then(style::layout::read),
            legend_overlay: legend_node
                .and_then(|node| child(node, "overlay"))
                .is_some_and(chart_bool),
            hidden_legend_entries,
            plot_layout: style::layout::read(plot),
            plot_fill: style::area_fill(plot, theme),
            chart_fill: style::area_fill(doc.root_element(), theme),
            rounded_corners: style::rounded_corners(doc.root_element()),
            chart_border: style::area_border(doc.root_element(), theme),
            plot_border: style::area_border(plot, theme),
            line_guides: style::read_line_guides(guide_graph, theme),
            series_lines: kind
                .is_bar()
                .then(|| style::read_line_guide(graph, "serLines", theme))
                .flatten(),
            up_down_bars: style::up_down::read(guide_graph, theme),
            category_date_scale,
            bounds: ["min", "max"].map(|key| number(scale.and_then(|scale| child(scale, key)))),
            major_unit: number(axis.and_then(|node| child(node, "majorUnit"))),
            gridlines: axis
                .and_then(|node| child(node, "majorGridlines"))
                .is_some(),
            minor_unit: number(axis.and_then(|node| child(node, "minorUnit"))),
            minor_gridlines: axis
                .and_then(|node| child(node, "minorGridlines"))
                .is_some(),
            value_gridlines: style::gridlines::read(axis, theme),
            gap_width: kind
                .is_bar()
                .then(|| number(child(graph, "gapWidth")))
                .flatten()
                .unwrap_or(150.),
            overlap: child(graph, "overlap")
                .map(|node| node.attribute("val").unwrap_or("0"))
                .and_then(|value| value.parse::<i16>().ok())
                .filter(|value| (-100..=100).contains(value)),
            line_styles,
            point_markers,
            data_labels: style::labels::read(graph, theme),
            axes: style::axes::read(plot, graph, kind, theme),
            axis_layout: style::axes::read_layout(
                chart_node,
                plot,
                graph,
                if line_graph.is_some() {
                    ChartKind::Line
                } else {
                    kind
                },
            ),
            radial,
            scatter,
            bubble: (kind == ChartKind::Bubble).then(|| style::read_bubble(graph, theme)),
        },
        can_edit_data,
        can_edit_series_structure: false,
        can_append_categories,
        implicit_categories: !explicit_categories,
        version: 0,
        style_version: 0,
        source_formats,
        bubble_source_formats,
        category_source_format,
        category_date_axis,
        date_1904: child(doc.root_element(), "date1904").is_some_and(chart_bool),
    })
}

pub(super) fn read_frame(
    z: &mut Package<'_>,
    slide: &str,
    frame: Node<'_, '_>,
    layer: usize,
    theme: &SlideTheme,
) -> Result<Shape> {
    let path = part_path(z, slide, frame)?;
    let xml = chart_part(z, &path)?;
    let mut chart = read_chart(&xml, theme)?;
    if chart.kind == ChartKind::Waterfall
        && let Some(model) = &mut chart.style.waterfall
        && let Some(path) = related(z, &path, None, "chartColorStyle")?
    {
        model.role_fills = waterfall::read_role_fills(&part(z, &path)?, theme)?;
    }
    if let Some(model) = &mut chart.style.hierarchy
        && let Some(path) = related(z, &path, None, "chartColorStyle")?
    {
        model.palette = hierarchy::read_palette(&part(z, &path)?, theme)?;
    }
    if let Some(format) = chart.category_source_format.as_mut()
        && let Ok(Some(overrides)) =
            category_workbook_formats(z, &path, &xml, chart.data.categories.len())
    {
        for (index, code) in overrides.points {
            format.points.entry(index).or_insert(code);
        }
        format.builtin_points = overrides.builtin_points;
    }
    chart.placeholder = super::placeholder::graphic_placeholder(frame);
    if !chart.can_edit_data {
        chart.can_edit_data = plan_data(&xml, &chart.data)
            .and_then(|plan| {
                ensure!(!plan.cells.is_empty(), "未找到嵌入工作簿引用");
                patch_workbook(z, &path, &xml, &plan, false, None).map(|_| ())
            })
            .is_ok();
    }
    chart.refresh_series_structure_capability();
    chart.can_append_categories &= chart.can_edit_data;
    let transform = named(frame, "xfrm").context("图表缺少变换")?;
    let off = named(transform, "off").context("图表缺少坐标")?;
    let ext = named(transform, "ext").context("图表缺少尺寸")?;
    Ok(Shape {
        id: id(slide, frame)?,
        name: named(frame, "cNvPr")
            .and_then(|node| node.attribute("name"))
            .unwrap_or("")
            .into(),
        layer,
        text: chart.style.title.clone(),
        chart: Some(chart),
        editable: true,
        x: attr(off, "x")? / 9525.,
        y: attr(off, "y")? / 9525.,
        w: attr(ext, "cx")? / 9525.,
        h: attr(ext, "cy")? / 9525.,
        rotation: transform.attribute("rot").unwrap_or("0").parse::<i32>()? as f64 / 60000.,
        ..Default::default()
    })
}

fn category_workbook_formats(
    z: &mut Package<'_>,
    chart: &str,
    xml: &str,
    count: usize,
) -> Result<Option<ChartSourceNumberFormat>> {
    let doc = Document::parse(xml)?;
    let (_, _, graph) = plot(doc.root())?;
    let formula = graph
        .children()
        .filter(|node| node.has_tag_name((C, "ser")))
        .find_map(|series| child(series, "cat"))
        .and_then(|cat| child(cat, "numRef"))
        .and_then(|reference| child(reference, "f"))
        .and_then(|formula| formula.text());
    let relation =
        child(doc.root_element(), "externalData").and_then(|data| data.attribute((R, "id")));
    let (Some(formula), Some(relation)) = (formula, relation) else {
        return Ok(None);
    };
    let Some(path) = related(z, chart, Some(relation), "package")? else {
        return Ok(None);
    };
    let mut file = z.by_name(&path)?;
    ensure!(file.size() <= 64 * 1024 * 1024, "内嵌工作簿过大");
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(Some(workbook::category_formats(&bytes, formula, count)?))
}

#[derive(Debug, Default, Deserialize, serde::Serialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct ChartEdit {
    pub categories: Option<Vec<String>>,
    #[serde(rename = "appendCategory")]
    append_category: Option<String>,
    #[serde(rename = "hierarchyPaths")]
    pub hierarchy_paths: Option<Vec<Vec<String>>>,
    #[serde(rename = "boxCategorySeries")]
    pub box_category_series: BTreeMap<usize, Vec<String>>,
    pub data: Option<Vec<ChartSeries>>,
    pub series: BTreeMap<usize, ChartSeries>,
    #[serde(rename = "xSeries")]
    pub x_series: BTreeMap<usize, Vec<Option<f64>>>,
    #[serde(rename = "sizeSeries")]
    pub size_series: BTreeMap<usize, Vec<Option<f64>>>,
}

impl ChartEdit {
    pub(crate) fn expand_shared_x(&mut self, groups: &[usize]) -> Result<()> {
        let mut changes = BTreeMap::new();
        for (index, values) in &self.x_series {
            let group = index
                .checked_sub(1)
                .and_then(|index| groups.get(index))
                .context("图表系列编号越界")?;
            if let Some(prior) = changes.insert(*group, values) {
                ensure!(prior == values, "共用横坐标的系列需要使用相同的数值");
            }
        }
        self.x_series = groups
            .iter()
            .enumerate()
            .filter_map(|(index, group)| {
                changes
                    .get(group)
                    .map(|values| (index + 1, (*values).clone()))
            })
            .collect();
        Ok(())
    }

    pub(crate) fn property(&mut self, key: &str, value: &str) -> Result<bool> {
        match key {
            "hierarchyPaths" => ensure!(
                self.hierarchy_paths
                    .replace(serde_json::from_str(value)?)
                    .is_none(),
                "图表层级路径重复"
            ),
            "boxCategorySeries" => {
                let groups: BTreeMap<usize, Vec<String>> = serde_json::from_str(value)?;
                for (index, labels) in groups {
                    ensure!(
                        self.box_category_series.insert(index, labels).is_none(),
                        "箱线图类别来源重复"
                    );
                }
            }
            "categories" => ensure!(
                self.categories
                    .replace(value.split(',').map(str::to_owned).collect())
                    .is_none(),
                "图表类别重复"
            ),
            "appendCategory" => ensure!(
                self.append_category.replace(value.to_owned()).is_none(),
                "新增图表类别重复"
            ),
            "data" => {
                let data = value.split(';').map(cli_series).collect::<Result<_>>()?;
                ensure!(self.data.replace(data).is_none(), "图表数据重复");
            }
            key if key.strip_prefix('x').is_some_and(|suffix| {
                !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())
            }) =>
            {
                let index = key[1..].parse()?;
                ensure!(
                    self.x_series.insert(index, cli_numbers(value)?).is_none(),
                    "散点图横坐标系列重复"
                );
            }
            key if key.strip_prefix("size").is_some_and(|suffix| {
                !suffix.is_empty() && suffix.bytes().all(|byte| byte.is_ascii_digit())
            }) =>
            {
                let index = key[4..].parse()?;
                ensure!(
                    self.size_series
                        .insert(index, cli_numbers(value)?)
                        .is_none(),
                    "气泡尺寸系列重复"
                );
            }
            key if key.starts_with("series") => {
                let index = key["series".len()..].parse()?;
                ensure!(
                    self.series.insert(index, cli_series(value)?).is_none(),
                    "图表系列重复"
                );
            }
            _ => return Ok(false),
        }
        Ok(true)
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.categories.is_none()
            && self.append_category.is_none()
            && self.hierarchy_paths.is_none()
            && self.box_category_series.is_empty()
            && self.data.is_none()
            && self.series.is_empty()
            && self.x_series.is_empty()
            && self.size_series.is_empty()
    }

    pub(crate) fn apply(self, original: &ChartData) -> Result<ChartData> {
        ensure!(
            self.data.is_none() || self.series.is_empty(),
            "整组数据与单个系列重复"
        );
        let mut result = original.clone();
        let count = original.categories.len() + usize::from(self.append_category.is_some());
        if let Some(label) = self.append_category {
            ensure!(
                count <= 10000 && self.categories.is_none(),
                "新增类别须使用有效名称且不能同时替换全部类别"
            );
            ensure!(!label.trim().is_empty(), "请填写新增类别名称");
            result.categories.push(label);
            for series in &mut result.series {
                series.values.push(None);
            }
        }
        let replace_leaves = self.categories.is_some();
        if let Some(categories) = self.categories {
            result.categories = categories;
        }
        if let Some(mut paths) = self.hierarchy_paths {
            let original = original
                .hierarchy_paths
                .as_deref()
                .context("只有层级图支持路径")?;
            hierarchy::pad(&mut paths, hierarchy::max_depth(original))?;
            let leaves = hierarchy::leaves(&paths)?;
            ensure!(
                !replace_leaves || result.categories == leaves,
                "类别须匹配层级路径的叶节点"
            );
            result.categories = leaves;
            result.hierarchy_paths = Some(paths);
        } else if replace_leaves && let Some(paths) = &mut result.hierarchy_paths {
            ensure!(paths.len() == result.categories.len(), "层级路径数量不匹配");
            for (path, name) in paths.iter_mut().zip(&result.categories) {
                path.last_mut().context("空层级路径")?.clone_from(name);
            }
        }
        if let Some(paths) = &result.hierarchy_paths {
            result.hierarchy_nodes = hierarchy::nodes(paths);
        }
        for (index, labels) in self.box_category_series {
            let index = index.checked_sub(1).context("图表系列编号从 1 开始")?;
            let previous = result
                .box_category_series
                .get_mut(&index)
                .context("此系列没有独立的箱线图类别来源")?;
            ensure!(
                labels.len() == previous.len() && labels.iter().all(|label| plain_text(label)),
                "箱线图类别必须匹配原始范围"
            );
            *previous = labels;
        }
        if let Some(series) = self.data {
            result.series = series;
        }
        for (index, value) in self.series {
            let index = index.checked_sub(1).context("图表系列编号从 1 开始")?;
            *result.series.get_mut(index).context("图表系列编号越界")? = value;
        }
        if !self.x_series.is_empty() {
            let x_values = result
                .x_values
                .as_mut()
                .context("只有散点图支持横坐标数值")?;
            for (index, value) in self.x_series {
                let index = index.checked_sub(1).context("图表系列编号从 1 开始")?;
                *x_values.get_mut(index).context("图表系列编号越界")? = value;
            }
        }
        if !self.size_series.is_empty() {
            let sizes = result
                .bubble_sizes
                .as_mut()
                .context("只有气泡图支持尺寸数据")?;
            for (index, value) in self.size_series {
                let index = index.checked_sub(1).context("图表系列编号从 1 开始")?;
                *sizes.get_mut(index).context("图表系列编号越界")? = value;
            }
        }
        validate_data(&result, count, original.series.len())?;
        Ok(result)
    }
}

fn plain_text(text: &str) -> bool {
    text.chars().all(|ch|
        matches!(ch, '\n' | '\t' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}'))
}

pub(crate) fn validate_data(data: &ChartData, categories: usize, series: usize) -> Result<()> {
    ensure!(
        data.categories.len() == categories && data.series.len() == series,
        "数据编辑须保持现有类别和系列数量"
    );
    ensure!(
        data.categories.iter().all(|label| plain_text(label)),
        "类别文字无效"
    );
    if let Some(paths) = &data.hierarchy_paths {
        ensure!(
            hierarchy::leaves(paths)? == data.categories,
            "层级路径须匹配类别"
        );
        ensure!(
            hierarchy::nodes(paths) == data.hierarchy_nodes,
            "图表原生层级节点与路径不匹配"
        );
    }
    for series in &data.series {
        ensure!(plain_text(&series.name), "系列名称无效");
        ensure!(
            series.values.len() == categories
                && series
                    .values
                    .iter()
                    .all(|value| value.is_none_or(f64::is_finite)),
            "每个类别需要一个有限数值或空值"
        );
    }
    if let Some(x_values) = &data.x_values {
        ensure!(
            x_values.len() == series
                && x_values.iter().all(|row| {
                    row.len() == categories
                        && row.iter().all(|value| value.is_none_or(f64::is_finite))
                }),
            "散点图每个点需要一个有限横坐标或空值"
        );
    }
    if let Some(sizes) = &data.bubble_sizes {
        ensure!(
            sizes.len() == series
                && sizes.iter().all(|row| row.len() == categories
                    && row.iter().all(|value| value.is_none_or(f64::is_finite))),
            "每个气泡需要一个有限尺寸或空值"
        );
    }
    Ok(())
}

pub(crate) fn cli_series(input: &str) -> Result<ChartSeries> {
    let (name, values) = input.split_once(':').context("系列请输入 名称:数值,数值")?;
    Ok(ChartSeries {
        name: name.into(),
        values: cli_numbers(values)?,
    })
}

pub(crate) fn cli_numbers(values: &str) -> Result<Vec<Option<f64>>> {
    values
        .split(',')
        .map(|value| -> Result<Option<f64>> {
            let value = value.trim();
            if value.is_empty() {
                return Ok(None);
            }
            let number: f64 = value.parse()?;
            ensure!(number.is_finite(), "每个类别需要一个有限数值或空值");
            Ok(Some(number))
        })
        .collect()
}

struct DataPlan {
    edits: XmlEdits,
    cells: Assignments,
    style_sources: workbook::StyleSources,
}

fn category_resize_supported(plot: Node<'_, '_>, graph: Node<'_, '_>) -> bool {
    graphs(plot).count() == 1
        && matches!(
            graph.tag_name().name(),
            "barChart" | "lineChart" | "areaChart" | "radarChart"
        )
        && series_nodes(graph).all(|series| {
            let categories = cache(series, "cat").is_ok_and(|(cat, _)| {
                matches!(
                    cat.tag_name().name(),
                    "strLit" | "strCache" | "numLit" | "numCache"
                )
            });
            categories
                && !series.children().any(|node| {
                    node.has_tag_name((C, "errBars"))
                        && child(node, "errValType").and_then(|kind| kind.attribute("val"))
                            == Some("cust")
                })
        })
}

fn resize_cache_points<'a, 'i>(
    edits: &mut XmlEdits,
    cache: Node<'a, 'i>,
    mut points: Vec<Option<Node<'a, 'i>>>,
    count: usize,
) -> Result<(Vec<Option<Node<'a, 'i>>>, Vec<Option<Node<'a, 'i>>>)> {
    if points.len() == count {
        return Ok((points, Vec::new()));
    }
    let attr = child(cache, "ptCount")
        .and_then(|node| node.attribute_node("val"))
        .context("图表缓存缺少点数")?;
    edits.spans.push((attr.range_value(), count.to_string()));
    let removed = if count < points.len() {
        points.split_off(count)
    } else {
        points.resize(count, None);
        Vec::new()
    };
    for node in removed.iter().flatten() {
        edits
            .spans
            .push((node.parent().unwrap().range(), String::new()));
    }
    Ok((points, removed))
}

fn set_cache_text(edits: &mut XmlEdits, xml: &str, node: Node<'_, '_>, value: &str) -> Result<()> {
    if node.text().unwrap_or("") != value {
        edits.spans.push(text_span(
            node,
            xml,
            insert::escape(value).replace('>', "&gt;"),
        )?);
    }
    Ok(())
}

fn plan_data(xml: &str, data: &ChartData) -> Result<DataPlan> {
    let doc = Document::parse(xml)?;
    if doc
        .root_element()
        .has_tag_name((chart_ex::CX, "chartSpace"))
    {
        return chart_ex::plan_data(xml, doc.root_element(), data);
    }
    let (kind, plot_area, graph) = plot(doc.root())?;
    let value_slot = if kind.is_xy() { "yVal" } else { "val" };
    let series = ordered_series(plot_area, graph);
    validate_data(data, data.categories.len(), series.len())?;
    let new_count = data.categories.len();
    ensure!(
        kind.is_xy() || data.x_values.is_none(),
        "只有散点图支持横坐标数值"
    );
    if series.iter().all(|&node| child(node, "cat").is_none()) {
        ensure!(
            data.categories
                .iter()
                .cloned()
                .eq(implicit_categories(data.categories.len())),
            "图表没有类别来源，不能更改默认类别编号"
        );
    }
    let mut edits = XmlEdits::default();
    let mut cells = Assignments::new();
    let mut style_sources = workbook::StyleSources::new();
    let mut formulas = 0;
    for (index, (node, values)) in series.into_iter().zip(&data.series).enumerate() {
        let name = name_node(node).context("缺少系列名称")?;
        let name_text = name.text().unwrap_or("");
        if let Some(source) = child(node, "tx").and_then(|tx| child(tx, "strRef")) {
            let formula = child(source, "f")
                .and_then(|f| f.text())
                .context("缺少系列名称的工作表范围")?;
            workbook::assign(
                &mut cells,
                formula,
                vec![(
                    CellValue::Text(name_text.into()),
                    CellValue::Text(values.name.clone()),
                )],
            )?;
            formulas += 1;
        }
        set_cache_text(&mut edits, xml, name, &values.name)?;
        let (vals, vals_inline) = cache(node, value_slot)?;
        let series_slots = |slot| {
            child(node, slot)
                .and_then(|slot| slot.first_element_child())
                .and_then(|source| child(source, "f"))
                .and_then(|formula| formula.text())
        };
        let value_points = points(vals)?;
        let old_count = value_points.len();
        let resizing = old_count != new_count;
        ensure!(
            !resizing
                || ((1..=10000).contains(&new_count)
                    && category_resize_supported(plot_area, graph)),
            "图表点数量已变化"
        );
        let (value_points, removed_values) =
            resize_cache_points(&mut edits, vals, value_points, new_count)?;
        let mut labels = Vec::new();
        let mut numeric_categories = false;
        if kind.is_xy() {
            let (x, inline) = cache(node, "xVal")?;
            let x_points = points(x)?;
            let old = x_points
                .iter()
                .copied()
                .map(numeric_cell)
                .collect::<Result<Vec<_>>>()?;
            let changed = data.x_values.as_ref().map_or(&old, |values| &values[index]);
            ensure!(x_points.len() == changed.len(), "图表横坐标数量已变化");
            let updates = patch_value_cache(&mut edits, xml, x, &x_points, changed, inline)?;
            if !updates.is_empty() {
                let formula = series_slots("xVal").context("缺少散点图横坐标的工作表范围")?;
                workbook::assign(&mut cells, formula, updates)?;
                formulas += 1;
            }
            if let Some(sizes) = &data.bubble_sizes {
                let (cache, inline) = cache(node, "bubbleSize")?;
                let size_points = points(cache)?;
                let updates =
                    patch_value_cache(&mut edits, xml, cache, &size_points, &sizes[index], inline)?;
                if !updates.is_empty() {
                    let formula = series_slots("bubbleSize").context("缺少气泡尺寸的工作表范围")?;
                    workbook::assign(&mut cells, formula, updates)?;
                    formulas += 1;
                }
            }
        } else if child(node, "cat").is_some() {
            let (cats, cats_inline) = cache(node, "cat")?;
            let category_points = points(cats)?;
            ensure!(category_points.len() == old_count, "图表类别数量已变化");
            let (category_points, removed_categories) =
                resize_cache_points(&mut edits, cats, category_points, new_count)?;
            if matches!(cats.tag_name().name(), "numLit" | "numCache") {
                numeric_categories = true;
                let serials = data
                    .categories
                    .iter()
                    .map(|value| {
                        if value.is_empty() {
                            return Ok(None);
                        }
                        let number = value
                            .parse::<f64>()
                            .context("数值类别须填写数字或日期序列值")?;
                        ensure!(number.is_finite(), "数值类别须填写有限数字");
                        Ok(Some(number))
                    })
                    .collect::<Result<Vec<_>>>()?;
                labels = patch_value_cache(
                    &mut edits,
                    xml,
                    cats,
                    &category_points,
                    &serials,
                    cats_inline,
                )?;
                if !cats_inline {
                    for point in removed_categories {
                        labels.push((
                            CellValue::Number(numeric_cell(point)?),
                            CellValue::Number(None),
                        ));
                    }
                }
            } else {
                for (index, (point, value)) in category_points
                    .into_iter()
                    .zip(&data.categories)
                    .enumerate()
                {
                    let before = if let Some(point) = point {
                        set_cache_text(&mut edits, xml, point, value)?;
                        point.text().unwrap_or("")
                    } else {
                        ensure!(index >= old_count, "缺少类别数据点");
                        let value = insert::escape(value).replace('>', "&gt;");
                        edits.insert_before(
                            xml,
                            cats,
                            child(cats, "extLst"),
                            format!(r#"<pt xmlns="{C}" idx="{index}"><v>{value}</v></pt>"#),
                        )?;
                        ""
                    };
                    if !cats_inline {
                        labels.push((
                            CellValue::Text(before.into()),
                            CellValue::Text(value.clone()),
                        ));
                    }
                }
                if !cats_inline {
                    for point in removed_categories {
                        let value = point.context("缺少类别数据点")?.text().unwrap_or("");
                        labels.push((
                            CellValue::Text(value.into()),
                            CellValue::Text(String::new()),
                        ));
                    }
                }
            }
        }
        let mut numbers = patch_value_cache(
            &mut edits,
            xml,
            vals,
            &value_points,
            &values.values,
            vals_inline,
        )?;
        if !vals_inline {
            for point in removed_values {
                numbers.push((
                    CellValue::Number(numeric_cell(point)?),
                    CellValue::Number(None),
                ));
            }
        }
        for (slot, updates) in [("cat", labels), (value_slot, numbers)] {
            if !updates.is_empty() {
                let formula = series_slots(slot).context("缺少图表数据的工作表范围")?;
                if resizing {
                    let source = child(node, slot)
                        .and_then(|node| node.first_element_child())
                        .and_then(|node| child(node, "f"))
                        .context("缺少图表数据的工作表范围")?;
                    let resized = workbook::resize_range(formula, old_count, new_count)?;
                    let mut text = source.children().filter(Node::is_text);
                    let text_range = text.next().context("缺少图表数据的工作表范围")?.range();
                    ensure!(text.next().is_none(), "工作表范围由多个文本片段组成");
                    edits
                        .spans
                        .push((text_range, insert::escape(&resized).replace('>', "&gt;")));
                    let affected = if new_count > old_count {
                        resized.as_str()
                    } else {
                        formula
                    };
                    if numeric_categories && slot == "cat" && new_count > old_count {
                        workbook::inherit_extended_styles(&mut style_sources, formula, affected)?;
                    }
                    workbook::assign(&mut cells, affected, updates)?;
                } else {
                    workbook::assign(&mut cells, formula, updates)?;
                }
                formulas += 1;
            }
        }
    }
    ensure!(
        doc.descendants()
            .filter(|node| node.has_tag_name((C, "f")))
            .count()
            == formulas,
        "图表存在其他数据引用，无法同步缓存"
    );
    if kind == ChartKind::Scatter {
        style::reference_lines::update_scatter_endpoints(&mut edits, plot_area, graph, data);
    }
    Ok(DataPlan {
        edits,
        cells,
        style_sources,
    })
}

fn patch_value_cache(
    edits: &mut XmlEdits,
    xml: &str,
    cache: Node<'_, '_>,
    points: &[Option<Node<'_, '_>>],
    values: &[Option<f64>],
    inline: bool,
) -> Result<Vec<(CellValue, CellValue)>> {
    let mut updates = Vec::new();
    let mut existing = points.iter().flatten().peekable();
    let ext = child(cache, "extLst");
    for (index, (&node, &new)) in points.iter().zip(values).enumerate() {
        if node.is_some() {
            existing.next();
        }
        let old = numeric_cell(node)?;
        if !inline {
            updates.push((CellValue::Number(old), CellValue::Number(new)));
        }
        if old == new {
            continue;
        }
        match (node, new) {
            (Some(node), Some(number)) => set_cache_text(edits, xml, node, &number.to_string())?,
            (Some(node), None) => edits
                .spans
                .push((node.parent().unwrap().range(), String::new())),
            (None, Some(number)) => {
                let following = existing.peek().and_then(|node| node.parent()).or(ext);
                edits.insert_before(xml, cache, following, author::numeric_point(index, number))?;
            }
            (None, None) => {}
        }
    }
    Ok(updates)
}

fn patch_workbook(
    z: &mut Package<'_>,
    chart: &str,
    xml: &str,
    plan: &DataPlan,
    write: bool,
    prepared: Option<(String, Vec<u8>)>,
) -> Result<Option<(String, Vec<u8>)>> {
    let doc = Document::parse(xml)?;
    if plan.cells.is_empty() {
        ensure!(
            child(doc.root_element(), "externalData").is_none(),
            "图表与外部数据关联"
        );
        return Ok(None);
    }
    if let Some((path, bytes)) = prepared {
        let updated = workbook::patch_with_styles(&bytes, &plan.cells, &plan.style_sources, write)?;
        return Ok(write.then(|| (path, updated.unwrap_or(bytes))));
    }
    let (path, bytes) = embedded_workbook(z, chart, doc.root_element())?;
    Ok(
        workbook::patch_with_styles(&bytes, &plan.cells, &plan.style_sources, write)?
            .map(|bytes| (path, bytes)),
    )
}

fn embedded_workbook(
    z: &mut Package<'_>,
    chart: &str,
    root: Node<'_, '_>,
) -> Result<(String, Vec<u8>)> {
    let rid = child(root, "externalData")
        .or_else(|| {
            chart_ex::child(root, "chartData")
                .and_then(|data| chart_ex::child(data, "externalData"))
        })
        .and_then(|node| node.attribute((R, "id")))
        .context("缺少内嵌工作簿关联")?;
    let path = related(z, chart, Some(rid), "package")?.context("图表引用的数据文件在文稿外部")?;
    ensure!(
        path.to_ascii_lowercase().ends_with(".xlsx"),
        "内嵌工作簿须为 XLSX"
    );
    let relationship_owners: Vec<_> = z
        .file_names()
        .filter_map(|rel| {
            let (parent, file) = rel.rsplit_once("/_rels/")?;
            Some(format!("{parent}/{}", file.strip_suffix(".rels")?))
        })
        .filter(|owner| owner != chart)
        .collect();
    for owner in relationship_owners {
        ensure!(
            !targets(z, &owner, None, "package")?.contains(&path),
            "多个对象关联同一内嵌工作簿"
        );
    }
    let mut file = z.by_name(&path)?;
    ensure!(file.size() <= 64 * 1024 * 1024, "内嵌工作簿过大");
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok((path, bytes))
}

fn chart_at(z: &mut Package<'_>, slide: &str, number: &str) -> Result<String> {
    let source = part(z, slide)?;
    let doc = Document::parse(&source)?;
    let frame = doc
        .descendants()
        .find(|node| {
            node.has_tag_name("graphicFrame")
                && reference(*node).is_some()
                && named(*node, "cNvPr").and_then(|node| node.attribute("id")) == Some(number)
        })
        .context("未找到图表对象")?;
    part_path(z, slide, frame)
}

pub(crate) fn validate_edit(
    bytes: &[u8],
    slide: &str,
    number: &str,
    data: &ChartData,
    series: Option<&ChartSeriesStructure>,
) -> Result<()> {
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let path = chart_at(&mut z, slide, number)?;
    let xml = chart_part(&mut z, &path)?;
    let (xml, prepared) = prepare_series(&mut z, &path, xml, series)?;
    let plan = plan_data(&xml, data)?;
    patch_workbook(&mut z, &path, &xml, &plan, false, prepared)?;
    Ok(())
}

fn slide_theme(z: &mut Package<'_>, slide: &str) -> Result<SlideTheme> {
    let xml = part(z, slide)?;
    let doc = Document::parse(&xml)?;
    let root = doc.root_element();
    if matches!(root.tag_name().name(), "sldMaster" | "sldLayout") {
        return SlideTheme::load_template(z, slide, root, false).map(|(theme, _)| theme);
    }
    SlideTheme::load(z, slide, root, false)
}

pub(crate) fn edit_data(chart: &Chart, patch: &str) -> Result<ChartData> {
    let mut patch: ChartEdit = serde_json::from_str(patch)?;
    ensure!(
        patch.append_category.is_none() || chart.can_append_categories,
        "此图表不支持新增类别"
    );
    if let Some(scatter) = &chart.style.scatter {
        patch.expand_shared_x(&scatter.x_groups)?;
    }
    let data = patch.apply(&chart.data)?;
    ensure!(
        !chart.implicit_categories || data.categories == chart.data.categories,
        "图表没有类别来源，不能更改默认类别编号"
    );
    Ok(data)
}

fn write_style(xml: String, target: &ChartStyle, theme: &SlideTheme) -> Result<String> {
    write_style_with_title(xml, target, theme).map(|(xml, _)| xml)
}

type TitleRuns = Vec<Vec<crate::document::ChartTitleRun>>;

pub(crate) struct TitlePresentation {
    main: TitleRuns,
    category: TitleRuns,
    value: TitleRuns,
    secondary: Option<[TitleRuns; 2]>,
}

impl TitlePresentation {
    pub(crate) fn apply(self, style: &mut ChartStyle) {
        style.title_runs = self.main;
        style.axes.category_title_runs = self.category;
        style.axes.value_title_runs = self.value;
        if let Some([category, value]) = self.secondary
            && let Some(axis) = style
                .combination
                .as_mut()
                .and_then(|combo| combo.secondary_axis.as_mut())
        {
            if axis.shared_category_axis {
                axis.axes
                    .category_title
                    .clone_from(&style.axes.category_title);
                axis.axes
                    .category_title_font
                    .clone_from(&style.axes.category_title_font);
            }
            axis.axes.category_title_runs = category;
            axis.axes.value_title_runs = value;
        }
    }
}

fn write_style_with_title(
    xml: String,
    target: &ChartStyle,
    theme: &SlideTheme,
) -> Result<(String, TitlePresentation)> {
    let original = read_chart(&xml, theme)?;
    if original.kind.is_chart_ex() {
        let mut target = target.clone();
        if let Some(waterfall) = &mut target.waterfall {
            waterfall.role_fills.clear();
        }
        if let Some(hierarchy) = &mut target.hierarchy {
            hierarchy.palette.clear();
        }
        let xml = chart_ex::update_style(xml, &original.style, &target)?;
        let saved = read_chart(&xml, theme)?;
        ensure!(
            saved.style == target && saved.data == original.data,
            "ChartEx 样式写回结果与草稿不一致"
        );
        return Ok((
            xml,
            TitlePresentation {
                main: Vec::new(),
                category: Vec::new(),
                value: Vec::new(),
                secondary: None,
            },
        ));
    }
    let (xml, before) =
        if let Some(regrouped) = style::secondary::regroup(&xml, &original.style, target)? {
            let before = read_chart(&regrouped, theme)?.style;
            (regrouped, before)
        } else {
            (xml, original.style)
        };
    let mut target = target.clone();
    // Drafts saved before grouping became editable have no chart kind in their style.
    target.grouping_kind = target.grouping_kind.or(before.grouping_kind);
    target.plot_visible_only = target.plot_visible_only.or(before.plot_visible_only);
    if target.radar_colors.is_empty() {
        target.radar_colors.clone_from(&before.radar_colors);
        if original.kind.radar_style().is_some() {
            let slot = original.kind.radar_color_slot();
            for (index, paints) in target.radar_colors.iter_mut().enumerate() {
                if target.colors[index] != before.colors[index] {
                    paints[slot] = Some(target.colors[index].clone());
                }
            }
        }
    }
    if original.kind == ChartKind::RadarFilled && target.line_styles.is_empty() {
        target.line_styles.clone_from(&before.line_styles);
    }
    target.inherit_line_strokes(&before);
    let xml = style::update(xml, &before, &target)?;
    let category_font_changed = before.axes.category_title_font != target.axes.category_title_font;
    let value_font_changed = before.axes.value_title_font != target.axes.value_title_font;
    let secondary_fonts_changed = before
        .secondary_axis()
        .zip(target.secondary_axis())
        .is_some_and(|(old, new)| {
            old.axes.category_title_font != new.axes.category_title_font
                || old.axes.value_title_font != new.axes.value_title_font
        });
    let xml = if category_font_changed || value_font_changed || secondary_fonts_changed {
        style::axes::write_title_fonts(xml, &before, &target, theme)?
    } else {
        xml
    };
    let xml = style::text_effects::write(xml, &before.title_effects, &target.title_effects)?;
    let xml = style::write_series_strokes(xml, &before, &target)?;
    let xml = style::point_markers::write(xml, &before.point_markers, &target.point_markers)?;
    let xml = style::bar_borders::write(xml, &before.bar_borders, &target.bar_borders)?;
    let xml =
        style::series_shadows::write(xml, &before.series_shadows, &target.series_shadows, theme)?;
    let xml = style::bar_points::write_inversion(xml, &before.bar_inverted, &target.bar_inverted)?;
    let xml = style::bar_points::write_negative_colors(xml, &before, &target, theme)?;
    use style::error_bars::Axis;
    let xml = style::error_bars::write(xml, &before.x_error_bars, &target.x_error_bars, Axis::X)?;
    let xml = style::error_bars::write(xml, &before.error_bars, &target.error_bars, Axis::Value)?;
    let xml = style::trendlines::write(xml, &before.trendlines, &target.trendlines)?;
    let xml =
        style::data_table::write(xml, before.data_table.as_ref(), target.data_table.as_ref())?;
    let xml = if before.reference_lines == target.reference_lines
        && !target.reference_lines.is_empty()
        && let (Some(before_x), Some(target_x)) = (&before.scatter, &target.scatter)
        && (before_x.x_bounds != target_x.x_bounds
            || before_x.x_log_base != target_x.x_log_base
            || before.bounds != target.bounds
            || before.axes.log_base != target.axes.log_base)
    {
        let doc = Document::parse(&xml)?;
        let (_, area, graph) = plot(doc.root())?;
        let mut edits = XmlEdits::default();
        style::reference_lines::update_scatter_endpoints(&mut edits, area, graph, &original.data);
        edits.write(xml)
    } else {
        xml
    };
    let xml = style::reference_lines::write(
        xml,
        &before.reference_lines,
        &target.reference_lines,
        &original.data,
    )?;
    let xml = style::bar_points::write_point_inversion(
        xml,
        &before.bar_point_inverted,
        &target.bar_point_inverted,
    )?;
    let mut saved = read_chart(&xml, theme)?;
    let xml = if target.title_scoped_fonts.is_empty() && target.title_scoped_effects.is_empty() {
        xml
    } else {
        let inherited_font = saved.style.title_font;
        let inherited_effects = saved.style.title_effects;
        let xml = style::text::write_scoped_fonts(xml, &target.title_scoped_fonts, theme)?;
        let xml = style::text_effects::write_scoped(xml, &target.title_scoped_effects)?;
        saved = read_chart(&xml, theme)?;
        saved.style.title_font = inherited_font;
        saved.style.title_effects = inherited_effects;
        xml
    };
    let titles = TitlePresentation {
        main: std::mem::take(&mut saved.style.title_runs),
        category: saved.style.axes.category_title_runs.clone(),
        value: saved.style.axes.value_title_runs.clone(),
        secondary: saved.style.secondary_axis().map(|axis| {
            [
                axis.axes.category_title_runs.clone(),
                axis.axes.value_title_runs.clone(),
            ]
        }),
    };
    if category_font_changed {
        target.axes.category_title_runs.clone_from(&titles.category);
    }
    if value_font_changed {
        target.axes.value_title_runs.clone_from(&titles.value);
    }
    if let Some(axis) = target
        .combination
        .as_mut()
        .and_then(|combo| combo.secondary_axis.as_mut())
        && let Some(saved_axis) = saved.style.secondary_axis()
    {
        if axis.shared_category_axis {
            axis.axes
                .category_title
                .clone_from(&target.axes.category_title);
            axis.axes
                .category_title_font
                .clone_from(&target.axes.category_title_font);
            axis.axes
                .category_title_runs
                .clone_from(&target.axes.category_title_runs);
        }
        if before
            .secondary_axis()
            .is_none_or(|old| old.axes.category_title_font != axis.axes.category_title_font)
        {
            axis.axes
                .category_title_runs
                .clone_from(&saved_axis.axes.category_title_runs);
        }
        if before
            .secondary_axis()
            .is_none_or(|old| old.axes.value_title_font != axis.axes.value_title_font)
        {
            axis.axes
                .value_title_runs
                .clone_from(&saved_axis.axes.value_title_runs);
        }
    }
    target.title_runs.clear();
    target.title_scoped_fonts.clear();
    target.title_scoped_effects.clear();
    if let Some(date) = &mut target.category_date_scale {
        for (outline, enabled) in date.gridlines.iter_mut().zip(date.gridlines_enabled) {
            if !enabled {
                *outline = None;
            }
        }
    }
    if target
        .waterfall
        .as_ref()
        .is_some_and(|model| model.encoding == crate::document::ChartWaterfallEncoding::Stacked)
    {
        target.waterfall.clone_from(&saved.style.waterfall);
    }
    ensure!(
        saved.style == target && saved.data == original.data,
        "图表样式写回结果与草稿不一致"
    );
    Ok((xml, titles))
}

pub(crate) fn validate_style(
    bytes: &[u8],
    slide: &str,
    number: &str,
    target: &ChartStyle,
    series: Option<&ChartSeriesStructure>,
    hierarchy: Option<&ChartData>,
) -> Result<TitlePresentation> {
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let path = chart_at(&mut z, slide, number)?;
    let xml = chart_part(&mut z, &path)?;
    let (mut xml, _) = prepare_series(&mut z, &path, xml, series)?;
    if let Some(data) = hierarchy {
        xml = plan_data(&xml, data)?.edits.write(xml);
    }
    let theme = slide_theme(&mut z, slide)?;
    patch_chart_ex_colors(&mut z, &path, target, &theme)?;
    write_style_with_title(xml, target, &theme).map(|(_, runs)| runs)
}

fn patch_chart_ex_colors(
    z: &mut Package<'_>,
    chart: &str,
    target: &ChartStyle,
    theme: &SlideTheme,
) -> Result<Option<(String, Vec<u8>)>> {
    use crate::document::ChartWaterfallEncoding::ChartEx;
    let waterfall = target
        .waterfall
        .as_ref()
        .filter(|waterfall| waterfall.encoding == ChartEx);
    let hierarchy = target.hierarchy.as_ref();
    if waterfall.is_none() && hierarchy.is_none() {
        return Ok(None);
    }
    let Some(path) = related(z, chart, None, "chartColorStyle")? else {
        ensure!(
            waterfall.is_none_or(|model| model.role_fills.is_empty())
                && hierarchy.is_none_or(|model| model.palette.is_empty()),
            "缺少 ChartEx 原生颜色样式"
        );
        return Ok(None);
    };
    let xml = part(z, &path)?;
    let updated = if let Some(waterfall) = waterfall {
        let previous = waterfall::read_role_fills(&xml, theme)?;
        if previous == waterfall.role_fills {
            return Ok(None);
        }
        waterfall::update_roles(xml, &previous, &waterfall.role_fills)?
    } else {
        let hierarchy = hierarchy.context("缺少层级图颜色设置")?;
        if hierarchy::read_palette(&xml, theme)? == hierarchy.palette {
            return Ok(None);
        }
        hierarchy::write_palette(xml, &hierarchy.palette)?
    };
    let owners: Vec<_> = z
        .file_names()
        .filter_map(|rel| {
            let (parent, file) = rel.rsplit_once("/_rels/")?;
            Some(format!("{parent}/{}", file.strip_suffix(".rels")?))
        })
        .filter(|owner| owner != chart)
        .collect();
    for owner in owners {
        ensure!(
            !targets(z, &owner, None, "chartColorStyle")?.contains(&path),
            "多个图表共用颜色样式"
        );
    }
    Ok(Some((path, updated.into_bytes())))
}

fn prepare_series(
    z: &mut Package<'_>,
    path: &str,
    xml: String,
    structure: Option<&ChartSeriesStructure>,
) -> Result<(String, Option<(String, Vec<u8>)>)> {
    let Some(structure) = structure else {
        return Ok((xml, None));
    };
    let desired = &structure.ids;
    let doc = Document::parse(&xml)?;
    let (_, plot_area, graph) = plot(doc.root())?;
    let nodes = ordered_series(plot_area, graph);
    if nodes
        .iter()
        .copied()
        .map(legend_index)
        .eq(desired.iter().copied())
    {
        return Ok((xml, None));
    }
    let mut edits = XmlEdits::default();
    let mut remaining = desired.iter().copied().peekable();
    let mut removed = BTreeSet::new();
    let mut order = 0;
    let template = *nodes.first().context("图表没有原生系列可以引用")?;
    let next_sibling = series_nodes(graph).last().map_or_else(
        || {
            graph.children().find(|node| {
                node.is_element()
                    && !matches!(node.tag_name().name(), "barDir" | "grouping" | "varyColors")
            })
        },
        |node| node.next_sibling_element(),
    );
    for node in nodes {
        let native_id = legend_index(node).context("系列缺少原生 ID")?;
        if remaining.peek() == Some(&Some(native_id)) {
            remaining.next();
            if let Some(attribute) =
                child(node, "order").and_then(|item| item.attribute_node("val"))
            {
                edits
                    .spans
                    .push((attribute.range_value(), order.to_string()));
            }
            order += 1;
        } else {
            edits.spans.push((node.range(), String::new()));
            removed.insert(native_id);
        }
    }
    let appended: Vec<_> = remaining
        .map(|id| {
            let id = id.context("新增系列缺少原生 ID")?;
            let seed = structure.added.get(&id).context("新增系列草稿丢失")?;
            Ok((id, seed))
        })
        .collect::<Result<_>>()?;
    ensure!(order > 0 || !appended.is_empty(), "图表至少保留一个系列");
    let references = plot_area
        .children()
        .filter(|group| group.has_tag_name((C, "lineChart")))
        .flat_map(|group| group.children())
        .filter(|node| {
            node.has_tag_name((C, "ser")) && style::reference_lines::is_reference(*node)
        });
    let first_reference_id = desired
        .iter()
        .flatten()
        .copied()
        .max()
        .map_or(0, |id| id.saturating_add(1));
    for (offset, reference) in references.enumerate() {
        for (tag, value) in [
            ("idx", first_reference_id + offset),
            ("order", order + appended.len() + offset),
        ] {
            if let Some(attribute) =
                child(reference, tag).and_then(|item| item.attribute_node("val"))
            {
                edits
                    .spans
                    .push((attribute.range_value(), value.to_string()));
            }
        }
    }
    if !matches!(graph.tag_name().name(), "pieChart" | "doughnutChart")
        && let Some(legend) =
            child(doc.root_element(), "chart").and_then(|chart| child(chart, "legend"))
    {
        edits.spans.extend(
            legend
                .children()
                .filter(|node| node.has_tag_name((C, "legendEntry")))
                .filter(|&node| legend_index(node).is_some_and(|id| removed.contains(&id)))
                .map(|node| (node.range(), String::new())),
        );
    }
    let workbook = if appended.is_empty() {
        None
    } else {
        let (markup, book) = append_series_xml(
            z,
            path,
            &xml,
            doc.root_element(),
            template,
            order,
            &appended,
        )?;
        edits.insert_before(&xml, graph, next_sibling, markup)?;
        book
    };
    Ok((edits.write(xml), workbook))
}

fn append_series_xml(
    z: &mut Package<'_>,
    path: &str,
    xml: &str,
    root: Node<'_, '_>,
    template: Node<'_, '_>,
    order: usize,
    appended: &[(usize, &ChartSeriesSeed)],
) -> Result<(String, Option<(String, Vec<u8>)>)> {
    let value_tag = if child(template, "yVal").is_some() {
        "yVal"
    } else {
        "val"
    };
    let formula = child(template, value_tag)
        .and_then(|value| child(value, "numRef"))
        .and_then(|source| child(source, "f"))
        .and_then(|formula| formula.text());
    let source_count = template
        .parent()
        .and_then(|graph| {
            graph
                .parent()
                .filter(|&plot| category_resize_supported(plot, graph))
        })
        .map(|_| {
            cache(template, value_tag)
                .and_then(|(cache, _)| points(cache).map(|points| points.len()))
        })
        .transpose()?;
    let book = if child(root, "externalData").is_some() {
        let (path, bytes) = embedded_workbook(z, path, root)?;
        let formula = formula.context("缺少可用的系列工作表范围")?;
        let (sheet, start) = workbook::series_column_start(
            &bytes,
            formula,
            source_count.unwrap_or(appended[0].1.values.len()),
        )?;
        Some((path, bytes, sheet, start))
    } else {
        None
    };
    let category = child(template, "cat").map_or("", |node| &xml[node.range()]);
    let namespaces: String = template
        .namespaces()
        .filter(|ns| !matches!(ns.name(), Some("c" | "xml")))
        .map(|ns| {
            let uri = insert::escape(ns.uri()).replace('"', "&quot;");
            ns.name().map_or_else(
                || format!(r#" xmlns="{uri}""#),
                |name| format!(r#" xmlns:{name}="{uri}""#),
            )
        })
        .collect();
    let mut cells = Assignments::new();
    let mut markup = String::new();
    let mut next_column = book.as_ref().map_or(0, |(_, _, _, start)| *start);
    for (offset, (id, seed)) in appended.iter().enumerate() {
        let index = order + offset;
        let count = source_count.unwrap_or(seed.values.len());
        let y_column = next_column + usize::from(seed.x.is_some());
        let title = if let Some((_, _, sheet, _)) = &book {
            let (name, _) = workbook::series_formulas(sheet, y_column, count)?;
            workbook::assign(
                &mut cells,
                &name,
                vec![(CellValue::Number(None), CellValue::Text(seed.name.clone()))],
            )?;
            let name_cache = author::text_cache(std::iter::once(seed.name.as_str()))?;
            let name = insert::escape(&name);
            format!("<c:strRef><c:f>{name}</c:f>{name_cache}</c:strRef>")
        } else {
            let text = insert::escape(&seed.name).replace('>', "&gt;");
            format!("<c:v>{text}</c:v>")
        };
        markup.push_str(&format!(r#"<c:ser xmlns:c="{C}"{namespaces}><c:idx val="{id}"/><c:order val="{index}"/><c:tx>{title}</c:tx>{category}"#));
        for (tag, values) in [
            ("xVal", seed.x.as_deref()),
            (value_tag, Some(seed.values.as_slice())),
            ("bubbleSize", seed.bubble_size.as_deref()),
        ] {
            let Some(values) = values else { continue };
            let count = source_count.unwrap_or(values.len());
            let values = values
                .iter()
                .copied()
                .chain(std::iter::repeat(None))
                .take(count);
            let points: String = values
                .clone()
                .enumerate()
                .filter_map(|(index, value)| value.map(|value| author::numeric_point(index, value)))
                .collect();
            let cache = format!(
                r#"<c:formatCode>General</c:formatCode><c:ptCount val="{count}"/>{points}"#
            );
            if let Some((_, _, sheet, _)) = &book {
                let (_, range) = workbook::series_formulas(sheet, next_column, count)?;
                workbook::assign(
                    &mut cells,
                    &range,
                    values
                        .map(|value| (CellValue::Number(None), CellValue::Number(value)))
                        .collect(),
                )?;
                let range = insert::escape(&range);
                markup.push_str(&format!("<c:{tag}><c:numRef><c:f>{range}</c:f><c:numCache>{cache}</c:numCache></c:numRef></c:{tag}>"));
            } else {
                markup.push_str(&format!("<c:{tag}><c:numLit>{cache}</c:numLit></c:{tag}>"));
            }
            next_column += 1;
        }
        markup.push_str("</c:ser>");
    }
    let prepared = if let Some((path, bytes, _, _)) = book {
        Some((
            path,
            workbook::patch(&bytes, &cells, true)?.context("没有写入新增系列数据列")?,
        ))
    } else {
        None
    };
    Ok((markup, prepared))
}

pub(crate) fn apply(bytes: &[u8], edits: &mut Edits) -> Result<Option<Vec<u8>>> {
    apply_in_package(bytes, edits, false)
}

pub(crate) fn apply_template(bytes: &[u8], edits: &mut Edits) -> Result<Option<Vec<u8>>> {
    apply_in_package(bytes, edits, true)
}

fn ensure_unshared_chart(
    z: &mut Package<'_>,
    chart: &str,
    owner: &str,
    number: &str,
) -> Result<()> {
    let owners: Vec<_> = z.file_names().filter_map(super::remove::owner).collect();
    for part in owners.into_iter().filter(|part| part != owner) {
        for kind in ["chart", "chartEx"] {
            ensure!(
                !targets(z, &part, None, kind)?
                    .iter()
                    .any(|target| target == chart),
                "多个对象共用此模板图表，无法单独编辑"
            );
        }
    }
    let xml = part(z, owner)?;
    let doc = Document::parse(&xml)?;
    for frame in doc
        .descendants()
        .filter(|node| node.has_tag_name("graphicFrame"))
    {
        let Some(rid) = reference(frame) else {
            continue;
        };
        let kind = if named(frame, "graphicData")
            .and_then(|data| chart_ex::child(data, "chart"))
            .is_some()
        {
            "chartEx"
        } else {
            "chart"
        };
        if named(frame, "cNvPr").and_then(|properties| properties.attribute("id")) != Some(number) {
            ensure!(
                related(z, owner, Some(rid), kind)?.as_deref() != Some(chart),
                "多个对象共用此模板图表，无法单独编辑"
            );
        }
    }
    Ok(())
}

fn apply_in_package(bytes: &[u8], edits: &mut Edits, is_template: bool) -> Result<Option<Vec<u8>>> {
    let objects: BTreeSet<_> = edits
        .keys()
        .filter_map(|key| {
            key.strip_suffix(":chart-data")
                .or_else(|| key.strip_suffix(":chart-style"))
                .or_else(|| key.strip_suffix(":chart-series"))
        })
        .map(str::to_owned)
        .collect();
    if objects.is_empty() {
        return Ok(None);
    }
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let mut entries = BTreeMap::new();
    for id in objects {
        let (slide, number) = id.rsplit_once('#').context("图表标识无效")?;
        let path = chart_at(&mut z, slide, number)?;
        if is_template {
            ensure_unshared_chart(&mut z, &path, slide, number)?;
        }
        let xml = chart_part(&mut z, &path)?;
        let series: Option<ChartSeriesStructure> = edits
            .remove(&Field::ChartStructure.key(&id))
            .as_deref()
            .map(serde_json::from_str)
            .transpose()?;
        let (mut xml, mut prepared) = prepare_series(&mut z, &path, xml, series.as_ref())?;
        if let Some(data) = edits.remove(&Field::ChartData.key(&id)) {
            let plan = plan_data(&xml, &serde_json::from_str(&data)?)?;
            prepared = patch_workbook(&mut z, &path, &xml, &plan, true, prepared)?;
            xml = plan.edits.write(xml);
        }
        if let Some((workbook, bytes)) = prepared {
            ensure!(
                entries.insert(workbook, bytes).is_none(),
                "多个图表共享工作簿写入"
            );
        }
        if let Some(style) = edits.remove(&Field::ChartStyle.key(&id)) {
            let style = serde_json::from_str(&style)?;
            let theme = slide_theme(&mut z, slide)?;
            if let Some((colors, contents)) = patch_chart_ex_colors(&mut z, &path, &style, &theme)?
            {
                ensure!(
                    entries.insert(colors, contents).is_none(),
                    "多个图表共用颜色样式"
                );
            }
            xml = write_style(xml, &style, &theme)?;
        }
        ensure!(!entries.contains_key(&path), "多个对象共用了同一图表部件");
        entries.insert(path, xml.into_bytes());
    }
    Ok(Some(insert::write_parts(z, entries)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stroke_width_stays_attached_to_the_native_series_id() -> Result<()> {
        let authored = ChartRequest {
            kind: ChartKind::Line,
            ..Default::default()
        }
        .model()?
        .model;
        let markup = author::chart_xml(&authored)?.replacen(r#"w="19050""#, r#"w="57150""#, 1);
        let theme = SlideTheme::default();
        let mut chart = read_chart(&markup, &theme)?;
        assert_eq!(
            chart.series_line_widths[&chart.series_ids[0].unwrap()],
            57150
        );
        let retained = chart.series_ids[1].unwrap();
        chart.can_edit_data = true;
        chart.remove_series(0)?;
        assert_eq!(chart.series_ids, [Some(retained)]);
        assert_eq!(chart.series_line_widths[&retained], 19050);
        Ok(())
    }

    #[test]
    fn line_width_edit_and_automatic_reset_keep_other_series_and_legacy_width() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            kind: ChartKind::Line,
            ..Default::default()
        }
        .model()?
        .model;
        let xml = author::chart_xml(&model)?.replacen(r#"w="19050""#, r#"w="57150""#, 1);
        let chart = read_chart(&xml, &theme)?;
        let mut legacy = chart.style.clone();
        legacy.line_styles[0].width = None;
        let preserved = write_style(xml.clone(), &legacy, &theme)?;
        assert_eq!(
            read_chart(&preserved, &theme)?.style.line_styles[0].width,
            Some(Some(57150))
        );
        let edited = style::edit(
            &chart.style,
            chart.kind,
            &chart.data,
            r#"{"seriesLineEdits":{"1":{"lineWidth":38100}}}"#,
        )?;
        let saved = write_style(xml, &edited, &theme)?;
        let chart = read_chart(&saved, &theme)?;
        assert_eq!(chart.style.line_styles[0].width, Some(Some(38100)));
        assert_eq!(chart.style.line_styles[1].width, Some(Some(19050)));
        let automatic = style::edit(
            &chart.style,
            chart.kind,
            &chart.data,
            r#"{"seriesLineEdits":{"1":{"lineWidth":null}}}"#,
        )?;
        let saved = write_style(saved, &automatic, &theme)?;
        assert_eq!(
            read_chart(&saved, &theme)?.style.line_styles[0].width,
            Some(None)
        );
        Ok(())
    }

    #[test]
    fn series_dash_and_width_edit_preserves_other_series_and_non_dash_attributes() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            kind: ChartKind::Line,
            ..Default::default()
        }
        .model()?
        .model;
        let xml = author::chart_xml(&model)?;
        let xml = regex::Regex::new(r#"<a:ln w="19050">.*?</a:ln>"#)?
            .replacen(&xml, 1, r#"<a:ln w="19050" cap="rnd"/>"#)
            .into_owned();
        let chart = read_chart(&xml, &theme)?;
        let mut patch = serde_json::Map::new();
        assert!(style::line_cli_property(
            &mut patch,
            "lineDashPattern",
            "2,1,4,2"
        )?);
        let edited = style::edit(
            &chart.style,
            chart.kind,
            &chart.data,
            &serde_json::json!({"seriesLineEdits":{"1":patch, "2":{"lineDash":"lgDash"}}})
                .to_string(),
        )?;
        let saved = write_style(xml, &edited, &theme)?;
        let chart = read_chart(&saved, &theme)?;
        assert!(saved.contains(r#"cap="rnd""#));
        assert_eq!(
            chart.style.line_styles[0].dash,
            Some(crate::document::ChartLineDash::Custom(vec![
                [2., 1.],
                [4., 2.]
            ]))
        );
        let cleared = style::edit(
            &chart.style,
            chart.kind,
            &chart.data,
            r#"{"seriesLineEdits":{"1":{"lineDash":"solid","lineWidth":38100}}}"#,
        )?;
        let saved = write_style(saved, &cleared, &theme)?;
        assert!(saved.contains(r#"w="38100" cap="rnd""#));
        let chart = read_chart(&saved, &theme)?;
        assert_eq!(
            chart.style.line_styles[1].dash,
            Some(crate::document::ChartLineDash::Preset(
                crate::document::LineDash::LgDash
            ))
        );
        assert!(!saved.contains("custDash"));
        Ok(())
    }

    #[test]
    fn native_display_unit_label_survives_value_unit_edit() -> Result<()> {
        let model = ChartRequest {
            axis_options: serde_json::from_str(r#"{"displayUnit":"hundreds"}"#)?,
            ..Default::default()
        }
        .model()?
        .model;
        let (xml, _) = new_parts(&model)?;
        let native_label = r#"<c:dispUnitsLbl><c:layout><c:manualLayout><c:xMode val="edge"/><c:yMode val="edge"/><c:x val="0.06"/><c:y val="0.24"/></c:manualLayout></c:layout><c:tx><c:rich><a:bodyPr rot="-5400000"/><a:lstStyle/><a:p><a:r><a:rPr sz="1400"/><a:t>每百件</a:t></a:r></a:p></c:rich></c:tx></c:dispUnitsLbl>"#;
        let xml = xml.replace("</c:dispUnits>", &format!("{native_label}</c:dispUnits>"));
        let theme = SlideTheme::default();
        let chart = read_chart(&xml, &theme)?;
        let label = chart.style.axes.display_unit_label.as_ref().unwrap();
        let typography = &chart.display_unit_typography.as_ref().unwrap()[0];
        assert_eq!(label.text.as_deref(), Some("每百件"));
        assert_eq!(typography.rotation, Some(-90.));
        assert_eq!(
            label.layout.as_ref().unwrap().bounds[..2],
            [Some(0.06), Some(0.24)]
        );
        assert_eq!(typography.font_size, Some(14. * 96. / 72.));
        let style = style::edit(
            &chart.style,
            chart.kind,
            &chart.data,
            r#"{"displayUnit":"thousands"}"#,
        )?;
        let saved = write_style(xml, &style, &theme)?;
        assert!(saved.contains(native_label));
        let chart = read_chart(&saved, &theme)?;
        let style = style::edit(
            &chart.style,
            chart.kind,
            &chart.data,
            r#"{"displayUnitLabelText":"每千件","displayUnitLabelPosition":[0.12,0.36]}"#,
        )?;
        let saved = write_style(saved, &style, &theme)?;
        let updated = read_chart(&saved, &theme)?;
        assert_eq!(
            updated.display_unit_typography,
            chart.display_unit_typography
        );
        let label = updated.style.axes.display_unit_label.unwrap();
        assert_eq!(label.text.as_deref(), Some("每千件"));
        assert_eq!(label.layout.unwrap().bounds[..2], [Some(0.12), Some(0.36)]);
        assert!(saved.contains(r#"<a:rPr sz="1400"/>"#));
        Ok(())
    }

    const COLUMN: &str = r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
        <c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
        <c:ser><c:idx val="7"/><c:order val="0"/><c:tx><c:v>计划</c:v></c:tx>
        <c:cat><c:strLit><c:ptCount val="2"/><c:pt idx="0"><c:v>调研</c:v></c:pt><c:pt idx="1"><c:v>交付</c:v></c:pt></c:strLit></c:cat>
        <c:val><c:numLit><c:formatCode>0.00</c:formatCode><c:ptCount val="2"/><c:pt idx="0"><c:v>10.00</c:v></c:pt><c:pt idx="1"><c:v>8</c:v></c:pt></c:numLit></c:val>
        </c:ser><c:gapWidth val="120"/></c:barChart><c:valAx><c:majorGridlines/></c:valAx></c:plotArea></c:chart>
        <c:extLst><c:ext uri="native-style"/></c:extLst></c:chartSpace>"#;

    #[test]
    fn chart_category_append_preserves_workbook_cells_and_can_reverse() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest::default().model()?.model;
        let (source, book) = new_parts(&model)?;
        let chart = read_chart(&source, &theme)?;
        assert!(chart.can_append_categories);
        let original = chart.data.clone();
        let mut appended = edit_data(&chart, r#"{"appendCategory":"四月"}"#)?;
        let last = original.categories.len();
        assert_eq!(appended.series[0].values[last], None);
        appended.series[0].values[last] = Some(41.);
        let plan = plan_data(&source, &appended).context("append plan")?;
        assert_eq!(
            plan.cells["sheet1"]["A5"],
            (
                CellValue::Text(String::new()),
                CellValue::Text("四月".into())
            )
        );
        assert_eq!(
            plan.cells["sheet1"]["B5"],
            (CellValue::Number(None), CellValue::Number(Some(41.)))
        );

        let mut collision = Assignments::new();
        workbook::assign(
            &mut collision,
            "Sheet1!B5",
            vec![(CellValue::Number(None), CellValue::Number(Some(99.)))],
        )?;
        let occupied = workbook::patch(&book, &collision, true)?.context("模拟相邻数据失败")?;
        assert!(workbook::patch(&occupied, &plan.cells, true).is_err());

        let book = workbook::patch(&book, &plan.cells, true)?.context("没有改写工作簿")?;
        let saved = plan.edits.write(source);
        assert!(saved.contains("<c:f>Sheet1!$A$2:$A$5</c:f>"));
        assert_eq!(read_chart(&saved, &theme)?.data, appended);
        let restore = plan_data(&saved, &original).with_context(|| {
            let doc = Document::parse(&saved).expect("valid saved chart");
            let formulas: Vec<_> = doc
                .descendants()
                .filter(|node| node.has_tag_name((C, "f")))
                .filter_map(|node| node.text())
                .collect();
            format!("restore plan with {formulas:?}")
        })?;
        let checked = workbook::patch(&book, &restore.cells, true)?.context("没有恢复工作簿")?;
        let reopened = restore.edits.write(saved);
        assert_eq!(read_chart(&reopened, &theme)?.data, original);
        assert!(
            workbook::patch(
                &checked,
                &plan_data(&reopened, &appended).context("redo plan")?.cells,
                true
            )?
            .is_some()
        );

        let circle = read_chart(COLUMN, &theme)?;
        let data = edit_data(&circle, r#"{"appendCategory":"新 & 类别"}"#)?;
        let planned = plan_data(COLUMN, &data)?;
        let literal = planned.edits.write(COLUMN.to_owned());
        assert!(literal.contains("10.00") && literal.contains("新 &amp; 类别"));
        assert_eq!(read_chart(&literal, &theme)?.data, data);
        Ok(())
    }

    #[test]
    fn numeric_categories_keep_native_format_when_editing() -> Result<()> {
        let literal = COLUMN
            .replace(
                "<c:strLit>",
                "<c:numLit><c:formatCode>yyyy-mm-dd</c:formatCode>",
            )
            .replace("</c:strLit>", "</c:numLit>")
            .replace("调研", "45658")
            .replace("交付", "45660");
        let theme = SlideTheme::default();
        let mut data = read_chart(&literal, &theme)?.data;
        data.categories[1] = "45662.5".into();
        let saved = plan_data(&literal, &data)?.edits.write(literal.clone());
        let restored = read_chart(&saved, &theme)?;
        assert!(restored.can_edit_data);
        assert_eq!(restored.data, data);
        assert!(saved.contains("<c:formatCode>yyyy-mm-dd</c:formatCode>"));

        let linked = literal
            .replace(
                "<c:cat><c:numLit>",
                "<c:cat><c:numRef><c:f>Sheet1!$A$2:$A$3</c:f><c:numCache>",
            )
            .replace("</c:numLit></c:cat>", "</c:numCache></c:numRef></c:cat>");
        let plan = plan_data(&linked, &data)?;
        assert_eq!(
            plan.cells["sheet1"]["A3"],
            (
                CellValue::Number(Some(45660.)),
                CellValue::Number(Some(45662.5))
            )
        );
        let saved = plan.edits.write(linked.clone());
        assert!(saved.contains("<c:f>Sheet1!$A$2:$A$3</c:f>"));
        assert_eq!(read_chart(&saved, &theme)?.data, data);
        data.categories[1] = "2026-12-06".into();
        assert!(plan_data(&linked, &data).is_err());
        Ok(())
    }

    #[test]
    fn appending_numeric_chart_categories_keeps_number_format_and_inherits_cell_style() -> Result<()>
    {
        let source = COLUMN.replace(
            "<c:strLit>",
            "<c:numRef><c:f>Sheet1!$A$2:$A$3</c:f><c:numCache><c:formatCode>yyyy-mm-dd</c:formatCode>",
        ).replace("</c:strLit>", "</c:numCache></c:numRef>")
            .replace("调研", "45658")
            .replace("交付", "45660");
        let theme = SlideTheme::default();
        let chart = read_chart(&source, &theme)?;
        assert!(chart.can_append_categories);
        let data = edit_data(&chart, r#"{"appendCategory":"45661"}"#)?;
        let plan = plan_data(&source, &data)?;
        assert_eq!(plan.style_sources["sheet1"]["A4"], "A3");
        let saved = plan.edits.write(source);
        assert!(saved.contains("<c:f>Sheet1!$A$2:$A$4</c:f>"));
        assert!(saved.contains("<c:formatCode>yyyy-mm-dd</c:formatCode>"));
        assert_eq!(read_chart(&saved, &theme)?.data, data);
        let restore = plan_data(&saved, &chart.data)?;
        assert_eq!(
            restore.cells["sheet1"]["A4"],
            (CellValue::Number(Some(45661.)), CellValue::Number(None))
        );
        assert!(restore.style_sources.is_empty());
        Ok(())
    }

    #[test]
    fn scatter_style_changes_preserve_native_coordinate_ranges_and_workbook_links() -> Result<()> {
        let model = ChartRequest {
            kind: ChartKind::Scatter,
            ..Default::default()
        }
        .model()?
        .model;
        let (xml, _) = new_parts(&model)?;
        let theme = SlideTheme::default();
        let before = read_chart(&xml, &theme)?;
        let target = style::edit(
            &before.style,
            before.kind,
            &before.data,
            r##"{"scatterStyle":"smoothMarker","categoryAxisTitle":"横坐标","categoryAxisFormat":{"code":"0.0","sourceLinked":false},"colors":["#217A65"],"xAxisMin":1,"xAxisMax":100,"xMajorUnit":2,"xMinorUnit":0.5,"categoryMinorTickMark":"out","xGridlines":true,"xMinorGridlines":true,"xMinorGridlineStyle":{"color":"#184677","width":1.5},"xReverse":true,"xLogBase":10}"##,
        )?;
        for input in [
            r#"{"xAxisMin":10,"xAxisMax":5}"#,
            r#"{"xMajorUnit":0}"#,
            r#"{"xMinorUnit":0}"#,
            r#"{"xAxisMin":0,"xLogBase":10}"#,
        ] {
            assert!(style::edit(&before.style, before.kind, &before.data, input).is_err());
        }
        let saved = write_style(xml, &target, &theme)?;
        let reopened = read_chart(&saved, &theme)?;
        assert_eq!(reopened.data, before.data);
        assert!(reopened.style.line_styles.iter().all(|line| line.smooth));
        let scale = reopened.style.scatter.as_ref().unwrap();
        assert_eq!(scale.connect, [true, true]);
        assert_eq!(scale.x_bounds, [Some(1.), Some(100.)]);
        assert_eq!(scale.x_major_unit, Some(2.));
        assert_eq!(scale.x_minor_unit, Some(0.5));
        assert_eq!(
            reopened.style.axes.category_minor_tick_mark,
            Some(crate::document::ChartTickMark::Out)
        );
        assert_eq!(scale.x_log_base, Some(10.));
        assert!(scale.x_reverse && scale.x_gridlines);
        assert!(scale.x_minor_gridlines);
        let minor_grid = scale.x_gridline_styles[1].as_ref().unwrap();
        assert_eq!(
            minor_grid.paint.as_ref().unwrap().color.as_deref(),
            Some("#184677")
        );
        assert_eq!(minor_grid.width, Some(19050));
        assert!(!reopened.style.minor_gridlines);
        assert_eq!(reopened.style.bounds, before.style.bounds);
        let target = style::edit(
            &reopened.style,
            reopened.kind,
            &reopened.data,
            r#"{"scatterStyle":"marker","xAxisMin":null,"xAxisMax":null,"xMajorUnit":null,"xMinorUnit":null,"categoryMinorTickMark":null,"xGridlines":false,"xMinorGridlines":false,"xReverse":false,"xLogBase":null}"#,
        )?;
        let saved = write_style(saved, &target, &theme)?;
        let restored = read_chart(&saved, &theme)?;
        assert_eq!(restored.data, before.data);
        assert_eq!(restored.style.scatter, before.style.scatter);
        assert_eq!(restored.style.axes.category_minor_tick_mark, None);
        let plan = plan_data(&saved, &restored.data)?;
        assert_eq!(plan.cells["sheet1"].len(), 14);
        Ok(())
    }

    #[test]
    fn authored_scatter_matches_native_cache_and_numeric_workbook_ranges() -> Result<()> {
        let mut request = ChartRequest {
            kind: ChartKind::Scatter,
            scatter_style: Some("smoothMarker".into()),
            hidden_legend_entries: vec![1],
            ..Default::default()
        };
        request.data.property("series1", "计划:2,4,8")?;
        request.data.property("x1", "1,3,9")?;
        request.data.property("series2", "交付:5,6,10")?;
        request.data.property("x2", "2,7,15")?;
        let model = request.model()?.model;
        let (xml, workbook) = new_parts(&model)?;
        let reopened = read_chart(&xml, &SlideTheme::default())?;
        assert!(reopened.same_content(&model));
        assert_eq!(reopened.style.hidden_legend_entries, vec![1]);
        let plan = plan_data(&xml, &reopened.data)?;
        let cells = &plan.cells["sheet1"];
        for (cell, expected) in [("A3", 3.), ("B3", 4.), ("C3", 7.), ("D3", 6.)] {
            assert_eq!(cells[cell].0, CellValue::Number(Some(expected)));
        }
        assert!(super::workbook::patch(&workbook, &plan.cells, false)?.is_none());
        Ok(())
    }

    #[test]
    fn bubble_shading_preserves_native_defaults_and_point_overrides() -> Result<()> {
        let mut request = ChartRequest {
            kind: ChartKind::Bubble,
            ..Default::default()
        };
        for (key, value) in [
            ("series1", "计划:2,4,8"),
            ("x1", "1,3,9"),
            ("size1", "4,6,9"),
            ("series2", "交付:5,6,10"),
            ("x2", "2,7,15"),
            ("size2", "5,7,11"),
        ] {
            request.data.property(key, value)?;
        }
        for (key, value) in [
            ("bubble3D", "true"),
            ("bubbleSeries2.threeD", "false"),
            ("bubblePoint1.1.threeD", "false"),
        ] {
            assert!(style::bubble_cli_property(
                &mut request.bubble_options,
                key,
                value
            )?);
        }
        let theme = SlideTheme::default();
        let model = request.model()?.model;
        let (xml, _) = new_parts(&model)?;
        let xml = xml.replace("<c:bubbleScale ", "<c:bubble3D val=\"1\"/><c:bubbleScale ");
        let chart = read_chart(&xml, &theme)?;
        assert_eq!(chart.kind, ChartKind::Bubble);
        let bubble = chart.style.bubble.as_ref().unwrap();
        assert!(bubble.three_dimensional);
        assert_eq!(bubble.series_styles[0].three_dimensional, Some(true));
        assert_eq!(bubble.series_styles[1].three_dimensional, Some(false));
        assert_eq!(bubble.point_styles["1.1"].three_dimensional, Some(false));
        let changed = style::edit(
            &chart.style,
            chart.kind,
            &chart.data,
            r#"{"bubbleSeries3D":{"1":"false","2":"auto"},"bubblePointStyles":{"1.1":{"threeD":"auto"},"2.2":{"threeD":"true","fill":"A06030"}}}"#,
        )?;
        let saved = write_style(xml, &changed, &theme)?;
        let reopened = read_chart(&saved, &theme)?;
        assert_eq!(reopened.style.bubble, changed.bubble);
        assert_eq!(reopened.data, chart.data);
        assert!(saved.contains("<c:bubble3D val=\"1\"/><c:bubbleScale "));
        Ok(())
    }

    #[test]
    fn scatter_data_edits_keep_independent_horizontal_coordinates_and_native_style() -> Result<()> {
        let xml = r#"<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart><c:plotArea><c:scatterChart><c:scatterStyle val="lineMarker"/>
          <c:ser><c:idx val="3"/><c:order val="0"/><c:tx><c:v>实测</c:v></c:tx>
          <c:xVal><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>4</c:v></c:pt><c:pt idx="2"><c:v>10</c:v></c:pt></c:numLit></c:xVal>
          <c:yVal><c:numLit><c:ptCount val="3"/><c:pt idx="0"><c:v>2</c:v></c:pt><c:pt idx="2"><c:v>9</c:v></c:pt></c:numLit></c:yVal></c:ser>
          <c:axId val="5"/><c:axId val="6"/></c:scatterChart>
          <c:valAx><c:axId val="5"/><c:scaling><c:orientation val="maxMin"/><c:max val="12"/><c:min val="0"/></c:scaling><c:axPos val="b"/><c:majorUnit val="2"/></c:valAx>
          <c:valAx><c:axId val="6"/><c:scaling><c:max val="15"/></c:scaling><c:axPos val="l"/></c:valAx>
          </c:plotArea></c:chart></c:chartSpace>"#;
        let theme = SlideTheme::default();
        let chart = read_chart(xml, &theme)?;
        assert_eq!(chart.kind, ChartKind::Scatter);
        let scatter = chart.style.scatter.unwrap();
        assert_eq!(
            chart.data.x_values.as_ref().unwrap(),
            &[vec![Some(1.), Some(4.), Some(10.)]]
        );
        assert_eq!(scatter.x_bounds, [Some(0.), Some(12.)]);
        assert_eq!(scatter.x_major_unit, Some(2.));
        assert!(scatter.x_reverse);
        assert_eq!(scatter.connect, [true]);
        assert_eq!(chart.style.bounds, [None, Some(15.)]);
        assert!(chart.can_edit_data);
        let mut data = chart.data;
        data.series[0].values[1] = Some(6.);
        data.x_values.as_mut().unwrap()[0][1] = Some(5.);
        let saved = plan_data(xml, &data)?.edits.write(xml.into());
        let reopened = read_chart(&saved, &theme)?;
        assert_eq!(reopened.style.scatter, Some(scatter));
        assert_eq!(reopened.data, data);
        assert!(saved.contains("<c:scatterStyle val=\"lineMarker\"/>"));
        Ok(())
    }

    #[test]
    fn editing_a_shared_scatter_range_updates_all_referencing_series() -> Result<()> {
        let mut edit = ChartEdit::default();
        assert!(edit.property("x2", "2,4,10")?);
        edit.expand_shared_x(&[0, 0, 2])?;
        assert_eq!(edit.x_series.keys().copied().collect::<Vec<_>>(), [1, 2]);
        assert_eq!(edit.x_series[&1], edit.x_series[&2]);
        edit.x_series.get_mut(&2).unwrap()[1] = None;
        assert!(edit.expand_shared_x(&[0, 0, 2]).is_err());
        Ok(())
    }

    #[test]
    fn missing_categories_use_point_numbers_without_writing_a_category_cache() -> Result<()> {
        let theme = SlideTheme::default();
        let (start, end) = (
            COLUMN.find("<c:cat>").unwrap(),
            COLUMN.find("</c:cat>").unwrap(),
        );
        let mut xml = COLUMN.to_owned();
        xml.replace_range(start..end + "</c:cat>".len(), "");
        let chart = read_chart(&xml, &theme)?;
        assert!(chart.implicit_categories && chart.can_edit_data);
        assert_eq!(chart.data.categories, ["1", "2"]);
        let mut data = chart.data;
        data.series[0].values = vec![Some(6.), None];
        let plan = plan_data(&xml, &data)?;
        assert!(plan.cells.is_empty());
        let saved = plan.edits.write(xml);
        assert!(!saved.contains("<c:cat>"));
        assert_eq!(read_chart(&saved, &theme)?.data, data);
        data.categories[0] = "改名".into();
        assert!(plan_data(&saved, &data).is_err());

        let original_series = &COLUMN
            [COLUMN.find("<c:ser>").unwrap()..COLUMN.find("</c:ser>").unwrap() + "</c:ser>".len()];
        let mixed = saved.replace(
            "<c:gapWidth",
            &format!(
                "{}<c:gapWidth",
                original_series
                    .replace("val=\"7\"", "val=\"8\"")
                    .replace("<c:order val=\"0\"", "<c:order val=\"1\"")
            ),
        );
        let mixed = read_chart(&mixed, &theme)?;
        assert!(!mixed.implicit_categories);
        assert_eq!(mixed.data.categories, ["调研", "交付"]);
        assert_eq!(mixed.data.series[0].values, [Some(6.), None]);
        Ok(())
    }

    #[test]
    fn category_number_formats_keep_numeric_caches_and_point_overrides() -> Result<()> {
        let theme = SlideTheme::default();
        let xml = COLUMN
            .replacen(
                "<c:strLit>",
                "<c:numLit><c:formatCode>0.0%</c:formatCode>",
                1,
            )
            .replacen("</c:strLit>", "</c:numLit>", 1)
            .replacen("<c:v>调研</c:v>", "<c:v>0.25</c:v>", 1)
            .replacen(
                r#"<c:pt idx="1"><c:v>交付</c:v>"#,
                r#"<c:pt idx="1" formatCode="0.000"><c:v>0.5</c:v>"#,
                1,
            )
            .replacen(
                "<c:plotArea>",
                r#"<c:plotArea><c:dateAx><c:scaling><c:orientation val="maxMin"/></c:scaling><c:baseTimeUnit val="months"/><c:majorUnit val="2"/><c:majorTimeUnit val="years"/></c:dateAx>"#,
                1,
            );
        let original = read_chart(&xml, &theme)?;
        let scale = original.style.category_date_scale.as_ref().unwrap();
        assert_eq!(scale.base_unit, ChartDateUnit::Months);
        assert_eq!(scale.major_time_unit, ChartDateUnit::Years);
        assert_eq!(scale.major_unit, Some(2.));
        assert!(scale.reverse_categories);
        let source = original.category_source_format.as_ref().unwrap();
        assert_eq!(source.code.as_deref(), Some("0.0%"));
        assert_eq!(source.points.get(&1).map(String::as_str), Some("0.000"));
        let edited = style::edit(
            &original.style,
            original.kind,
            &original.data,
            r#"{"categoryAxisFormat":{"code":"0.00%","sourceLinked":false}}"#,
        )?;
        let saved = write_style(xml, &edited, &theme)?;
        assert!(saved.contains(r#"formatCode="0.00%" sourceLinked="0""#));
        let reopened = read_chart(&saved, &theme)?;
        assert_eq!(
            reopened.category_source_format,
            original.category_source_format
        );
        assert_eq!(reopened.data, original.data);
        assert_eq!(
            reopened.style.category_date_scale,
            original.style.category_date_scale
        );
        Ok(())
    }

    #[test]
    fn date_base_unit_writes_native_axis_and_preserves_implicit_major_unit() -> Result<()> {
        let theme = SlideTheme::default();
        let source = COLUMN.replacen(
            "<c:plotArea>",
            r#"<c:plotArea><c:dateAx><c:scaling><c:orientation val="minMax"/></c:scaling><c:baseTimeUnit val="months"/></c:dateAx>"#,
            1,
        );
        let original = read_chart(&source, &theme)?;
        let days = style::edit(
            &original.style,
            original.kind,
            &original.data,
            r#"{"dateBaseTimeUnit":"days"}"#,
        )?;
        let written = write_style(source, &days, &theme)?;
        let readback = read_chart(&written, &theme)?;
        let scale = readback.style.category_date_scale.as_ref().unwrap();
        assert_eq!(scale.base_unit, ChartDateUnit::Days);
        assert_eq!(scale.major_time_unit, ChartDateUnit::Months);
        assert_eq!(readback.data, original.data);
        assert!(written.contains(r#"baseTimeUnit val="days""#));
        assert!(written.contains(r#"majorTimeUnit xmlns:c="#));
        Ok(())
    }

    #[test]
    fn date_axis_gridlines_preserve_the_native_outline_and_value_axis() -> Result<()> {
        let theme = SlideTheme::default();
        let major = r#"<c:majorGridlines><c:spPr><a:ln xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" w="25399"><a:solidFill><a:srgbClr val="B14821"/></a:solidFill><a:prstDash val="dash"/></a:ln></c:spPr></c:majorGridlines>"#;
        let source = COLUMN.replacen(
            "<c:plotArea>",
            &format!(
                "<c:plotArea><c:dateAx><c:scaling/>{major}<c:baseTimeUnit val=\"days\"/></c:dateAx>"
            ),
            1,
        );
        let original = read_chart(&source, &theme)?;
        let original_scale = original.style.category_date_scale.as_ref().unwrap();
        assert_eq!(original_scale.gridlines_enabled, [true, false]);
        assert_eq!(
            original_scale.gridlines[0].as_ref().unwrap().width,
            Some(25399)
        );
        let patch = |style: &ChartStyle, props| {
            super::style::edit(style, original.kind, &original.data, props)
        };
        let disabled = patch(
            &original.style,
            r#"{"dateMajorGridlines":false,"dateMinorGridlines":true}"#,
        )?;
        let disabled_xml = write_style(source.clone(), &disabled, &theme)?;
        let reopened = read_chart(&disabled_xml, &theme)?;
        assert_eq!(
            reopened
                .style
                .category_date_scale
                .unwrap()
                .gridlines_enabled,
            [false, true]
        );
        let reenabled = patch(&disabled, r#"{"dateMajorGridlines":true}"#)?;
        let saved = write_style(source, &reenabled, &theme)?;
        assert!(saved.contains(major));
        let reopened = read_chart(&saved, &theme)?;
        let scale = reopened.style.category_date_scale.unwrap();
        assert_eq!(scale.gridlines_enabled, [true, true]);
        assert_eq!(scale.gridlines, original_scale.gridlines);
        assert_eq!(reopened.style.gridlines, original.style.gridlines);
        assert_eq!(
            reopened.style.value_gridlines,
            original.style.value_gridlines
        );
        let xml = roxmltree::Document::parse(&saved)?;
        let axis = xml
            .descendants()
            .find(|node| node.has_tag_name((C, "dateAx")))
            .unwrap();
        assert_eq!(
            axis.children()
                .filter(Node::is_element)
                .map(|node| node.tag_name().name())
                .collect::<Vec<_>>(),
            [
                "scaling",
                "majorGridlines",
                "minorGridlines",
                "baseTimeUnit"
            ]
        );
        Ok(())
    }

    #[test]
    fn date_axis_gridline_styles_share_cli_parsing_and_preserve_independent_axes() -> Result<()> {
        let theme = SlideTheme::default();
        let source = COLUMN.replacen(
            "<c:plotArea>",
            r#"<c:plotArea><c:dateAx><c:scaling/><c:majorGridlines/><c:minorGridlines/><c:baseTimeUnit val="days"/></c:dateAx>"#,
            1,
        );
        let original = read_chart(&source, &theme)?;
        let mut patch = serde_json::Map::new();
        assert!(style::cli_property(
            &mut patch,
            "dateMajorGridlineWidth",
            "2pt"
        )?);
        assert!(style::cli_property(
            &mut patch,
            "dateMajorGridlineColor",
            "6B4422"
        )?);
        let edited = style::edit(
            &original.style,
            original.kind,
            &original.data,
            &serde_json::Value::Object(patch).to_string(),
        )?;
        let saved = write_style(source, &edited, &theme)?;
        let reopened = read_chart(&saved, &theme)?;
        let scoped = style::axes::cli_axis_patch(
            &reopened,
            "axis[@role=category]",
            BTreeMap::from([
                ("minorGridlineDash".into(), "dash".into()),
                ("minorGridlineColor".into(), "none".into()),
            ]),
        )?;
        let edited = style::edit(
            &reopened.style,
            reopened.kind,
            &reopened.data,
            &scoped.to_string(),
        )?;
        let saved = write_style(saved, &edited, &theme)?;
        let reopened = read_chart(&saved, &theme)?;
        let date = reopened.style.category_date_scale.unwrap();
        assert_eq!(date.gridlines_enabled, [true, true]);
        let major = date.gridlines[0].as_ref().unwrap();
        let minor = date.gridlines[1].as_ref().unwrap();
        assert_eq!(major.width, Some(25400));
        assert_eq!(
            major.paint.as_ref().unwrap().color.as_deref(),
            Some("#6B4422")
        );
        assert_eq!(minor.dash, crate::document::LineDash::Dash);
        assert!(minor.paint.as_ref().unwrap().color.is_none());
        assert_eq!(
            reopened.style.value_gridlines,
            original.style.value_gridlines
        );
        assert_eq!(reopened.data, original.data);
        Ok(())
    }

    #[test]
    fn gridline_editor_updates_self_closing_line_and_rejects_disabled_styles() -> Result<()> {
        let theme = SlideTheme::default();
        let xml = COLUMN.replace(
            "<c:majorGridlines/>",
            r#"<c:majorGridlines><c:spPr><a:ln xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" w="9525" cap="rnd"/></c:spPr></c:majorGridlines>"#,
        );
        let initial = read_chart(&xml, &theme)?;
        let edit = |source: &ChartStyle, patch: &str| {
            style::edit(source, initial.kind, &initial.data, patch)
        };
        assert!(edit(&initial.style, r#"{"minorGridlineStyle":{"width":1}}"#).is_err());
        let changed = edit(
            &initial.style,
            r##"{"majorGridlineStyle":{"width":1.25,"color":"#1D5A3D","dash":"dashDot"}}"##,
        )?;
        let updated = write_style(xml, &changed, &theme)?;
        let line = changed.value_gridlines[0].as_ref().unwrap();
        assert_eq!(line.width, Some(15875));
        assert!(updated.contains(r#"cap="rnd""#));
        assert!(updated.contains(r#"val="dashDot""#));
        let hidden = edit(&changed, r#"{"gridlines":false}"#)?;
        let no_grid = write_style(updated, &hidden, &theme)?;
        let restored = write_style(no_grid, &changed, &theme)?;
        assert_eq!(read_chart(&restored, &theme)?.style, changed);
        Ok(())
    }

    #[test]
    fn plot_fill_accepts_legacy_draft_colors_and_native_gradients() -> Result<()> {
        let bytes = super::super::create::blank_deck()?;
        let mut deck = ZipArchive::new(Cursor::new(bytes.as_slice()))?;
        let theme = slide_theme(&mut deck, "ppt/slides/slide1.xml")?;
        let chart = read_chart(COLUMN, &theme)?;
        let mut saved = serde_json::to_value(&chart.style)?;
        saved["plotFill"] = serde_json::json!("#DDEEFF");
        let legacy: ChartStyle = serde_json::from_value(saved)?;
        assert_eq!(legacy.plot_fill, style::chart_fill_from_cli("#DDEEFF")?);
        let changed = style::edit(
            &legacy,
            chart.kind,
            &chart.data,
            r#"{"plotFill":"112233-AABBCC:45"}"#,
        )?;
        let updated = write_style(COLUMN.into(), &changed, &theme)?;
        let loaded = read_chart(&updated, &theme)?;
        assert_eq!(loaded.style.plot_fill, changed.plot_fill);
        assert_eq!(loaded.data, chart.data);
        Ok(())
    }

    #[test]
    fn native_gridlines_keep_theme_color_custom_dash_and_explicit_no_fill() -> Result<()> {
        let bytes = super::super::create::blank_deck()?;
        let mut deck = ZipArchive::new(Cursor::new(bytes.as_slice()))?;
        let theme = slide_theme(&mut deck, "ppt/slides/slide1.xml")?;
        let xml = COLUMN.replace(
            "<c:majorGridlines/>",
            r#"<c:majorGridlines><c:spPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
                <a:ln w="25400" cap="rnd"><a:solidFill><a:schemeClr val="accent1"><a:alpha val="50000"/></a:schemeClr></a:solidFill>
                <a:custDash><a:ds d="200000" sp="150000"/></a:custDash></a:ln>
              </c:spPr></c:majorGridlines>
              <c:minorGridlines><c:spPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
                <a:ln><a:noFill/></a:ln>
              </c:spPr></c:minorGridlines>"#,
        );
        let chart = read_chart(&xml, &theme)?;
        let major = chart.style.value_gridlines[0].as_ref().unwrap();
        let paint = major.paint.as_ref().unwrap();
        assert_eq!(paint.color, Some(theme.scheme_color("accent1", &[])?));
        assert_eq!(paint.opacity, 0.5);
        assert_eq!(major.width, Some(25400));
        assert_eq!(major.dash_pattern.as_deref(), Some(&[[2., 1.5]][..]));
        let minor = chart.style.value_gridlines[1].as_ref().unwrap();
        assert_eq!(minor.paint, Some(crate::document::Paint::default()));
        assert_eq!(
            chart.default_axis_color,
            Some(theme.scheme_color("tx1", &[])?)
        );
        let styled = xml.replace("</c:chartSpace>", "<c:style val=\"3\"/></c:chartSpace>");
        assert_eq!(read_chart(&styled, &theme)?.default_axis_color, None);
        let updated = style::edit(
            &chart.style,
            chart.kind,
            &chart.data,
            r#"{"minorUnit":0.5}"#,
        )?;
        let saved = write_style(xml, &updated, &theme)?;
        assert_eq!(
            read_chart(&saved, &theme)?.style.value_gridlines,
            chart.style.value_gridlines
        );
        Ok(())
    }

    #[test]
    fn sparse_cache_inserts_numeric_slots_and_drops_cleared_points_without_reindexing() -> Result<()>
    {
        let theme = SlideTheme::default();
        let chart = ChartRequest {
            kind: ChartKind::Line,
            data: ChartEdit {
                data: Some(vec![cli_series("计划:,0,-1,,6")?]),
                ..Default::default()
            },
            ..Default::default()
        }
        .model()?
        .model;
        let original = author::chart_xml(&chart)?.replace(
            "</c:numCache>",
            r#"<c:extLst><c:ext uri="old-asset"/></c:extLst></c:numCache>"#,
        );
        let source = read_chart(&original, &theme)?;
        assert_eq!(
            source.data.series[0].values,
            [None, Some(0.), Some(-1.), None, Some(6.)]
        );
        let changes = ChartEdit {
            data: Some(vec![cli_series("计划:12,0,,7,")?]),
            ..Default::default()
        }
        .apply(&source.data)?;
        let plan = plan_data(&original, &changes)?;
        let updated = plan.edits.write(original);
        let actual = read_chart(&updated, &theme)?;
        assert_eq!(actual.data, changes);
        let doc = Document::parse(&updated)?;
        let cache = named(doc.root(), "numCache").unwrap();
        assert_eq!(
            cache
                .children()
                .filter_map(|node| node.attribute("idx"))
                .collect::<Vec<_>>(),
            ["0", "1", "3"]
        );
        assert!(updated.contains(r#"<c:ext uri="old-asset"/>"#));
        assert_eq!(number(child(cache, "ptCount")), Some(5.));
        assert!(cli_series("计划:12,0,NaN,7,").is_err());
        Ok(())
    }

    #[test]
    fn hidden_axes_round_trip_without_disabling_gridlines_or_data() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in ["column", "bar", "scatter", "radar"] {
            let request: ChartRequest = serde_json::from_value(serde_json::json!({
                "kind": kind,
                "axisOptions": {"valueAxisVisible":false,"categoryAxisTitle":"类别","valueAxisTitle":"数值"}
            }))?;
            let model = request.model()?.model;
            let xml = author::chart_xml(&model)?;
            let original = read_chart(&xml, &theme)?;
            assert!(original.style.axes.value_hidden);
            assert!(!original.style.axes.category_hidden);
            let target = style::edit(
                &original.style,
                original.kind,
                &original.data,
                r#"{"axesVisible":false,"valueAxisVisible":true}"#,
            )?;
            let changed = write_style(xml, &target, &theme)?;
            let reopened = read_chart(&changed, &theme)?;
            assert!(reopened.style.axes.category_hidden);
            assert!(!reopened.style.axes.value_hidden);
            assert_eq!(
                reopened.style.axes.category_title,
                original.style.axes.category_title
            );
            assert_eq!(
                reopened.style.axes.value_title,
                original.style.axes.value_title
            );
            assert_eq!(reopened.style.gridlines, original.style.gridlines);
            assert_eq!(reopened.data, original.data);
        }
        Ok(())
    }

    #[test]
    fn chart_axis_strokes_round_trip_independently_of_axis_scale() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in ["column", "bar", "scatter"] {
            let request: ChartRequest = serde_json::from_value(serde_json::json!({
                "kind": kind,
                "axisOptions": {"categoryAxisLine":"#CC2244:3:dash","valueAxisLine":"#16804B:2"}
            }))?;
            let model = request.model()?.model;
            let xml = author::chart_xml(&model)?;
            let original = read_chart(&xml, &theme)?;
            assert_eq!(original.style.axes, model.style.axes);
            let target = style::edit(
                &original.style,
                original.kind,
                &original.data,
                r#"{"categoryAxisLine":"auto","valueAxisLine":"none"}"#,
            )?;
            let reopened = read_chart(&write_style(xml, &target, &theme)?, &theme)?;
            assert!(reopened.style.axes.category_line.is_none());
            assert!(
                reopened
                    .style
                    .axes
                    .value_line
                    .as_ref()
                    .unwrap()
                    .paint
                    .as_ref()
                    .unwrap()
                    .color
                    .is_none()
            );
            assert_eq!(reopened.style.bounds, original.style.bounds);
            assert_eq!(reopened.data, original.data);
        }
        Ok(())
    }

    #[test]
    fn visible_cell_flag_round_trips_without_rewriting_cached_points() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            plot_visible_only: Some(false),
            ..Default::default()
        }
        .model()?
        .model;
        let xml = author::chart_xml(&model)?;
        let authored = read_chart(&xml, &theme)?;
        assert_eq!(authored.style.plot_visible_only, Some(false));

        let edit = |xml: String, visible: bool| -> Result<String> {
            let before = read_chart(&xml, &theme)?;
            let mut patch = serde_json::Map::new();
            assert!(style::cli_property(
                &mut patch,
                "plotVisOnly",
                &visible.to_string()
            )?);
            let target = style::edit(
                &before.style,
                before.kind,
                &before.data,
                &serde_json::to_string(&patch)?,
            )?;
            let updated = write_style(xml, &target, &theme)?;
            let actual = read_chart(&updated, &theme)?;
            assert_eq!(actual.style.plot_visible_only, Some(visible));
            assert_eq!(actual.data, before.data);
            Ok(updated)
        };
        let visible = edit(xml.clone(), true)?;
        assert_eq!(
            visible,
            xml.replace(r#"<c:plotVisOnly val="0"/>"#, r#"<c:plotVisOnly val="1"/>"#)
        );
        let absent = xml.replace(r#"<c:plotVisOnly val="0"/>"#, "");
        assert_eq!(
            read_chart(&absent, &theme)?.style.plot_visible_only,
            Some(true)
        );
        let restored = edit(absent, false)?;
        assert_eq!(edit(restored, true)?.matches("<c:plotVisOnly").count(), 1);
        Ok(())
    }

    #[test]
    fn adds_title_text_to_native_automatic_title_without_resetting_its_font() -> Result<()> {
        let chart = ChartRequest {
            title: String::new(),
            ..Default::default()
        }
        .model()?
        .model;
        let original = author::chart_xml(&chart)?.replacen("<c:chart>",
            r#"<c:chart><c:title><c:overlay val="0"/><c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1862" b="0"><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:pPr></a:p></c:txPr></c:title>"#, 1);
        let theme = SlideTheme::default();
        let before = read_chart(&original, &theme)?;
        assert!(before.style.title.is_empty());
        assert_eq!(before.style.title_font.size, Some(1862));
        let after = style::edit(
            &before.style,
            before.kind,
            &before.data,
            r#"{"title":"渠道预算"}"#,
        )?;
        let updated = write_style(original, &after, &theme)?;
        assert!(updated.contains(
            r#"<a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr>"#
        ));
        assert_eq!(updated.matches(r#"sz="1862""#).count(), 1);
        let saved = read_chart(&updated, &theme)?;
        assert_eq!(saved.style.title, "渠道预算");
        assert_eq!(saved.style.title_font, before.style.title_font);
        Ok(())
    }

    #[test]
    fn chart_title_manual_layout_keeps_unedited_axes_and_rich_text() -> Result<()> {
        let theme = SlideTheme::default();
        let request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind": "column",
            "title": "Delivery",
            "titleOptions": {
                "titleLayout": {"inner":false,"bounds":[0.15,0.10,0.3,null],"edge":[true,false,false,false]}
            }
        }))?;
        let original = request.model()?.model;
        let xml = author::chart_xml(&original)?;
        let before = read_chart(&xml, &theme)?;
        assert_eq!(before.style.title_layout, original.style.title_layout);
        let mut props = serde_json::Map::new();
        assert!(style::cli_property(&mut props, "title.x", "0.25")?);
        let after = style::edit(
            &before.style,
            before.kind,
            &before.data,
            &serde_json::to_string(&props)?,
        )?;
        let saved = write_style(xml, &after, &theme)?;
        let actual = read_chart(&saved, &theme)?;
        assert_eq!(actual.style.title_layout, after.title_layout);
        let layout = actual.style.title_layout.as_ref().unwrap();
        assert_eq!(layout.bounds, [Some(0.25), Some(0.10), Some(0.3), None]);
        assert_eq!(layout.edge, [true, false, false, false]);
        assert_eq!(actual.style.title_runs, before.style.title_runs);
        let cleared = style::edit(
            &actual.style,
            actual.kind,
            &actual.data,
            r#"{"titleLayout":null}"#,
        )?;
        assert!(
            read_chart(&write_style(saved, &cleared, &theme)?, &theme)?
                .style
                .title_layout
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn chart_title_overlay_round_trips_and_survives_retitle() -> Result<()> {
        let theme = SlideTheme::default();
        let request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind": "column", "title": "Delivery status", "titleOverlay": true
        }))?;
        let model = request.model()?.model;
        let xml = author::chart_xml(&model)?;
        let before = read_chart(&xml, &theme)?;
        assert!(before.style.title_overlay);
        let edited = style::edit(
            &before.style,
            before.kind,
            &before.data,
            r#"{"title":"Updated","titleOverlay":false}"#,
        )?;
        let saved = write_style(xml, &edited, &theme)?;
        let reopened = read_chart(&saved, &theme)?;
        assert!(!reopened.style.title_overlay);
        assert_eq!(reopened.style.title, "Updated");
        let removed = style::edit(
            &reopened.style,
            reopened.kind,
            &reopened.data,
            r#"{"title":""}"#,
        )?;
        let empty = write_style(saved, &removed, &theme)?;
        let restored = style::edit(
            &removed,
            reopened.kind,
            &reopened.data,
            r#"{"title":"New title","titleOverlay":true}"#,
        )?;
        let round_trip = read_chart(&write_style(empty, &restored, &theme)?, &theme)?;
        assert!(round_trip.style.title_overlay);
        assert_eq!(round_trip.style.title, "New title");
        assert_eq!(round_trip.data, before.data);
        Ok(())
    }

    #[test]
    fn color_rule_authored_points_round_trip_as_native_styles() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in [
            "column",
            "barStacked",
            "pie",
            "doughnut",
            "bubble",
            "line",
            "scatter",
            "radarMarker",
        ] {
            let request: ChartRequest = serde_json::from_value(serde_json::json!({
                "kind": kind,
                "colorRuleOptions": {"colorRule": "999:CA173D:16804B"}
            }))?;
            let author = request.model()?.model;
            let reopened = read_chart(&author::chart_xml(&author)?, &theme)?;
            assert_eq!(reopened.data, author.data);
            assert_eq!(reopened.style.bar_point_fills, author.style.bar_point_fills);
            assert_eq!(reopened.style.point_markers, author.style.point_markers);
            let restored: Chart = serde_json::from_value(serde_json::to_value(&reopened)?)?;
            assert_eq!(
                restored.style.bar_point_fills,
                reopened.style.bar_point_fills
            );
            assert_eq!(restored.style.point_markers, reopened.style.point_markers);
            assert_eq!(
                reopened
                    .style
                    .radial
                    .as_ref()
                    .map(|chart| &chart.slice_colors),
                author
                    .style
                    .radial
                    .as_ref()
                    .map(|chart| &chart.slice_colors)
            );
            assert_eq!(
                reopened
                    .style
                    .bubble
                    .as_ref()
                    .map(|chart| &chart.point_styles),
                author
                    .style
                    .bubble
                    .as_ref()
                    .map(|chart| &chart.point_styles)
            );
        }
        Ok(())
    }

    #[test]
    fn native_bar_3d_camera_edits_keep_data_and_axes() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in [
            ChartKind::Column,
            ChartKind::ColumnStacked,
            ChartKind::BarPercentStacked,
        ] {
            let model = ChartRequest {
                kind,
                bar_3d: true,
                ..Default::default()
            }
            .model()?
            .model;
            let xml = author::chart_xml(&model)?;
            let original = read_chart(&xml, &theme)?;
            assert!(original.style.bar_3d.is_some());
            let mut patch = serde_json::Map::new();
            assert!(style::cli_property(&mut patch, "camera", "24,38,48")?);
            assert!(style::cli_property(&mut patch, "rightAngleAxes", "false")?);
            assert!(style::cli_property(&mut patch, "gapDepth", "72")?);
            let target = style::edit(
                &original.style,
                kind,
                &original.data,
                &serde_json::to_string(&patch)?,
            )?;
            let edited = write_style(xml.clone(), &target, &theme)?;
            let reopened = read_chart(&edited, &theme)?;
            assert_eq!(reopened.kind, kind);
            assert_eq!(reopened.data, original.data);
            assert_eq!(reopened.series_ids, original.series_ids);
            assert_eq!(reopened.style.bar_3d, target.bar_3d);
            let doc = Document::parse(&edited)?;
            let original_doc = Document::parse(&xml)?;
            let (_, _, graph) = plot(doc.root())?;
            let (_, _, original_graph) = plot(original_doc.root())?;
            assert_eq!(graph.tag_name().name(), "bar3DChart");
            assert_eq!(axis_ids(graph), axis_ids(original_graph));
            assert_eq!(axis_ids(graph).len(), 3);
            assert!(child(graph, "overlap").is_none());
        }
        Ok(())
    }

    #[test]
    fn line_3d_edits_camera_series_axis_and_independent_ribbon_paints() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            kind: ChartKind::Line,
            line_3d: true,
            colors: vec!["#4472C4".into(), "#ED7D31".into()],
            series_fill_edits: [("0".into(), serde_json::json!("44CC00"))]
                .into_iter()
                .collect(),
            ..Default::default()
        }
        .model()?
        .model;
        let source = author::chart_xml(&model)?;
        let original = read_chart(&source, &theme)?;
        assert!(original.style.line_3d.as_ref().unwrap().depth_series);
        assert_eq!(original.style.line_3d, model.style.line_3d);
        assert_eq!(original.style.series_fills, model.style.series_fills);
        assert_eq!(original.style.colors, model.style.colors);
        assert!(
            original
                .style
                .line_styles
                .iter()
                .all(|line| line.symbol == "none" && !line.smooth)
        );
        assert!(
            original
                .style
                .axis_layout
                .as_ref()
                .unwrap()
                .between_categories
        );
        let mut patch = serde_json::Map::new();
        for (property, value) in [
            ("camera", "24,38,48"),
            ("gapDepth", "72"),
            ("seriesAxisLabelsVisible", "false"),
            ("reverseSeriesAxis", "true"),
            ("series1.fill", "336699"),
            ("dropLines", "true"),
        ] {
            assert!(style::cli_property(&mut patch, property, value)?);
        }
        patch.insert("colors".into(), serde_json::json!(["#FF0088", "#ED7D31"]));
        let edited = style::edit(
            &original.style,
            ChartKind::Line,
            &original.data,
            &serde_json::to_string(&patch)?,
        )?;
        for bad in [
            r#"{"smooth":true}"#,
            r#"{"hiLowLines":true}"#,
            r#"{"upDownBars":true}"#,
            r#"{"grouping":"stacked"}"#,
        ] {
            assert!(style::edit(&original.style, ChartKind::Line, &original.data, bad).is_err());
        }
        let updated = write_style(source.clone(), &edited, &theme)?;
        let reopened = read_chart(&updated, &theme)?;
        assert_eq!(reopened.data, original.data);
        assert_eq!(reopened.series_ids, original.series_ids);
        assert_eq!(reopened.style.line_3d, edited.line_3d);
        assert_eq!(reopened.style.series_fills, edited.series_fills);
        assert_eq!(reopened.style.colors, edited.colors);
        let document = Document::parse(&updated)?;
        let (_, plot_area, graph) = plot(document.root())?;
        assert_eq!(graph.tag_name().name(), "line3DChart");
        assert_eq!(axis_ids(graph), ["100", "101", "102"]);
        assert_eq!(
            number(child(child(plot_area, "serAx").unwrap(), "axId")),
            Some(102.)
        );
        assert!(graph.descendants().all(|node| !matches!(
            node.tag_name().name(),
            "marker" | "smooth" | "hiLowLines" | "upDownBars"
        )));
        assert!(
            child(graph, "dropLines").unwrap().range().start
                < child(graph, "gapDepth").unwrap().range().start
        );
        let properties = child(child(graph, "ser").unwrap(), "spPr").unwrap();
        assert!(
            updated[properties.range()].contains("336699")
                && updated[properties.range()].contains("FF0088")
        );
        let clear = style::edit(
            &reopened.style,
            ChartKind::Line,
            &reopened.data,
            r#"{"areaFillEdits":{"0":"auto"}}"#,
        )?;
        let cleared = read_chart(&write_style(updated, &clear, &theme)?, &theme)?;
        assert!(!cleared.style.series_fills.contains_key(&0));
        assert_eq!(cleared.style.colors, reopened.style.colors);
        Ok(())
    }

    #[test]
    fn area_3d_camera_fills_and_grouping_round_trip() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in [
            ChartKind::Area,
            ChartKind::AreaStacked,
            ChartKind::AreaPercentStacked,
        ] {
            let chart = ChartRequest {
                kind,
                area_3d: true,
                ..Default::default()
            }
            .model()?
            .model;
            let generated = author::chart_xml(&chart)?;
            let xml = if kind == ChartKind::Area {
                let markup = style::bar_3d::series_axis_markup(
                    102,
                    101,
                    chart.style.area_3d.as_ref().unwrap(),
                );
                generated.replace(
                    &markup,
                    &markup
                        .replace(r#"val="minMax""#, r#"val="maxMin""#)
                        .replace(
                            r#"<c:tickLblPos val="nextTo"/>"#,
                            r#"<c:tickLblPos val="none"/>"#,
                        ),
                )
            } else {
                generated
            };
            let original = read_chart(&xml, &theme)?;
            let original_view = original.style.area_3d.as_ref().unwrap();
            let has_depth = kind == ChartKind::Area;
            assert_eq!(original_view.depth_series, has_depth);
            assert_eq!(original_view.reverse_series, has_depth);
            assert!(!original_view.series_axis_hidden);
            assert_eq!(original_view.series_labels_hidden, has_depth);
            assert!(original.style.bar_3d.is_none());
            assert!(
                style::edit(
                    &original.style,
                    kind,
                    &original.data,
                    r#"{"bar3DShape":"cone"}"#
                )
                .is_err()
            );
            let mut patch = serde_json::Map::new();
            assert!(style::cli_property(&mut patch, "camera", "24,38,48")?);
            assert!(style::cli_property(&mut patch, "gapDepth", "72")?);
            assert!(style::cli_property(&mut patch, "series1.fill", "224466")?);
            let target = style::edit(
                &original.style,
                kind,
                &original.data,
                &serde_json::to_string(&patch)?,
            )?;
            let edited = write_style(xml.clone(), &target, &theme)?;
            let reopened = read_chart(&edited, &theme)?;
            assert_eq!(reopened.style.area_3d, target.area_3d);
            assert_eq!(reopened.style.series_fills, target.series_fills);
            assert_eq!(reopened.data, original.data);
            let source = Document::parse(&xml)?;
            let written = Document::parse(&edited)?;
            let (_, source_plot, source_graph) = plot(source.root())?;
            let (_, written_plot, written_graph) = plot(written.root())?;
            assert_eq!(written_graph.tag_name().name(), "area3DChart");
            assert_eq!(axis_ids(written_graph), axis_ids(source_graph));
            assert_eq!(
                child(source_plot, "serAx").map(|node| &xml[node.range()]),
                child(written_plot, "serAx").map(|node| &edited[node.range()])
            );

            let changed_kind = if has_depth {
                ChartKind::AreaPercentStacked
            } else {
                ChartKind::Area
            };
            let grouping = serde_json::json!({"grouping": changed_kind.grouping()}).to_string();
            let changed = style::edit(&reopened.style, kind, &reopened.data, &grouping)?;
            let updated = write_style(edited, &changed, &theme)?;
            let parsed = read_chart(&updated, &theme)?;
            assert_eq!(parsed.kind, changed_kind);
            assert_eq!(parsed.data, original.data);
            assert_eq!(parsed.style.area_3d, changed.area_3d);
            let document = Document::parse(&updated)?;
            let (_, plot_area, graph) = plot(document.root())?;
            let depth_axis = child(plot_area, "serAx").and_then(|axis| child(axis, "axId"));
            let refs = axis_ids(graph);
            assert_eq!(refs.len(), 3);
            assert_eq!(
                refs[2],
                depth_axis.and_then(|id| id.attribute("val")).unwrap_or("0")
            );
            assert_eq!(depth_axis.is_some(), !has_depth);
        }
        Ok(())
    }

    #[test]
    fn area_3d_series_axis_visibility_order_and_labels_are_independent() -> Result<()> {
        let theme = SlideTheme::default();
        let chart = ChartRequest {
            kind: ChartKind::Area,
            area_3d: true,
            ..Default::default()
        }
        .model()?
        .model;
        let xml = author::chart_xml(&chart)?;
        let original = read_chart(&xml, &theme)?;
        let mut patch = serde_json::Map::new();
        for (key, value) in [
            ("seriesAxisVisible", "true"),
            ("reverseSeriesAxis", "true"),
            ("seriesAxisLabelsVisible", "false"),
        ] {
            assert!(style::cli_property(&mut patch, key, value)?);
        }
        let style = style::edit(
            &original.style,
            original.kind,
            &original.data,
            &serde_json::to_string(&patch)?,
        )?;
        let changed = write_style(xml.clone(), &style, &theme)?;
        let reopened = read_chart(&changed, &theme)?;
        let view = reopened.style.area_3d.as_ref().unwrap();
        assert!(view.reverse_series && view.series_labels_hidden && !view.series_axis_hidden);
        assert_eq!(reopened.data, original.data);
        let doc = Document::parse(&changed)?;
        let (_, plot, _) = plot(doc.root())?;
        let axis = child(plot, "serAx").unwrap();
        assert_eq!(child(axis, "axId").unwrap().attribute("val"), Some("102"));
        assert_eq!(
            child(axis, "crossAx").unwrap().attribute("val"),
            Some("101")
        );
        let hidden = style::edit(
            &reopened.style,
            reopened.kind,
            &reopened.data,
            r#"{"seriesAxisVisible":false}"#,
        )?;
        let hidden = write_style(changed, &hidden, &theme)?;
        let axis = read_chart(&hidden, &theme)?.style.area_3d.unwrap();
        assert!(axis.reverse_series && axis.series_labels_hidden && axis.series_axis_hidden);
        Ok(())
    }

    #[test]
    fn bar_3d_shapes_read_and_write_chart_and_series_defaults() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in [ChartKind::Column, ChartKind::BarStacked] {
            let mut source = ChartRequest {
                kind,
                bar_3d: true,
                ..Default::default()
            };
            assert!(style::bar_3d::cli_property(
                &mut source.bar_3d_options,
                "barShape",
                "coneToMax"
            )?);
            assert!(style::bar_3d::cli_property(
                &mut source.bar_3d_options,
                "series1.shape",
                "coneToMax"
            )?);
            let model = source.model()?.model;
            let original_xml = author::chart_xml(&model)?;
            let original = read_chart(&original_xml, &theme)?;
            for shape in [
                "box",
                "cylinder",
                "cone",
                "coneToMax",
                "pyramid",
                "pyramidToMax",
            ] {
                let mut patch = serde_json::Map::new();
                assert!(style::cli_property(&mut patch, "shape", shape)?);
                let styled = style::edit(
                    &original.style,
                    kind,
                    &original.data,
                    &serde_json::to_string(&patch)?,
                )?;
                let updated = write_style(original_xml.clone(), &styled, &theme)?;
                let reloaded = read_chart(&updated, &theme)?;
                let view = reloaded.style.bar_3d.unwrap();
                assert_eq!(view.shape.as_str(), shape);
                assert!(view.series_shapes.is_empty());
                assert_eq!(reloaded.data, original.data);
                assert_eq!(reloaded.series_ids, original.series_ids);
            }
            let mut patch = serde_json::Map::new();
            assert!(style::cli_property(&mut patch, "series1.shape", "BOX")?);
            let styled = style::edit(
                &original.style,
                kind,
                &original.data,
                &serde_json::to_string(&patch)?,
            )?;
            let updated = write_style(original_xml, &styled, &theme)?;
            let reloaded = read_chart(&updated, &theme)?;
            let view = reloaded.style.bar_3d.unwrap();
            assert_eq!(view.shape.as_str(), "coneToMax");
            assert_eq!(view.series_shape(0).unwrap().as_str(), "box");
            assert!(
                style::edit(
                    &original.style,
                    kind,
                    &original.data,
                    r#"{"bar3DSeriesShapes":{"999":"cone"}}"#
                )
                .is_err()
            );
            let sparse_xml = updated
                .replace(r#"<c:gapWidth val="150"/>"#, "")
                .replace(r#"<c:gapDepth val="150"/>"#, "")
                .replace(r#"<c:shape val="coneToMax"/>"#, "");
            let sparse = read_chart(&sparse_xml, &theme)?;
            let styled = style::edit(
                &sparse.style,
                kind,
                &sparse.data,
                r#"{"gapWidth":87,"bar3DGapDepth":190,"bar3DShape":"cylinder"}"#,
            )?;
            let ordered = write_style(sparse_xml, &styled, &theme)?;
            let doc = Document::parse(&ordered)?;
            let (_, _, graph) = plot(doc.root())?;
            let slots = graph
                .children()
                .filter(Node::is_element)
                .map(|node| node.tag_name().name())
                .filter(|name| matches!(*name, "gapWidth" | "gapDepth" | "shape"))
                .collect::<Vec<_>>();
            assert_eq!(slots, ["gapWidth", "gapDepth", "shape"]);
        }
        Ok(())
    }

    #[test]
    fn bar_direction_switch_keeps_axis_ids_and_reversible_label_styles() -> Result<()> {
        let theme = SlideTheme::default();
        let source = ChartRequest {
            kind: ChartKind::ColumnPercentStacked,
            ..Default::default()
        }
        .model()?
        .model;
        let xml = author::chart_xml(&source)?;
        let original = read_chart(&xml, &theme)?;
        let styled = style::edit(
            &original.style,
            original.kind,
            &original.data,
            r#"{"categoryLabelRotation":-35,"categoryLabelOffset":125,"axisMax":1}"#,
        )?;
        let xml = write_style(xml, &styled, &theme)?
            .replace(r#"<c:axPos val="b"/>"#, r#"<c:axPos val="t"/>"#)
            .replace(r#"<c:axPos val="l"/>"#, r#"<c:axPos val="r"/>"#);
        let mut patch = serde_json::Map::new();
        assert!(style::cli_property(&mut patch, "chartType", "bar")?);
        let target = style::edit(
            &styled,
            original.kind,
            &original.data,
            &serde_json::to_string(&patch)?,
        )?;
        let flipped = write_style(xml.clone(), &target, &theme)?;
        let doc = Document::parse(&flipped)?;
        let original_doc = Document::parse(&xml)?;
        let (_, _, original_graph) = plot(original_doc.root())?;
        let (kind, plot, graph) = plot(doc.root())?;
        assert_eq!(kind, ChartKind::BarPercentStacked);
        assert_eq!(axis_ids(graph), axis_ids(original_graph));
        for (value, expected) in [(false, "r"), (true, "t")] {
            let axis = style::axes::axis(plot, graph, value).unwrap();
            assert_eq!(
                child(axis, "axPos").unwrap().attribute("val"),
                Some(expected)
            );
        }
        let reopened = read_chart(&flipped, &theme)?;
        assert_eq!(reopened.data, original.data);
        assert_eq!(reopened.style.axes.category_label_rotation, Some(-35.));
        assert_eq!(reopened.style.axes.category_label_offset, Some(125));
        assert_eq!(write_style(flipped, &styled, &theme)?, xml);
        Ok(())
    }

    #[test]
    fn grouping_changes_keep_chart_family_and_original_values() -> Result<()> {
        let theme = SlideTheme::default();
        for source in [
            ChartKind::Column,
            ChartKind::Bar,
            ChartKind::Line,
            ChartKind::Area,
        ] {
            let model = ChartRequest {
                kind: source,
                ..Default::default()
            }
            .model()?
            .model;
            let mut xml = author::chart_xml(&model)?.replace(r#"<c:dispBlanksAs val="gap"/>"#, "");
            let original = read_chart(&xml, &theme)?;
            for grouping in ["stacked", "percentStacked", source.grouping()] {
                let before = read_chart(&xml, &theme)?;
                let mut patch = serde_json::Map::new();
                assert!(style::cli_property(&mut patch, "grouping", grouping)?);
                let target = style::edit(
                    &before.style,
                    before.kind,
                    &before.data,
                    &serde_json::to_string(&patch)?,
                )?;
                xml = write_style(xml, &target, &theme)?;
                let saved = read_chart(&xml, &theme)?;
                assert_eq!(saved.kind, source.with_grouping(grouping).unwrap());
                assert_eq!(saved.data, original.data);
                assert_eq!(saved.series_ids, original.series_ids);
                if source.is_bar() {
                    assert_eq!(
                        saved.style.overlap,
                        (grouping != "clustered").then_some(100)
                    );
                }
                if let Some(layout) = saved.style.axis_layout {
                    assert_eq!(layout.blank_display, saved.kind.default_blank_display());
                }
            }
            let mut legacy = original.style;
            legacy.grouping_kind = None;
            let saved = write_style(xml, &legacy, &theme)?;
            assert_eq!(read_chart(&saved, &theme)?.kind, source);
        }
        Ok(())
    }

    #[test]
    fn stacked_series_lines_round_trip_without_touching_data() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in [
            "columnStacked",
            "barStacked",
            "columnPercentStacked",
            "barPercentStacked",
        ] {
            let request: ChartRequest = serde_json::from_value(serde_json::json!({
                "kind": kind,
                "seriesLineOptions": {"seriesLinesEnabled": true}
            }))?;
            let model = request.model()?.model;
            let xml = author::chart_xml(&model)?;
            let before = read_chart(&xml, &theme)?;
            assert_eq!(
                before.style.series_lines,
                Some(crate::document::RunOutline::default())
            );
            let target = style::edit(
                &before.style,
                before.kind,
                &before.data,
                r##"{"seriesLineStroke":"#0055AA:1.5:dash","overlap":100}"##,
            )?;
            let saved = write_style(xml, &target, &theme)?;
            let reopened = read_chart(&saved, &theme)?;
            assert_eq!(reopened.data, before.data);
            assert_eq!(reopened.style.series_lines, target.series_lines);
            let target = style::edit(
                &reopened.style,
                reopened.kind,
                &reopened.data,
                r#"{"seriesLinesEnabled":false}"#,
            )?;
            assert!(!write_style(saved, &target, &theme)?.contains("<c:serLines"));
        }
        let request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind": "column",
            "seriesLineOptions": {"seriesLinesEnabled": true}
        }))?;
        assert!(request.model().is_err());
        Ok(())
    }

    #[test]
    fn stacked_chart_grouping_survives_creation_and_data_and_style_edits() -> Result<()> {
        for kind in [
            ChartKind::ColumnStacked,
            ChartKind::ColumnPercentStacked,
            ChartKind::BarStacked,
            ChartKind::BarPercentStacked,
            ChartKind::LineStacked,
            ChartKind::LinePercentStacked,
            ChartKind::AreaStacked,
            ChartKind::AreaPercentStacked,
        ] {
            let model = ChartRequest {
                kind,
                ..Default::default()
            }
            .model()?
            .model;
            let source = author::chart_xml(&model)?;
            let theme = SlideTheme::default();
            assert_eq!(read_chart(&source, &theme)?.kind, kind);
            let parsed = Document::parse(&source)?;
            let (_, _, graph) = plot(parsed.root())?;
            assert_eq!(
                child(graph, "grouping").and_then(|node| node.attribute("val")),
                Some(kind.grouping())
            );
            if kind.is_bar() {
                assert_eq!(number(child(graph, "overlap")), Some(100.));
            }
            let data = ChartEdit {
                series: [(1, cli_series("净增:8,0,-3")?)].into(),
                ..Default::default()
            }
            .apply(&model.data)?;
            let plan = plan_data(&source, &data)?;
            let saved = plan.edits.write(source);
            let edited = style::edit(
                &model.style,
                kind,
                &model.data,
                r##"{"colors":["#7E5AAF"]}"##,
            )?;
            let after = read_chart(&write_style(saved, &edited, &theme)?, &theme)?;
            assert_eq!(after.kind, kind);
            assert_eq!(after.data, data);
            assert_eq!(after.style, edited);
        }
        Ok(())
    }

    #[test]
    fn stock_charts_preserve_native_roles_and_styles() -> Result<()> {
        let theme = SlideTheme::default();
        let request = ChartRequest {
            kind: ChartKind::Stock,
            ..Default::default()
        };
        let authored = request.model()?.model;
        let xml = author::chart_xml(&authored)?;
        let model = read_chart(&xml, &theme)?;
        assert_eq!(model.kind, ChartKind::Stock);
        assert_eq!(model.data, authored.data);
        assert!(model.style.axis_layout.as_ref().unwrap().between_categories);
        assert!(model.style.line_guides[1].is_some());
        assert!(model.style.up_down_bars.is_some());
        assert!(
            model
                .style
                .line_styles
                .iter()
                .all(|marker| marker.symbol == "none")
        );
        let edited = style::edit(
            &model.style,
            model.kind,
            &model.data,
            r##"{"hiLowLines":false,"upDownGapWidth":75,"colors":["#326BAD"]}"##,
        )?;
        let saved = write_style(xml, &edited, &theme)?;
        let reopened = read_chart(&saved, &theme)?;
        assert_eq!(reopened.data, model.data);
        assert!(reopened.style.line_guides[1].is_none());
        assert_eq!(reopened.style.up_down_bars.unwrap().gap_width, Some(75));
        assert_eq!(reopened.style.colors[0], "#326BAD");
        assert!(saved.contains("<a:noFill/>"));

        let request = ChartRequest {
            kind: ChartKind::Stock,
            data: ChartEdit {
                categories: Some(model.data.categories),
                data: Some(model.data.series.into_iter().skip(1).collect()),
                ..Default::default()
            },
            ..Default::default()
        };
        let hlc = request.model()?.model;
        let loaded = read_chart(&author::chart_xml(&hlc)?, &theme)?;
        assert_eq!(loaded.data, hlc.data);
        assert!(loaded.style.up_down_bars.is_none());
        assert_eq!(loaded.style.line_styles[2].symbol, "dash");
        Ok(())
    }

    #[test]
    fn stock_volume_uses_native_groups_and_edits_price_styles_independently() -> Result<()> {
        for high_low_close in [false, true] {
            let theme = SlideTheme::default();
            let authored = ChartRequest {
                kind: ChartKind::Stock,
                stock_volume: true,
                stock_high_low_close: high_low_close,
                ..Default::default()
            }
            .model()?
            .model;
            let xml = author::chart_xml(&authored)?;
            let before = read_chart(&xml, &theme)?;
            let combo = before.style.combination.as_ref().unwrap();
            assert_eq!(before.data, authored.data);
            assert!(combo.stock_prices && combo.secondary_axis.is_some());
            assert_eq!(combo.column_count, 1);
            assert_eq!(
                before.data.series[0].values,
                vec![Some(1800.), Some(3100.), Some(2200.)]
            );
            assert_eq!(before.style.up_down_bars.is_none(), high_low_close);
            assert_eq!(
                before.style.line_styles.last().unwrap().symbol,
                if high_low_close { "dash" } else { "none" }
            );
            let patch = r##"{"hiLowLines":false,"colors":["#336699","#6655AA"],"secondaryAxisEdits":{"axisMin":5,"axisMax":25}}"##;
            let after = style::edit(&before.style, before.kind, &before.data, patch)?;
            let saved = write_style(xml, &after, &theme)?;
            let reopened = read_chart(&saved, &theme)?;
            assert_eq!(reopened.data, before.data);
            assert!(reopened.style.line_guides[1].is_none());
            assert_eq!(&reopened.style.colors[..2], ["#336699", "#6655AA"]);
            assert_eq!(
                reopened
                    .style
                    .combination
                    .unwrap()
                    .secondary_axis
                    .unwrap()
                    .bounds,
                [Some(5.), Some(25.)]
            );
            assert!(saved.contains("<a:noFill/>"));
        }
        Ok(())
    }

    #[test]
    fn line_axis_layout_uses_native_default_and_preserves_legacy_area_snapshot() -> Result<()> {
        use crate::document::ChartBlankDisplay;
        let mut options = serde_json::Map::new();
        for (key, value) in [
            ("axispos", "between"),
            ("reverseCategories", "true"),
            ("dispBlanksAs", "span"),
        ] {
            assert!(style::axes::cli_property(&mut options, key, value)?);
        }
        let line = ChartRequest {
            kind: ChartKind::Line,
            axis_options: options,
            ..Default::default()
        }
        .model()?
        .model;
        let theme = SlideTheme::default();
        let xml = author::chart_xml(&line)?;
        let read = read_chart(&xml, &theme)?;
        assert_eq!(read.style.axis_layout, line.style.axis_layout);
        assert!(xml.contains(r#"crossBetween val="between""#));
        assert!(xml.contains(r#"orientation val="maxMin""#));
        assert!(xml.contains(r#"dispBlanksAs val="span""#));
        let implicit = xml.replace(r#"<c:crossBetween val="between"/>"#, "");
        assert!(
            read_chart(&implicit, &theme)?
                .style
                .axis_layout
                .unwrap()
                .between_categories
        );
        let target = style::edit(
            &read.style,
            read.kind,
            &read.data,
            r#"{"crossBetween":"midCat","blankDisplay":"zero","reverseCategories":false}"#,
        )?;
        let revised = write_style(xml, &target, &theme)?;
        assert_eq!(read_chart(&revised, &theme)?.style, target);
        assert!(revised.contains(r#"crossBetween val="midCat""#));
        assert!(revised.contains(r#"dispBlanksAs val="zero""#));
        let area = ChartRequest {
            kind: ChartKind::Area,
            ..Default::default()
        }
        .model()?
        .model;
        let mut legacy = serde_json::to_value(&area)?.as_object().unwrap().clone();
        let mut layout = legacy
            .remove("axisLayout")
            .unwrap()
            .as_object()
            .unwrap()
            .clone();
        layout.remove("categoryCrossing");
        layout.remove("valueLabelPosition");
        legacy.insert("area".into(), serde_json::Value::Object(layout));
        let restored: Chart = serde_json::from_value(serde_json::Value::Object(legacy))?;
        assert_eq!(restored.kind, ChartKind::Area);
        assert_eq!(restored.style.axis_layout, area.style.axis_layout);
        assert_eq!(
            restored.style.axis_layout.unwrap().blank_display,
            ChartBlankDisplay::Gap
        );
        let stacked = ChartRequest {
            kind: ChartKind::LinePercentStacked,
            ..Default::default()
        }
        .model()?
        .model;
        assert_eq!(
            stacked.style.axis_layout.as_ref().unwrap().blank_display,
            ChartBlankDisplay::Zero
        );
        assert!(
            style::edit(
                &stacked.style,
                stacked.kind,
                &stacked.data,
                r#"{"blankDisplay":"span"}"#
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn radar_variant_switch_retains_dormant_outline_and_marker() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            kind: ChartKind::RadarMarker,
            ..Default::default()
        }
        .model()?
        .model;
        let mut source = author::chart_xml(&model)?;
        source = source.replacen(
            "<c:spPr><a:ln",
            r#"<c:spPr><a:solidFill><a:srgbClr val="116644"/></a:solidFill><a:ln"#,
            1,
        );
        let original = read_chart(&source, &theme)?;
        let stroke = original.style.colors[0].clone();
        let marker = original.style.line_styles[0].clone();
        assert_ne!(stroke, "#116644");
        let fill = style::edit(
            &original.style,
            original.kind,
            &original.data,
            r#"{"radarKind":"radarfilled"}"#,
        )?;
        let filled_xml = write_style(source.clone(), &fill, &theme)?;
        let filled = read_chart(&filled_xml, &theme)?;
        assert_eq!(filled.kind, ChartKind::RadarFilled);
        assert_eq!(filled.style.colors[0], "#116644");
        assert_eq!(filled.style.line_styles[0], marker);
        let mut patch = serde_json::Map::new();
        assert!(style::cli_property(&mut patch, "chartType", "radarMarker")?);
        let back = style::edit(
            &filled.style,
            filled.kind,
            &filled.data,
            &serde_json::to_string(&patch)?,
        )?;
        let back_xml = write_style(filled_xml, &back, &theme)?;
        let restored = read_chart(&back_xml, &theme)?;
        assert_eq!(restored.kind, ChartKind::RadarMarker);
        assert_eq!(restored.style.colors[0], stroke);
        assert_eq!(restored.style.line_styles[0], marker);
        assert_eq!(restored.series_ids, original.series_ids);
        assert_eq!(restored.data, original.data);
        let no_markers = style::edit(
            &restored.style,
            restored.kind,
            &restored.data,
            r#"{"radarKind":"radar"}"#,
        )?;
        let standard_xml = write_style(back_xml, &no_markers, &theme)?;
        let standard = read_chart(&standard_xml, &theme)?;
        assert_eq!(standard.kind, ChartKind::Radar);
        assert!(
            standard
                .style
                .line_styles
                .iter()
                .all(|line| line.symbol == "none")
        );
        Ok(())
    }

    #[test]
    fn radar_styles_keep_native_type_and_marker_order_after_edits() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in [
            ChartKind::Radar,
            ChartKind::RadarMarker,
            ChartKind::RadarFilled,
        ] {
            let chart = ChartRequest {
                kind,
                ..Default::default()
            }
            .model()?
            .model;
            let source = author::chart_xml(&chart)?;
            let before = read_chart(&source, &theme)?;
            assert_eq!(before.kind, kind);
            assert_eq!(before.data, chart.data);
            let patch = if kind == ChartKind::RadarFilled {
                r##"{"colors":["#126C54","#376AB0"],"blankDisplay":"span"}"##
            } else {
                r##"{"colors":["#126C54","#376AB0"],"showMarkers":true,"blankDisplay":"zero"}"##
            };
            let style = style::edit(&before.style, kind, &before.data, patch)?;
            assert!(style::edit(&before.style, kind, &before.data, r#"{"smooth":true}"#).is_err());
            let saved = write_style(source, &style, &theme)?;
            let doc = Document::parse(&saved)?;
            let (_, _, graph) = plot(doc.root())?;
            assert!(child(graph, "marker").is_none() && child(graph, "smooth").is_none());
            assert_eq!(read_chart(&saved, &theme)?.style, style);
        }
        Ok(())
    }

    #[test]
    fn bar_point_fill_reset_preserves_native_outline_and_reindexes_surviving_series() -> Result<()>
    {
        let theme = SlideTheme::default();
        for kind in [ChartKind::Column, ChartKind::BarPercentStacked] {
            let model = ChartRequest {
                kind,
                bar_point_options: [(
                    "barPointFillEdits".into(),
                    serde_json::json!({"2.1":"3566A3"}),
                )]
                .into_iter()
                .collect(),
                ..Default::default()
            }
            .model()?
            .model;
            let outline =
                "<a:ln w=\"25400\"><a:solidFill><a:srgbClr val=\"315B72\"/></a:solidFill></a:ln>";
            let xml = author::chart_xml(&model)?
                .replace("</c:spPr></c:dPt>", &format!("{outline}</c:spPr></c:dPt>"));
            assert!(xml.contains(outline));
            let mut original = read_chart(&xml, &theme)?;
            assert_eq!(
                original.style.bar_point_fills[&1][&0],
                model.style.bar_point_fills[&1][&0]
            );
            let next = style::edit(
                &original.style,
                kind,
                &original.data,
                r#"{"barPointFillEdits":{"2.1":"auto"}}"#,
            )?;
            let saved = write_style(xml, &next, &theme)?;
            assert!(saved.contains(outline));
            assert!(read_chart(&saved, &theme)?.style.bar_point_fills.is_empty());
            original.can_edit_data = true;
            original.remove_series(0)?;
            assert_eq!(
                original.style.bar_point_fills[&0][&0],
                model.style.bar_point_fills[&1][&0]
            );
            assert!(!original.style.bar_point_fills.contains_key(&1));
        }
        Ok(())
    }

    #[test]
    fn error_bar_edit_preserves_series_data_and_other_errors() -> Result<()> {
        let theme = SlideTheme::default();
        let request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind": "column",
            "errorBarOptions": {"errorBarEdits": {"all":"fixed:2:both:cap"}}
        }))?;
        let chart = request.model()?.model;
        let text = author::chart_xml(&chart)?;
        let source = read_chart(&text, &theme)?;
        assert_eq!(source.style.error_bars, chart.style.error_bars);
        let edited = style::edit(
            &source.style,
            source.kind,
            &source.data,
            r#"{"errorBarEdits":{"1":"percent:12:minus:noCap"}}"#,
        )?;
        let saved = read_chart(&write_style(text, &edited, &theme)?, &theme)?;
        assert_eq!(saved.style.error_bars, edited.error_bars);
        assert_eq!(saved.style.error_bars[&1], source.style.error_bars[&1]);
        assert_eq!(saved.data, source.data);
        Ok(())
    }

    #[test]
    fn statistical_error_bars_round_trip_native_types() -> Result<()> {
        let theme = SlideTheme::default();
        let request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind": "column",
            "errorBarOptions": {"errorBarEdits": {"1":"stddev:2", "2":"stderr"}}
        }))?;
        let chart = request.model()?.model;
        let xml = author::chart_xml(&chart)?;
        let parsed = Document::parse(&xml)?;
        let bars = parsed
            .descendants()
            .filter(|node| node.has_tag_name((C, "errBars")))
            .collect::<Vec<_>>();
        assert_eq!(child(bars[0], "val").unwrap().attribute("val"), Some("2"));
        assert!(child(bars[1], "val").is_none());
        let source = read_chart(&xml, &theme)?;
        assert_eq!(source.style.error_bars, chart.style.error_bars);
        let edited = style::edit(
            &source.style,
            source.kind,
            &source.data,
            r#"{"errorBarEdits":{"1":"stderr","2":"stddev:3:plus:noCap"}}"#,
        )?;
        let saved = read_chart(&write_style(xml, &edited, &theme)?, &theme)?;
        assert_eq!(saved.style.error_bars, edited.error_bars);
        assert_eq!(saved.data, source.data);
        Ok(())
    }

    #[test]
    fn reference_lines_round_trip_without_becoming_data_series() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in ["column", "bar", "line", "area"] {
            let request: ChartRequest = serde_json::from_value(serde_json::json!({
                "kind": kind,
                "referenceOptions": {"referenceLineEdit": "7:FF0000:2:dash:Target;4:666666:1:solid:Base"}
            }))?;
            let model = request.model()?.model;
            let xml = author::chart_xml(&model)?;
            let source = read_chart(&xml, &theme)?;
            assert_eq!(source.kind, model.kind);
            assert_eq!(source.data, model.data);
            assert_eq!(source.style.reference_lines, model.style.reference_lines);
            let marker_body = r#"<aaw:referenceLine xmlns:aaw="urn:aaw:chart-reference"/>"#;
            assert_eq!(xml.matches(marker_body).count(), 2);
            let legacy = xml.replace(&format!(">{marker_body}</c:ext>"), "/>");
            assert_eq!(
                read_chart(&legacy, &theme)?.style.reference_lines,
                model.style.reference_lines
            );
            let clean = legacy
                .replace(
                    r#"<c:extLst><c:ext uri="urn:aaw:chart-reference-line"/></c:extLst>"#,
                    "",
                )
                .replace(
                    r#"<c:extLst><c:ext uri="urn:aaw:bar-reference-line"/></c:extLst>"#,
                    "",
                );
            assert_eq!(
                read_chart(&clean, &theme)?.style.reference_lines,
                model.style.reference_lines
            );
            let edited = style::edit(
                &source.style,
                source.kind,
                &source.data,
                r#"{"referenceLineEdit":"none"}"#,
            )?;
            let saved_xml = write_style(xml.clone(), &edited, &theme)?;
            let saved = read_chart(&saved_xml, &theme)?;
            assert_eq!(saved.data, source.data);
            assert!(saved.style.reference_lines.is_empty());
            assert!(!saved_xml.contains("urn:aaw:chart-reference-line"));
            if model.kind.is_horizontal() {
                let added = Document::parse(&xml)?;
                let removed = Document::parse(&saved_xml)?;
                assert_eq!(
                    added
                        .descendants()
                        .filter(|node| node.has_tag_name((C, "valAx")))
                        .count(),
                    2
                );
                assert_eq!(
                    removed
                        .descendants()
                        .filter(|node| node.has_tag_name((C, "valAx")))
                        .count(),
                    1
                );
            }
        }
        Ok(())
    }

    #[test]
    fn scatter_reference_endpoints_follow_the_axis_and_live_data() -> Result<()> {
        let theme = SlideTheme::default();
        let request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind": "scatter",
            "referenceOptions": {"referenceLineEdit": "3:FF0000:2:dash:Target;x=2:007744:2:dot:Deadline"}
        }))?;
        let model = request.model()?.model;
        let xml = author::chart_xml(&model)?;
        let source = read_chart(&xml, &theme)?;
        assert_eq!(source.style.reference_lines, model.style.reference_lines);
        assert_eq!(source.data, model.data);
        let endpoints = |xml: &str, index: usize, coordinate: &str| -> Result<Vec<Option<f64>>> {
            let doc = Document::parse(xml)?;
            let line = doc
                .descendants()
                .filter(|node| {
                    node.has_tag_name((C, "ser")) && style::reference_lines::is_reference(*node)
                })
                .nth(index)
                .context("missing reference")?;
            let values = child(line, coordinate)
                .and_then(|node| child(node, "numLit"))
                .context("missing coordinate values")?;
            points(values)?.into_iter().map(numeric_cell).collect()
        };
        assert_eq!(endpoints(&xml, 0, "yVal")?, [Some(3.), Some(3.)]);
        assert_eq!(endpoints(&xml, 1, "xVal")?, [Some(2.), Some(2.)]);
        assert!(source.style.reference_lines[1].on_x_axis);
        let mut data = source.data.clone();
        let x = data.x_values.as_mut().unwrap();
        x[0][0] = Some(-15.);
        data.series[0].values[0] = Some(-8.);
        let changed = plan_data(&xml, &data)?.edits.write(xml);
        assert_eq!(endpoints(&changed, 0, "xVal")?[0], Some(-15.));
        assert_eq!(endpoints(&changed, 1, "yVal")?[0], Some(-8.));
        let style = style::edit(
            &source.style,
            source.kind,
            &data,
            r#"{"xAxisMin":-20,"xAxisMax":25,"axisMin":-10,"axisMax":15}"#,
        )?;
        let saved = write_style(changed, &style, &theme)?;
        assert_eq!(endpoints(&saved, 0, "xVal")?, [Some(-20.), Some(25.)]);
        assert_eq!(endpoints(&saved, 1, "yVal")?, [Some(-10.), Some(15.)]);
        assert_eq!(read_chart(&saved, &theme)?.data, data);
        Ok(())
    }

    #[test]
    fn data_table_options_round_trip_without_rewriting_text_properties() -> Result<()> {
        let theme = SlideTheme::default();
        let request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind": "line",
            "dataTableOptions": {"dataTableEdits": {"visible":true,"keys":false}}
        }))?;
        let model = request.model()?.model;
        let xml = author::chart_xml(&model)?;
        let source = read_chart(&xml, &theme)?;
        assert_eq!(source.style.data_table, model.style.data_table);
        let styled = xml.replacen(
            "</c:dTable>",
            r#"<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1500"/></a:pPr></a:p></c:txPr></c:dTable>"#,
            1,
        );
        let source = read_chart(&styled, &theme)?;
        let change = style::edit(
            &source.style,
            source.kind,
            &source.data,
            r#"{"dataTableEdits":{"vertical":false,"keys":true}}"#,
        )?;
        let written = write_style(styled, &change, &theme)?;
        let verified = read_chart(&written, &theme)?;
        assert_eq!(verified.style.data_table, change.data_table);
        assert_eq!(
            verified.style.data_table.as_ref().unwrap().font.size,
            Some(1500)
        );
        assert_eq!(verified.data, source.data);
        let hidden = style::edit(
            &verified.style,
            verified.kind,
            &verified.data,
            r#"{"dataTableEdits":{"visible":false}}"#,
        )?;
        let saved = read_chart(&write_style(written, &hidden, &theme)?, &theme)?;
        assert!(saved.style.data_table.is_none());
        assert!(
            style::edit(
                &saved.style,
                ChartKind::Scatter,
                &saved.data,
                r#"{"dataTableEdits":{"visible":true}}"#
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn trendline_edits_preserve_the_other_native_trends() -> Result<()> {
        let theme = SlideTheme::default();
        let request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind": "line",
            "trendlineOptions": {"trendlineEdits": {"1":"linear:2:1", "2":"movingAvg:3"}}
        }))?;
        let model = request.model()?.model;
        let inline = author::chart_xml(&model)?;
        let original = inline.replacen(
            "</c:trendline>",
            r#"<c:dispEq val="1"/></c:trendline><c:trendline><c:name>额外曲线</c:name><c:trendlineType val="power"/></c:trendline>"#,
            1,
        );
        let opened = read_chart(&original, &theme)?;
        assert_eq!(opened.style.trendlines[&0].len(), 2);
        let edited = style::edit(
            &opened.style,
            opened.kind,
            &opened.data,
            r#"{"trendlineEdits":{"1":"poly:3:2:0.5"}}"#,
        )?;
        let saved = write_style(original, &edited, &theme)?;
        assert!(saved.contains(r#"<c:dispEq val="1"/>"#));
        assert!(saved.contains("<c:name>额外曲线</c:name>"));
        let after = read_chart(&saved, &theme)?;
        assert_eq!(after.style.trendlines, edited.trendlines);
        assert_eq!(after.data, opened.data);
        assert_eq!(
            after.style.trendlines[&0][1],
            opened.style.trendlines[&0][1]
        );
        assert_eq!(after.style.trendlines[&1], opened.style.trendlines[&1]);
        let clear = style::edit(
            &after.style,
            after.kind,
            &after.data,
            r#"{"trendlineEdits":{"1":"none"}}"#,
        )?;
        let reopened = read_chart(&write_style(saved, &clear, &theme)?, &theme)?;
        assert!(!reopened.style.trendlines.contains_key(&0));
        assert_eq!(reopened.style.trendlines[&1], after.style.trendlines[&1]);
        Ok(())
    }

    #[test]
    fn xy_error_bars_are_independent_and_follow_series_identity() -> Result<()> {
        let theme = SlideTheme::default();
        let mut request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind": "scatter",
            "errorBarOptions": {"errorBarEdits": {"all":"fixed:2"}, "xErrorBarEdits":{"2":"stderr"}}
        }))?;
        request.data.property("series1", "计划:2,4,8")?;
        request.data.property("x1", "1,3,9")?;
        request.data.property("series2", "交付:5,6,10")?;
        request.data.property("x2", "2,7,15")?;
        let chart = request.model()?.model;
        let initial = author::chart_xml(&chart)?;
        let source = read_chart(&initial, &theme)?;
        assert_eq!(chart.style.error_bars, source.style.error_bars);
        assert_eq!(chart.style.x_error_bars, source.style.x_error_bars);
        let changed = style::edit(
            &source.style,
            source.kind,
            &source.data,
            r#"{"xErrorBarEdits":{"1":"custom:1,2,3|3,2,1","2":"none"}}"#,
        )?;
        let xml = write_style(initial, &changed, &theme)?;
        let parsed = Document::parse(&xml)?;
        let (_, area, graph) = plot(parsed.root())?;
        let series = ordered_series(area, graph);
        let axes = series[0]
            .children()
            .filter(|node| node.has_tag_name((C, "errBars")))
            .filter_map(|node| child(node, "errDir")?.attribute("val"))
            .collect::<Vec<_>>();
        assert_eq!(axes, ["x", "y"]);
        let saved = read_chart(&xml, &theme)?;
        assert_eq!(saved.style.x_error_bars, changed.x_error_bars);
        assert_eq!(saved.style.error_bars, source.style.error_bars);
        assert_eq!(saved.data, source.data);
        let mut remapped = source.clone();
        remapped.can_edit_data = true;
        remapped.remove_series(0)?;
        assert_eq!(
            remapped.style.x_error_bars[&0],
            source.style.x_error_bars[&1]
        );
        assert!(
            style::edit(
                &source.style,
                ChartKind::Column,
                &source.data,
                r#"{"xErrorBarEdits":{"1":"fixed:3"}}"#,
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn custom_error_bars_preserve_unedited_workbook_reference() -> Result<()> {
        let theme = SlideTheme::default();
        let chart = ChartRequest {
            kind: ChartKind::Column,
            ..Default::default()
        }
        .model()?
        .model;
        let data = &chart.data;
        let initial = author::chart_xml(&chart)?;
        let positions = data.series[0].values.len();
        let positive = vec!["2"; positions].join(",");
        let negative = vec!["3"; positions].join(",");
        let mut source = chart.style;
        let patch =
            serde_json::json!({"errorBarEdits":{"1":format!("custom:{positive}|{negative}")}});
        let custom = style::edit(&source, chart.kind, data, &patch.to_string())?;
        let literal = write_style(initial, &custom, &theme)?;
        let reference = literal
            .replacen(
                "<c:plus><c:numLit>",
                "<c:plus><c:numRef><c:f>Sheet1!$F$2:$F$4</c:f><c:numCache>",
                1,
            )
            .replacen(
                "</c:numLit></c:plus>",
                "</c:numCache></c:numRef></c:plus>",
                1,
            );
        source = read_chart(&reference, &theme)?.style;
        assert_eq!(source.error_bars[&0].positive, vec![Some(2.); positions]);
        let patch = serde_json::json!({"errorBarEdits":{"1":format!("custom:{positive}|{negative}:minus:noCap")}});
        let changed = style::edit(&source, chart.kind, data, &patch.to_string())?;
        let saved = write_style(reference, &changed, &theme)?;
        assert!(saved.contains("<c:f>Sheet1!$F$2:$F$4</c:f>"));
        let opened = read_chart(&saved, &theme)?;
        assert_eq!(opened.style.error_bars, changed.error_bars);
        assert_eq!(&opened.data, data);
        assert!(
            style::edit(
                &source,
                chart.kind,
                data,
                r#"{"errorBarEdits":{"1":"custom:1|1"}}"#,
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn negative_bar_inversion_tracks_the_series_and_writes_native_values() -> Result<()> {
        let theme = SlideTheme::default();
        let request: ChartRequest = serde_json::from_value(serde_json::json!({
            "kind":"barStacked",
            "barPointOptions": {"invertIfNeg":true},
        }))?;
        let chart = request.model()?.model;
        let authored = author::chart_xml(&chart)?;
        let mut opened = read_chart(&authored, &theme)?;
        assert_eq!(opened.style.bar_inverted, chart.style.bar_inverted);
        assert!(opened.style.bar_inverted.contains(&1));
        let edit = style::edit(
            &opened.style,
            opened.kind,
            &opened.data,
            r#"{"barInvertEdits":{"1":false}}"#,
        )?;
        let xml = write_style(authored, &edit, &theme)?;
        let saved = read_chart(&xml, &theme)?;
        assert_eq!(saved.style.bar_inverted, edit.bar_inverted);
        assert!(!saved.style.bar_inverted.contains(&0));
        opened.can_edit_data = true;
        opened.style.bar_inverted.remove(&0);
        opened.remove_series(0)?;
        assert!(opened.style.bar_inverted.contains(&0));
        Ok(())
    }

    #[test]
    fn native_negative_color_round_trips_without_changing_the_other_series() -> Result<()> {
        let theme = SlideTheme::default();
        let chart = ChartRequest {
            kind: ChartKind::Column,
            ..Default::default()
        }
        .model()?
        .model;
        let initial = author::chart_xml(&chart)?;
        let source = read_chart(&initial, &theme)?;
        let patch = r#"{"barNegativeColorEdits":{"2":"B05060"}}"#;
        let styled = style::edit(&source.style, source.kind, &source.data, patch)?;
        let package = write_style(initial, &styled, &theme)?;
        let reopened = read_chart(&package, &theme)?;
        assert_eq!(reopened.style.colors, source.style.colors);
        assert_eq!(
            reopened.style.bar_negative_colors,
            styled.bar_negative_colors
        );
        assert_eq!(
            reopened
                .style
                .bar_inverted
                .iter()
                .copied()
                .collect::<Vec<_>>(),
            [1]
        );
        let reset = style::edit(
            &reopened.style,
            reopened.kind,
            &reopened.data,
            r#"{"barNegativeColorEdits":{"2":"auto"}}"#,
        )?;
        let reset = read_chart(&write_style(package, &reset, &theme)?, &theme)?;
        assert!(reset.style.bar_negative_colors.is_empty());
        assert!(reset.style.bar_inverted.contains(&1));
        assert!(style::edit(&source.style, source.kind, &source.data,
            r#"{"areaFillEdits":{"1":"112233-CCDDEE:0"},"barNegativeColorEdits":{"2":"B05060"}}"#).is_err());
        Ok(())
    }

    #[test]
    fn bar_borders_follow_series_and_preserve_point_fill_and_line_attributes() -> Result<()> {
        let theme = SlideTheme::default();
        let kind = ChartKind::BarStacked;
        let model = ChartRequest {
            kind,
            bar_point_options: [(
                "barPointFillEdits".into(),
                serde_json::json!({"2.1":"3566A3"}),
            )]
            .into_iter()
            .collect(),
            ..Default::default()
        }
        .model()?
        .model;
        let xml = author::chart_xml(&model)?.replace(
            "</c:spPr></c:dPt>",
            r#"<a:ln w="25400" cap="rnd"><a:solidFill><a:srgbClr val="315B72"/></a:solidFill></a:ln></c:spPr></c:dPt>"#,
        );
        let source = read_chart(&xml, &theme)?;
        let next = style::edit(
            &source.style,
            kind,
            &source.data,
            r#"{"barBorderEdits":{"2":"CC3311:2","2.1":"174C58:3:dash","2.2":"none"}}"#,
        )?;
        let edited = write_style(xml, &next, &theme)?;
        let mut reopened = read_chart(&edited, &theme)?;
        assert_eq!(reopened.style.bar_borders, next.bar_borders);
        assert_eq!(reopened.style.bar_point_fills, source.style.bar_point_fills);
        assert_eq!(
            reopened.style.bar_borders["2.1"].cap,
            Some(crate::document::LineCap::Round)
        );
        assert!(
            reopened.style.bar_borders["2.2"]
                .paint
                .as_ref()
                .unwrap()
                .color
                .is_none()
        );
        let reset = style::edit(
            &reopened.style,
            kind,
            &reopened.data,
            r#"{"barBorderEdits":{"2.1":"auto"}}"#,
        )?;
        let saved = read_chart(&write_style(edited, &reset, &theme)?, &theme)?;
        assert!(!saved.style.bar_borders.contains_key("2.1"));
        assert_eq!(saved.style.bar_point_fills, source.style.bar_point_fills);
        reopened.can_edit_data = true;
        reopened.remove_series(0)?;
        assert!(reopened.style.bar_borders.contains_key("1"));
        assert!(reopened.style.bar_borders.contains_key("1.2"));
        assert!(!reopened.style.bar_borders.contains_key("2"));
        Ok(())
    }

    #[test]
    fn series_fills_round_trip_without_rewriting_neighboring_series() -> Result<()> {
        let theme = SlideTheme::default();
        for kind in [
            ChartKind::Area,
            ChartKind::AreaStacked,
            ChartKind::AreaPercentStacked,
            ChartKind::RadarFilled,
            ChartKind::Column,
            ChartKind::Bar,
            ChartKind::ColumnStacked,
            ChartKind::BarPercentStacked,
        ] {
            let model = ChartRequest {
                kind,
                series_fill_edits: [("1".into(), serde_json::json!("0F294B-74C5DD:45"))]
                    .into_iter()
                    .collect(),
                ..Default::default()
            }
            .model()?
            .model;
            let source = author::chart_xml(&model)?;
            let original = read_chart(&source, &theme)?;
            assert_eq!(original.style.series_fills, model.style.series_fills);
            let edited = style::edit(
                &original.style,
                kind,
                &original.data,
                r#"{"areaFillEdits":{"0":"A35940-EEBC36:90"}}"#,
            )?;
            let saved = write_style(source.clone(), &edited, &theme)?;
            let xml = Document::parse(&source)?;
            let (_, plot_area, graph) = plot(xml.root())?;
            let neighbor = ordered_series(plot_area, graph)[1];
            assert!(saved.contains(&source[neighbor.range()]));
            let reopened = read_chart(&saved, &theme)?;
            assert_eq!(reopened.style.series_fills, edited.series_fills);
            assert_eq!(reopened.data, original.data);
            if kind == ChartKind::RadarFilled {
                let line_style = style::edit(
                    &reopened.style,
                    kind,
                    &reopened.data,
                    r##"{"radarKind":"radarmarker","colors":["#224466"]}"##,
                )?;
                let line_xml = write_style(saved.clone(), &line_style, &theme)?;
                let line = read_chart(&line_xml, &theme)?;
                assert_eq!(line.kind, ChartKind::RadarMarker);
                assert_eq!(line.style.colors[0], "#224466");
                assert_eq!(line.style.series_fills, edited.series_fills);
                let filled_style = style::edit(
                    &line.style,
                    line.kind,
                    &line.data,
                    r#"{"radarKind":"radarfilled"}"#,
                )?;
                let filled = read_chart(&write_style(line_xml, &filled_style, &theme)?, &theme)?;
                assert_eq!(filled.style.series_fills, edited.series_fills);
                assert_eq!(filled.style.colors, reopened.style.colors);
            }
            let solid = style::edit(
                &reopened.style,
                kind,
                &reopened.data,
                r##"{"colors":["#467991"]}"##,
            )?;
            let written = write_style(saved, &solid, &theme)?;
            let mut reopened = read_chart(&written, &theme)?;
            assert_eq!(reopened.style.colors[0], "#467991");
            assert!(!reopened.style.series_fills.contains_key(&0));
            assert_eq!(
                reopened.style.series_fills[&1],
                original.style.series_fills[&1]
            );
            let retained = reopened.series_ids[1];
            // The test already has the chart XML. The real file reader derives this
            // capability by validating its embedded workbook before enabling editing.
            reopened.can_edit_data = true;
            reopened.remove_series(0)?;
            assert_eq!(reopened.series_ids, [retained]);
            assert_eq!(
                reopened.style.series_fills[&0],
                original.style.series_fills[&1]
            );
            assert!(!reopened.style.series_fills.contains_key(&1));
        }
        Ok(())
    }

    #[test]
    fn area_chart_preserves_category_scaling_and_omits_non_area_elements() -> Result<()> {
        use crate::document::{ChartAxisCrossing, ChartBlankDisplay};
        let chart = ChartRequest {
            kind: ChartKind::Area,
            ..Default::default()
        }
        .model()?
        .model;
        let source = author::chart_xml(&chart)?;
        let doc = Document::parse(&source)?;
        let (_, plot, graph) = plot(doc.root())?;
        assert_eq!(graph.tag_name().name(), "areaChart");
        assert!(child(graph, "gapWidth").is_none());
        assert!(child(child(graph, "ser").unwrap(), "invertIfNegative").is_none());
        assert_eq!(number(child(graph, "axId")), Some(100.));
        assert_eq!(
            style::axes::axis(plot, graph, true)
                .and_then(|axis| child(axis, "crossBetween"))
                .and_then(|node| node.attribute("val")),
            Some("midCat")
        );
        let source = source
            .replace(
                r#"crossBetween val="midCat""#,
                r#"crossBetween val="between""#,
            )
            .replace(r#"dispBlanksAs val="gap""#, r#"dispBlanksAs val="span""#)
            .replacen(
                r#"orientation val="minMax""#,
                r#"orientation val="maxMin""#,
                1,
            )
            .replace(
                r#"<c:crosses val="autoZero"/><c:crossBetween"#,
                r#"<c:crossesAt val="2"/><c:crossBetween"#,
            );
        let theme = SlideTheme::default();
        let before = read_chart(&source, &theme)?;
        let layout = before.style.axis_layout.as_ref().unwrap();
        assert!(layout.between_categories && layout.reverse_categories);
        assert_eq!(layout.crossing, ChartAxisCrossing::Value(2.));
        assert_eq!(layout.blank_display, ChartBlankDisplay::Span);
        assert!(
            style::edit(
                &before.style,
                before.kind,
                &before.data,
                r#"{"gapWidth":40}"#
            )
            .is_err()
        );
        assert!(
            style::edit(
                &before.style,
                before.kind,
                &before.data,
                r#"{"labelPos":"center"}"#
            )
            .is_err()
        );
        let after = style::edit(
            &before.style,
            before.kind,
            &before.data,
            r##"{"valueAxisTitle":"净增","colors":["#126C54"]}"##,
        )?;
        let saved = write_style(source, &after, &theme)?;
        let reopened = read_chart(&saved, &theme)?;
        assert_eq!(reopened.style.axis_layout, before.style.axis_layout);
        assert_eq!(reopened.style, after);
        Ok(())
    }

    #[test]
    fn split_pie_keeps_native_group_order_and_synthetic_point_out_of_data() -> Result<()> {
        use crate::document::{ChartSplitPieKind, ChartSplitPieMode};

        let theme = SlideTheme::default();
        let chart = ChartRequest {
            kind: ChartKind::Pie,
            split_pie: Some(ChartSplitPieKind::PieOfPie),
            split_pie_options: serde_json::from_str(
                r#"{"mode":"cust","indices":[1],"gapWidth":70,"secondSize":62}"#,
            )?,
            ..Default::default()
        }
        .model()?
        .model;
        let count = chart.data.categories.len();
        let original = author::chart_xml(&chart)?;
        let before = read_chart(&original, &theme)?;
        let radial = before.style.radial.as_ref().unwrap();
        assert_eq!(radial.slice_colors[0].len(), count + 1);
        assert_eq!(radial.split_pie.as_ref().unwrap().indices, [1]);
        let patch = serde_json::json!({
            "splitPieEdit":{"kind":"barOfPie","mode":"percent","threshold":23,"gapWidth":88,"secondSize":71,"connector":{"color":"#123ABC","width":2}},
            "sliceFillEdits":{"0":{ count.to_string(): "#C20086"}},
            "pointLabels":{"0":{ count.to_string(): {"text":"Combined"}}}
        });
        let edited = style::edit(&before.style, before.kind, &before.data, &patch.to_string())?;
        let saved = write_style(original, &edited, &theme)?;
        let reopened = read_chart(&saved, &theme)?;
        assert_eq!(before.data, reopened.data);
        let radial = reopened.style.radial.as_ref().unwrap();
        let split = radial.split_pie.as_ref().unwrap();
        assert_eq!(split.kind, ChartSplitPieKind::BarOfPie);
        assert_eq!(split.mode, ChartSplitPieMode::Percent);
        assert_eq!(split.threshold, Some(23.));
        assert_eq!(split.gap_width, 88);
        assert_eq!(split.second_size, 71);
        assert!(split.indices.is_empty());
        assert_eq!(split.connector.as_ref().unwrap().width, Some(25400));
        assert_eq!(radial.slice_colors[0][count], "#C20086");
        assert_eq!(
            reopened.style.data_labels.series[&0].points[&count]
                .text
                .as_deref(),
            Some("Combined")
        );
        let doc = Document::parse(&saved)?;
        let (_, plot, graph) = plot(doc.root())?;
        assert!(child(plot, "valAx").is_none());
        assert_eq!(
            graph
                .children()
                .filter(Node::is_element)
                .map(|node| node.tag_name().name())
                .collect::<Vec<_>>(),
            [
                "ofPieType",
                "varyColors",
                "ser",
                "gapWidth",
                "splitType",
                "splitPos",
                "secondPieSize",
                "serLines"
            ],
        );
        assert!(
            style::edit(
                &reopened.style,
                reopened.kind,
                &reopened.data,
                r#"{"splitPieEdit":{"mode":"percent","threshold":101}}"#,
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn radial_chart_edits_keep_point_outlines_and_data_and_insert_in_native_order() -> Result<()> {
        let theme = SlideTheme::default();
        let mut radial_options = serde_json::Map::new();
        assert!(style::radial::cli_property(
            &mut radial_options,
            "sliceangle",
            "45"
        )?);
        assert!(style::radial::cli_property(
            &mut radial_options,
            "holeSize",
            "60"
        )?);
        let chart = ChartRequest {
            kind: ChartKind::Doughnut,
            colors: vec!["235586".into(), "C65B36".into()],
            radial_options,
            ..Default::default()
        }
        .model()?
        .model;
        let radial = chart.style.radial.as_ref().unwrap();
        assert_eq!(radial.first_slice_angle, 45);
        assert_eq!(radial.hole_size, Some(60));
        assert_eq!(radial.slice_colors[0], radial.slice_colors[1]);
        let outline = r#"<a:ln w="38100"><a:noFill/></a:ln>"#;
        let original = author::chart_xml(&chart)?
            .replacen(
                "</c:spPr></c:dPt>",
                &format!("{outline}</c:spPr></c:dPt>"),
                1,
            )
            .replace(r#"<c:firstSliceAng val="45"/>"#, "");
        let before = read_chart(&original, &theme)?;
        let edited = style::edit(
            &before.style,
            before.kind,
            &before.data,
            r##"{"firstSliceAngle":120,"holeSize":65,"colors":["#126C54"],"dataLabels":["percent"]}"##,
        )?;
        let saved = write_style(original, &edited, &theme)?;
        assert!(saved.contains(outline));
        let doc = Document::parse(&saved)?;
        let (_, plot, graph) = plot(doc.root())?;
        assert!(child(plot, "valAx").is_none());
        let elements: Vec<_> = graph
            .children()
            .filter(Node::is_element)
            .map(|node| node.tag_name().name())
            .collect();
        assert_eq!(
            elements,
            [
                "varyColors",
                "ser",
                "ser",
                "dLbls",
                "firstSliceAng",
                "holeSize"
            ]
        );
        let after = read_chart(&saved, &theme)?;
        assert_eq!(after.data, before.data);
        assert_eq!(after.style, edited);
        let moved_label = style::edit(
            &after.style,
            after.kind,
            &after.data,
            r#"{"pointLabels":{"0":{"1":{"x":0.6,"y":0.3}}}}"#,
        )?;
        let relocated = read_chart(&write_style(saved, &moved_label, &theme)?, &theme)?;
        let group = &relocated.style.data_labels.series[&0];
        let point = &group.points[&1];
        assert_eq!(
            point.settings.percent.or(group.settings.percent),
            Some(true)
        );
        assert_eq!(point.settings.value, Some(false));
        assert_eq!(
            point.layout.as_ref().unwrap().bounds[..2],
            [Some(0.6), Some(0.3)]
        );
        assert_eq!(relocated.data, after.data);
        assert!(style::edit(&after.style, after.kind, &after.data, r#"{"gapWidth":100}"#).is_err());
        assert!(
            style::edit(
                &after.style,
                after.kind,
                &after.data,
                r#"{"firstSliceAngle":361}"#
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn radial_chart_conversion_retains_series_and_rejects_discarding_rings() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            kind: ChartKind::Pie,
            radial_options: serde_json::from_str(r#"{"firstSliceAngle":45,"explosion":12}"#)?,
            ..Default::default()
        }
        .model()?
        .model;
        let xml = author::chart_xml(&model)?;
        let original = read_chart(&xml, &theme)?;
        let mut patch = serde_json::Map::new();
        assert!(style::cli_property(&mut patch, "chartType", "doughnut")?);
        patch.insert("holeSize".into(), serde_json::json!(64));
        let target = style::edit(
            &original.style,
            original.kind,
            &original.data,
            &serde_json::to_string(&patch)?,
        )?;
        let converted = write_style(xml.clone(), &target, &theme)?;
        let ring = read_chart(&converted, &theme)?;
        assert_eq!(ring.kind, ChartKind::Doughnut);
        assert_eq!(ring.data, original.data);
        let radial = ring.style.radial.as_ref().unwrap();
        assert_eq!(radial.first_slice_angle, 45);
        assert_eq!(radial.hole_size, Some(64));
        assert_eq!(
            radial.explosions,
            original.style.radial.as_ref().unwrap().explosions
        );
        let pie_style = style::edit(
            &ring.style,
            ring.kind,
            &ring.data,
            r#"{"radialKind":"pie"}"#,
        )?;
        assert_eq!(write_style(converted, &pie_style, &theme)?, xml);

        let mut multi_ring = ring.data;
        multi_ring.series.push(multi_ring.series[0].clone());
        assert!(
            style::edit(
                &ring.style,
                ring.kind,
                &multi_ring,
                r#"{"radialKind":"pie"}"#,
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn radial_explosion_inherits_by_ring_and_leader_toggle_keeps_native_stroke() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            kind: ChartKind::Doughnut,
            ..Default::default()
        }
        .model()?
        .model;
        let source = author::chart_xml(&model)?;
        let before = read_chart(&source, &theme)?;
        let mut patch = serde_json::Map::new();
        for (key, value) in [
            ("explode", "22"),
            ("series2.point2.explosion", "0"),
            ("showLeaderLines", "true"),
        ] {
            assert!(style::cli_property(&mut patch, key, value)?);
        }
        let edited = style::edit(
            &before.style,
            before.kind,
            &before.data,
            &serde_json::to_string(&patch)?,
        )?;
        let saved = write_style(source, &edited, &theme)?;
        let style = read_chart(&saved, &theme)?.style;
        assert_eq!(style, edited);
        let ring = &style.radial.unwrap().explosions[1];
        assert_eq!(ring.series, 22);
        assert_eq!(ring.points[&1], 0);
        let line = r#"<c:leaderLines><c:spPr><a:ln w="19050"><a:solidFill><a:srgbClr val="235586"/></a:solidFill></a:ln></c:spPr></c:leaderLines>"#;
        let extension = r#"<c:extLst><c:ext uri="{CE6537A1-D6FC-4f65-9D91-7224C49458BB}" xmlns:c15="http://schemas.microsoft.com/office/drawing/2012/chart"><c15:showLeaderLines val="1"/></c:ext></c:extLst>"#;
        let saved = saved.replacen("</c:dLbls>", &format!("{line}{extension}</c:dLbls>"), 1);
        let before = read_chart(&saved, &theme)?;
        assert_eq!(
            before
                .style
                .data_labels
                .chart
                .leader_stroke
                .as_ref()
                .unwrap()
                .width,
            Some(2.)
        );
        let off = style::edit(
            &before.style,
            before.kind,
            &before.data,
            r#"{"leaderLines":false,"explosionEdits":{"1":{"1":null}}}"#,
        )?;
        let saved = write_style(saved, &off, &theme)?;
        assert!(saved.contains(line));
        assert!(saved.contains("chart\" val=\"0\"/>"));
        let after = read_chart(&saved, &theme)?;
        assert_eq!(after.style, off);
        assert_eq!(after.data, model.data);
        Ok(())
    }

    #[test]
    fn radar_value_axis_line_preserves_gridlines_and_series_data() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            kind: ChartKind::RadarMarker,
            ..Default::default()
        }
        .model()?
        .model;
        let source = author::chart_xml(&model)?;
        let base = read_chart(&source, &theme)?;
        let mut props = serde_json::Map::new();
        assert!(style::cli_property(
            &mut props,
            "valueAxisLine",
            "295781:3:dash"
        )?);
        let updated = style::edit(
            &base.style,
            base.kind,
            &base.data,
            &serde_json::to_string(&props)?,
        )?;
        let xml = write_style(source, &updated, &theme)?;
        let saved = read_chart(&xml, &theme)?;
        let outline = saved.style.axes.value_line.as_ref().unwrap();
        assert_eq!(outline.width, Some(38100));
        assert_eq!(
            outline.paint.as_ref().unwrap().color.as_deref(),
            Some("#295781")
        );
        assert_eq!(outline.dash, crate::document::LineDash::Dash);
        assert_eq!(
            saved.style.axes.category_line,
            base.style.axes.category_line
        );
        assert_eq!(saved.style.value_gridlines, base.style.value_gridlines);
        assert_eq!(saved.data, base.data);
        let next = style::edit(
            &saved.style,
            saved.kind,
            &saved.data,
            r#"{"valueAxisLine":"auto"}"#,
        )?;
        let read = read_chart(&write_style(xml, &next, &theme)?, &theme)?;
        assert!(read.style.axes.value_line.is_none());
        assert_eq!(read.style.value_gridlines, base.style.value_gridlines);
        Ok(())
    }

    #[test]
    fn radar_marker_border_edits_preserve_marker_fill_and_series_data() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            kind: ChartKind::RadarMarker,
            ..Default::default()
        }
        .model()?
        .model;
        let source = author::chart_xml(&model)?;
        let before = read_chart(&source, &theme)?;
        let mut options = serde_json::Map::new();
        style::cli_property(&mut options, "markerColor", "155833")?;
        style::cli_property(&mut options, "markerBorder", "AB3344:2.5:dash")?;
        let target = style::edit(
            &before.style,
            before.kind,
            &before.data,
            &serde_json::to_string(&options)?,
        )?;
        let xml = write_style(source, &target, &theme)?;
        let read = read_chart(&xml, &theme)?;
        let markers = &read.style.line_styles;
        for marker in markers {
            assert_eq!(marker.color.as_deref(), Some("#155833"));
            let outline = marker.marker_outline.as_ref().unwrap();
            assert_eq!(outline.width, Some(31750));
            assert_eq!(
                outline.paint.as_ref().unwrap().color.as_deref(),
                Some("#AB3344")
            );
            assert_eq!(outline.dash, crate::document::LineDash::Dash);
        }
        let edited = style::edit(
            &read.style,
            read.kind,
            &read.data,
            r#"{"seriesLineEdits":{"1":{"markerBorder":"auto"}}}"#,
        )?;
        let result = read_chart(&write_style(xml, &edited, &theme)?, &theme)?;
        assert!(result.style.line_styles[0].marker_outline.is_none());
        assert_eq!(
            result.style.line_styles[0].color.as_deref(),
            Some("#155833")
        );
        assert_eq!(&result.style.line_styles[1..], &markers[1..]);
        assert_eq!(result.data, before.data);
        Ok(())
    }

    #[test]
    fn line_markers_and_smoothing_preserve_native_marker_outline_and_series_data() -> Result<()> {
        let theme = SlideTheme::default();
        let mut model = ChartRequest {
            kind: ChartKind::LinePercentStacked,
            ..Default::default()
        }
        .model()?
        .model;
        let fill = crate::document::ChartFill::Paint(crate::document::Paint {
            color: Some("#AE2433".into()),
            opacity: 0.4,
            ..Default::default()
        });
        model.style.line_styles[0].marker_fill = Some(Box::new(fill.clone()));
        let source = author::chart_xml(&model)?.replacen(
            "</c:spPr></c:marker>",
            r#"<a:ln w="19050"><a:solidFill><a:srgbClr val="202020"/></a:solidFill></a:ln></c:spPr></c:marker>"#,
            1,
        );
        let before = read_chart(&source, &theme)?;
        assert_eq!(
            before.style.line_styles[0].marker_fill.as_deref(),
            Some(&fill)
        );
        let mut options = serde_json::Map::new();
        assert!(style::cli_property(
            &mut options,
            "markers",
            "triangle:8:AE2433"
        )?);
        assert!(style::cli_property(&mut options, "smooth", "true")?);
        let edited = style::edit(
            &before.style,
            before.kind,
            &before.data,
            &serde_json::to_string(&options)?,
        )?;
        let xml = write_style(source, &edited, &theme)?;
        assert!(xml.contains(
            r#"<a:ln w="19050"><a:solidFill><a:srgbClr val="202020"/></a:solidFill></a:ln>"#
        ));
        let read = read_chart(&xml, &theme)?;
        assert_eq!(read.style.line_styles[0].marker_fill, None);
        assert_eq!(read.data, before.data);
        assert_eq!(read.kind, before.kind);
        let imported_outline = before.style.line_styles[0].marker_outline.as_ref().unwrap();
        assert_eq!(imported_outline.width, Some(19050));
        assert_eq!(
            read.style.line_styles[0].marker_outline.as_ref(),
            Some(imported_outline)
        );
        let authored = author::chart_xml(&read)?;
        assert_eq!(
            read_chart(&authored, &theme)?.style.line_styles[0]
                .marker_outline
                .as_ref(),
            Some(imported_outline)
        );
        for line in &read.style.line_styles {
            assert_eq!(
                (
                    line.symbol.as_str(),
                    line.size,
                    line.color.as_deref(),
                    line.smooth
                ),
                ("triangle", 8, Some("#AE2433"), true)
            );
        }
        let hidden = style::edit(
            &read.style,
            read.kind,
            &read.data,
            r#"{"showMarkers":false}"#,
        )?;
        let rewritten = write_style(xml, &hidden, &theme)?;
        assert!(
            read_chart(&rewritten, &theme)?
                .style
                .line_styles
                .iter()
                .all(|line| line.symbol == "none")
        );
        assert!(
            style::edit(
                &read.style,
                read.kind,
                &read.data,
                r#"{"marker":{"symbol":"star","size":1}}"#
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn data_label_edits_preserve_existing_series_flags_and_custom_point_xml() -> Result<()> {
        let group = r#"<c:dLbls xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
            <c:dLbl><c:idx val="0"/><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>验收</a:t></a:r></a:p></c:rich></c:tx>
            <c:extLst><c:ext uri="native-label"/></c:extLst></c:dLbl>
            <c:txPr><a:bodyPr/><a:p><a:pPr><a:defRPr i="1"><a:latin typeface="Arial"/></a:defRPr></a:pPr></a:p></c:txPr>
            <c:showVal val="1"/><c:showSerName val="0"/></c:dLbls>"#;
        let source = COLUMN.replacen("<c:cat>", &format!("{group}<c:cat>"), 1);
        let theme = SlideTheme::default();
        let before = read_chart(&source, &theme)?;
        let edited = style::edit(
            &before.style,
            before.kind,
            &before.data,
            r##"{
            "dataLabels":["series","category","value"], "labelPos":"insideEnd",
            "labelFont":{"size":1200,"bold":true,"color":"#235E97"},"labelSeparator":" / & "
        }"##,
        )?;
        let xml = write_style(source, &edited, &theme)?;
        for native in [
            "<a:t>验收</a:t>",
            r#"<c:ext uri="native-label"/>"#,
            r#"<a:latin typeface="Arial"/>"#,
            r#"i="1""#,
        ] {
            assert!(xml.contains(native));
        }
        let after = read_chart(&xml, &theme)?;
        assert_eq!(before.data, after.data);
        assert_eq!(after.style.data_labels.chart.settings.series, Some(true));
        assert_eq!(
            after.style.data_labels.series[&0]
                .settings
                .font
                .face
                .as_deref(),
            Some("Arial")
        );
        assert_eq!(
            after.style.data_labels.series[&0].settings.series,
            Some(false)
        );
        assert_eq!(
            after.style.data_labels.series[&0].points[&0]
                .text
                .as_deref(),
            Some("验收")
        );
        let renamed = style::edit(
            &after.style,
            after.kind,
            &after.data,
            r#"{"labelFont":{"face":"Courier New"}}"#,
        )?;
        let xml = write_style(xml, &renamed, &theme)?;
        assert!(xml.contains(r#"i="1""#));
        let after = read_chart(&xml, &theme)?;
        assert_eq!(
            after.style.data_labels.chart.settings.font.face.as_deref(),
            Some("Courier New")
        );
        assert_eq!(
            after.style.data_labels.series[&0]
                .settings
                .font
                .face
                .as_deref(),
            Some("Courier New")
        );
        let hidden = style::edit(
            &after.style,
            after.kind,
            &after.data,
            r#"{"dataLabels":[],"labelPos":null,"labelFont":{"face":null}}"#,
        )?;
        let hidden = read_chart(&write_style(xml, &hidden, &theme)?, &theme)?;
        assert_eq!(hidden.style.data_labels.series[&0].settings.font.face, None);
        assert!(!hidden.style.data_labels.chart.settings.value.unwrap());
        assert!(hidden.style.data_labels.series[&0].settings.value.unwrap());
        assert!(
            hidden.style.data_labels.series[&0]
                .settings
                .position
                .is_none()
        );
        Ok(())
    }

    #[test]
    fn chart_label_box_updates_keep_native_series_and_point_paint() -> Result<()> {
        let group = r#"<c:dLbls xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
            <c:dLbl><c:idx val="0"/><c:spPr><a:noFill/></c:spPr><c:showVal val="1"/></c:dLbl>
            <c:spPr><a:solidFill><a:srgbClr val="FEDCBA"/></a:solidFill><a:effectLst/></c:spPr>
            <c:showVal val="1"/></c:dLbls>"#;
        let source = COLUMN.replacen("<c:cat>", &format!("{group}<c:cat>"), 1);
        let theme = SlideTheme::default();
        let before = read_chart(&source, &theme)?;
        let mut patch = serde_json::Map::new();
        assert!(style::cli_property(&mut patch, "labelFill", "#225588")?);
        assert!(style::cli_property(
            &mut patch,
            "labelBorder",
            "112233:1.5:dash"
        )?);
        assert!(style::cli_property(
            &mut patch,
            "labelFont",
            "12:#123456:true"
        )?);
        let edited = style::edit(
            &before.style,
            before.kind,
            &before.data,
            &serde_json::to_string(&patch)?,
        )?;
        let saved = write_style(source, &edited, &theme)?;
        assert!(saved.contains(
            r#"<c:spPr><a:solidFill><a:srgbClr val="FEDCBA"/></a:solidFill><a:effectLst/></c:spPr>"#
        ));
        let doc = Document::parse(&saved)?;
        let graph = doc
            .descendants()
            .find(|node| node.has_tag_name((C, "barChart")))
            .unwrap();
        let labels_node = child(graph, "dLbls").unwrap();
        assert!(
            child(labels_node, "spPr").unwrap().range().start
                < child(labels_node, "txPr").unwrap().range().start
        );
        let after = read_chart(&saved, &theme)?;
        assert_eq!(before.data, after.data);
        let labels = &after.style.data_labels;
        assert_eq!(
            labels.series[&0].settings.fill,
            before.style.data_labels.series[&0].settings.fill
        );
        assert_eq!(
            labels.series[&0].points,
            before.style.data_labels.series[&0].points
        );
        assert_eq!(
            labels.chart.settings.fill,
            edited.data_labels.chart.settings.fill
        );
        assert_eq!(
            labels.chart.settings.border.as_ref().unwrap().width,
            Some(19050)
        );
        let cleared = style::edit(
            &after.style,
            after.kind,
            &after.data,
            r#"{"labelFill":"auto","labelBorder":"auto"}"#,
        )?;
        let after = read_chart(&write_style(saved, &cleared, &theme)?, &theme)?;
        assert!(after.style.data_labels.chart.settings.fill.is_none());
        assert!(after.style.data_labels.chart.settings.border.is_none());
        assert_eq!(after.style.data_labels.series, edited.data_labels.series);
        Ok(())
    }

    #[test]
    fn chart_label_format_preserves_raw_values_and_separate_source_formats() -> Result<()> {
        let source = COLUMN
            .replace(
                "<c:chart><c:plotArea>",
                r#"<c:date1904 val="1"/><c:chart><c:plotArea>"#,
            )
            .replace(
                "<c:formatCode>0.00</c:formatCode>",
                "<c:formatCode>0.0%</c:formatCode>",
            )
            .replace(
                r#"<c:pt idx="1"><c:v>8</c:v>"#,
                r#"<c:pt idx="1" formatCode="0.000"><c:v>8</c:v>"#,
            );
        let theme = SlideTheme::default();
        let before = read_chart(&source, &theme)?;
        assert_eq!(before.source_formats[&0].code.as_deref(), Some("0.0%"));
        assert_eq!(before.source_formats[&0].points[&1], "0.000");
        assert!(before.date_1904);
        let mut patch = serde_json::Map::new();
        assert!(style::cli_property(
            &mut patch,
            "dataLabels.numFmt",
            r#""A&B "0.00"#
        )?);
        let style_json = serde_json::to_string(&patch)?;
        let target = style::edit(&before.style, before.kind, &before.data, &style_json)?;
        let saved = write_style(source, &target, &theme)?;
        assert!(saved.contains(r#"formatCode="&quot;A&amp;B &quot;0.00" sourceLinked="0""#));
        let after = read_chart(&saved, &theme)?;
        assert_eq!(after.source_formats, before.source_formats);
        assert_eq!(after.data, before.data);
        let mut link = serde_json::Map::new();
        style::cli_property(&mut link, "dataLabels.numFmt", "source")?;
        let linked = style::edit(
            &after.style,
            after.kind,
            &after.data,
            &serde_json::to_string(&link)?,
        )?;
        assert!(write_style(saved, &linked, &theme)?.contains(r#"sourceLinked="1""#));
        Ok(())
    }

    #[test]
    fn chart_label_separator_preserves_empty_and_line_breaks_at_each_scope() -> Result<()> {
        let theme = SlideTheme::default();
        let before = read_chart(COLUMN, &theme)?;
        let mut patch = serde_json::Map::new();
        style::cli_property(&mut patch, "dataLabels.separator", " | ")?;
        style::cli_property(&mut patch, "dataLabel1.separator", "\r\n")?;
        patch.insert(
            "seriesLabelEdits".into(),
            serde_json::json!({"1":{"labelSeparator":""}}),
        );
        let target = style::edit(
            &before.style,
            before.kind,
            &before.data,
            &serde_json::to_string(&patch)?,
        )?;
        let xml = write_style(COLUMN.to_owned(), &target, &theme)?;
        assert!(xml.contains("&#13;\n</c:separator>"));
        let parsed = read_chart(&xml, &theme)?;
        let labels = &parsed.style.data_labels;
        assert_eq!(labels.chart.settings.separator.as_deref(), Some(" | "));
        assert_eq!(labels.series[&0].settings.separator.as_deref(), Some(""));
        assert_eq!(
            labels.series[&0].points[&0].settings.separator.as_deref(),
            Some("\r\n")
        );
        patch.clear();
        style::cli_property(&mut patch, "dataLabel1.separatorMode", "inherit")?;
        patch.insert(
            "seriesLabelEdits".into(),
            serde_json::json!({"1":{"labelSeparator":null}}),
        );
        let target = style::edit(
            &parsed.style,
            parsed.kind,
            &parsed.data,
            &serde_json::to_string(&patch)?,
        )?;
        let parsed = read_chart(&write_style(xml, &target, &theme)?, &theme)?;
        let labels = &parsed.style.data_labels;
        assert_eq!(labels.chart.settings.separator.as_deref(), Some(" | "));
        assert_eq!(labels.series[&0].settings.separator, None);
        assert_eq!(labels.series[&0].points[&0].settings.separator, None);
        assert_eq!(parsed.data, before.data);
        Ok(())
    }

    #[test]
    fn chart_label_format_changes_preserve_series_and_point_overrides() -> Result<()> {
        let theme = SlideTheme::default();
        let before = read_chart(COLUMN, &theme)?;
        let custom = style::edit(
            &before.style,
            before.kind,
            &before.data,
            r#"{"labelNumberFormat":{"code":"0.0","sourceLinked":false},
                "seriesLabelEdits":{"1":{"labelNumberFormat":{"code":"0.00","sourceLinked":false}}}}"#,
        )?;
        let xml = write_style(COLUMN.to_owned(), &custom, &theme)?;
        let first = read_chart(&xml, &theme)?;
        let next = style::edit(
            &first.style,
            first.kind,
            &first.data,
            r#"{"labelNumberFormat":{"code":"0.0%","sourceLinked":false}}"#,
        )?;
        let xml = write_style(xml, &next, &theme)?;
        let second = read_chart(&xml, &theme)?;
        let labels = &second.style.data_labels;
        assert_eq!(
            labels.chart.settings.number_format.as_ref().unwrap().code,
            "0.0%"
        );
        assert_eq!(labels.series[&0].settings.value, Some(false));
        assert_eq!(
            labels.series[&0]
                .settings
                .number_format
                .as_ref()
                .unwrap()
                .code,
            "0.00"
        );
        let inherited = style::edit(
            &second.style,
            second.kind,
            &second.data,
            r#"{"seriesLabelEdits":{"1":{"labelNumberFormat":null}}}"#,
        )?;
        let result = read_chart(&write_style(xml, &inherited, &theme)?, &theme)?;
        assert!(
            result.style.data_labels.series[&0]
                .settings
                .number_format
                .is_none()
        );
        assert_eq!(result.data, before.data);
        assert_eq!(result.source_formats, before.source_formats);
        Ok(())
    }

    #[test]
    fn point_label_edits_keep_native_label_runs_and_adjust_only_the_addressed_category()
    -> Result<()> {
        let theme = SlideTheme::default();
        let labels = r#"<c:dLbls xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:dLbl>
          <c:idx val="0"/><c:tx><c:rich><a:bodyPr lIns="38100" anchor="ctr"/><a:p><a:r><a:rPr i="1"/><a:t>原始</a:t></a:r></a:p></c:rich></c:tx>
          <c:extLst><c:ext uri="native-label"/></c:extLst></c:dLbl><c:showVal val="1"/></c:dLbls>"#;
        let source = COLUMN.replace("<c:cat>", &format!("{labels}<c:cat>"));
        let base = read_chart(&source, &theme)?;
        let mut options = serde_json::Map::new();
        assert!(style::cli_property(
            &mut options,
            "dataLabel1.text",
            "已复核 & 确认"
        )?);
        assert!(style::cli_property(&mut options, "dataLabel1.x", "0.3")?);
        assert!(style::cli_property(
            &mut options,
            "dataLabel1.numFmt",
            "0.0%"
        )?);
        assert!(style::cli_property(
            &mut options,
            "series1.dataLabel2.numFmt",
            "source"
        )?);
        assert!(style::cli_property(
            &mut options,
            "series1.dataLabel2.position",
            "insideEnd"
        )?);
        let target = style::edit(
            &base.style,
            base.kind,
            &base.data,
            &serde_json::to_string(&options)?,
        )?;
        let xml = write_style(source, &target, &theme)?;
        assert!(xml.contains(r#"<a:rPr i="1"/><a:t>已复核 &amp; 确认</a:t>"#));
        assert!(xml.contains(r#"<c:ext uri="native-label"/>"#));
        let after = read_chart(&xml, &theme)?;
        assert_eq!(after.data, base.data);
        let points = &after.style.data_labels.series[&0].points;
        let text_box = points[&0].text_box.as_ref().unwrap();
        assert_eq!(text_box.insets[0], 4.);
        assert_eq!(text_box.anchor, crate::document::TextBodyAnchor::Center);
        assert_eq!(points[&0].layout.as_ref().unwrap().bounds[0], Some(0.3));
        assert_eq!(points[&1].settings.position.as_deref(), Some("inEnd"));
        let format = points[&0].settings.number_format.as_ref().unwrap();
        assert_eq!(format.code, "0.0%");
        assert!(!format.source_linked);
        assert!(
            points[&1]
                .settings
                .number_format
                .as_ref()
                .unwrap()
                .source_linked
        );
        assert_eq!(after.source_formats, base.source_formats);
        let mut inherited = serde_json::Map::new();
        assert!(style::cli_property(
            &mut inherited,
            "dataLabel1.numFmt",
            "inherit"
        )?);
        assert_eq!(
            inherited["pointLabels"]["0"]["0"]["numFmt"],
            serde_json::Value::Null
        );
        let cleared = style::edit(
            &after.style,
            after.kind,
            &after.data,
            r#"{"pointLabels":{"0":{"0":{"text":null,"x":null,"numFmt":null}}}}"#,
        )?;
        let cleared_xml = write_style(xml, &cleared, &theme)?;
        assert!(cleared_xml.contains(r#"<c:ext uri="native-label"/>"#));
        let reread = read_chart(&cleared_xml, &theme)?;
        let points = &reread.style.data_labels.series[&0].points;
        assert!(points[&0].text_box.is_none());
        assert!(points[&0].settings.number_format.is_none());
        assert!(
            points[&1]
                .settings
                .number_format
                .as_ref()
                .unwrap()
                .source_linked
        );
        assert!(
            reread.style.data_labels.series[&0].points[&0]
                .text
                .is_none()
        );
        assert!(
            reread.style.data_labels.series[&0].points[&0]
                .layout
                .is_none()
        );
        assert!(
            style::edit(
                &base.style,
                base.kind,
                &base.data,
                r#"{"pointLabels":{"0":{"99":{"text":"无效"}}}}"#
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn axis_titles_use_chart_axis_ids_and_preserve_native_title_formatting() -> Result<()> {
        let theme = SlideTheme::default();
        let model = ChartRequest {
            kind: ChartKind::BarPercentStacked,
            ..Default::default()
        }
        .model()?
        .model;
        let source = author::chart_xml(&model)?.replace(
            r#"<c:valAx><c:axId val="101"/>"#,
            concat!(
                r#"<c:valAx><c:axId val="999"/><c:title><c:tx><c:rich><a:p><a:r><a:t>其他数值轴</a:t></a:r></a:p></c:rich></c:tx></c:title></c:valAx>"#,
                r#"<c:valAx><c:axId val="101"/>"#
            ),
        ).replace(
            r#"<c:numFmt xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" formatCode="0%" sourceLinked="0"/>"#,
            concat!(
                r#"<c:title><c:tx><c:rich><a:bodyPr rot="-5400000"/><a:p><a:r><a:rPr i="1"/><a:t>原始值</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="1"/></c:title>"#,
                r#"<c:numFmt formatCode="0%" sourceLinked="0"/>"#
            ),
        );
        let before = read_chart(&source, &theme)?;
        assert_eq!(before.style.axes.value_title, "原始值");
        let mut options = serde_json::Map::new();
        assert!(style::cli_property(&mut options, "hTitle", "交付\n阶段")?);
        assert!(style::cli_property(&mut options, "vTitle", "完成 & 确认")?);
        assert!(style::cli_property(
            &mut options,
            "axisNumberFormat",
            r#""量 "0.0%"#
        )?);
        let modified = style::edit(
            &before.style,
            before.kind,
            &before.data,
            &serde_json::to_string(&options)?,
        )?;
        let xml = write_style(source, &modified, &theme)?;
        assert!(xml.contains("其他数值轴"));
        assert!(xml.contains(r#"<a:rPr i="1"/><a:t>完成 &amp; 确认</a:t>"#));
        assert!(xml.contains(r#"<c:overlay val="1"/>"#));
        assert!(xml.contains(r#"formatCode="&quot;量 &quot;0.0%" sourceLinked="0""#));
        assert_eq!(read_chart(&xml, &theme)?.data, before.data);
        let cleared = style::edit(
            &modified,
            before.kind,
            &before.data,
            r#"{"categoryAxisTitle":"","axisNumberFormat":null}"#,
        )?;
        let restored = write_style(xml, &cleared, &theme)?;
        assert!(restored.contains(r#"formatCode="0%" sourceLinked="0""#));
        let reread = read_chart(&restored, &theme)?;
        assert!(reread.style.axes.category_title.is_empty());
        assert_eq!(reread.style.axes.value_title, "完成 & 确认");
        Ok(())
    }

    #[test]
    fn style_edits_keep_series_data_and_unrelated_native_properties() -> Result<()> {
        let source = COLUMN.replace("<c:cat>", r#"<c:spPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
            <a:solidFill><a:srgbClr val="326496"/></a:solidFill><a:ln w="19050"><a:prstDash val="dash"/></a:ln>
            </c:spPr><c:cat>"#);
        let theme = SlideTheme::default();
        let chart = read_chart(&source, &theme)?;
        let target = style::edit(
            &chart.style,
            chart.kind,
            &chart.data,
            r##"{"title":"验收 & 交付","legend":"top","hiddenLegendEntries":[0],
            "axisMin":-4,"axisMax":24,"majorUnit":4,"gridlines":false,"gapWidth":75,"colors":["#7E5AAF"]}"##,
        )?;
        let updated = write_style(source.clone(), &target, &theme)?;
        assert_eq!(read_chart(&updated, &theme)?.data, chart.data);
        let document = Document::parse(&updated)?;
        let entry = named(document.root(), "legendEntry").context("缺少原生图例条目")?;
        assert_eq!(legend_index(entry), Some(7));
        assert!(child(entry, "delete").is_some_and(chart_bool));
        assert!(
            style::edit(
                &target,
                chart.kind,
                &chart.data,
                r#"{"hiddenLegendEntries":[99]}"#
            )
            .is_err()
        );
        for fragment in [
            "<c:v>10.00</c:v>",
            r#"<c:idx val="7"/>"#,
            r#"<a:ln w="19050"><a:prstDash val="dash"/></a:ln>"#,
            r#"<c:ext uri="native-style"/>"#,
        ] {
            assert!(updated.contains(fragment));
        }
        let cleared = style::edit(
            &target,
            chart.kind,
            &chart.data,
            r#"{"title":"","legend":null,
            "bounds":[null,null],"majorUnit":null,"gridlines":true}"#,
        )?;
        let cleared_xml = write_style(updated, &cleared, &theme)?;
        assert!(cleared_xml.contains(r#"val="1""#));
        assert!(!cleared_xml.contains("<c:title") && !cleared_xml.contains("<c:legend"));
        assert_eq!(read_chart(&cleared_xml, &theme)?.style, cleared);
        assert!(style::edit(&target, chart.kind, &chart.data, r#"{"axisMin":25}"#).is_err());
        Ok(())
    }

    #[test]
    fn chart_data_patch_preserves_range_and_unrelated_native_xml() -> Result<()> {
        let theme = SlideTheme::default();
        let before = read_chart(COLUMN, &theme)?;
        assert!(before.can_edit_data);
        let wrong = ChartEdit {
            series: [(1, cli_series("计划:10")?)].into(),
            ..Default::default()
        };
        assert!(wrong.apply(&before.data).is_err());
        let change = ChartEdit {
            categories: Some(vec!["调研".into(), "验收 & 收尾".into()]),
            series: [(1, cli_series("已交付:10,-12.5")?)].into(),
            ..Default::default()
        };
        let next = change.apply(&before.data)?;
        let plan = plan_data(COLUMN, &next)?;
        assert!(plan.cells.is_empty());
        let saved = plan.edits.write(COLUMN.into());
        let reread = read_chart(&saved, &theme)?;
        assert_eq!(reread.data, next);
        for original in [
            "<c:v>10.00</c:v>",
            r#"<c:idx val="7"/>"#,
            r#"<c:gapWidth val="120"/>"#,
            r#"<c:ext uri="native-style"/>"#,
            "<c:formatCode>0.00</c:formatCode>",
        ] {
            assert!(saved.contains(original));
        }
        let linked = COLUMN
            .replace(
                "<c:numLit>",
                "<c:numRef><c:f>Sheet1!$B$2:$B$3</c:f><c:numCache>",
            )
            .replace("</c:numLit>", "</c:numCache></c:numRef>");
        let linked_chart = read_chart(&linked, &theme)?;
        assert!(!linked_chart.can_edit_data);
        assert_eq!(linked_chart.data, before.data);
        assert!(!plan_data(&linked, &next)?.cells.is_empty());
        Ok(())
    }
}
