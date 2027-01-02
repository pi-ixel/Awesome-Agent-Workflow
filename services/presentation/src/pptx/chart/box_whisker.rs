use super::{
    Assignments, CellValue, ChartEdit, ChartRequest, DataPlan, Node, SlideTheme, XmlEdits,
    chart_ex, statistical, style, workbook,
};
use crate::document::{
    Chart, ChartBoxSeries, ChartBoxWhisker, ChartData, ChartKind, ChartQuartileMethod, ChartSeries,
    ChartStyle,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::fmt::Write;

const CX: &str = chart_ex::CX;
use chart_ex::{area_fill, cache, child, escape, formulas, replace, update_level};

fn graph<'a, 'i>(space: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    child(child(space, "chart")?, "plotArea")
}

pub(super) fn is_box(space: Node<'_, '_>) -> bool {
    graph(space)
        .and_then(|plot| child(plot, "plotAreaRegion"))
        .and_then(|region| child(region, "series"))
        .is_some_and(|series| series.attribute("layoutId") == Some("boxWhisker"))
}

#[derive(Clone, Copy)]
struct Source<'a, 'i> {
    series: Node<'a, 'i>,
    numeric: Node<'a, 'i>,
    category: Option<Node<'a, 'i>>,
}

impl<'a, 'i> Source<'a, 'i> {
    fn name(self) -> Option<Node<'a, 'i>> {
        child(self.series, "tx").and_then(|tx| child(tx, "txData"))
    }
}

fn sources<'a, 'i>(space: Node<'a, 'i>) -> Result<Vec<Source<'a, 'i>>> {
    let container = child(space, "chartData").context("箱线图缺少数据")?;
    let region = graph(space)
        .and_then(|plot| child(plot, "plotAreaRegion"))
        .context("箱线图缺少绘图区")?;
    region
        .children()
        .filter(|node| node.has_tag_name((CX, "series")))
        .map(|series| {
            ensure!(
                series.attribute("layoutId") == Some("boxWhisker"),
                "箱线图包含其他图表类型"
            );
            let id = child(series, "dataId")
                .and_then(|id| id.attribute("val"))
                .context("箱线图系列缺少数据 ID")?;
            let data = container
                .children()
                .find(|node| node.has_tag_name((CX, "data")) && node.attribute("id") == Some(id))
                .context("箱线图找不到系列数据")?;
            let dim = |tag, kind| {
                data.children().find(|node| {
                    node.has_tag_name((CX, tag)) && node.attribute("type") == Some(kind)
                })
            };
            Ok(Source {
                series,
                numeric: dim("numDim", "val").context("箱线图缺少样本缓存")?,
                category: dim("strDim", "cat"),
            })
        })
        .collect()
}

fn has_distinct_samples(links: &[Source<'_, '_>]) -> bool {
    links.iter().enumerate().all(|(index, source)| {
        links[..index]
            .iter()
            .all(|previous| previous.numeric != source.numeric)
    })
}

pub(super) fn defaults(series: usize, sample_count: usize, grouped: bool) -> ChartBoxWhisker {
    let options = ChartBoxSeries {
        sample_count,
        grouped,
        quartile_method: ChartQuartileMethod::Exclusive,
        mean_line: false,
        mean_marker: true,
        nonoutliers: false,
        outliers: true,
        outline: None,
    };
    ChartBoxWhisker {
        series: vec![options; series],
        grouped,
        gap_width: 1.,
        category_labels: true,
        value_labels: true,
    }
}

fn group_labels(source: Node<'_, '_>) -> Result<Vec<String>> {
    ensure!(
        source
            .children()
            .filter(|node| node.has_tag_name((CX, "lvl")))
            .count()
            == 1,
        "暂未呈现多级箱线图类别"
    );
    Ok(cache(source)?
        .into_iter()
        .map(|point| point.and_then(|node| node.text()).unwrap_or("").to_owned())
        .collect())
}

fn shared_categories(left: Option<Node<'_, '_>>, right: Node<'_, '_>) -> Result<bool> {
    let Some(left) = left else {
        return Ok(false);
    };
    Ok(formulas(left) == formulas(right) && group_labels(left)? == group_labels(right)?)
}

pub(super) fn read(space: Node<'_, '_>, theme: &SlideTheme) -> Result<Chart> {
    let links = sources(space)?;
    let first = links.first().context("箱线图缺少样本系列")?;
    let plot = graph(space).context("箱线图缺少绘图区")?;
    let graph = plot.parent().context("箱线图缺少图表")?;
    let mut series = Vec::with_capacity(links.len());
    let mut counts = Vec::with_capacity(links.len());
    for link in &links {
        let values = cache(link.numeric)?
            .into_iter()
            .map(chart_ex::value)
            .collect::<Result<Vec<_>>>()?;
        counts.push(values.len());
        let name = link
            .name()
            .and_then(|node| child(node, "v"))
            .and_then(|node| node.text())
            .unwrap_or("")
            .to_owned();
        series.push(ChartSeries { name, values });
    }
    let count = *counts.iter().max().context("箱线图缺少样本")?;
    let mut categories = if let Some(source) = first.category {
        group_labels(source)?
    } else {
        super::implicit_categories(count).collect()
    };
    ensure!(categories.len() <= count, "箱线图类别超出样本范围");
    categories.resize(count, String::new());
    for series in &mut series {
        series.values.resize(count, None);
    }
    let mut chart = ChartRequest {
        kind: ChartKind::BoxWhisker,
        data: ChartEdit {
            categories: Some(categories),
            data: Some(series),
            ..Default::default()
        },
        ..Default::default()
    }
    .model()?
    .model;
    chart.implicit_categories = first.category.is_none();
    chart.can_edit_data = has_distinct_samples(&links)
        && child(space, "chartData")
            .and_then(|node| child(node, "externalData"))
            .is_none()
        && links
            .iter()
            .copied()
            .flat_map(|link| {
                std::iter::once(link.numeric)
                    .chain(link.category)
                    .chain(link.name())
            })
            .all(|source| child(source, "f").is_none());
    chart_ex::read_title(graph, chart.kind, &mut chart.style);
    chart_ex::read_labels(&mut chart.style, first.series, chart.kind);
    chart_ex::read_legend(&mut chart.style, graph);
    chart.style.chart_fill = area_fill(space, theme);
    chart.style.plot_fill = area_fill(plot, theme);
    let mut box_model = defaults(links.len(), count, first.category.is_some());
    (box_model.category_labels, box_model.value_labels) =
        statistical::read_axes(&mut chart.style, plot);
    box_model.gap_width = statistical::number(
        statistical::axis(plot, "catScaling", "0").and_then(|axis| child(axis, "catScaling")),
        "gapWidth",
    )
    .unwrap_or(1.);
    for (index, (link, model)) in links.iter().zip(&mut box_model.series).enumerate() {
        model.sample_count = counts[index];
        model.grouped = link.category.is_some();
        if let Some(category) = link.category
            && !shared_categories(first.category, category)?
        {
            chart
                .data
                .box_category_series
                .insert(index, group_labels(category)?);
        }
        if let Some(fill) = area_fill(link.series, theme) {
            chart.style.colors[index] = style::series_palette_color(&fill);
            chart.style.series_fills.insert(index, fill);
        }
        model.outline = child(link.series, "spPr")
            .and_then(|node| style::drawing(node, "ln"))
            .map(|line| crate::pptx::text_outline::read(line, theme, true));
        let layout = child(link.series, "layoutPr");
        if let Some(visibility) = layout.and_then(|node| child(node, "visibility")) {
            for (key, flag) in [
                ("meanLine", &mut model.mean_line),
                ("meanMarker", &mut model.mean_marker),
                ("nonoutliers", &mut model.nonoutliers),
                ("outliers", &mut model.outliers),
            ] {
                if let Some(value) = visibility.attribute(key) {
                    *flag = matches!(value, "1" | "true");
                }
            }
        }
        if layout
            .and_then(|node| child(node, "statistics"))
            .and_then(|node| node.attribute("quartileMethod"))
            == Some("inclusive")
        {
            model.quartile_method = ChartQuartileMethod::Inclusive;
        }
    }
    chart.style.box_whisker = Some(Box::new(box_model));
    Ok(chart)
}

fn typed_level(
    (edits, cells): (&mut XmlEdits, &mut Assignments),
    xml: &str,
    dimension: Node<'_, '_>,
    next: &[Option<f64>],
) -> Result<()> {
    let points = cache(dimension)?;
    let previous = points
        .iter()
        .copied()
        .map(chart_ex::value)
        .collect::<Result<Vec<_>>>()?;
    update_level(
        edits,
        xml,
        child(dimension, "lvl").context("箱线图缺少样本缓存")?,
        &points,
        &previous,
        next,
    )?;
    if let Some(formula) = formulas(dimension) {
        workbook::assign(
            cells,
            formula,
            previous
                .into_iter()
                .zip(next.iter().copied())
                .map(|(old, new)| (CellValue::Number(old), CellValue::Number(new)))
                .collect(),
        )?;
    }
    Ok(())
}

pub(super) fn plan_data(xml: &str, root: Node<'_, '_>, data: &ChartData) -> Result<DataPlan> {
    let links = sources(root)?;
    ensure!(has_distinct_samples(&links), "箱线图系列共用样本缓存");
    let first = links.first().context("箱线图缺少样本系列")?;
    let mut counts = Vec::with_capacity(links.len());
    for link in &links {
        counts.push(cache(link.numeric)?.len());
    }
    let total = *counts.iter().max().context("箱线图缺少样本系列")?;
    super::validate_data(data, total, links.len())?;
    let mut edits = XmlEdits::default();
    let mut cells = Assignments::new();
    let mut independent = 0;
    if first.category.is_none() {
        ensure!(
            data.categories
                .iter()
                .cloned()
                .eq(super::implicit_categories(total)),
            "箱线图没有共用类别来源"
        );
    } else if let Some(category) = first.category {
        let count = cache(category)?.len();
        ensure!(
            data.categories[count..].iter().all(String::is_empty),
            "箱线图类别超出原始工作表范围"
        );
    }
    for (index, (link, series)) in links.iter().copied().zip(&data.series).enumerate() {
        let (values, padding) = series.values.split_at(counts[index]);
        ensure!(
            padding.iter().all(Option::is_none),
            "箱线图样本超出原始工作表范围"
        );
        typed_level((&mut edits, &mut cells), xml, link.numeric, values)?;
        if let Some(category) = link.category {
            let points = cache(category)?;
            let previous: Vec<_> = points
                .iter()
                .map(|point| point.and_then(|node| node.text()).map(str::to_owned))
                .collect();
            let next = if shared_categories(first.category, category)? {
                ensure!(
                    data.categories.len() >= previous.len(),
                    "箱线图共用类别超出样本范围"
                );
                &data.categories[..previous.len()]
            } else {
                independent += 1;
                data.box_category_series
                    .get(&index)
                    .context("箱线图缺少独立类别来源")?
            };
            let next: Vec<_> = previous
                .iter()
                .zip(next)
                .map(|(old, label)| (old.is_some() || !label.is_empty()).then(|| label.clone()))
                .collect();
            update_level(
                &mut edits,
                xml,
                child(category, "lvl").context("箱线图缺少类别缓存")?,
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
        if let Some(text) = link.name() {
            let name = child(text, "v").context("箱线图缺少系列名称")?;
            super::set_cache_text(&mut edits, xml, name, &series.name)?;
            if let Some(formula) = formulas(text) {
                workbook::assign(
                    &mut cells,
                    formula,
                    vec![(
                        CellValue::Text(name.text().unwrap_or("").into()),
                        CellValue::Text(series.name.clone()),
                    )],
                )?;
            }
        } else if !series.name.is_empty() {
            ensure!(child(link.series, "tx").is_none(), "暂未编辑此系列名称来源");
            edits.insert_before(
                xml,
                link.series,
                link.series.first_element_child(),
                chart_ex::series_markup(&series.name, None),
            )?;
        }
    }
    ensure!(
        independent == data.box_category_series.len(),
        "箱线图类别来源数量不匹配"
    );
    Ok(DataPlan {
        edits,
        cells,
        style_sources: Default::default(),
    })
}

fn visibility(series: &ChartBoxSeries) -> [(&'static str, bool); 4] {
    [
        ("meanLine", series.mean_line),
        ("meanMarker", series.mean_marker),
        ("nonoutliers", series.nonoutliers),
        ("outliers", series.outliers),
    ]
}

fn quartile(series: &ChartBoxSeries) -> &'static str {
    match series.quartile_method {
        ChartQuartileMethod::Inclusive => "inclusive",
        ChartQuartileMethod::Exclusive => "exclusive",
    }
}

fn layout(series: &ChartBoxSeries) -> String {
    let attrs: String = visibility(series)
        .into_iter()
        .map(|(key, value)| format!(r#" {key}="{}""#, u8::from(value)))
        .collect();
    let quartile = quartile(series);
    format!(
        r#"<cx:layoutPr xmlns:cx="{CX}"><cx:visibility{attrs}/><cx:statistics quartileMethod="{quartile}"/></cx:layoutPr>"#
    )
}

fn series_properties(
    fill: Option<&crate::document::ChartFill>,
    series: &ChartBoxSeries,
) -> Result<String> {
    let fill = fill.map(style::fill_markup).unwrap_or_default();
    let line = series
        .outline
        .as_ref()
        .map(style::gridlines::line_xml)
        .transpose()?
        .unwrap_or_default();
    Ok(if fill.is_empty() && line.is_empty() {
        String::new()
    } else {
        format!(r#"<cx:spPr xmlns:cx="{CX}">{fill}{line}</cx:spPr>"#)
    })
}

pub(super) fn author(chart: &Chart) -> Result<String> {
    let style = &chart.style;
    let model = style.box_whisker.as_ref().context("缺少箱线图设置")?;
    let count = chart.data.categories.len();
    let end = count + 1;
    let mut categories = String::new();
    if model.grouped {
        write!(
            categories,
            r#"<cx:strDim type="cat"><cx:f>Sheet1!$A$2:$A${end}</cx:f><cx:lvl ptCount="{count}">"#
        )?;
        for (index, label) in chart.data.categories.iter().enumerate() {
            write!(
                categories,
                r#"<cx:pt idx="{index}">{}</cx:pt>"#,
                escape(label)
            )?;
        }
        categories.push_str("</cx:lvl></cx:strDim>");
    }
    let mut data = String::new();
    let mut series_xml = String::new();
    let visibility = chart_ex::visibility(style);
    let position = chart_ex::label_position_markup(style);
    let labels = if visibility.is_empty() && position.is_empty() {
        String::new()
    } else {
        format!("<cx:dataLabels{position}>{visibility}</cx:dataLabels>")
    };
    for (index, (series, layout_options)) in chart.data.series.iter().zip(&model.series).enumerate()
    {
        let column = workbook::column_label(index + 1 + usize::from(model.grouped));
        write!(
            data,
            r#"<cx:data id="{index}">{categories}<cx:numDim type="val"><cx:f>Sheet1!${column}$2:${column}${end}</cx:f><cx:lvl ptCount="{count}" formatCode="General">"#
        )?;
        for (index, value) in series.values.iter().enumerate() {
            if let Some(value) = value {
                write!(data, r#"<cx:pt idx="{index}">{value}</cx:pt>"#)?;
            }
        }
        data.push_str("</cx:lvl></cx:numDim></cx:data>");
        let name = chart_ex::series_markup(&series.name, Some(&column));
        let fill = series_properties(style.series_fills.get(&index), layout_options)?;
        let uuid = uuid::Uuid::new_v4()
            .hyphenated()
            .to_string()
            .to_ascii_uppercase();
        write!(
            series_xml,
            r#"<cx:series layoutId="boxWhisker" uniqueId="{{{uuid}}}">{name}{fill}{labels}<cx:dataId val="{index}"/>{}</cx:series>"#,
            layout(layout_options)
        )?;
    }
    let axes = statistical::axes_markup(
        style,
        model.gap_width,
        model.category_labels,
        model.value_labels,
    );
    let title = if style.title.is_empty() {
        String::new()
    } else {
        chart_ex::title_markup(&style.title, style.title_overlay)
    };
    let legend = chart_ex::legend_markup(style);
    let plot_fill = style
        .plot_fill
        .as_ref()
        .map(chart_ex::properties)
        .unwrap_or_default();
    let chart_fill = style
        .chart_fill
        .as_ref()
        .map(chart_ex::properties)
        .unwrap_or_default();
    Ok(format!(
        r#"<cx:chartSpace xmlns:cx="{CX}" xmlns:r="{r}" xmlns:a="{a}"><cx:chartData><cx:externalData r:id="rId1"/>{data}</cx:chartData><cx:chart>{title}<cx:plotArea><cx:plotAreaRegion>{series_xml}</cx:plotAreaRegion>{axes}{plot_fill}</cx:plotArea>{legend}</cx:chart>{chart_fill}</cx:chartSpace>"#,
        r = super::R,
        a = chart_ex::A,
    ))
}

pub(super) fn edit(style: &mut ChartStyle, options: &mut Map<String, Value>) -> Result<()> {
    let model = style.box_whisker.as_mut().context("缺少箱线图设置")?;
    if let Some(edits) = options.remove("boxSeriesEdits") {
        let edits: Map<String, Value> = serde_json::from_value(edits)?;
        if let Some(all) = edits.get("all") {
            for series in &mut model.series {
                edit_series(series, all)?;
            }
        }
        for (key, value) in &edits {
            if key != "all" {
                let index: usize = key.parse()?;
                edit_series(
                    model.series.get_mut(index).context("箱线图系列编号越界")?,
                    value,
                )?;
            }
        }
    }
    if let Some(gap) = options.remove("boxGapWidth") {
        model.gap_width = serde_json::from_value(gap)?;
        ensure!(
            (0. ..=5.).contains(&model.gap_width),
            "箱线图箱间距须在 0 到 5 之间"
        );
    }
    for (key, flag) in [
        ("boxCategoryLabels", &mut model.category_labels),
        ("boxValueLabels", &mut model.value_labels),
    ] {
        if let Some(value) = options.remove(key) {
            *flag = serde_json::from_value(value)?;
        }
    }
    statistical::edit_axes(style, options)?;
    chart_ex::edit_legend(style, options)
}

fn edit_series(series: &mut ChartBoxSeries, value: &Value) -> Result<()> {
    let mut edits: Map<String, Value> = serde_json::from_value(value.clone())?;
    if let Some(value) = edits.remove("quartileMethod") {
        series.quartile_method = serde_json::from_value(value)?;
    }
    if let Some(value) = edits.remove("outline") {
        series.outline = if value.is_null() {
            None
        } else {
            style::gridlines::edit_outline(series.outline.take(), value)?
        };
    }
    for (key, flag) in [
        ("meanLine", &mut series.mean_line),
        ("meanMarker", &mut series.mean_marker),
        ("nonoutliers", &mut series.nonoutliers),
        ("outliers", &mut series.outliers),
    ] {
        if let Some(value) = edits.remove(key) {
            *flag = serde_json::from_value(value)?;
        }
    }
    ensure!(edits.is_empty(), "无法识别箱线图系列设置");
    Ok(())
}

pub(super) fn edit_colors(style: &mut ChartStyle, colors: Vec<String>) -> Result<()> {
    ensure!(
        colors.len() == style.colors.len(),
        "箱线图颜色数量须匹配系列数"
    );
    for (index, color) in colors.into_iter().enumerate() {
        let color = crate::pptx::text_rgb(&color)?;
        style.series_fills.insert(index, chart_ex::solid(&color));
        style.colors[index] = color;
    }
    Ok(())
}

pub(super) fn edit_fills(style: &mut ChartStyle, edits: Map<String, Value>) -> Result<()> {
    if let Some(fill) = edits.get("all") {
        for index in 0..style.colors.len() {
            edit_fill(style, index, fill)?;
        }
    }
    for (index, fill) in &edits {
        if index != "all" {
            edit_fill(style, index.parse()?, fill)?;
        }
    }
    Ok(())
}

fn edit_fill(style: &mut ChartStyle, index: usize, fill: &Value) -> Result<()> {
    let color = style.colors.get_mut(index).context("箱线图系列编号越界")?;
    if let Some(fill) = chart_ex::parse_fill(fill.clone())? {
        *color = style::series_palette_color(&fill);
        style.series_fills.insert(index, fill);
    } else {
        *color = super::default_series_color(index);
        style.series_fills.remove(&index);
    }
    Ok(())
}

pub(super) fn update_style(
    xml: &str,
    root: Node<'_, '_>,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<String> {
    let plot = graph(root).context("箱线图缺少绘图区")?;
    let graph = plot.parent().context("箱线图缺少图表")?;
    let old = before.box_whisker.as_ref().context("缺少原箱线图设置")?;
    let next = after.box_whisker.as_ref().context("缺少箱线图设置")?;
    let mut edits = XmlEdits::default();
    if before.title != after.title || before.title_overlay != after.title_overlay {
        chart_ex::update_title(&mut edits, xml, graph, before, after)?;
    }
    for (node, previous, target, following) in [
        (
            root,
            before.chart_fill.as_ref(),
            after.chart_fill.as_ref(),
            &["txPr", "clrMapOvr", "fmtOvrs", "printSettings", "extLst"][..],
        ),
        (
            plot,
            before.plot_fill.as_ref(),
            after.plot_fill.as_ref(),
            &["extLst"][..],
        ),
    ] {
        if previous != target {
            chart_ex::update_fill(&mut edits, xml, node, following, target)?;
        }
    }
    for (index, source) in sources(root)?.into_iter().enumerate() {
        let previous = &old.series[index];
        let target = &next.series[index];
        let fill = after.series_fills.get(&index);
        let fill_changed = before.series_fills.get(&index) != fill;
        let outline_changed = previous.outline != target.outline;
        if fill_changed || outline_changed {
            let following = &[
                "valueColors",
                "valueColorPositions",
                "dataPt",
                "dataLabels",
                "dataId",
                "layoutPr",
                "axisId",
                "extLst",
            ];
            if let Some(properties) = child(source.series, "spPr") {
                if fill_changed {
                    chart_ex::update_fill(&mut edits, xml, source.series, following, fill)?;
                }
                if outline_changed {
                    let markup = target
                        .outline
                        .as_ref()
                        .map(style::gridlines::line_xml)
                        .transpose()?
                        .unwrap_or_default();
                    chart_ex::update_outline(&mut edits, xml, properties, markup)?;
                }
            } else {
                replace(
                    &mut edits,
                    xml,
                    source.series,
                    "spPr",
                    following,
                    series_properties(fill, target)?,
                )?;
            }
        }
        chart_ex::update_labels(&mut edits, xml, source.series, before, after)?;
        let layout_pr = child(source.series, "layoutPr");
        if previous != target {
            if let Some(parent) = layout_pr {
                let previous_visibility = visibility(previous);
                let new_visibility = visibility(target);
                if previous_visibility != new_visibility {
                    if let Some(visibility) = child(parent, "visibility") {
                        let changes = previous_visibility
                            .into_iter()
                            .zip(new_visibility)
                            .filter_map(|((_, old), (key, new))| {
                                (old != new).then(|| (key, Some(u8::from(new).to_string())))
                            });
                        crate::pptx::patch_attributes(visibility, xml, changes, &mut edits.spans)?;
                    } else {
                        let attrs: String = new_visibility
                            .into_iter()
                            .map(|(key, flag)| format!(r#" {key}="{}""#, u8::from(flag)))
                            .collect();
                        replace(
                            &mut edits,
                            xml,
                            parent,
                            "visibility",
                            &[
                                "aggregation",
                                "binning",
                                "geography",
                                "statistics",
                                "subtotals",
                                "extLst",
                            ],
                            format!(r#"<cx:visibility xmlns:cx="{CX}"{attrs}/>"#),
                        )?;
                    }
                }
                if previous.quartile_method != target.quartile_method {
                    let method = quartile(target);
                    if let Some(statistics) = child(parent, "statistics") {
                        crate::pptx::patch_attributes(
                            statistics,
                            xml,
                            [("quartileMethod", Some(method.into()))],
                            &mut edits.spans,
                        )?;
                    } else {
                        replace(
                            &mut edits,
                            xml,
                            parent,
                            "statistics",
                            &["subtotals", "extLst"],
                            format!(
                                r#"<cx:statistics xmlns:cx="{CX}" quartileMethod="{method}"/>"#
                            ),
                        )?;
                    }
                }
            } else {
                replace(
                    &mut edits,
                    xml,
                    source.series,
                    "layoutPr",
                    &["axisId", "extLst"],
                    layout(target),
                )?;
            }
        }
    }
    if old.gap_width != next.gap_width {
        let scaling = statistical::axis(plot, "catScaling", "0")
            .and_then(|node| child(node, "catScaling"))
            .context("箱线图缺少类别刻度")?;
        crate::pptx::patch_attributes(
            scaling,
            xml,
            [("gapWidth", Some(next.gap_width.to_string()))],
            &mut edits.spans,
        )?;
    }
    statistical::update_axes(
        &mut edits,
        xml,
        plot,
        before,
        after,
        [old.category_labels, old.value_labels],
        [next.category_labels, next.value_labels],
    )?;
    chart_ex::update_legend(&mut edits, xml, graph, before, after)?;
    Ok(edits.write(xml.to_owned()))
}

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let key = key.to_ascii_lowercase();
    let scalar = match key.as_str() {
        "boxgapwidth" => Some(("boxGapWidth", {
            let n: f64 = value.parse()?;
            ensure!(n.is_finite(), "箱线图间距须为有限数值");
            json!(n)
        })),
        "boxcategorylabels" => Some(("boxCategoryLabels", json!(value.parse::<bool>()?))),
        "boxvaluelabels" => Some(("boxValueLabels", json!(value.parse::<bool>()?))),
        _ => None,
    };
    if let Some((key, value)) = scalar {
        ensure!(patch.insert(key.into(), value).is_none(), "箱线图设置重复");
        return Ok(true);
    }
    let (index, name) = if let Some(rest) = key.strip_prefix("boxseries") {
        let (number, name) = rest
            .split_once('.')
            .context("箱线图系列样式需要 boxSeriesN.属性")?;
        let index = number
            .parse::<usize>()?
            .checked_sub(1)
            .context("箱线图系列编号从 1 开始")?;
        (index.to_string(), name)
    } else {
        ("all".into(), key.strip_prefix("box").unwrap_or(&key))
    };
    let (property, value) = match name {
        "quartilemethod" => ("quartileMethod", json!(value.to_ascii_lowercase())),
        "meanline" => ("meanLine", json!(value.parse::<bool>()?)),
        "meanmarker" => ("meanMarker", json!(value.parse::<bool>()?)),
        "nonoutliers" => ("nonoutliers", json!(value.parse::<bool>()?)),
        "outliers" => ("outliers", json!(value.parse::<bool>()?)),
        "outlinecolor" if value != "auto" => ("outline.color", json!(value)),
        "outlinewidth" if value != "auto" => {
            let width: f64 = value.strip_suffix("pt").unwrap_or(value).parse()?;
            ensure!(width.is_finite(), "箱线图轮廓宽度须为有限数值");
            ("outline.width", json!(width))
        }
        "outlinecolor" => ("outline.color", Value::Null),
        "outlinewidth" => ("outline.width", Value::Null),
        "outlinedash" => ("outline.dash", json!(value)),
        _ => return Ok(false),
    };
    let group = patch.entry("boxSeriesEdits").or_insert_with(|| json!({}));
    let edits = group
        .as_object_mut()
        .context("缺少箱线图系列设置")?
        .entry(index)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("无效箱线图系列设置")?;
    let (edits, property) = if let Some(field) = property.strip_prefix("outline.") {
        let outline = edits
            .entry("outline")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .context("无效箱线图轮廓设置")?;
        (outline, field)
    } else {
        (edits, property)
    };
    ensure!(
        edits.insert(property.into(), value).is_none(),
        "箱线图系列设置重复"
    );
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pptx::chart::Document;

    #[test]
    fn box_whisker_preserves_independent_workbook_groups_and_samples() -> Result<()> {
        let chart = ChartRequest {
            kind: ChartKind::BoxWhisker,
            data: ChartEdit {
                categories: Some(vec!["North".into(), "South".into(), "North".into()]),
                data: Some(vec![
                    ChartSeries {
                        name: "Control".into(),
                        values: vec![Some(5.), Some(8.), Some(55.)],
                    },
                    ChartSeries {
                        name: "Treatment".into(),
                        values: vec![Some(7.), None, Some(91.)],
                    },
                ]),
                ..Default::default()
            },
            box_whisker_options: serde_json::from_value(json!({
                "boxSeriesEdits":{"1":{"quartileMethod":"inclusive","meanLine":true}},
                "boxGapWidth":1.25,
            }))?,
            ..Default::default()
        }
        .model()?
        .model;
        let xml = author(&chart)?;
        let root = Document::parse(&xml)?;
        let model = read(root.root_element(), &SlideTheme::default())?;
        assert_eq!(model.data, chart.data);
        assert_eq!(model.style.box_whisker, chart.style.box_whisker);
        let offset = xml.find(r#"<cx:data id="1">"#).context("第二个样本来源")?;
        let mut independent = xml[..offset].to_owned();
        independent.push_str(
            &xml[offset..]
                .replace("Sheet1!$C$2:$C$4", "Sheet1!$D$2:$D$4")
                .replace("Sheet1!$C$1", "Sheet1!$D$1")
                .replace("Sheet1!$A$2:$A$4", "Sheet1!$C$2:$C$4")
                .replace(">North</cx:pt>", ">West</cx:pt>")
                .replace(">South</cx:pt>", ">East</cx:pt>"),
        );
        let root = Document::parse(&independent)?;
        let readback = read(root.root_element(), &SlideTheme::default())?;
        assert_eq!(
            readback.data.box_category_series[&1],
            ["West", "East", "West"]
        );
        let changed = ChartEdit {
            box_category_series: [(2, vec!["Treatment".into(), "East".into(), "West".into()])]
                .into(),
            ..Default::default()
        }
        .apply(&readback.data)?;
        let plan = plan_data(&independent, root.root_element(), &changed)?;
        let cells = &plan.cells["sheet1"];
        assert_eq!(
            cells["C2"],
            (
                CellValue::Text("West".into()),
                CellValue::Text("Treatment".into())
            )
        );
        assert_eq!(
            cells["A2"],
            (
                CellValue::Text("North".into()),
                CellValue::Text("North".into())
            )
        );
        let changed_xml = plan.edits.write(independent);
        let doc = Document::parse(&changed_xml)?;
        assert_eq!(
            read(doc.root_element(), &SlideTheme::default())?.data,
            changed
        );
        Ok(())
    }

    #[test]
    fn box_whisker_style_changes_only_selected_native_series() -> Result<()> {
        let chart = ChartRequest {
            kind: ChartKind::BoxWhisker,
            ..Default::default()
        }
        .model()?
        .model;
        let xml = author(&chart)?;
        let doc = Document::parse(&xml)?;
        let opened = read(doc.root_element(), &SlideTheme::default())?;
        let before = sources(doc.root_element())?;
        let unchanged = xml[before[0].series.range()].to_owned();
        let style = chart_ex::edit_style(
            ChartKind::BoxWhisker,
            &opened.style,
            &opened.data,
            serde_json::from_value(json!({
                "boxSeriesEdits":{"1":{"quartileMethod":"inclusive","outliers":false,
                    "outline":{"color":"123456","width":2.5,"dash":"dash"}}},
                "areaFillEdits":{"1":"B754A7"},
                "boxCategoryLabels":false,
            }))?,
        )?;
        let patched = update_style(&xml, doc.root_element(), &opened.style, &style)?;
        let doc = Document::parse(&patched)?;
        let updated = sources(doc.root_element())?;
        assert_eq!(patched[updated[0].series.range()], unchanged);
        let actual = read(doc.root_element(), &SlideTheme::default())?;
        assert!(actual.implicit_categories);
        assert_eq!(actual.style.box_whisker, style.box_whisker);
        assert_eq!(actual.style.series_fills, style.series_fills);
        assert_eq!(actual.data, opened.data);
        Ok(())
    }
}
