use super::{C, ChartXmlEdits, area_fill, child, drawing, fill_markup, update_area_fill};
use crate::document::{ChartKind, ChartPointMarker, ChartStyle, RunOutline};
use crate::pptx::{Document, Node, table_theme::SlideTheme, text_outline};
use anyhow::{Context, Result};
use std::collections::{BTreeMap, BTreeSet};

type Markers = BTreeMap<usize, BTreeMap<usize, ChartPointMarker>>;

pub(in crate::pptx::chart) fn supported(kind: ChartKind) -> bool {
    kind.is_line()
        || matches!(
            kind,
            ChartKind::Scatter | ChartKind::Radar | ChartKind::RadarMarker | ChartKind::Stock
        )
}

fn points<'a, 'i>(series: Node<'a, 'i>) -> impl Iterator<Item = (usize, Node<'a, 'i>)> {
    series
        .children()
        .filter(|node| node.has_tag_name((C, "dPt")))
        .filter_map(|point| Some((child(point, "idx")?.attribute("val")?.parse().ok()?, point)))
}

pub(in crate::pptx::chart) fn read(
    series: Node<'_, '_>,
    theme: &SlideTheme,
) -> BTreeMap<usize, ChartPointMarker> {
    points(series)
        .filter_map(|(index, point)| {
            let marker = child(point, "marker")?;
            let symbol = child(marker, "symbol")
                .and_then(|node| node.attribute("val"))
                .map(str::to_owned);
            let size = child(marker, "size")
                .and_then(|node| node.attribute("val"))
                .and_then(|value| value.parse::<u8>().ok())
                .filter(|size| (2..=72).contains(size));
            let fill = area_fill(marker, theme);
            let outline = read_outline(marker, theme);
            Some((
                index,
                ChartPointMarker {
                    symbol,
                    size,
                    fill,
                    outline,
                },
            ))
        })
        .collect()
}

pub(in crate::pptx::chart) fn read_outline(
    marker: Node<'_, '_>,
    theme: &SlideTheme,
) -> Option<RunOutline> {
    child(marker, "spPr")
        .and_then(|props| drawing(props, "ln"))
        .map(|line| text_outline::read(line, theme, true))
}

fn marker_properties(marker: &ChartPointMarker) -> Result<String> {
    let mut markup = marker.fill.as_ref().map(fill_markup).unwrap_or_default();
    if let Some(outline) = &marker.outline {
        markup.push_str(&super::gridlines::line_xml(outline)?);
    }
    Ok(markup)
}

fn marker_markup(properties: &str) -> String {
    format!(r#"<c:marker xmlns:c="{C}"><c:spPr>{properties}</c:spPr></c:marker>"#)
}

fn point_markup(index: usize, properties: &str) -> String {
    format!(
        r#"<c:dPt xmlns:c="{C}"><c:idx val="{index}"/>{}</c:dPt>"#,
        marker_markup(properties)
    )
}

pub(in crate::pptx::chart) fn series_markup(style: &ChartStyle, series: usize) -> Result<String> {
    let mut markup = String::new();
    for (index, marker) in style.point_markers.get(&series).into_iter().flatten() {
        let properties = marker_properties(marker)?;
        if !properties.is_empty() {
            markup.push_str(&point_markup(*index, &properties));
        }
    }
    Ok(markup)
}

pub(in crate::pptx::chart) fn write(
    xml: String,
    before: &Markers,
    after: &Markers,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (_, area, graph) = super::plot(doc.root())?;
    let series = super::super::ordered_series(area, graph);
    let mut edits = ChartXmlEdits::default();
    let changed: BTreeSet<_> = before.keys().chain(after.keys()).copied().collect();
    for index in changed {
        let old = before.get(&index);
        let next = after.get(&index);
        let changed_points: BTreeSet<_> = old
            .into_iter()
            .chain(next)
            .flat_map(|points| points.keys())
            .copied()
            .collect();
        let series = *series.get(index).context("缺少图表标记系列")?;
        let points: BTreeMap<_, _> = points(series).collect();
        for index in changed_points {
            let before = old.and_then(|points| points.get(&index));
            let after = next.and_then(|points| points.get(&index));
            let before_fill = before.and_then(|marker| marker.fill.as_ref());
            let after_fill = after.and_then(|marker| marker.fill.as_ref());
            let before_outline = before.and_then(|marker| marker.outline.as_ref());
            let after_outline = after.and_then(|marker| marker.outline.as_ref());
            if before_fill == after_fill && before_outline == after_outline {
                continue;
            }
            let properties = after
                .map(marker_properties)
                .transpose()?
                .unwrap_or_default();
            if let Some(point) = points.get(&index).copied() {
                if let Some(marker) = child(point, "marker") {
                    if let Some(props) = child(marker, "spPr") {
                        if xml[props.range()].ends_with("/>") && !properties.is_empty() {
                            edits.insert(&xml, props, &[], properties)?;
                        } else {
                            if before_fill != after_fill {
                                update_area_fill(&mut edits, &xml, props, after_fill)?;
                            }
                            if before_outline != after_outline {
                                super::gridlines::update_line(
                                    &mut edits,
                                    &xml,
                                    props,
                                    before_outline,
                                    after_outline,
                                )?;
                            }
                        }
                    } else if !properties.is_empty() {
                        edits.insert(
                            &xml,
                            marker,
                            &["extLst"],
                            format!(r#"<c:spPr xmlns:c="{C}">{properties}</c:spPr>"#),
                        )?;
                    }
                } else if !properties.is_empty() {
                    edits.insert(
                        &xml,
                        point,
                        &["bubble3D", "explosion", "spPr", "pictureOptions", "extLst"],
                        marker_markup(&properties),
                    )?;
                }
            } else if !properties.is_empty() {
                edits.insert(
                    &xml,
                    series,
                    &[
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
                    point_markup(index, &properties),
                )?;
            }
        }
    }
    Ok(edits.write(xml))
}
