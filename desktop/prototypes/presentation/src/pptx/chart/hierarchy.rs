use super::{Node, XmlEdits, chart_ex, plain_text};
use crate::document::{ChartFill, ChartHierarchy, ChartHierarchyNode, ChartKind, ChartStyle};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

const CX: &str = chart_ex::CX;
const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

pub(super) fn palette(colors: &[String]) -> Result<Vec<String>> {
    ensure!(colors.len() <= 255, "层级图颜色数量无效");
    colors
        .iter()
        .map(|color| crate::pptx::text_rgb(color))
        .collect()
}

pub(super) fn palette_markup(colors: &[String]) -> String {
    if colors.is_empty() {
        (1..=6)
            .map(|index| format!(r#"<a:schemeClr xmlns:a="{A}" val="accent{index}"/>"#))
            .collect()
    } else {
        colors
            .iter()
            .map(|color| {
                format!(
                    r#"<a:srgbClr xmlns:a="{A}" val="{}"/>"#,
                    color.trim_start_matches('#')
                )
            })
            .collect()
    }
}

pub(super) fn read_palette(xml: &str, theme: &super::SlideTheme) -> Result<Vec<String>> {
    let doc = super::Document::parse(xml)?;
    let colors: Vec<_> = super::waterfall::color_nodes(doc.root_element()).collect();
    let default = colors.len() == 6
        && colors.iter().enumerate().all(|(index, node)| {
            node.has_tag_name((A, "schemeClr"))
                && node.attribute("val") == Some(format!("accent{}", index + 1).as_str())
                && node.first_element_child().is_none()
        });
    Ok(if default {
        Vec::new()
    } else {
        colors
            .into_iter()
            .map(|node| theme.paint_color(node, None).ok()?.color)
            .collect::<Option<_>>()
            .unwrap_or_default()
    })
}

pub(super) fn write_palette(xml: String, colors: &[String]) -> Result<String> {
    let doc = super::Document::parse(&xml)?;
    let root = doc.root_element();
    let mut edits = XmlEdits::default();
    {
        let mut current = super::waterfall::color_nodes(root);
        if let Some(first) = current.next() {
            edits.spans.push((first.range(), palette_markup(colors)));
            edits
                .spans
                .extend(current.map(|node| (node.range(), String::new())));
        } else {
            edits.insert_before(
                &xml,
                root,
                root.first_element_child(),
                palette_markup(colors),
            )?;
        }
    }
    Ok(edits.write(xml))
}

pub(super) fn defaults(kind: ChartKind) -> ChartHierarchy {
    ChartHierarchy {
        parent_label_layout: (kind == ChartKind::Treemap).then(|| "overlapping".to_owned()),
        ..Default::default()
    }
}

pub(super) fn leaves(paths: &[Vec<String>]) -> Result<Vec<String>> {
    let depth = max_depth(paths);
    ensure!(
        depth
            .checked_mul(paths.len())
            .is_some_and(|cells| cells <= 100_000),
        "图表层级范围过大"
    );
    paths
        .iter()
        .map(|path| {
            ensure!(
                path.iter().all(|segment| plain_text(segment)),
                "图表层级名称无效"
            );
            Ok(path.last().context("图表层级路径不能为空")?.clone())
        })
        .collect()
}

pub(super) fn max_depth(paths: &[Vec<String>]) -> usize {
    paths.iter().map(Vec::len).max().unwrap_or(0)
}

pub(super) fn pad(paths: &mut [Vec<String>], depth: usize) -> Result<()> {
    ensure!(
        depth != 0 && paths.iter().all(|path| path.len() <= depth),
        "层级路径超出原始级别数"
    );
    for path in paths {
        path.resize(depth, String::new());
    }
    Ok(())
}

fn normalize(paths: &mut [Vec<String>]) {
    let mut prior = vec![String::new(); max_depth(paths)];
    for path in paths {
        while path.len() > 1 && path.last().is_some_and(String::is_empty) {
            path.pop();
        }
        let last = path.len().saturating_sub(1);
        for (depth, part) in path.iter_mut().enumerate() {
            if part.is_empty() && depth < last {
                part.clone_from(&prior[depth]);
            }
            if part != &prior[depth] {
                prior[depth + 1..].fill(String::new());
            }
            prior[depth].clone_from(part);
        }
        prior[path.len()..].fill(String::new());
    }
}

pub(super) fn nodes(paths: &[Vec<String>]) -> Vec<ChartHierarchyNode> {
    let mut paths = paths.to_vec();
    normalize(&mut paths);
    let mut nodes: Vec<ChartHierarchyNode> = Vec::new();
    let mut active: Vec<usize> = Vec::new();
    let mut previous: Vec<&str> = Vec::new();
    for (source, path) in paths.iter().enumerate() {
        let path: Vec<_> = path
            .iter()
            .map(String::as_str)
            .filter(|part| !part.is_empty())
            .collect();
        if path.is_empty() {
            continue;
        }
        let common = path
            .iter()
            .zip(&previous)
            .take_while(|(a, b)| a == b)
            .count();
        if common == path.len() && path.len() < previous.len() {
            continue;
        }
        let common = if path == previous { common - 1 } else { common };
        active.truncate(common);
        for depth in common..path.len() {
            let index = nodes.len();
            let path = path[..=depth]
                .iter()
                .map(|part| (*part).to_owned())
                .collect();
            nodes.push(ChartHierarchyNode {
                index,
                path,
                source_indices: Vec::new(),
            });
            active.push(index);
        }
        for &index in &active {
            nodes[index].source_indices.push(source);
        }
        previous = path;
    }
    nodes
}

pub(super) fn remap_indices(
    before: &[ChartHierarchyNode],
    after: &[ChartHierarchyNode],
    indices: impl IntoIterator<Item = usize>,
) -> Result<BTreeMap<usize, usize>> {
    let mut used = BTreeSet::new();
    let mut mapped = BTreeMap::new();
    let mut by_source = BTreeMap::<usize, Vec<&ChartHierarchyNode>>::new();
    for node in after {
        for &source in &node.source_indices {
            by_source.entry(source).or_default().push(node);
        }
    }
    for index in indices {
        if before == after {
            mapped.insert(index, index);
            continue;
        }
        let original = before.get(index).context("找不到原生层级样式节点")?;
        let mut candidates = BTreeMap::<usize, (&ChartHierarchyNode, usize)>::new();
        for source in &original.source_indices {
            for &node in by_source.get(source).into_iter().flatten() {
                let (_, overlap) = candidates.entry(node.index).or_insert((node, 0));
                *overlap += 1;
            }
        }
        let mut ranked: Vec<_> = candidates
            .values()
            .filter_map(|(node, overlap)| {
                let score = if node.path == original.path {
                    (2, *overlap)
                } else if node.path.len() == original.path.len()
                    && node.source_indices == original.source_indices
                {
                    (1, *overlap)
                } else {
                    return None;
                };
                Some((score, node.index))
            })
            .collect();
        ranked.sort_unstable_by(|left, right| right.0.cmp(&left.0));
        let &(score, target) = ranked.first().context("修改后找不到已设置样式的层级节点")?;
        ensure!(
            ranked.get(1).is_none_or(|other| other.0 != score) && used.insert(target),
            "层级变更后无法唯一保留节点样式"
        );
        mapped.insert(index, target);
    }
    Ok(mapped)
}

pub(crate) fn remap_fills(
    before: &[ChartHierarchyNode],
    after: &[ChartHierarchyNode],
    fills: &BTreeMap<usize, ChartFill>,
) -> Result<BTreeMap<usize, ChartFill>> {
    Ok(remap_indices(before, after, fills.keys().copied())?
        .into_iter()
        .map(|(old, new)| (new, fills[&old].clone()))
        .collect())
}

pub(super) fn paths(
    levels: &[Vec<Option<Node<'_, '_>>>],
    count: usize,
) -> Result<Vec<Vec<String>>> {
    ensure!(
        !levels.is_empty() && levels.iter().all(|level| level.len() == count),
        "图表层级缓存数量不匹配"
    );
    ensure!(
        levels
            .len()
            .checked_mul(count)
            .is_some_and(|cells| cells <= 100_000),
        "图表层级缓存过大"
    );
    Ok((0..count)
        .map(|index| {
            levels
                .iter()
                .rev()
                .map(|level| {
                    level[index]
                        .and_then(|node| node.text())
                        .unwrap_or("")
                        .to_owned()
                })
                .collect()
        })
        .collect())
}

pub(super) fn read(
    kind: ChartKind,
    style: &mut ChartStyle,
    chart: Node<'_, '_>,
    series: Node<'_, '_>,
    series_fill: Option<ChartFill>,
) {
    let mut model = defaults(kind);
    if kind == ChartKind::Treemap
        && let Some(value) = chart_ex::child(series, "layoutPr")
            .and_then(|node| chart_ex::child(node, "parentLabelLayout"))
            .and_then(|node| node.attribute("val"))
        && matches!(value, "none" | "banner" | "overlapping")
    {
        model.parent_label_layout = Some(value.to_owned());
    }
    model.point_fills = std::mem::take(&mut style.funnel_point_fills);
    model.series_fill = series_fill;
    style.funnel_series_explicit_fill = None;
    style.hierarchy = Some(model);
    chart_ex::read_legend(style, chart);
}

pub(super) fn markup(style: &ChartStyle) -> String {
    style.hierarchy.as_ref().and_then(|model| model.parent_label_layout.as_deref())
        .map(|value| format!(r#"<cx:layoutPr xmlns:cx="{CX}"><cx:parentLabelLayout val="{value}"/></cx:layoutPr>"#))
        .unwrap_or_default()
}

pub(super) fn edit(
    style: &mut ChartStyle,
    count: usize,
    options: &mut Map<String, Value>,
) -> Result<()> {
    let model = style.hierarchy.as_mut().context("缺少层级图设置")?;
    if let Some(value) = options.remove("parentLabelLayout") {
        ensure!(
            model.parent_label_layout.is_some(),
            "父级标签布局仅适用于矩形树图"
        );
        let value: String = serde_json::from_value(value)?;
        ensure!(
            matches!(value.as_str(), "none" | "banner" | "overlapping"),
            "无法识别父级标签布局"
        );
        model.parent_label_layout = Some(value);
    }
    if let Some(edits) = options.remove("hierarchyPointFillEdits") {
        chart_ex::edit_point_fills(&mut model.point_fills, count, edits)?;
    }
    chart_ex::edit_legend(style, options)
}

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let lower = key.to_ascii_lowercase();
    if lower == "parentlabellayout" {
        ensure!(
            patch
                .insert("parentLabelLayout".into(), json!(value))
                .is_none(),
            "父级标签布局重复"
        );
        return Ok(true);
    }
    let Some(point) = lower
        .strip_prefix("hierarchypoint")
        .and_then(|point| point.strip_suffix(".fill"))
    else {
        return Ok(false);
    };
    let index = point
        .parse::<usize>()?
        .checked_sub(1)
        .context("层级图点编号从 1 开始")?;
    let fills = patch
        .entry("hierarchyPointFillEdits")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("层级图点填充无效")?;
    ensure!(
        fills.insert(index.to_string(), json!(value)).is_none(),
        "层级图点填充重复"
    );
    Ok(true)
}

pub(super) fn update(
    edits: &mut XmlEdits,
    xml: &str,
    chart: Node<'_, '_>,
    series: Node<'_, '_>,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<()> {
    let old = before.hierarchy.as_ref().context("缺少层级图设置")?;
    let new = after.hierarchy.as_ref().context("缺少编辑后的层级图设置")?;
    if old.parent_label_layout != new.parent_label_layout {
        use chart_ex::{child, replace};
        if let Some(layout) = child(series, "layoutPr") {
            if let Some(parent) = child(layout, "parentLabelLayout") {
                crate::pptx::patch_attributes(
                    parent,
                    xml,
                    [("val", new.parent_label_layout.clone())],
                    &mut edits.spans,
                )?;
            } else if let Some(value) = &new.parent_label_layout {
                let parent = format!(r#"<cx:parentLabelLayout xmlns:cx="{CX}" val="{value}"/>"#);
                edits.insert_before(xml, layout, layout.first_element_child(), parent)?;
            }
        } else {
            replace(
                edits,
                xml,
                series,
                "layoutPr",
                &["axisId", "extLst"],
                markup(after),
            )?;
        }
    }
    if old.series_fill != new.series_fill {
        chart_ex::update_fill(
            edits,
            xml,
            series,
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
            new.series_fill.as_ref(),
        )?;
    }
    chart_ex::update_legend(edits, xml, chart, before, after)
}
