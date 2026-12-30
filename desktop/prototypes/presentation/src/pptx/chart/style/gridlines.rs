use super::*;
use crate::document::{LineAlignment, LineCap, LineDash, Paint, RunOutline, Stroke};
use crate::pptx::geometry;

const TAGS: [&str; 2] = ["majorGridlines", "minorGridlines"];
pub(super) const EDIT_KEYS: [&str; 2] = ["majorGridlineStyle", "minorGridlineStyle"];
pub(super) const DATE_EDIT_KEYS: [&str; 2] = ["dateMajorGridlineStyle", "dateMinorGridlineStyle"];
pub(super) const X_EDIT_KEYS: [&str; 2] = ["xMajorGridlineStyle", "xMinorGridlineStyle"];
const LINE_TAIL: &[&str] = &["round", "bevel", "miter", "headEnd", "tailEnd", "extLst"];

pub(in crate::pptx::chart) fn read(
    axis: Option<Node<'_, '_>>,
    theme: &crate::pptx::table_theme::SlideTheme,
) -> [Option<RunOutline>; 2] {
    TAGS.map(|name| {
        let properties = child(child(axis?, name)?, "spPr")?;
        let line = drawing(properties, "ln")?;
        Some(crate::pptx::text_outline::read(line, theme, true))
    })
}

pub(crate) fn cli_property(edit: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let field = key.to_ascii_lowercase();
    if let Some(property) = field.strip_prefix("date") {
        cli_axis_property(edit, property, value, DATE_EDIT_KEYS)
    } else if let Some(property) = field.strip_prefix('x') {
        cli_axis_property(edit, property, value, X_EDIT_KEYS)
    } else {
        cli_axis_property(edit, &field, value, EDIT_KEYS)
    }
}

pub(super) fn cli_axis_property(
    edit: &mut Map<String, Value>,
    property: &str,
    value: &str,
    keys: [&'static str; 2],
) -> Result<bool> {
    let Some((index, suffix)) = ["majorgridline", "minorgridline"]
        .into_iter()
        .enumerate()
        .find_map(|(index, prefix)| property.strip_prefix(prefix).map(|suffix| (index, suffix)))
    else {
        return Ok(false);
    };
    let (field, value) = match suffix {
        "color" => (
            "color",
            if value == "auto" {
                Value::Null
            } else {
                json!(value)
            },
        ),
        "width" => (
            "width",
            if value == "auto" {
                Value::Null
            } else {
                let width: f64 = value.strip_suffix("pt").unwrap_or(value).parse()?;
                ensure!(width.is_finite(), "网格线宽度须为有限数值");
                json!(width)
            },
        ),
        "dash" => ("dash", json!(value)),
        _ => return Ok(false),
    };
    let group = edit.entry(keys[index]).or_insert_with(|| json!({}));
    let group = group.as_object_mut().context("网格线样式无效")?;
    ensure!(
        group.insert(field.into(), value).is_none(),
        "网格线样式重复"
    );
    Ok(true)
}

pub(in crate::pptx::chart) fn edit(
    style: &mut ChartStyle,
    kind: ChartKind,
    patch: &mut Map<String, Value>,
) -> Result<()> {
    for (index, enabled) in [style.gridlines, style.minor_gridlines]
        .into_iter()
        .enumerate()
    {
        if let Some(group) = patch.remove(EDIT_KEYS[index]) {
            ensure!(!kind.is_radial() && enabled, "请先启用对应的数值轴网格线");
            style.value_gridlines[index] =
                edit_outline(style.value_gridlines[index].take(), group)?;
        } else if !enabled {
            style.value_gridlines[index] = None;
        }
    }
    Ok(())
}

pub(in crate::pptx::chart) fn edit_outline(
    previous: Option<RunOutline>,
    group: Value,
) -> Result<Option<RunOutline>> {
    let mut edit: Map<String, Value> = serde_json::from_value(group)?;
    let mut outline = previous.unwrap_or_default();
    if let Some(color) = edit.remove("color") {
        let color: Option<String> = serde_json::from_value(color)?;
        outline.paint = color
            .map(|color| {
                Ok::<_, anyhow::Error>(Paint {
                    color: (color != "none").then(|| text_rgb(&color)).transpose()?,
                    opacity: outline.paint.as_ref().map_or(1., |paint| paint.opacity),
                    ..Default::default()
                })
            })
            .transpose()?;
    }
    if let Some(width) = edit.remove("width") {
        let width: Option<f64> = serde_json::from_value(width)?;
        ensure!(
            width.is_none_or(|w| (0. ..=1584.).contains(&w)),
            "网格线宽度须在 0 到 1584 pt 之间"
        );
        outline.width = width.map(|w| (w * 12700.).round() as u32);
    }
    if let Some(dash) = edit.remove("dash") {
        outline.dash = LineDash::parse(dash.as_str().context("网格线线型无效")?)?;
        outline.dash_pattern = None;
    }
    ensure!(edit.is_empty(), "无法识别网格线样式");
    Ok((outline != RunOutline::default()).then_some(outline))
}

pub(super) fn dash_xml(outline: &RunOutline, ns: &str) -> Result<Option<String>> {
    (outline.dash_pattern.is_some() || outline.dash != LineDash::Solid)
        .then(|| {
            geometry::dash_xml(
                &Stroke {
                    paint: Paint::default(),
                    width: 0.,
                    dash: outline.dash,
                    dash_pattern: outline.dash_pattern.clone(),
                    cap: LineCap::Flat,
                    compound: Default::default(),
                    join: Default::default(),
                    alignment: Default::default(),
                    miter_limit: None,
                },
                ns,
            )
        })
        .transpose()
}

pub(in crate::pptx::chart) fn line_xml(outline: &RunOutline) -> Result<String> {
    use std::fmt::Write;
    let mut xml = format!(r#"<a:ln xmlns:a="{A}""#);
    if let Some(w) = outline.width {
        write!(xml, r#" w="{w}""#)?;
    }
    if let Some(cap) = outline.cap {
        let cap = match cap {
            LineCap::Flat => "flat",
            LineCap::Round => "rnd",
            LineCap::Square => "sq",
        };
        write!(xml, r#" cap="{cap}""#)?;
    }
    if outline.compound != Default::default() {
        write!(xml, r#" cmpd="{}""#, outline.compound.native_name())?;
    }
    if outline.alignment == LineAlignment::Inset {
        xml.push_str(r#" algn="in""#);
    }
    xml.push('>');
    if let Some(paint) = &outline.paint {
        xml.push_str(&geometry::paint_xml(paint, ""));
    }
    xml.push_str(&dash_xml(outline, "")?.unwrap_or_default());
    if let Some(join) = outline.join {
        let stroke = Stroke {
            paint: Paint::default(),
            width: 0.,
            dash: LineDash::Solid,
            dash_pattern: None,
            cap: LineCap::Flat,
            compound: Default::default(),
            join,
            alignment: Default::default(),
            miter_limit: outline.miter_limit,
        };
        xml.push_str(&geometry::join_xml(&stroke, ""));
    }
    xml.push_str("</a:ln>");
    Ok(xml)
}

pub(in crate::pptx::chart) fn markup(index: usize, outline: Option<&RunOutline>) -> Result<String> {
    let name = TAGS[index];
    if let Some(outline) = outline {
        Ok(format!(
            r#"<c:{name} xmlns:c="{C}"><c:spPr>{}</c:spPr></c:{name}>"#,
            line_xml(outline)?
        ))
    } else {
        Ok(format!(r#"<c:{name} xmlns:c="{C}"/>"#))
    }
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    axis: Node<'_, '_>,
    (was_enabled, before): ([bool; 2], &[Option<RunOutline>; 2]),
    (is_enabled, after): ([bool; 2], &[Option<RunOutline>; 2]),
) -> Result<()> {
    for (index, (was, enabled)) in was_enabled.into_iter().zip(is_enabled).enumerate() {
        let previous = was.then(|| before[index].as_ref()).flatten();
        let next = enabled.then(|| after[index].as_ref()).flatten();
        if was == enabled && previous == next {
            continue;
        }
        let grid = child(axis, TAGS[index]);
        if was != enabled {
            let mut following = vec![
                "title",
                "numFmt",
                "majorTickMark",
                "minorTickMark",
                "tickLblPos",
                "spPr",
                "txPr",
                "crossAx",
                "crosses",
                "crossesAt",
                "crossBetween",
                "auto",
                "lblOffset",
                "baseTimeUnit",
                "majorUnit",
                "majorTimeUnit",
                "minorUnit",
                "minorTimeUnit",
                "dispUnits",
                "extLst",
            ];
            if index == 0 {
                following.push("minorGridlines");
            }
            edits.node(
                xml,
                axis,
                grid,
                &following,
                enabled.then(|| markup(index, next)).transpose()?,
            )?;
            continue;
        }
        let grid = grid.context("缺少网格线节点")?;
        let properties = child(grid, "spPr");
        if let Some(properties) = properties {
            update_line(edits, xml, properties, previous, next)?;
        } else if let Some(next) = next {
            edits.insert(
                xml,
                grid,
                &[],
                format!(r#"<c:spPr xmlns:c="{C}">{}</c:spPr>"#, line_xml(next)?),
            )?;
        }
    }
    Ok(())
}

pub(super) fn update_line(
    edits: &mut ChartXmlEdits,
    xml: &str,
    properties: Node<'_, '_>,
    previous: Option<&RunOutline>,
    next: Option<&RunOutline>,
) -> Result<()> {
    let line = drawing(properties, "ln");
    match (previous, next, line) {
        (Some(previous), Some(next), Some(line)) => {
            let paint_changed = previous.paint != next.paint;
            let dash_changed =
                previous.dash != next.dash || previous.dash_pattern != next.dash_pattern;
            let ns = format!(r#" xmlns:a="{A}""#);
            if let Some(open) = xml[line.range()].strip_suffix("/>")
                && (paint_changed || dash_changed)
            {
                let mut attrs = Vec::new();
                crate::pptx::patch_attributes(
                    line,
                    xml,
                    [("w", next.width.map(|w| w.to_string()))],
                    &mut attrs,
                )?;
                attrs.sort_by_key(|(range, _)| range.start);
                let start = line.range().start;
                let mut body = open.to_owned();
                for (range, value) in attrs.into_iter().rev() {
                    body.replace_range(range.start - start..range.end - start, &value);
                }
                let name = open[1..]
                    .split_whitespace()
                    .next()
                    .context("网格线标签无效")?;
                let paint = next
                    .paint
                    .as_ref()
                    .map_or_else(String::new, |paint| geometry::paint_xml(paint, &ns));
                let dash = dash_xml(next, &ns)?.unwrap_or_default();
                edits
                    .spans
                    .push((line.range(), format!("{body}>{paint}{dash}</{name}>")));
                return Ok(());
            }
            if previous.width != next.width {
                crate::pptx::patch_attributes(
                    line,
                    xml,
                    [("w", next.width.map(|w| w.to_string()))],
                    &mut edits.spans,
                )?;
            }
            if paint_changed {
                let mut following = vec!["prstDash", "custDash"];
                following.extend_from_slice(LINE_TAIL);
                edits.node(
                    xml,
                    line,
                    fill(line),
                    &following,
                    next.paint.as_ref().map(|p| geometry::paint_xml(p, &ns)),
                )?;
            }
            if dash_changed {
                edits.node(
                    xml,
                    line,
                    geometry::dash_child(line),
                    LINE_TAIL,
                    dash_xml(next, &ns)?,
                )?;
            }
        }
        (_, next, _) => edits.node(
            xml,
            properties,
            line,
            STROKE_TAIL,
            next.map(line_xml).transpose()?,
        )?,
    }
    Ok(())
}
