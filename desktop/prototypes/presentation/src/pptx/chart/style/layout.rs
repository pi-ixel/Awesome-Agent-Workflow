use super::{C, ChartXmlEdits, child, scalar};
use crate::{
    document::ChartManualLayout,
    pptx::{Node, chart::number},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};

const MODES: [&str; 4] = ["xMode", "yMode", "wMode", "hMode"];
const BOUNDS: [&str; 4] = ["x", "y", "w", "h"];
const TITLE_LAYOUT: &str = "titleLayout";
const TITLE_COMPONENTS: &str = "titleLayoutComponents";

pub(crate) fn title_cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let key = key.to_ascii_lowercase();
    if key == "titlelayout" || key == "title.layout" && !value.contains(':') {
        let position = from_cli(value)?.map(|mut layout| {
            layout.inner = false;
            layout
        });
        ensure!(
            patch.insert(TITLE_LAYOUT.into(), json!(position)).is_none(),
            "标题布局重复"
        );
        return Ok(true);
    }
    let Some(component) = key.strip_prefix("title.") else {
        return Ok(false);
    };
    if !BOUNDS.contains(&component) && component != "layout" {
        return Ok(false);
    }
    let components = patch
        .entry(TITLE_COMPONENTS)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("标题布局参数错误")?;
    let entries = if component == "layout" {
        value
            .split(',')
            .map(|entry| entry.split_once(':').context("标题布局需使用 x:数值"))
            .collect::<Result<Vec<_>>>()?
    } else {
        vec![(component, value)]
    };
    for (name, value) in entries {
        let name = name.trim().to_ascii_lowercase();
        let value = value.trim();
        ensure!(BOUNDS.contains(&name.as_str()), "未知标题布局属性");
        let value = if matches!(value, "auto" | "none") {
            None
        } else {
            Some(value.parse::<f64>()?)
        };
        ensure!(value.is_none_or(f64::is_finite), "标题布局须为有限数值");
        ensure!(
            components.insert(name, json!(value)).is_none(),
            "标题布局属性重复"
        );
    }
    Ok(true)
}

pub(in crate::pptx::chart) fn edit_title(
    before: &Option<ChartManualLayout>,
    patch: &mut Map<String, Value>,
) -> Result<Option<ChartManualLayout>> {
    let whole = patch.remove(TITLE_LAYOUT);
    let components = patch.remove(TITLE_COMPONENTS);
    if whole.is_none() && components.is_none() {
        return Ok(before.clone());
    }
    let mut layout: Option<ChartManualLayout> =
        whole.map_or_else(|| Ok(before.clone()), serde_json::from_value)?;
    if let Some(components) = components {
        let components: Map<String, Value> = serde_json::from_value(components)?;
        let layout = layout.get_or_insert_with(|| ChartManualLayout {
            inner: false,
            edge: [true, true, false, false],
            ..Default::default()
        });
        for (name, value) in components {
            let index = BOUNDS
                .iter()
                .position(|bound| *bound == name)
                .context("未知标题布局属性")?;
            layout.bounds[index] = serde_json::from_value(value)?;
            layout.edge[index] = index < 2;
        }
    }
    if let Some(position) = &mut layout {
        position.inner = false;
        if position.bounds.iter().all(Option::is_none) {
            layout = None;
        }
    }
    validate(&layout)?;
    Ok(layout)
}

pub(in crate::pptx::chart) fn read(plot: Node<'_, '_>) -> Option<ChartManualLayout> {
    let manual = child(child(plot, "layout")?, "manualLayout")?;
    let bounds = BOUNDS.map(|key| number(child(manual, key)));
    if bounds.iter().all(Option::is_none) {
        return None;
    }
    Some(ChartManualLayout {
        inner: plot.has_tag_name((C, "plotArea")) && value(manual, "layoutTarget") == Some("inner"),
        bounds,
        edge: MODES.map(|key| value(manual, key) == Some("edge")),
    })
}

fn value<'a, 'i>(node: Node<'a, 'i>, key: &str) -> Option<&'a str> {
    child(node, key)?.attribute("val")
}

pub(crate) fn from_cli(value: &str) -> Result<Option<ChartManualLayout>> {
    if matches!(value, "none" | "auto") {
        return Ok(None);
    }
    let (inner, value) = value
        .strip_prefix("outer:")
        .map_or((true, value), |bounds| (false, bounds));
    let bounds: Vec<_> = value
        .split(',')
        .map(|entry| entry.trim().parse().map(Some))
        .collect::<Result<_, std::num::ParseFloatError>>()?;
    let layout = Some(ChartManualLayout {
        inner,
        bounds: bounds
            .try_into()
            .ok()
            .context("图表手动布局需要 x,y,w,h 四个比例")?,
        edge: [true, true, false, false],
    });
    validate(&layout)?;
    Ok(layout)
}

pub(in crate::pptx::chart) fn validate(value: &Option<ChartManualLayout>) -> Result<()> {
    let Some(layout) = value else { return Ok(()) };
    ensure!(
        layout
            .bounds
            .iter()
            .enumerate()
            .all(|(i, value)| value.is_none_or(|value| {
                let min = if i < 2 && !layout.edge[i] { -1. } else { 0. };
                (min..=1.).contains(&value) && (i < 2 || value > 0.)
            })),
        "手动布局坐标或尺寸超出图表范围"
    );
    if let [Some(x), Some(y), Some(w), Some(h)] = layout.bounds
        && layout.edge == [true, true, false, false]
    {
        ensure!(
            x + w <= 1. + 1e-9 && y + h <= 1. + 1e-9,
            "手动布局超出图表范围"
        );
    }
    Ok(())
}

fn components(
    layout: &ChartManualLayout,
    has_plot_target: bool,
) -> impl Iterator<Item = (&'static str, Option<String>)> + '_ {
    std::iter::once((
        "layoutTarget",
        has_plot_target.then(|| if layout.inner { "inner" } else { "outer" }.into()),
    ))
    .chain(
        MODES
            .into_iter()
            .zip(layout.edge.map(|edge| edge.then(|| "edge".into()))),
    )
    .chain(
        BOUNDS
            .into_iter()
            .zip(layout.bounds.map(|val| val.map(|val| val.to_string()))),
    )
}

fn manual_markup(layout: &ChartManualLayout, has_plot_target: bool) -> String {
    let children: String = components(layout, has_plot_target)
        .filter_map(|(key, value)| value.map(|value| scalar(key, &value)))
        .collect();
    format!(r#"<c:manualLayout xmlns:c="{C}">{children}</c:manualLayout>"#)
}

pub(in crate::pptx::chart) fn markup(layout: Option<&ChartManualLayout>) -> String {
    layout.map_or_else(
        || "<c:layout/>".into(),
        |layout| layout_markup(layout, true),
    )
}

pub(in crate::pptx::chart) fn element_markup(layout: Option<&ChartManualLayout>) -> String {
    layout.map_or_else(String::new, |layout| layout_markup(layout, false))
}

fn layout_markup(layout: &ChartManualLayout, has_plot_target: bool) -> String {
    format!(
        r#"<c:layout xmlns:c="{C}">{}</c:layout>"#,
        manual_markup(layout, has_plot_target)
    )
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    after: Option<&ChartManualLayout>,
) -> Result<()> {
    let layout = child(plot, "layout");
    let has_plot_target = plot.has_tag_name((C, "plotArea"));
    if let Some(manual) = layout.and_then(|layout| child(layout, "manualLayout")) {
        let keys = [
            "layoutTarget",
            "xMode",
            "yMode",
            "wMode",
            "hMode",
            "x",
            "y",
            "w",
            "h",
            "extLst",
        ];
        for (index, key) in keys[..9].iter().enumerate() {
            let desired = after.and_then(|layout| {
                components(layout, has_plot_target)
                    .nth(index)
                    .and_then(|(_, value)| value)
            });
            edits.scalar(xml, manual, key, &keys[index + 1..], desired)?;
        }
    } else if let Some(after) = after {
        if let Some(layout) = layout {
            edits.insert(
                xml,
                layout,
                &["extLst"],
                manual_markup(after, has_plot_target),
            )?;
        } else if has_plot_target {
            edits.insert_before(
                xml,
                plot,
                plot.children().find(|node| node.is_element()),
                markup(Some(after)),
            )?;
        } else {
            edits.insert(
                xml,
                plot,
                if plot.has_tag_name((C, "title")) {
                    &["overlay", "spPr", "txPr", "extLst"]
                } else {
                    &["tx", "overlay", "spPr", "txPr", "extLst"]
                },
                layout_markup(after, false),
            )?;
        }
    }
    Ok(())
}
