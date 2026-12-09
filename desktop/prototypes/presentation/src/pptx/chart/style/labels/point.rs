use super::{
    C, ChartXmlEdits, child, cli_number_format, cli_separator_mode, plain_text, position,
    series_label_group, take_number_format, take_separator, update_panel,
};
use crate::{
    document::{ChartLabelLayout, ChartLabelSettings, ChartLabels, ChartPointLabel, ChartSeries},
    pptx::{Document, Node},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const BOUNDS: [&str; 4] = ["x", "y", "w", "h"];
const MODES: [&str; 4] = ["xMode", "yMode", "wMode", "hMode"];

pub(super) fn cli_property(
    options: &mut Map<String, Value>,
    key: &str,
    value: &str,
) -> Result<bool> {
    let (series, label) = if let Some((series, label)) = key
        .strip_prefix("series")
        .and_then(|key| key.split_once(".dataLabel"))
    {
        (
            series
                .parse::<usize>()?
                .checked_sub(1)
                .context("图表系列编号从 1 开始")?,
            label,
        )
    } else if let Some(label) = key
        .strip_prefix("dataLabel")
        .filter(|key| key.starts_with(|c: char| c.is_ascii_digit()))
    {
        (0, label)
    } else {
        return Ok(false);
    };
    let (category, prop) = label.split_once('.').context("缺少单点标签属性")?;
    let category = category
        .parse::<usize>()?
        .checked_sub(1)
        .context("数据点编号从 1 开始")?;
    let value = match prop {
        "text" => {
            if value.is_empty() {
                Value::Null
            } else {
                json!(value)
            }
        }
        "position" => json!(position(value)?),
        "separator" => json!(value),
        "separatorMode" => cli_separator_mode(value)?,
        "legendKey" if matches!(value, "auto" | "inherit" | "") => Value::Null,
        "legendKey" => json!(value.parse::<bool>()?),
        "numFmt" if matches!(value, "auto" | "inherit" | "") => Value::Null,
        "numFmt" => cli_number_format(value),
        key if BOUNDS.contains(&key) => {
            if matches!(value, "" | "auto" | "default") {
                Value::Null
            } else {
                let value = value.parse::<f64>()?;
                ensure!(value.is_finite(), "单点标签布局需要有限数值");
                json!(value)
            }
        }
        _ => anyhow::bail!("无法识别单点标签属性 {prop}"),
    };
    let prop = if prop == "separatorMode" {
        "separator"
    } else {
        prop
    };
    let groups = options
        .entry("pointLabels")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .unwrap();
    let group = groups
        .entry(series.to_string())
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .unwrap();
    let point = group
        .entry(category.to_string())
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .unwrap();
    ensure!(
        point.insert(prop.into(), value).is_none(),
        "单点标签属性 {prop} 重复"
    );
    Ok(true)
}

pub(super) fn edit<T: std::borrow::Borrow<ChartSeries>>(
    labels: &mut ChartLabels,
    series_data: &[T],
    input: Value,
    area: bool,
    synthetic_point: bool,
) -> Result<()> {
    let groups: BTreeMap<usize, BTreeMap<usize, Map<String, Value>>> =
        serde_json::from_value(input)?;
    for (series, points) in groups {
        let values = &series_data
            .get(series)
            .context("单点标签的系列编号越界")?
            .borrow()
            .values;
        for (category, mut patch) in points {
            ensure!(
                values.get(category).is_some_and(Option::is_some)
                    || (synthetic_point && series == 0 && category == values.len()),
                "单点标签须指向有数据的类别"
            );
            let group = labels.series.get(&series);
            let before = group.and_then(|group| group.points.get(&category));
            let mut next = before.cloned().unwrap_or_default();
            if let Some(text) = patch.remove("text") {
                next.text = serde_json::from_value(text)?;
                ensure!(
                    next.text.as_deref().is_none_or(plain_text),
                    "单点标签文字无效"
                );
                super::super::text::replace_title_run_text(
                    &mut next.text_runs,
                    next.text.as_deref().unwrap_or_default(),
                )?;
                if next.text.is_none() {
                    next.text_box = None;
                }
            }
            if let Some(requested) = patch.remove("position") {
                let requested: Option<String> = serde_json::from_value(requested)?;
                ensure!(!area || requested.is_none(), "面积图标签使用自动定位");
                next.settings.position = requested.as_deref().map_or(Ok(None), position)?;
            }
            if let Some(format) = take_number_format(&mut patch, "numFmt")? {
                next.settings.number_format = format;
            }
            if let Some(separator) = take_separator(&mut patch, "separator")? {
                next.settings.separator = separator;
            }
            if let Some(legend_key) = patch.remove("legendKey") {
                next.settings.legend_key = serde_json::from_value(legend_key)?;
            }
            let mut layout = next.layout.take().unwrap_or_default();
            for (i, key) in BOUNDS.iter().enumerate() {
                if let Some(value) = patch.remove(*key) {
                    let value: Option<f64> = serde_json::from_value(value)?;
                    ensure!(
                        value.is_none_or(|value| (0. ..=1.).contains(&value)),
                        "单点标签布局须在 0 到 1 之间"
                    );
                    layout.bounds[i] = value;
                    if i < 2 || value.is_none() {
                        layout.edge[i] = i < 2 && value.is_some();
                    }
                }
            }
            ensure!(patch.is_empty(), "单点标签包含未知属性");
            next.layout = layout.bounds.iter().any(Option::is_some).then_some(layout);
            if Some(&next) == before || (before.is_none() && next == ChartPointLabel::default()) {
                continue;
            }
            if next.text.is_some() || next.layout.is_some() || next.settings.position.is_some() {
                let inherited = group.map(|group| &group.settings);
                let defaults = &labels.chart.settings;
                next.settings.deleted = next
                    .settings
                    .deleted
                    .or(inherited.and_then(|s| s.deleted))
                    .or(defaults.deleted)
                    .map(|_| false);
                let show = |field: fn(&ChartLabelSettings) -> Option<bool>| {
                    field(&next.settings)
                        .or(inherited.and_then(field))
                        .or(field(defaults))
                        .unwrap_or(false)
                };
                let value = show(|s| s.value);
                let category = show(|s| s.category);
                let series = show(|s| s.series);
                let percent = show(|s| s.percent);
                let bubble_size = show(|s| s.bubble_size);
                let visible =
                    value || category || series || percent || bubble_size || show(|s| s.legend_key);
                if before.is_none() {
                    next.settings.value = Some(value || !visible);
                    next.settings.category = Some(category);
                    next.settings.series = Some(series);
                } else if !visible {
                    next.settings.value = Some(true);
                }
            }
            labels
                .series
                .entry(series)
                .or_insert_with(|| series_label_group(&labels.chart.settings))
                .points
                .insert(category, next);
        }
    }
    Ok(())
}

pub(super) fn read_layout(node: Node<'_, '_>) -> Option<ChartLabelLayout> {
    let base = child(node, "layout").and_then(|layout| child(layout, "manualLayout"));
    let extension = extension_layout(node).and_then(|layout| child(layout, "manualLayout"));
    let coord = |key| {
        base.and_then(|node| child(node, key))
            .or_else(|| extension.and_then(|node| child(node, key)))
    };
    let bounds = BOUNDS.map(|key| crate::pptx::chart::number(coord(key)));
    bounds
        .iter()
        .any(Option::is_some)
        .then(|| ChartLabelLayout {
            bounds,
            edge: MODES
                .map(|key| coord(key).and_then(|node| node.attribute("val")) == Some("edge")),
        })
}

fn extension_layout<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    super::leader_extension(node, "layout")
}

fn update_layout(
    edits: &mut ChartXmlEdits,
    xml: &str,
    node: Node<'_, '_>,
    before: Option<&ChartLabelLayout>,
    after: Option<&ChartLabelLayout>,
) -> Result<()> {
    let layout = child(node, "layout");
    let manual = layout.and_then(|layout| child(layout, "manualLayout"));
    let extension = extension_layout(node);
    if let Some(ext_manual) = extension.and_then(|layout| child(layout, "manualLayout")) {
        let uses_extension = BOUNDS.map(|key| {
            manual.and_then(|manual| child(manual, key)).is_none()
                && child(ext_manual, key).is_some()
        });
        let select = |value: Option<&ChartLabelLayout>, in_extension| {
            let mut result = value?.clone();
            for (index, &in_ext) in uses_extension.iter().enumerate() {
                if in_ext != in_extension {
                    result.bounds[index] = None;
                    result.edge[index] = false;
                }
            }
            result.bounds.iter().any(Option::is_some).then_some(result)
        };
        let old_ext = select(before, true);
        let new_ext = select(after, true);
        if old_ext != new_ext {
            if new_ext.is_none() {
                edits
                    .spans
                    .push((extension.unwrap().range(), String::new()));
            } else {
                update_manual_layout(
                    edits,
                    xml,
                    node,
                    extension,
                    old_ext.as_ref(),
                    new_ext.as_ref(),
                )?;
            }
        }
        return update_manual_layout(
            edits,
            xml,
            node,
            layout,
            select(before, false).as_ref(),
            select(after, false).as_ref(),
        );
    }
    update_manual_layout(edits, xml, node, layout, before, after)
}

fn update_manual_layout(
    edits: &mut ChartXmlEdits,
    xml: &str,
    node: Node<'_, '_>,
    layout: Option<Node<'_, '_>>,
    before: Option<&ChartLabelLayout>,
    after: Option<&ChartLabelLayout>,
) -> Result<()> {
    if before == after {
        return Ok(());
    }
    let manual = layout.and_then(|layout| child(layout, "manualLayout"));
    let Some(after) = after else {
        if let Some(manual) = manual {
            edits.spans.push((manual.range(), String::new()));
        }
        return Ok(());
    };
    let defaults = ChartLabelLayout::default();
    let before = before.unwrap_or(&defaults);
    if let Some(manual) = manual {
        for (i, key) in MODES.iter().enumerate() {
            if before.edge[i] == after.edge[i] {
                continue;
            }
            let following = [&MODES[i + 1..], BOUNDS.as_slice(), &["extLst"]].concat();
            edits.scalar(
                xml,
                manual,
                key,
                &following,
                after.edge[i].then(|| "edge".into()),
            )?;
        }
        for (i, key) in BOUNDS.iter().enumerate() {
            if before.bounds[i] == after.bounds[i] {
                continue;
            }
            let following = [&BOUNDS[i + 1..], &["extLst"]].concat();
            edits.scalar(
                xml,
                manual,
                key,
                &following,
                after.bounds[i].map(|value| value.to_string()),
            )?;
        }
    } else {
        let mut markup = format!(r#"<c:manualLayout xmlns:c="{C}">"#);
        for (key, edge) in MODES.iter().zip(after.edge) {
            if edge {
                markup += &super::super::scalar(key, "edge");
            }
        }
        for (key, value) in BOUNDS.iter().zip(after.bounds) {
            if let Some(value) = value {
                markup += &super::super::scalar(key, &value.to_string());
            }
        }
        markup += "</c:manualLayout>";
        if let Some(layout) = layout {
            edits.insert(xml, layout, &["extLst"], markup)?;
        } else {
            edits.insert(
                xml,
                node,
                super::following("layout"),
                format!(r#"<c:layout xmlns:c="{C}">{markup}</c:layout>"#),
            )?;
        }
    }
    Ok(())
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    node: Node<'_, '_>,
    before: &ChartPointLabel,
    after: &ChartPointLabel,
) -> Result<()> {
    if before.layout != after.layout {
        update_layout(
            edits,
            xml,
            node,
            before.layout.as_ref(),
            after.layout.as_ref(),
        )?;
    }
    if before.text != after.text {
        super::super::text::update(
            edits,
            xml,
            node,
            after.text.as_deref(),
            super::following("tx"),
            (!before.text_runs.is_empty() && after.text.is_some()).then_some(
                super::super::text::AxisTitleFormatting {
                    font: &after.settings.font,
                    runs: &after.text_runs,
                    previous: &before.text_runs,
                },
            ),
        )?;
    }
    update_panel(edits, xml, node, &before.settings, &after.settings)
}

pub(super) fn markup(index: usize, model: &ChartPointLabel) -> Result<String> {
    let xml = format!(r#"<c:dLbl xmlns:c="{C}"><c:idx val="{index}"/></c:dLbl>"#);
    let doc = Document::parse(&xml)?;
    let mut edits = ChartXmlEdits::default();
    update(
        &mut edits,
        &xml,
        doc.root_element(),
        &ChartPointLabel::default(),
        model,
    )?;
    Ok(edits.write(xml))
}
