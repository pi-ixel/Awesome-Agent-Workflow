use super::{C, ChartXmlEdits, Node, child};
use crate::document::{ChartBar3D, ChartBar3DShape};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};

const VIEW_FIELDS: [&str; 6] = [
    "rotX",
    "hPercent",
    "rotY",
    "depthPercent",
    "rAngAx",
    "perspective",
];

fn parse_shape(text: &str) -> Result<ChartBar3DShape> {
    use ChartBar3DShape::*;
    Ok(match text.to_ascii_lowercase().as_str() {
        "box" => Box,
        "cylinder" => Cylinder,
        "cone" => Cone,
        "conetomax" => ConeToMax,
        "pyramid" => Pyramid,
        "pyramidtomax" => PyramidToMax,
        _ => anyhow::bail!("未知的三维柱条形状：{text}"),
    })
}

fn read_shape(parent: Node<'_, '_>) -> Result<Option<ChartBar3DShape>> {
    child(parent, "shape")
        .map(|shape| parse_shape(shape.attribute("val").unwrap_or("box")))
        .transpose()
}

pub(in crate::pptx::chart) fn read(
    graph: Node<'_, '_>,
    chart: Node<'_, '_>,
) -> Result<Option<ChartBar3D>> {
    let area = graph.has_tag_name((C, "area3DChart"));
    let line = graph.has_tag_name((C, "line3DChart"));
    let uses_series_axis = area || line;
    if !uses_series_axis && !graph.has_tag_name((C, "bar3DChart")) {
        return Ok(None);
    }
    let view = child(chart, "view3D");
    let value = |name| view.and_then(|view| child(view, name)?.attribute("val"));
    let number =
        |name| value(name).and_then(|value| value.trim_end_matches('%').parse::<u16>().ok());
    let base = if uses_series_axis {
        area_defaults(false)
    } else {
        ChartBar3D::default()
    };
    let grouping = child(graph, "grouping").and_then(|node| node.attribute("val"));
    let depth_series = grouping == Some("standard") || (uses_series_axis && grouping.is_none());
    let depth_axis = uses_series_axis
        .then(|| series_axis(graph.parent()?, graph))
        .flatten();
    let mut model = ChartBar3D {
        elevation: value("rotX")
            .and_then(|value| value.parse().ok())
            .unwrap_or(base.elevation),
        rotation: number("rotY").unwrap_or(base.rotation),
        depth_percent: number("depthPercent").unwrap_or(base.depth_percent),
        height_percent: number("hPercent"),
        right_angle_axes: value("rAngAx")
            .map(|value| !matches!(value, "0" | "false" | "off"))
            .unwrap_or(base.right_angle_axes),
        perspective: value("perspective")
            .and_then(|value| value.parse().ok())
            .unwrap_or(base.perspective),
        gap_depth: child(graph, "gapDepth")
            .and_then(|node| node.attribute("val")?.trim_end_matches('%').parse().ok())
            .unwrap_or(base.gap_depth),
        shape: read_shape(graph)?.unwrap_or_default(),
        series_shapes: super::super::series_nodes(graph)
            .map(read_shape)
            .collect::<Result<_>>()?,
        depth_series,
        series_axis_hidden: uses_series_axis
            && depth_series
            && depth_axis.is_none_or(|axis| {
                child(axis, "delete").is_some_and(|item| {
                    !matches!(item.attribute("val"), Some("0" | "false" | "off"))
                })
            }),
        series_labels_hidden: depth_axis
            .and_then(|axis| child(axis, "tickLblPos"))
            .and_then(|item| item.attribute("val"))
            == Some("none"),
        reverse_series: depth_axis
            .and_then(|axis| child(axis, "scaling"))
            .and_then(|scale| child(scale, "orientation"))
            .and_then(|orientation| orientation.attribute("val"))
            == Some("maxMin"),
    };
    model.trim_series_shapes();
    Ok(Some(model))
}

pub(in crate::pptx::chart) fn area_defaults(depth_series: bool) -> ChartBar3D {
    ChartBar3D {
        depth_series,
        right_angle_axes: false,
        ..ChartBar3D::default()
    }
}

pub(in crate::pptx::chart) fn validate_non_bar_edits(patch: &Map<String, Value>) -> Result<()> {
    ensure!(
        !patch.contains_key("bar3DShape") && !patch.contains_key("bar3DSeriesShapes"),
        "柱条形状设置仅适用于三维柱形图和条形图"
    );
    Ok(())
}

pub(crate) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let key = key.to_ascii_lowercase();
    if let Some((index, "shape" | "barshape")) = key
        .strip_prefix("series")
        .and_then(|rest| rest.split_once('.'))
    {
        let index: usize = index.parse()?;
        let shape = match value.to_ascii_lowercase().as_str() {
            "auto" | "inherit" => None,
            _ => Some(parse_shape(value)?),
        };
        let shapes = patch
            .entry("bar3DSeriesShapes")
            .or_insert_with(|| json!({}))
            .as_object_mut()
            .context("系列柱条形状需要编号映射")?;
        ensure!(
            shapes.insert(index.to_string(), json!(shape)).is_none(),
            "系列柱条形状重复"
        );
        return Ok(true);
    }
    if matches!(key.as_str(), "view3d" | "camera") || key == "perspective" && value.contains(',') {
        let values: Vec<_> = value.split(',').map(str::trim).collect();
        let [elevation, rotation, perspective] = values.as_slice() else {
            anyhow::bail!("三维视角需要仰角,旋转,透视三个整数");
        };
        for (field, value) in [
            ("bar3DElevation", json!(elevation.parse::<i16>()?)),
            ("bar3DRotation", json!(rotation.parse::<u16>()?)),
            ("bar3DPerspective", json!(perspective.parse::<u8>()?)),
        ] {
            ensure!(
                patch.insert(field.into(), value).is_none(),
                "三维视图设置重复"
            );
        }
        return Ok(true);
    }
    let unsigned = || value.trim_end_matches('%').parse::<u16>();
    let (field, value) = match key.as_str() {
        "bar3delevation" | "rotx" => ("bar3DElevation", json!(value.parse::<i16>()?)),
        "bar3drotation" | "roty" => ("bar3DRotation", json!(unsigned()?)),
        "bar3ddepth" | "depthpercent" => ("bar3DDepth", json!(unsigned()?)),
        "bar3dheight" | "heightpercent" => (
            "bar3DHeight",
            if value == "auto" {
                Value::Null
            } else {
                json!(unsigned()?)
            },
        ),
        "bar3drightangleaxes" | "rightangleaxes" => {
            ("bar3DRightAngleAxes", json!(value.parse::<bool>()?))
        }
        "bar3dperspective" | "perspective" => ("bar3DPerspective", json!(value.parse::<u8>()?)),
        "bar3dgapdepth" | "gapdepth" => ("bar3DGapDepth", json!(unsigned()?)),
        "seriesaxisvisible" => ("seriesAxisVisible", json!(value.parse::<bool>()?)),
        "seriesaxislabelsvisible" => ("seriesAxisLabelsVisible", json!(value.parse::<bool>()?)),
        "reverseseriesaxis" => ("reverseSeriesAxis", json!(value.parse::<bool>()?)),
        "bar3dshape" | "barshape" | "shape" => ("bar3DShape", json!(parse_shape(value)?)),
        _ => return Ok(false),
    };
    ensure!(
        patch.insert(field.into(), value).is_none(),
        "三维视图设置重复"
    );
    Ok(true)
}

pub(crate) fn edit(
    view: Option<&mut ChartBar3D>,
    patch: &mut Map<String, Value>,
    series_count: usize,
) -> Result<()> {
    let Some(view) = view else {
        ensure!(
            !patch.keys().any(|key| key.starts_with("bar3D")),
            "请在三维图表中调整三维视角或柱条形状"
        );
        return Ok(());
    };
    if let Some(value) = patch.remove("bar3DElevation") {
        view.elevation = serde_json::from_value(value)?;
        ensure!(
            (-90..=90).contains(&view.elevation),
            "仰角须在 -90 到 90 度之间"
        );
    }
    for (field, number, range, label) in [
        ("bar3DRotation", &mut view.rotation, 0..=360, "旋转角度"),
        ("bar3DDepth", &mut view.depth_percent, 20..=2000, "深度"),
        ("bar3DGapDepth", &mut view.gap_depth, 0..=500, "深度间距"),
    ] {
        if let Some(value) = patch.remove(field) {
            *number = serde_json::from_value(value)?;
            ensure!(
                range.contains(number),
                "{label}须在 {} 到 {} 之间",
                range.start(),
                range.end()
            );
        }
    }
    if let Some(value) = patch.remove("bar3DHeight") {
        view.height_percent = serde_json::from_value(value)?;
        ensure!(
            view.height_percent.is_none_or(|v| (5..=500).contains(&v)),
            "高度须在 5 到 500% 之间"
        );
    }
    if let Some(value) = patch.remove("bar3DPerspective") {
        view.perspective = serde_json::from_value(value)?;
        ensure!(view.perspective <= 240, "透视须在 0 到 240 之间");
    }
    if let Some(value) = patch.remove("bar3DRightAngleAxes") {
        view.right_angle_axes = serde_json::from_value(value)?;
    }
    if let Some(value) = patch.remove("bar3DShape") {
        view.shape = serde_json::from_value(value)?;
        view.series_shapes.clear();
    }
    if let Some(shapes) = patch.remove("bar3DSeriesShapes") {
        let shapes = shapes.as_object().context("系列柱条形状需要编号映射")?;
        for (index, shape) in shapes {
            let index: usize = index.parse()?;
            ensure!((1..=series_count).contains(&index), "图表系列编号越界");
            let shape = serde_json::from_value(shape.clone())?;
            if view.series_shapes.len() < index {
                view.series_shapes.resize(index, None);
            }
            view.series_shapes[index - 1] = shape;
        }
        view.trim_series_shapes();
    }
    ensure!(!patch.contains_key("bar3D"), "请使用三维视角设置字段");
    Ok(())
}

fn view_values(view: &ChartBar3D) -> [Option<String>; 6] {
    [
        Some(view.elevation.to_string()),
        view.height_percent.map(|value| value.to_string()),
        Some(view.rotation.to_string()),
        Some(view.depth_percent.to_string()),
        Some(u8::from(view.right_angle_axes).to_string()),
        Some(view.perspective.to_string()),
    ]
}

pub(in crate::pptx::chart) fn view_markup(view: &ChartBar3D) -> String {
    let values = VIEW_FIELDS
        .into_iter()
        .zip(view_values(view))
        .filter_map(|(tag, value)| value.map(|value| format!(r#"<c:{tag} val="{value}"/>"#)))
        .collect::<String>();
    format!(r#"<c:view3D xmlns:c="{C}">{values}</c:view3D>"#)
}

pub(in crate::pptx::chart) fn edit_series_axis(
    view: Option<&mut ChartBar3D>,
    patch: &mut Map<String, Value>,
) -> Result<()> {
    let visible = patch.remove("seriesAxisVisible");
    let labels = patch.remove("seriesAxisLabelsVisible");
    let reverse = patch.remove("reverseSeriesAxis");
    if visible.is_none() && labels.is_none() && reverse.is_none() {
        return Ok(());
    }
    let view = view
        .filter(|view| view.depth_series)
        .context("此图表没有独立的三维系列轴")?;
    if let Some(visible) = visible {
        view.series_axis_hidden = !serde_json::from_value::<bool>(visible)?;
    }
    if let Some(labels) = labels {
        view.series_labels_hidden = !serde_json::from_value::<bool>(labels)?;
    }
    if let Some(reverse) = reverse {
        view.reverse_series = serde_json::from_value(reverse)?;
    }
    Ok(())
}

pub(in crate::pptx::chart) fn series_axis_markup(
    id: u32,
    value_axis: u32,
    view: &ChartBar3D,
) -> String {
    let orientation = if view.reverse_series {
        "maxMin"
    } else {
        "minMax"
    };
    let delete = u8::from(view.series_axis_hidden);
    let labels = if view.series_labels_hidden {
        "none"
    } else {
        "nextTo"
    };
    format!(
        r#"<c:serAx xmlns:c="{C}"><c:axId val="{id}"/>
        <c:scaling><c:orientation val="{orientation}"/></c:scaling><c:delete val="{delete}"/>
        <c:axPos val="b"/><c:majorTickMark val="out"/><c:minorTickMark val="none"/>
        <c:tickLblPos val="{labels}"/><c:crossAx val="{value_axis}"/>
        <c:crosses val="autoZero"/></c:serAx>"#
    )
}

fn series_axis<'a, 'i>(plot: Node<'a, 'i>, graph: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let id = graph
        .children()
        .filter(|node| node.has_tag_name((C, "axId")))
        .nth(2)?
        .attribute("val")?;
    plot.children()
        .filter(|node| node.has_tag_name((C, "serAx")))
        .find(|axis| child(*axis, "axId").and_then(|item| item.attribute("val")) == Some(id))
}

pub(super) fn update_series_axis(
    edits: &mut ChartXmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    graph: Node<'_, '_>,
    before: &ChartBar3D,
    after: &ChartBar3D,
) -> Result<()> {
    if (
        before.depth_series,
        before.series_axis_hidden,
        before.series_labels_hidden,
        before.reverse_series,
    ) == (
        after.depth_series,
        after.series_axis_hidden,
        after.series_labels_hidden,
        after.reverse_series,
    ) {
        return Ok(());
    }
    let slot = graph
        .children()
        .filter(|node| node.has_tag_name((C, "axId")))
        .nth(2);
    let original_axis = series_axis(plot, graph);
    if after.depth_series
        && let Some(axis) = original_axis
    {
        if before.series_axis_hidden != after.series_axis_hidden {
            edits.scalar(
                xml,
                axis,
                "delete",
                &["axPos"],
                Some(u8::from(after.series_axis_hidden).to_string()),
            )?;
        }
        if before.series_labels_hidden != after.series_labels_hidden {
            let labels = if after.series_labels_hidden {
                "none"
            } else {
                "nextTo"
            };
            edits.scalar(
                xml,
                axis,
                "tickLblPos",
                &["spPr", "txPr", "crossAx"],
                Some(labels.into()),
            )?;
        }
        if before.reverse_series != after.reverse_series {
            let scaling = child(axis, "scaling").context("系列轴缺少缩放设置")?;
            let orientation = if after.reverse_series {
                "maxMin"
            } else {
                "minMax"
            };
            edits.scalar(
                xml,
                scaling,
                "orientation",
                &["max", "min", "extLst"],
                Some(orientation.into()),
            )?;
        }
        return Ok(());
    }
    let next_id = if after.depth_series {
        let used = plot
            .children()
            .filter_map(|axis| child(axis, "axId")?.attribute("val")?.parse::<u32>().ok())
            .collect::<std::collections::BTreeSet<_>>();
        let id = (102..=u32::MAX)
            .find(|id| !used.contains(id))
            .context("三维图表没有可用的系列轴编号")?;
        let value_axis = super::axes::axis(plot, graph, true)
            .and_then(|axis| child(axis, "axId"))
            .and_then(|item| item.attribute("val"))
            .and_then(|id| id.parse::<u32>().ok())
            .context("三维图表缺少有效的数值轴编号")?;
        edits.insert(
            xml,
            plot,
            &["dTable", "spPr", "extLst"],
            series_axis_markup(id, value_axis, after),
        )?;
        id
    } else {
        if let Some(axis) = original_axis {
            edits.spans.push((axis.range(), String::new()));
        }
        0
    };
    edits.node(
        xml,
        graph,
        slot,
        &["extLst"],
        Some(super::scalar("axId", &next_id.to_string())),
    )
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    chart: Node<'_, '_>,
    graph: Node<'_, '_>,
    before: &ChartBar3D,
    after: &ChartBar3D,
) -> Result<()> {
    if before == after {
        return Ok(());
    }
    ensure!(
        graph.tag_name().namespace() == Some(C)
            && matches!(
                graph.tag_name().name(),
                "bar3DChart" | "area3DChart" | "line3DChart"
            ),
        "图表缺少原生三维系列"
    );
    if before.gap_depth != after.gap_depth {
        edits.scalar(
            xml,
            graph,
            "gapDepth",
            &["shape", "axId", "extLst"],
            Some(after.gap_depth.to_string()),
        )?;
    }
    if before.shape != after.shape {
        edits.scalar(
            xml,
            graph,
            "shape",
            &["axId", "extLst"],
            Some(after.shape.as_str().into()),
        )?;
    }
    let old_values = view_values(before);
    let values = view_values(after);
    if old_values != values {
        if let Some(view) = child(chart, "view3D") {
            let tail = [
                "rotX",
                "hPercent",
                "rotY",
                "depthPercent",
                "rAngAx",
                "perspective",
                "extLst",
            ];
            for (index, (old, value)) in old_values.into_iter().zip(values).enumerate() {
                if old != value {
                    edits.scalar(xml, view, VIEW_FIELDS[index], &tail[index + 1..], value)?;
                }
            }
        } else {
            let plot = child(chart, "plotArea").context("三维图表缺少绘图区")?;
            let before = chart
                .children()
                .find(|node| matches!(node.tag_name().name(), "floor" | "sideWall" | "backWall"))
                .unwrap_or(plot);
            edits.insert_before(xml, chart, Some(before), view_markup(after))?;
        }
    }
    Ok(())
}

pub(super) fn update_series(
    edits: &mut ChartXmlEdits,
    xml: &str,
    graph: Node<'_, '_>,
    before: &ChartBar3D,
    after: &ChartBar3D,
) -> Result<()> {
    if before.series_shapes != after.series_shapes {
        for (index, series) in super::super::series_nodes(graph).enumerate() {
            let shape = after.series_shape(index);
            if before.series_shape(index) != shape {
                edits.scalar(
                    xml,
                    series,
                    "shape",
                    &["extLst"],
                    shape.map(|shape| shape.as_str().into()),
                )?;
            }
        }
    }
    Ok(())
}
