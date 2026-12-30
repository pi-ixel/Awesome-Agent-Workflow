use super::{C, ChartXmlEdits, axes, child};
use crate::{
    document::{
        ChartAxes, ChartAxisLayout, ChartCombination, ChartKind, ChartLabels, ChartLineStyle,
        ChartSecondaryAxis, ChartSecondaryCategory, ChartSecondaryLines, ChartStyle, ChartTickMark,
    },
    pptx::{Document, Node},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn edit_line_assignments(
    combo: &mut ChartCombination,
    count: usize,
    options: Value,
) -> Result<()> {
    let lines = count - combo.column_count;
    let prior: Vec<_> = (0..lines)
        .map(|index| combo.line_uses_secondary_axis(index))
        .collect();
    let mut assign = prior.clone();
    for (number, value) in serde_json::from_value::<BTreeMap<usize, String>>(options)? {
        let index = number
            .checked_sub(1)
            .and_then(|index| combo.line_index(index))
            .and_then(|index| assign.get_mut(index))
            .context("请选择图表中的折线系列")?;
        *index = match value.as_str() {
            "primary" => false,
            "secondary" => true,
            _ => anyhow::bail!("折线坐标轴需要 primary 或 secondary"),
        };
    }
    if assign == prior {
        return Ok(());
    }
    let old_left = &combo.line_labels;
    let old_right = combo
        .secondary_lines
        .as_ref()
        .map_or(old_left, |right| &right.labels);
    let mut left = old_left.clone();
    let mut right = old_right.clone();
    left.series.clear();
    right.series.clear();
    let mut counts = [0, 0];
    let mut secondary_indices = Vec::new();
    for (index, &secondary) in assign.iter().enumerate() {
        let (old_is_right, old_index) = combo.line_label_slot(index);
        let source = if old_is_right { old_right } else { old_left };
        let group = usize::from(secondary);
        let labels = if secondary { &mut right } else { &mut left };
        if let Some(label) = source.series.get(&old_index) {
            labels.series.insert(counts[group], label.clone());
        }
        counts[group] += 1;
        if secondary {
            secondary_indices.push(index);
        }
    }
    if secondary_indices.is_empty() {
        combo.secondary_axis = None;
        combo.secondary_lines = None;
        combo.line_labels = left;
    } else {
        if combo.secondary_axis.is_none() {
            combo.secondary_axis = Some(new_axis(Map::new())?);
        }
        if secondary_indices.len() == lines {
            combo.secondary_lines = None;
            combo.line_labels = right;
        } else {
            combo.secondary_lines = Some(ChartSecondaryLines {
                indices: secondary_indices,
                labels: right,
            });
            combo.line_labels = left;
        }
    }
    Ok(())
}

pub(super) fn edit_series_types(
    combo: &mut ChartCombination,
    columns: &mut ChartLabels,
    markers: &mut [ChartLineStyle],
    options: Value,
) -> Result<()> {
    let mut types: Vec<_> = (0..markers.len())
        .map(|index| combo.column_index(index).is_some())
        .collect();
    let original = types.clone();
    for (number, value) in serde_json::from_value::<BTreeMap<usize, String>>(options)? {
        let kind = number
            .checked_sub(1)
            .and_then(|index| types.get_mut(index))
            .context("请选择有效的系列编号")?;
        *kind = match value.as_str() {
            "column" => true,
            "line" => false,
            _ => anyhow::bail!("系列类型需要 column 或 line"),
        };
    }
    if original == types {
        return Ok(());
    }
    let column_indices: Vec<_> = types
        .iter()
        .enumerate()
        .filter_map(|(index, &column)| column.then_some(index))
        .collect();
    ensure!(
        !column_indices.is_empty() && column_indices.len() < types.len(),
        "组合图至少需要一个柱形和一个折线系列"
    );
    let previous_right = combo
        .secondary_lines
        .as_ref()
        .map_or(&combo.line_labels, |right| &right.labels);
    let sources = [&*columns, &combo.line_labels, previous_right];
    let mut targets = sources.map(|labels| ChartLabels {
        series: BTreeMap::new(),
        ..labels.clone()
    });
    let mut counts = [0, 0, 0];
    let mut secondary_indices = Vec::new();
    for (index, (column, marker)) in types.into_iter().zip(markers).enumerate() {
        let (from, slot) = if let Some(slot) = combo.column_index(index) {
            (0, slot)
        } else {
            let line = combo.line_index(index).expect("存在折线系列");
            let (separate, slot) = combo.line_label_slot(line);
            (if separate { 2 } else { 1 }, slot)
        };
        let remains_secondary = combo
            .line_index(index)
            .is_some_and(|line| combo.line_uses_secondary_axis(line));
        let to = if column {
            0
        } else if remains_secondary {
            2
        } else {
            1
        };
        if to == 2 {
            secondary_indices.push(counts[1] + counts[2]);
        }
        if let Some(label) = sources[from].series.get(&slot) {
            targets[to].series.insert(counts[to], label.clone());
        }
        counts[to] += 1;
        if column != original[index] {
            *marker = ChartLineStyle {
                symbol: if column { "none" } else { "circle" }.into(),
                size: if column { 7 } else { 5 },
                color: None,
                marker_fill: None,
                marker_outline: None,
                smooth: false,
                width: Some(None),
                dash: Some(crate::document::ChartLineDash::Preset(
                    crate::document::LineDash::Solid,
                )),
            };
        }
    }
    let [column_labels, left, right] = targets;
    *columns = column_labels;
    combo.set_columns(column_indices);
    if counts[2] == 0 {
        combo.secondary_axis = None;
    }
    combo.secondary_lines = (counts[1] > 0 && counts[2] > 0).then_some(ChartSecondaryLines {
        indices: secondary_indices,
        labels: right.clone(),
    });
    combo.line_labels = if counts[1] == 0 { right } else { left };
    Ok(())
}

pub(in crate::pptx::chart) fn read(
    plot: Node<'_, '_>,
    primary: Node<'_, '_>,
    line: Node<'_, '_>,
    theme: &crate::pptx::table_theme::SlideTheme,
) -> Option<ChartSecondaryAxis> {
    let value = axes::axis(plot, line, true)?;
    if axes::axis(plot, primary, true) == Some(value) {
        return None;
    }
    let scaling = child(value, "scaling");
    let axis_value = |axis, key| child(axis, key).and_then(|node| node.attribute("val"));
    let line_category = axes::axis(plot, line, false);
    let shared_category_axis =
        line_category.is_some() && line_category == axes::axis(plot, primary, false);
    let category_date_scale = if shared_category_axis {
        None
    } else {
        super::super::read_category_date_scale(line_category, Some(value), theme)
    };
    let category = line_category
        .filter(|&axis| !shared_category_axis && !axes::hidden(Some(axis)))
        .map(|axis| ChartSecondaryCategory {
            reverse: child(axis, "scaling").and_then(|scale| axis_value(scale, "orientation"))
                == Some("maxMin"),
            between: axis_value(value, "crossBetween") != Some("midCat"),
            label_position: axis_value(axis, "tickLblPos").map(str::to_owned),
        });
    Some(ChartSecondaryAxis {
        bounds: ["min", "max"]
            .map(|key| super::super::number(scaling.and_then(|node| child(node, key)))),
        major_unit: super::super::number(child(value, "majorUnit")),
        minor_unit: super::super::number(child(value, "minorUnit")),
        axes: crate::document::ChartAxes {
            category_hidden: false,
            value_hidden: false,
            ..axes::read(plot, line, ChartKind::Line, theme)
        },
        hidden: axes::hidden(Some(value)),
        labels_hidden: child(value, "tickLblPos").and_then(|node| node.attribute("val"))
            == Some("none"),
        value_label_position: axis_value(value, "tickLblPos").map(str::to_owned),
        shared_category_axis,
        category_date_scale,
        category,
    })
}

pub(crate) fn cli_property(edits: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    if let Some(date_property) = key.strip_prefix("secondaryDate") {
        return axes::cli_property(edits, &format!("date{date_property}"), value);
    }
    let category = match key {
        "secondaryCategoryVisible" => Some(("categoryVisible", json!(value.parse::<bool>()?))),
        "secondaryAxisVisible" => return axes::cli_property(edits, "valAxisVisible", value),
        "secondaryCategoryReverse" => Some(("categoryReverse", json!(value.parse::<bool>()?))),
        "secondaryCategoryPosition" | "secondaryCategoryLabelPosition" => {
            Some(("categoryPosition", json!(value)))
        }
        "secondaryCategoryLabelSkip" => Some((
            "categoryLabelSkip",
            if value == "auto" {
                Value::Null
            } else {
                json!(value.parse::<u32>()?)
            },
        )),
        "secondaryValueLabelPosition" => {
            return axes::cli_property(edits, "valueLabelPosition", value);
        }
        "secondaryCategoryTitle" => Some(("categoryAxisTitle", json!(value))),
        _ => None,
    };
    if let Some((key, value)) = category {
        ensure!(
            edits.insert(key.into(), value).is_none(),
            "次类别轴设置重复"
        );
        return Ok(true);
    }
    let number = || -> Result<Value> {
        if matches!(value, "" | "auto") {
            return Ok(Value::Null);
        }
        let value: f64 = value.parse()?;
        ensure!(value.is_finite(), "次坐标轴需要有限数值");
        Ok(json!(value))
    };
    let numeric_key = match key {
        "secondaryAxisMin" => "axisMin",
        "secondaryAxisMax" => "axisMax",
        "secondaryMajorUnit" => "majorUnit",
        "secondaryMinorUnit" => "minorUnit",
        key => {
            let primary_key = match key {
                "secondaryAxisTitle" => "axisTitle",
                "secondaryAxisTitleFont" => "valueTitleFont",
                "secondaryCategoryTitleFont" => "categoryTitleFont",
                "secondaryAxisLine" => "axisLine",
                "secondaryCategoryAxisLine" => "catAxisLine",
                "secondaryAxisFormat" => "axisNumberFormat",
                "secondaryReverseValues" => "reverseValues",
                "secondaryLogBase" => "logBase",
                "secondaryDisplayUnits" => "dispUnits",
                _ => return Ok(false),
            };
            return axes::cli_property(edits, primary_key, value);
        }
    };
    ensure!(
        edits.insert(numeric_key.into(), number()?).is_none(),
        "次坐标轴设置重复"
    );
    Ok(true)
}

pub(in crate::pptx::chart) fn new_axis(edits: Map<String, Value>) -> Result<ChartSecondaryAxis> {
    let mut axis = ChartSecondaryAxis {
        bounds: [None, None],
        major_unit: None,
        minor_unit: None,
        axes: ChartAxes {
            value_tick_marks: [Some(ChartTickMark::Out), None],
            ..Default::default()
        },
        hidden: false,
        labels_hidden: false,
        value_label_position: Some("nextTo".into()),
        shared_category_axis: false,
        category_date_scale: None,
        category: None,
    };
    edit(&mut axis, Value::Object(edits), None)?;
    Ok(axis)
}

pub(in crate::pptx::chart) fn references([category, value]: [u32; 2]) -> String {
    format!(r#"<c:axId val="{category}"/><c:axId val="{value}"/>"#)
}

pub(in crate::pptx::chart) fn markup(
    axis: &ChartSecondaryAxis,
    [category, value]: [u32; 2],
    category_orientation: &'static str,
    crossing: &'static str,
) -> Result<String> {
    let scale = axes::Scale {
        bounds: axis.bounds,
        reverse: axis.axes.reverse_values,
        log_base: axis.axes.log_base,
    }
    .markup();
    let title = axes::title_markup(&axis.axes.value_title, axis.axes.value_title_font.as_ref());
    let format = axes::format_markup(axis.axes.value_format.as_ref(), ChartKind::Line);
    let ticks = axes::tick_markup(false, &axis.axes);
    let value_font = axes::label_text_markup(false, &axis.axes);
    let category_font = axes::label_text_markup(true, &axis.axes);
    let value_line = axes::line_markup(axis.axes.value_line.as_ref())?;
    let category_line = axes::line_markup(axis.axes.category_line.as_ref())?;
    let display_units = axes::display_unit_markup(&axis.axes);
    let units: String = [
        ("majorUnit", axis.major_unit),
        ("minorUnit", axis.minor_unit),
    ]
    .into_iter()
    .filter_map(|(key, value)| value.map(|value| format!(r#"<c:{key} val="{value}"/>"#)))
    .collect();
    let hidden = u8::from(axis.hidden);
    let labels = axes::label_position_markup(axis.value_label_position.as_deref());
    let category_hidden = u8::from(axis.category.is_none());
    let category_side = if axis.category.is_some() { "t" } else { "b" };
    let category_cross = if axis.category.is_some() {
        "max"
    } else {
        "autoZero"
    };
    let category_orientation = orientation(axis, category_orientation);
    let crossing = cross_between(axis, crossing);
    let category_title = axes::title_markup(
        &axis.axes.category_title,
        axis.axes.category_title_font.as_ref(),
    );
    let category_ticks = axes::tick_markup(true, &axis.axes);
    let category_skip = axis
        .axes
        .category_label_skip
        .map_or_else(String::new, |skip| {
            format!(r#"<c:tickLblSkip val="{skip}"/>"#)
        });
    let category_labels = axes::label_position_markup(
        axis.category
            .as_ref()
            .map_or(Some("nextTo"), |axis| axis.label_position.as_deref()),
    );
    Ok(format!(
        r#"<c:valAx xmlns:c="{C}"><c:axId val="{value}"/>{scale}<c:delete val="{hidden}"/>
          <c:axPos val="r"/>{title}{format}{ticks}{labels}{value_line}{value_font}
          <c:crossAx val="{category}"/><c:crosses val="max"/><c:crossBetween val="{crossing}"/>{units}{display_units}</c:valAx>
        <c:catAx xmlns:c="{C}"><c:axId val="{category}"/><c:scaling><c:orientation val="{category_orientation}"/></c:scaling>
          <c:delete val="{category_hidden}"/><c:axPos val="{category_side}"/>{category_title}{category_ticks}
          {category_labels}{category_line}{category_font}<c:crossAx val="{value}"/><c:crosses val="{category_cross}"/>
          <c:auto val="1"/><c:lblAlgn val="ctr"/>{category_skip}</c:catAx>"#
    ))
}

fn orientation(axis: &ChartSecondaryAxis, primary: &'static str) -> &'static str {
    if let Some(date) = &axis.category_date_scale {
        return if date.reverse_categories {
            "maxMin"
        } else {
            "minMax"
        };
    }
    axis.category.as_ref().map_or(
        primary,
        |axis| {
            if axis.reverse { "maxMin" } else { "minMax" }
        },
    )
}

fn cross_between(axis: &ChartSecondaryAxis, primary: &'static str) -> &'static str {
    if let Some(date) = &axis.category_date_scale {
        return if date.between_categories {
            "between"
        } else {
            "midCat"
        };
    }
    axis.category.as_ref().map_or(
        primary,
        |axis| {
            if axis.between { "between" } else { "midCat" }
        },
    )
}

fn axis_id(node: Node<'_, '_>) -> Option<u32> {
    child(node, "axId")?.attribute("val")?.parse().ok()
}

fn group_axis_ids(plot: Node<'_, '_>, group: Node<'_, '_>) -> Result<[u32; 2]> {
    let [Some(category), Some(value)] =
        [false, true].map(|numerical| axes::axis(plot, group, numerical).and_then(axis_id))
    else {
        anyhow::bail!("图组缺少坐标轴标识")
    };
    Ok([category, value])
}

fn unused_axis_ids(plot: Node<'_, '_>) -> [u32; 2] {
    let ids: BTreeSet<_> = plot.children().filter_map(axis_id).collect();
    let mut free = (102..).filter(|id| !ids.contains(id));
    [free.next().unwrap(), free.next().unwrap()]
}

fn moved_series(xml: &str, node: Node<'_, '_>, template: Node<'_, '_>) -> String {
    let mut markup = xml[node.range()].to_owned();
    let target_columns = template.has_tag_name((C, "barChart"));
    let source_columns = node
        .parent()
        .is_some_and(|group| group.has_tag_name((C, "barChart")));
    if target_columns != source_columns {
        let incompatible = if target_columns {
            &["marker", "smooth"][..]
        } else {
            &["invertIfNegative", "pictureOptions", "shape"][..]
        };
        let start = node.range().start;
        let mut removals: Vec<_> = node
            .children()
            .filter(|child| {
                child.tag_name().namespace() == Some(C)
                    && incompatible.contains(&child.tag_name().name())
            })
            .map(|child| child.range())
            .collect();
        if source_columns {
            removals.extend(
                std::iter::once(node)
                    .chain(
                        node.children()
                            .filter(|child| child.has_tag_name((C, "dPt"))),
                    )
                    .filter_map(|part| child(part, "spPr").and_then(super::fill))
                    .map(|fill| fill.range()),
            );
        }
        removals.sort_by_key(|range| std::cmp::Reverse(range.start));
        for range in removals {
            markup.replace_range(range.start - start..range.end - start, "");
        }
    }
    let open_name_end = markup
        .find(|ch: char| ch.is_ascii_whitespace() || ch == '>')
        .unwrap_or(markup.len());
    let opening_end = markup.find('>').unwrap_or(markup.len());
    let mut bindings = String::new();
    for ns in node.namespaces() {
        if ns.name() == Some("xml") || template.lookup_namespace_uri(ns.name()) == Some(ns.uri()) {
            continue;
        }
        let name = ns
            .name()
            .map_or_else(|| "xmlns".into(), |name| format!("xmlns:{name}"));
        let declared = markup[..opening_end]
            .match_indices(&name)
            .any(|(index, _)| {
                index > 0
                    && markup.as_bytes()[index - 1].is_ascii_whitespace()
                    && markup[index + name.len()..opening_end]
                        .trim_start()
                        .starts_with('=')
            });
        if !declared {
            let uri = crate::pptx::insert::escape(ns.uri()).replace('"', "&quot;");
            bindings.push_str(&format!(r#" {name}="{uri}""#));
        }
    }
    markup.insert_str(open_name_end, &bindings);
    markup
}

fn regrouped_xml(
    xml: &str,
    template: Node<'_, '_>,
    members: &[Node<'_, '_>],
    ids: [u32; 2],
) -> Result<String> {
    let mut edits = ChartXmlEdits::default();
    assign_group(&mut edits, template, ids)?;
    let mut series = super::super::series_nodes(template);
    let markup = members
        .iter()
        .map(|&member| moved_series(xml, member, template))
        .collect();
    if let Some(first) = series.next() {
        edits.spans.push((first.range(), markup));
    } else {
        let following = template
            .children()
            .find(|node| {
                node.tag_name().namespace() == Some(C)
                    && [
                        "dLbls",
                        "dropLines",
                        "hiLowLines",
                        "upDownBars",
                        "marker",
                        "smooth",
                        "axId",
                        "extLst",
                    ]
                    .contains(&node.tag_name().name())
            })
            .context("缺少组合图组的系列插入位置")?;
        let position = following.range().start;
        edits.spans.push((position..position, markup));
    }
    edits
        .spans
        .extend(series.map(|node| (node.range(), String::new())));
    let root = template.range();
    for (range, _) in &mut edits.spans {
        *range = range.start - root.start..range.end - root.start;
    }
    Ok(edits.write(xml[root].to_owned()))
}

pub(in crate::pptx::chart) fn regroup(
    xml: &str,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<Option<String>> {
    let (Some(old), Some(next)) = (&before.combination, &after.combination) else {
        return Ok(None);
    };
    if old.column_indices == next.column_indices
        && old.column_count == next.column_count
        && old.secondary_lines.as_ref().map(|group| &group.indices)
            == next.secondary_lines.as_ref().map(|group| &group.indices)
    {
        return Ok(None);
    }
    let doc = Document::parse(&xml)?;
    let (_, plot, columns) = super::super::plot(doc.root())?;
    let [primary, secondary] = super::super::line_groups(plot, columns);
    let template = primary.or(secondary).context("缺少折线图组")?;
    let mut groups = [Vec::new(), Vec::new(), Vec::new()];
    for (index, series) in super::super::ordered_series(plot, columns)
        .into_iter()
        .enumerate()
    {
        let group = next.line_index(index).map_or(0, |line| {
            1 + usize::from(next.line_uses_secondary_axis(line))
        });
        groups[group].push(series);
    }
    let primary_ids = group_axis_ids(plot, columns)?;
    let secondary_ids = secondary
        .map(|line| group_axis_ids(plot, line))
        .transpose()?
        .unwrap_or_else(|| unused_axis_ids(plot));
    let mut edits = ChartXmlEdits::default();
    for (((original, members), ids), fallback) in [Some(columns), primary, secondary]
        .into_iter()
        .zip(&groups)
        .zip([primary_ids, primary_ids, secondary_ids])
        .zip([columns, template, template])
    {
        if members.is_empty() {
            if let Some(original) = original {
                edits.spans.push((original.range(), String::new()));
            }
        } else {
            let group = regrouped_xml(xml, original.unwrap_or(fallback), members, ids)?;
            if let Some(original) = original {
                edits.spans.push((original.range(), group));
            } else {
                edits.insert(
                    &xml,
                    plot,
                    &["catAx", "dateAx", "valAx", "dTable", "spPr", "extLst"],
                    group,
                )?;
            }
        }
    }
    match (secondary, &next.secondary_axis) {
        (None, Some(axis)) => {
            let layout = before.axis_layout.as_ref();
            let orientation = layout.map_or("minMax", ChartAxisLayout::orientation);
            let crossing = layout.map_or("between", ChartAxisLayout::cross_between);
            edits.insert(
                &xml,
                plot,
                &["dTable", "spPr", "extLst"],
                markup(axis, secondary_ids, orientation, crossing)?,
            )?;
        }
        (Some(line), None) => {
            for value in [false, true] {
                if let Some(axis) = axes::axis(plot, line, value)
                    && axis_id(axis).is_some_and(|id| !primary_ids.contains(&id))
                {
                    edits.spans.push((axis.range(), String::new()));
                }
            }
        }
        _ => {}
    }
    Ok(Some(edits.write(xml.to_owned())))
}

fn assign_group(edits: &mut ChartXmlEdits, line: Node<'_, '_>, ids: [u32; 2]) -> Result<()> {
    let references = line
        .children()
        .filter(|node| node.has_tag_name((C, "axId")));
    for (reference, id) in references.zip(ids) {
        let value = reference
            .attribute_node("val")
            .context("图组坐标轴缺少标识")?;
        edits.spans.push((value.range_value(), id.to_string()));
    }
    Ok(())
}

pub(super) fn update_group(
    edits: &mut ChartXmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    primary: Node<'_, '_>,
    line: Node<'_, '_>,
    before: &ChartStyle,
    after: &ChartStyle,
) -> Result<()> {
    let old = before
        .combination
        .as_ref()
        .and_then(|combo| combo.secondary_axis.as_ref());
    let next = after
        .combination
        .as_ref()
        .and_then(|combo| combo.secondary_axis.as_ref());
    let primary_orientation = |style: &ChartStyle| {
        style
            .axis_layout
            .as_ref()
            .map_or("minMax", ChartAxisLayout::orientation)
    };
    let crossing = |style: &ChartStyle| {
        style
            .axis_layout
            .as_ref()
            .map_or("between", ChartAxisLayout::cross_between)
    };
    match (old, next) {
        (None, None) => {}
        (None, Some(next)) => {
            let ids = unused_axis_ids(plot);
            assign_group(edits, line, ids)?;
            edits.insert(
                xml,
                plot,
                &["dTable", "spPr", "extLst"],
                markup(next, ids, primary_orientation(after), crossing(after))?,
            )?;
        }
        (Some(_), None) => {
            let primary_axes = [false, true].map(|numerical| axes::axis(plot, primary, numerical));
            let ids = primary_axes.map(|axis| axis.and_then(axis_id));
            let [Some(category), Some(value)] = ids else {
                anyhow::bail!("图表缺少主坐标轴标识")
            };
            assign_group(edits, line, [category, value])?;
            for numerical in [false, true] {
                if let Some(axis) = axes::axis(plot, line, numerical)
                    && !primary_axes.contains(&Some(axis))
                {
                    edits.spans.push((axis.range(), String::new()));
                }
            }
        }
        (Some(old), Some(next)) => {
            update(edits, xml, plot, line, old, next)?;
            let next_orientation = orientation(next, primary_orientation(after));
            if !next.shared_category_axis
                && next.category_date_scale.is_none()
                && orientation(old, primary_orientation(before)) != next_orientation
            {
                let scale = axes::axis(plot, line, false)
                    .and_then(|axis| child(axis, "scaling"))
                    .context("缺少次类别轴的刻度方向")?;
                edits.scalar(
                    xml,
                    scale,
                    "orientation",
                    &["max", "min", "extLst"],
                    Some(next_orientation.into()),
                )?;
            }
            let next_crossing = cross_between(next, crossing(after));
            if cross_between(old, crossing(before)) != next_crossing {
                let axis = axes::axis(plot, line, true).context("缺少次坐标轴")?;
                edits.scalar(
                    xml,
                    axis,
                    "crossBetween",
                    &["majorUnit", "minorUnit", "dispUnits", "extLst"],
                    Some(next_crossing.into()),
                )?;
            }
        }
    }
    Ok(())
}

pub(in crate::pptx::chart) fn edit_visibility(
    combination: Option<&mut crate::document::ChartCombination>,
    options: &Map<String, Value>,
    primary: Option<&ChartAxisLayout>,
) -> Result<()> {
    if let Some(visible) = options.get("axesVisible")
        && let Some(combo) = combination
        && let Some(axis) = combo.secondary_axis.as_mut()
    {
        let mut visibility = json!({"valueAxisVisible":visible});
        if !combo.stock_prices && !axis.shared_category_axis {
            visibility["categoryVisible"] = visible.clone();
        }
        edit(axis, visibility, primary)?;
    }
    Ok(())
}

pub(super) fn edit(
    axis: &mut ChartSecondaryAxis,
    options: Value,
    primary: Option<&ChartAxisLayout>,
) -> Result<()> {
    let mut edits: Map<String, Value> = serde_json::from_value(options)?;
    axes::edit_date_axis(&mut axis.category_date_scale, &mut edits)?;
    ensure!(
        !axis.shared_category_axis
            || ![
                "categoryVisible",
                "categoryReverse",
                "categoryPosition",
                "categoryAxisTitle",
                "categoryTitleFont",
                "categoryAxisLine",
                "categoryAxisFormat",
                "categoryAxisFont",
                "categoryLabelRotation",
                "categoryLabelOffset",
                "categoryLabelSkip",
                "categoryMajorTickMark",
            ]
            .iter()
            .any(|key| edits.contains_key(*key)),
        "柱形和折线共用主类别轴，请修改主类别轴"
    );
    ensure!(
        axis.category_date_scale.is_none() || !edits.contains_key("categoryLabelSkip"),
        "标签显示间隔仅适用于文本类别轴"
    );
    if let Some(visible) = edits.remove("valueAxisVisible") {
        axis.hidden = !serde_json::from_value::<bool>(visible)?;
    }
    if let Some(position) = edits.remove("valueLabelPosition") {
        axis.value_label_position = axes::label_position_option(&position)?;
        axis.labels_hidden = axis.value_label_position.as_deref() == Some("none");
        axis.axes.value_labels_hidden = axis.labels_hidden;
    }
    if let Some(visible) = edits.remove("categoryVisible") {
        if serde_json::from_value::<bool>(visible)? {
            axis.category.get_or_insert_with(|| ChartSecondaryCategory {
                reverse: axis.category_date_scale.as_ref().map_or_else(
                    || primary.is_some_and(|layout| layout.reverse_categories),
                    |date| date.reverse_categories,
                ),
                between: axis.category_date_scale.as_ref().map_or_else(
                    || primary.is_none_or(|layout| layout.between_categories),
                    |date| date.between_categories,
                ),
                label_position: Some("high".into()),
            });
        } else {
            axis.category = None;
        }
    }
    if let Some(reverse) = edits.remove("categoryReverse") {
        let reverse = serde_json::from_value(reverse)?;
        axis.category.as_mut().context("请先显示次类别轴")?.reverse = reverse;
        if let Some(date) = &mut axis.category_date_scale {
            date.reverse_categories = reverse;
        }
    }
    if let Some(position) = edits.remove("categoryPosition") {
        axis.category
            .as_mut()
            .context("请先显示次类别轴")?
            .label_position = axes::label_position_option(&position)?;
    }
    let [min, max] = &mut axis.bounds;
    for (field, target) in [
        ("axisMin", min),
        ("axisMax", max),
        ("majorUnit", &mut axis.major_unit),
        ("minorUnit", &mut axis.minor_unit),
    ] {
        if let Some(value) = edits.remove(field) {
            *target = serde_json::from_value(value)?;
        }
    }
    if let [Some(min), Some(max)] = axis.bounds {
        ensure!(min < max, "次坐标轴下限须小于上限");
    }
    ensure!(
        [axis.major_unit, axis.minor_unit]
            .into_iter()
            .flatten()
            .all(|step| step > 0.0),
        "次坐标轴刻度间隔须为正数"
    );
    ensure!(
        edits.keys().all(|key| matches!(
            key.as_str(),
            "valueAxisTitle"
                | "categoryAxisTitle"
                | "valueTitleFont"
                | "categoryTitleFont"
                | "valueAxisLine"
                | "categoryAxisLine"
                | "categoryAxisFormat"
                | "categoryAxisFont"
                | "categoryLabelRotation"
                | "categoryLabelOffset"
                | "categoryLabelSkip"
                | "categoryMajorTickMark"
                | "axisFont"
                | "valueAxisFont"
                | "axisNumberFormat"
                | "reverseValues"
                | "logBase"
                | "valueMajorTickMark"
                | "valueMinorTickMark"
                | "displayUnit"
                | "showDisplayUnitLabel"
                | "displayUnitLabelText"
                | "displayUnitLabelPosition"
        )),
        "无法识别次坐标轴设置"
    );
    let shared_font = axis
        .shared_category_axis
        .then(|| axis.axes.category_font.clone());
    axes::edit(&mut axis.axes, ChartKind::Line, &mut edits)?;
    if let Some(font) = shared_font {
        axis.axes.category_font = font;
    }
    axes::validate_scale(&axis.axes, axis.bounds)
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    line: Node<'_, '_>,
    old: &ChartSecondaryAxis,
    next: &ChartSecondaryAxis,
) -> Result<()> {
    if old == next {
        return Ok(());
    }
    let value = axes::axis(plot, line, true).context("图表缺少次坐标轴")?;
    if old.hidden != next.hidden {
        axes::write_hidden(edits, xml, value, next.hidden)?;
    }
    if old.value_label_position != next.value_label_position {
        edits.scalar(
            xml,
            value,
            "tickLblPos",
            &["spPr", "txPr", "crossAx"],
            next.value_label_position.clone(),
        )?;
    }
    let scale = |axis: &ChartSecondaryAxis| axes::Scale {
        bounds: axis.bounds,
        reverse: axis.axes.reverse_values,
        log_base: axis.axes.log_base,
    };
    axes::update_scale(edits, xml, value, scale(old), scale(next))?;
    if let (Some(before), Some(after)) = (&old.category_date_scale, &next.category_date_scale)
        && before != after
    {
        axes::update_date_axis(edits, xml, plot, line, before, after)?;
    }
    axes::update(
        edits,
        xml,
        plot,
        line,
        (ChartKind::Line, ChartKind::Line),
        &old.axes,
        &next.axes,
    )?;
    if old.category.as_ref().map(|axis| &axis.label_position)
        != next.category.as_ref().map(|axis| &axis.label_position)
    {
        let axis = axes::axis(plot, line, false).context("图表缺少次类别轴")?;
        let visible = next.category.is_some();
        if old.category.is_some() != visible {
            for (key, tail, value) in [
                ("delete", &["axPos"][..], if visible { "0" } else { "1" }),
                (
                    "axPos",
                    &["title", "numFmt", "majorTickMark", "tickLblPos", "crossAx"][..],
                    if visible { "t" } else { "b" },
                ),
                (
                    "crosses",
                    &[
                        "crossesAt",
                        "auto",
                        "lblAlgn",
                        "lblOffset",
                        "baseTimeUnit",
                        "majorUnit",
                        "majorTimeUnit",
                        "minorUnit",
                        "minorTimeUnit",
                        "extLst",
                    ][..],
                    if visible { "max" } else { "autoZero" },
                ),
            ] {
                edits.scalar(xml, axis, key, tail, Some(value.into()))?;
            }
        }
        let position = next
            .category
            .as_ref()
            .map_or_else(|| Some("nextTo".into()), |axis| axis.label_position.clone());
        edits.scalar(
            xml,
            axis,
            "tickLblPos",
            &["spPr", "txPr", "crossAx"],
            position,
        )?;
    }
    for (key, tail, old, next) in [
        (
            "majorUnit",
            &["minorUnit", "dispUnits", "extLst"][..],
            old.major_unit,
            next.major_unit,
        ),
        (
            "minorUnit",
            &["dispUnits", "extLst"][..],
            old.minor_unit,
            next.minor_unit,
        ),
    ] {
        if old != next {
            edits.scalar(xml, value, key, tail, next.map(|step| step.to_string()))?;
        }
    }
    Ok(())
}
