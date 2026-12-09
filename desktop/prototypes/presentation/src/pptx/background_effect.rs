use super::{geometry, insert, table_theme::SlideTheme};
use crate::document::{
    BackgroundBlend, BackgroundEdges, BackgroundEffectNode, BackgroundGlow, BackgroundOverlay,
    BackgroundReflection, BackgroundShadow, Paint, PaintBinding, TemplateGlow, TemplateOuterShadow,
    TemplateOverlay, TemplateReflection, TemplateShadow, length_px,
};
use anyhow::{Context, Result};
use roxmltree::Node;
use std::ops::Range;

const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

fn list<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    properties(node)?
        .children()
        .find(|n| n.has_tag_name((DRAWING, "effectLst")))
}

pub(super) fn preview<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    list(node).or_else(|| effect_chain(node).map(|(container, _)| container))
}

pub(super) fn effect_chain<'a, 'i>(
    node: Node<'a, 'i>,
) -> Option<(Node<'a, 'i>, Vec<BackgroundEffectNode>)> {
    let mut container = properties(node)?
        .children()
        .find(|node| node.has_tag_name((DRAWING, "effectDag")))?;
    // Unwrap single-child containers before checking the sequence.
    loop {
        let mut effects = container.children().filter(Node::is_element);
        let effect = effects.next()?;
        let multiple = effects.next().is_some();
        if !multiple && effect.has_tag_name((DRAWING, "cont")) {
            container = effect;
            continue;
        }
        let mut kinds = Vec::new();
        let mut has_initial_fill = false;
        for effect in std::iter::once(container).chain(effect_stages(container)) {
            use BackgroundEffectNode::*;
            if effect == container || effect.has_tag_name((DRAWING, "cont")) {
                if effect.attribute("type") != Some("tree")
                    && effect.children().filter(Node::is_element).nth(1).is_some()
                {
                    return None;
                }
                continue;
            }
            // 串联背景的初始填充引用与现有背景输入等价。
            if effect.has_tag_name((DRAWING, "effect"))
                && effect.attribute("ref") == Some("fill")
                && kinds.is_empty()
                && !has_initial_fill
            {
                has_initial_fill = true;
                continue;
            }
            let kind = match (effect.tag_name().namespace(), effect.tag_name().name()) {
                (Some(DRAWING), "fillOverlay") => Overlay,
                (Some(DRAWING), "innerShdw") => InnerShadow,
                (Some(DRAWING), "softEdge") => SoftEdge,
                (Some(DRAWING), "blur") => Blur,
                (Some(DRAWING), "glow") => Glow,
                (Some(DRAWING), "outerShdw") => OuterShadow,
                (Some(DRAWING), "prstShdw") if preset_shadow(effect).is_some() => OuterShadow,
                (Some(DRAWING), "reflection") => Reflection,
                _ => return None,
            };
            // 混色与内阴影先于边缘效果，发光和外阴影按 XML 顺序叠加。
            if kinds.contains(&kind)
                || kinds.last().is_some_and(|last| {
                    *last > kind
                        && !matches!(
                            (*last, kind),
                            (Blur, SoftEdge) | (InnerShadow, Overlay) | (OuterShadow, Glow)
                        )
                })
            {
                return None;
            }
            kinds.push(kind);
        }
        if kinds.len() > 1 && kinds.contains(&BackgroundEffectNode::Reflection) {
            return None;
        }
        return (!kinds.is_empty()).then_some((container, kinds));
    }
}

fn effect_stages<'a, 'i>(list: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    let nested = !list.has_tag_name((DRAWING, "effectLst"));
    list.descendants().skip(1).filter(move |node| {
        node.is_element()
            && node
                .ancestors()
                .skip(1)
                .take_while(|parent| *parent != list)
                .all(|parent| nested && parent.has_tag_name((DRAWING, "cont")))
    })
}

fn effect_node<'a, 'i>(list: Node<'a, 'i>, tag: &str) -> Option<Node<'a, 'i>> {
    effect_stages(list).find(|node| node.has_tag_name((DRAWING, tag)))
}

pub(super) fn properties<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    node.children()
        .find(|n| n.has_tag_name((insert::P, "bgPr")))
}

pub(super) fn editable(node: Node<'_, '_>) -> Option<BackgroundEdges> {
    let props = properties(node)?;
    geometry::paint_node(props)?;
    if props
        .children()
        .any(|n| n.has_tag_name((DRAWING, "effectDag")))
    {
        return effect_chain(node).map(|(container, _)| edges(container));
    }
    Some(list(node).map_or_else(BackgroundEdges::default, edges))
}

pub(super) fn edges(list: Node<'_, '_>) -> BackgroundEdges {
    let radius = |tag| {
        effect_node(list, tag)
            .and_then(|node| node.attribute("rad"))
            .and_then(|rad| rad.parse::<u64>().ok())
            .map_or(0., |rad| rad as f64 / 9525.)
    };
    BackgroundEdges {
        blur_radius: radius("blur"),
        soft_edge_radius: radius("softEdge"),
        blur_before_soft_edge: list.attribute("type") == Some("tree")
            && effect_node(list, "blur")
                .zip(effect_node(list, "softEdge"))
                .is_some_and(|(blur, soft_edge)| blur.range().start < soft_edge.range().start),
    }
}

pub(super) fn inner_shadow(list: Node<'_, '_>, theme: &SlideTheme) -> Option<BackgroundShadow> {
    let shadow = shadow_node(list)?;
    let pixels = |name| {
        let value = length_px(shadow.attribute(name).unwrap_or("0")).ok()?;
        (0. ..=BackgroundEdges::MAX_RADIUS)
            .contains(&value)
            .then_some(value)
    };
    let paint = geometry::solid_paint(shadow, theme, None).ok()?;
    Some(BackgroundShadow {
        blur_radius: pixels("blurRad")?,
        distance: pixels("dist")?,
        angle: (shadow.attribute("dir").unwrap_or("0").parse::<i32>().ok()? as f64 / 60000.)
            .rem_euclid(360.),
        color: paint.color?,
        opacity: paint.opacity,
        binding: paint.binding,
    })
}

pub(super) fn glow_node<'a, 'input>(list: Node<'a, 'input>) -> Option<Node<'a, 'input>> {
    effect_node(list, "glow")
}

pub(super) fn glow(list: Node<'_, '_>, theme: &SlideTheme) -> Option<BackgroundGlow> {
    let effect = glow_node(list)?;
    let radius = length_px(effect.attribute("rad")?).ok()?;
    if radius <= 0. || radius > BackgroundEdges::MAX_RADIUS {
        return None;
    }
    let paint = geometry::solid_paint(effect, theme, None).ok()?;
    paint.color.as_ref()?;
    let serial = list.attribute("type") == Some("tree");
    let after_blur = serial
        && effect_node(list, "blur").is_some_and(|blur| blur.range().start < effect.range().start);
    let shadow = serial.then(|| outer_shadow_node(list)).flatten();
    let casts_shadow = shadow.is_some_and(|shadow| effect.range().start < shadow.range().start);
    let after_outer_shadow =
        shadow.is_some_and(|shadow| shadow.range().start < effect.range().start);
    Some(BackgroundGlow {
        radius,
        paint,
        after_blur,
        casts_shadow,
        after_outer_shadow,
    })
}

const SHADOW_ANCHORS: [[&str; 3]; 3] = [["tl", "t", "tr"], ["l", "ctr", "r"], ["bl", "b", "br"]];

fn preset_shadow(effect: Node<'_, '_>) -> Option<(u8, [f64; 2], [f64; 2], [u8; 2])> {
    let preset = effect
        .attribute("prst")?
        .strip_prefix("shdw")?
        .parse()
        .ok()?;
    let (scale, skew, anchor) = match preset {
        1 | 2 | 5 | 6 | 13 | 14 | 17 | 18 => ([1., 1.], [0., 0.], [50, 100]),
        // PowerPoint renders presets 3 and 11 identically with horizontal skew.
        3 | 11 => ([1., 0.5], [40.89, 0.], [50, 100]),
        4 | 12 => ([1., 0.5], [-40.89, 0.], [50, 100]),
        7 | 15 => ([1., -0.5], [40.89, 0.], [50, 100]),
        8 | 16 => ([1., -0.5], [-40.89, 0.], [50, 100]),
        9 => ([0.75, 0.75], [0., 0.], [0, 0]),
        10 => ([1.25, 1.25], [0., 0.], [100, 100]),
        19 => ([1., 0.5], [0., 0.], [50, 100]),
        20 => ([1., -1.], [0., 0.], [50, 100]),
        _ => return None,
    };
    Some((preset, scale, skew, anchor))
}

pub(super) fn outer_shadow_node<'a, 'i>(list: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    effect_node(list, "outerShdw")
        .or_else(|| effect_node(list, "prstShdw").filter(|node| preset_shadow(*node).is_some()))
}

pub(super) fn outer_shadow(
    list: Node<'_, '_>,
    theme: &SlideTheme,
) -> Option<crate::document::BackgroundOuterShadowStyle> {
    read_outer_shadow(outer_shadow_node(list)?, theme, None)
}

pub(super) fn reflection_node<'a, 'i>(list: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    effect_node(list, "reflection")
}

pub(super) fn reflection(list: Node<'_, '_>) -> Option<BackgroundReflection> {
    let effect = reflection_node(list)?;
    let attr = |name, default| effect.attribute(name).unwrap_or(default);
    let length = |name| length_px(attr(name, "0")).ok().filter(|v| *v >= 0.);
    let angle = |name, default| parse_finite_angle(attr(name, default));
    let ratio = |name, default| parse_ratio(attr(name, default));
    let percent = |name, default| ratio(name, default).filter(|v| (0. ..=1.).contains(v));
    let positions = [percent("stPos", "0")?, percent("endPos", "100000")?];
    let rotate_with_shape = match effect.attribute("rotWithShape") {
        None => None,
        Some("1" | "true") => Some(true),
        Some("0" | "false") => Some(false),
        _ => return None,
    };
    (positions[0] <= positions[1]).then_some(BackgroundReflection {
        distance: length("dist")?,
        blur_radius: length("blurRad")?,
        angle: angle("dir", "0")?,
        fade_angle: angle("fadeDir", "5400000")?,
        opacity: [percent("stA", "100000")?, percent("endA", "0")?],
        positions,
        scale: [ratio("sx", "100000")?, ratio("sy", "100000")?],
        skew: [angle("kx", "0")?, angle("ky", "0")?],
        anchor: shadow_anchor(attr("algn", "b"))?,
        rotate_with_shape,
    })
}

fn shadow_anchor(alignment: &str) -> Option<[u8; 2]> {
    SHADOW_ANCHORS.iter().enumerate().find_map(|(row, names)| {
        names
            .iter()
            .position(|name| *name == alignment)
            .map(|column| [column as u8 * 50, row as u8 * 50])
    })
}

fn parse_ratio(value: &str) -> Option<f64> {
    let (value, divisor) = value
        .strip_suffix('%')
        .map_or((value, 100000.), |value| (value, 100.));
    let scale = value.parse::<f64>().ok()? / divisor;
    scale.is_finite().then_some(scale)
}

pub(super) fn outer_shadow_with_reference(
    list: Node<'_, '_>,
    theme: &SlideTheme,
    reference: Option<Node<'_, '_>>,
) -> Option<crate::document::BackgroundOuterShadowStyle> {
    read_outer_shadow(effect_node(list, "outerShdw")?, theme, reference)
}

fn read_outer_shadow(
    effect: Node<'_, '_>,
    theme: &SlideTheme,
    reference: Option<Node<'_, '_>>,
) -> Option<crate::document::BackgroundOuterShadowStyle> {
    let attribute = |name, default| effect.attribute(name).unwrap_or(default);
    let pixels = |name| {
        let value = length_px(attribute(name, "0")).ok()?;
        (0. ..=BackgroundEdges::MAX_RADIUS)
            .contains(&value)
            .then_some(value)
    };
    let angle = |name| parse_finite_angle(attribute(name, "0"));
    let ratio = |name| parse_ratio(attribute(name, "100000"));
    let (preset, scale, skew, anchor) = if effect.has_tag_name((DRAWING, "prstShdw")) {
        let (preset, scale, skew, anchor) = preset_shadow(effect)?;
        (Some(preset), scale, skew, anchor)
    } else {
        let anchor = shadow_anchor(attribute("algn", "b"))?;
        (
            None,
            [ratio("sx")?, ratio("sy")?],
            [angle("kx")?, angle("ky")?],
            anchor,
        )
    };
    let rotate_with_shape = match effect.attribute("rotWithShape") {
        None => None,
        Some("1" | "true") => Some(true),
        Some("0" | "false") => Some(false),
        _ => return None,
    };
    let paint = geometry::solid_paint(effect, theme, reference).ok()?;
    Some(crate::document::BackgroundOuterShadowStyle {
        shadow: BackgroundShadow {
            blur_radius: pixels("blurRad")?,
            distance: pixels("dist")?,
            angle: angle("dir")?,
            color: paint.color?,
            opacity: paint.opacity,
            binding: paint.binding,
        },
        scale,
        skew,
        anchor,
        rotate_with_shape,
        preset,
    })
}

fn parse_finite_angle(value: &str) -> Option<f64> {
    let value = value.parse::<i32>().ok()?;
    Some(f64::from(value) / 60000.)
}

pub(super) fn shadow_node<'a, 'i>(list: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    effect_node(list, "innerShdw")
}

fn native_distance(value: f64) -> String {
    ((value * 9525.).round() as u64).to_string()
}

fn native_angle(value: f64) -> String {
    ((value * 60000.).round() as i32).to_string()
}

fn shadow_xml(shadow: Option<&TemplateShadow>, namespace: &str) -> String {
    let Some(TemplateShadow::Enabled { shadow }) = shadow else {
        return String::new();
    };
    format!(
        r#"<a:innerShdw{namespace} blurRad="{}" dist="{}" dir="{}">{}</a:innerShdw>"#,
        native_distance(shadow.blur_radius),
        native_distance(shadow.distance),
        native_angle(shadow.angle),
        geometry::color_xml(&shadow.color, shadow.opacity, shadow.binding.as_ref()),
    )
}

fn effect_xml(tag: &str, radius: f64, namespace: &str) -> String {
    if radius == 0. {
        return String::new();
    }
    format!(
        r#"<a:{tag}{namespace} rad="{}"/>"#,
        (radius * 9525.).round() as u64
    )
}

pub(super) fn list_xml(
    next: BackgroundEdges,
    shadow: Option<&TemplateShadow>,
    overlay: Option<&TemplateOverlay>,
    glow: Option<&TemplateGlow>,
    outer: Option<&TemplateOuterShadow>,
    reflection: Option<&TemplateReflection>,
    namespace: &str,
) -> String {
    let blur = effect_xml("blur", next.blur_radius, "");
    let soft = effect_xml("softEdge", next.soft_edge_radius, "");
    let shadow = shadow_xml(shadow, "");
    let overlay = overlay_xml(overlay, "");
    let glow = glow_xml(glow, "");
    let outer = outer_shadow_xml(outer, "");
    let reflection = reflection_xml(reflection, "");
    if next.is_empty()
        && shadow.is_empty()
        && overlay.is_empty()
        && glow.is_empty()
        && outer.is_empty()
        && reflection.is_empty()
    {
        format!("<a:effectLst{namespace}/>")
    } else {
        format!(
            "<a:effectLst{namespace}>{blur}{overlay}{glow}{shadow}{outer}{reflection}{soft}</a:effectLst>"
        )
    }
}

fn closing_start(node: Node<'_, '_>, xml: &str) -> Result<usize> {
    let span = node.range();
    Ok(span.start + xml[span].rfind("</").context("背景特效缺少闭合标签")?)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn patch_effects(
    bg: Node<'_, '_>,
    xml: &str,
    edges: Option<BackgroundEdges>,
    shadow: Option<(&TemplateShadow, Option<&TemplateShadow>)>,
    overlay: Option<(&TemplateOverlay, Option<&TemplateOverlay>)>,
    glow: Option<(&TemplateGlow, Option<&TemplateGlow>)>,
    outer: Option<(&TemplateOuterShadow, Option<&TemplateOuterShadow>)>,
    reflection: Option<(&TemplateReflection, Option<&TemplateReflection>)>,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let props = properties(bg).context("请先选择该模板的背景填充")?;
    let current = editable(bg).context("当前背景的效果树无法编辑")?;
    let next = edges.unwrap_or(current);
    if next == current
        && shadow.is_none()
        && overlay.is_none()
        && glow.is_none()
        && outer.is_none()
        && reflection.is_none()
    {
        return Ok(());
    }
    let list = if let Some((container, kinds)) = effect_chain(bg) {
        use BackgroundEffectNode::*;
        anyhow::ensure!(
            (kinds.contains(&Blur) || next.blur_radius == current.blur_radius)
                && (kinds.contains(&SoftEdge) || next.soft_edge_radius == current.soft_edge_radius)
                && (kinds.contains(&InnerShadow) || shadow.is_none())
                && (kinds.contains(&Overlay) || overlay.is_none())
                && (kinds.contains(&Glow) || glow.is_none())
                && (kinds.contains(&OuterShadow) || outer.is_none())
                && (kinds.contains(&Reflection) || reflection.is_none()),
            "只能编辑效果树中已有的背景特效"
        );
        Some(container)
    } else {
        list(bg)
    };
    let local = if list.unwrap_or(props).lookup_namespace_uri(Some("a")) == Some(DRAWING) {
        String::new()
    } else {
        format!(r#" xmlns:a="{DRAWING}""#)
    };
    let Some(list) = list else {
        let at = props
            .children()
            .find(|node| {
                node.has_tag_name((DRAWING, "extLst")) || node.has_tag_name((insert::P, "extLst"))
            })
            .map(|node| node.range().start)
            .map_or_else(|| closing_start(props, xml), Ok)?;
        spans.push((
            at..at,
            list_xml(
                next,
                shadow.map(|(next, _)| next),
                overlay.map(|(next, _)| next),
                glow.map(|(next, _)| next),
                outer.map(|(next, _)| next),
                reflection.map(|(next, _)| next),
                &local,
            ),
        ));
        return Ok(());
    };
    let opening_end = super::opening_end(list, xml)?;
    if xml.as_bytes()[opening_end - 1] == b'/' {
        let start = list.range().start;
        let tag = xml[start + 1..opening_end - 1]
            .split_whitespace()
            .next()
            .context("无效的背景效果列表")?;
        let blur = effect_xml("blur", next.blur_radius, &local);
        let soft = effect_xml("softEdge", next.soft_edge_radius, &local);
        let shadow = shadow_xml(shadow.map(|(next, _)| next), &local);
        let overlay = overlay_xml(overlay.map(|(next, _)| next), &local);
        let glow = glow_xml(glow.map(|(next, _)| next), &local);
        let outer = outer_shadow_xml(outer.map(|(next, _)| next), &local);
        let reflection = reflection_xml(reflection.map(|(next, _)| next), &local);
        spans.push((
            opening_end - 1..opening_end + 1,
            format!(">{blur}{overlay}{glow}{shadow}{outer}{reflection}{soft}</{tag}>"),
        ));
        return Ok(());
    }
    let patch_radius = |tag,
                        before,
                        after,
                        at,
                        spans: &mut Vec<(Range<usize>, String)>|
     -> Result<()> {
        if before == after {
            return Ok(());
        }
        if let Some(node) = effect_node(list, tag) {
            if after == 0. {
                spans.push((node.range(), String::new()));
            } else {
                super::patch_attributes(node, xml, [("rad", Some(native_distance(after)))], spans)?;
            }
        } else if after > 0. {
            spans.push((at..at, effect_xml(tag, after, &local)));
        }
        Ok(())
    };
    patch_radius(
        "blur",
        current.blur_radius,
        next.blur_radius,
        opening_end + 1,
        spans,
    )?;
    if let Some((next, before)) = overlay {
        patch_overlay(list, xml, next, before, &local, spans)?;
    }
    if let Some((next, before)) = glow {
        patch_glow(list, xml, next, before, &local, spans)?;
    }
    if let Some((next, before)) = shadow {
        patch_shadow(list, xml, next, before, &local, spans)?;
    }
    if let Some((next, before)) = outer {
        patch_outer_shadow(list, xml, next, before, &local, spans)?;
    }
    if let Some((next, before)) = reflection {
        patch_reflection(list, xml, next, before, &local, spans)?;
    }
    patch_radius(
        "softEdge",
        current.soft_edge_radius,
        next.soft_edge_radius,
        closing_start(list, xml)?,
        spans,
    )
}

fn blend_name(mode: BackgroundBlend) -> &'static str {
    match mode {
        BackgroundBlend::Darken => "darken",
        BackgroundBlend::Lighten => "lighten",
        BackgroundBlend::Multiply => "mult",
        BackgroundBlend::Overlay => "over",
        BackgroundBlend::Screen => "screen",
    }
}

fn overlay_xml(overlay: Option<&TemplateOverlay>, namespace: &str) -> String {
    let Some(TemplateOverlay::Enabled { overlay }) = overlay else {
        return String::new();
    };
    format!(
        r#"<a:fillOverlay{namespace} blend="{}">{}</a:fillOverlay>"#,
        blend_name(overlay.mode),
        overlay_fill_xml(overlay, "")
    )
}

fn overlay_fill_xml(overlay: &BackgroundOverlay, namespace: &str) -> String {
    geometry::paint_xml(
        &Paint {
            color: Some(overlay.color.clone()),
            opacity: overlay.opacity,
            binding: overlay.binding.clone(),
            gradient: overlay.gradient.clone(),
        },
        namespace,
    )
}

pub(super) fn overlay_node<'a, 'i>(list: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    effect_node(list, "fillOverlay")
}

fn patch_overlay(
    list: Node<'_, '_>,
    xml: &str,
    next: &TemplateOverlay,
    before: Option<&TemplateOverlay>,
    namespace: &str,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let Some(node) = overlay_node(list) else {
        if matches!(next, TemplateOverlay::Enabled { .. }) {
            let at = list
                .children()
                .filter(Node::is_element)
                .find(|child| !child.has_tag_name((DRAWING, "blur")))
                .map(|child| child.range().start)
                .map_or_else(|| closing_start(list, xml), Ok)?;
            spans.push((at..at, overlay_xml(Some(next), namespace)));
        }
        return Ok(());
    };
    let Some(TemplateOverlay::Enabled { overlay: before }) = before else {
        anyhow::bail!("无法编辑原有背景混色填充");
    };
    let TemplateOverlay::Enabled { overlay } = next else {
        spans.push((node.range(), String::new()));
        return Ok(());
    };
    if overlay.mode != before.mode {
        super::patch_attributes(
            node,
            xml,
            [("blend", Some(blend_name(overlay.mode).into()))],
            spans,
        )?;
    }
    let fill = geometry::paint_node(node).context("背景混色缺少填充")?;
    if overlay.gradient.is_some() || before.gradient.is_some() {
        if overlay.gradient != before.gradient {
            let local = if node.lookup_namespace_uri(Some("a")) == Some(DRAWING) {
                String::new()
            } else {
                format!(r#" xmlns:a="{DRAWING}""#)
            };
            spans.push((fill.range(), overlay_fill_xml(overlay, &local)));
        }
        return Ok(());
    }
    patch_color(
        fill,
        xml,
        (&overlay.color, overlay.opacity, overlay.binding.as_ref()),
        (&before.color, before.opacity, before.binding.as_ref()),
        spans,
    )
}

fn patch_shadow(
    list: Node<'_, '_>,
    xml: &str,
    next: &TemplateShadow,
    before: Option<&TemplateShadow>,
    namespace: &str,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let Some(node) = shadow_node(list) else {
        let TemplateShadow::Enabled { .. } = next else {
            return Ok(());
        };
        let at = list
            .children()
            .find(|child| {
                ["outerShdw", "prstShdw", "reflection", "softEdge"]
                    .iter()
                    .any(|tag| child.has_tag_name((DRAWING, *tag)))
            })
            .map(|child| child.range().start)
            .map_or_else(|| closing_start(list, xml), Ok)?;
        spans.push((at..at, shadow_xml(Some(next), namespace)));
        return Ok(());
    };
    let TemplateShadow::Enabled { shadow } = next else {
        spans.push((node.range(), String::new()));
        return Ok(());
    };
    let Some(TemplateShadow::Enabled { shadow: before }) = before else {
        anyhow::bail!("无法解析原有背景内阴影");
    };
    patch_shadow_attributes(node, xml, shadow, before, spans)
}

fn patch_shadow_attributes(
    node: Node<'_, '_>,
    xml: &str,
    shadow: &BackgroundShadow,
    before: &BackgroundShadow,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    super::patch_attributes(
        node,
        xml,
        [
            (
                "blurRad",
                (shadow.blur_radius != before.blur_radius)
                    .then(|| native_distance(shadow.blur_radius)),
            ),
            (
                "dist",
                (shadow.distance != before.distance).then(|| native_distance(shadow.distance)),
            ),
            (
                "dir",
                (shadow.angle != before.angle).then(|| native_angle(shadow.angle)),
            ),
        ]
        .into_iter()
        .filter(|(_, value)| value.is_some()),
        spans,
    )?;
    patch_color(
        node,
        xml,
        (&shadow.color, shadow.opacity, shadow.binding.as_ref()),
        (&before.color, before.opacity, before.binding.as_ref()),
        spans,
    )
}

fn outer_shadow_xml(outer: Option<&TemplateOuterShadow>, namespace: &str) -> String {
    let Some(TemplateOuterShadow::Enabled { shadow }) = outer else {
        return String::new();
    };
    let style = &shadow.shadow;
    let blur = native_distance(style.blur_radius);
    let distance = native_distance(style.distance);
    let angle = native_angle(style.angle);
    let paint = geometry::color_xml(&style.color, style.opacity, style.binding.as_ref());
    if let Some(preset) = shadow.preset {
        return format!(
            r#"<a:prstShdw{namespace} prst="shdw{preset}" dist="{distance}" dir="{angle}">{paint}</a:prstShdw>"#
        );
    }
    let [sx, sy] = shadow.scale.map(|scale| (scale * 100000.).round() as i32);
    let [kx, ky] = shadow.skew.map(|skew| (skew * 60000.).round() as i32);
    let [x, y] = shadow.anchor.map(|value| usize::from(value / 50));
    let anchor = SHADOW_ANCHORS
        .get(y)
        .and_then(|row| row.get(x))
        .unwrap_or(&"b");
    let rotate = shadow
        .rotate_with_shape
        .map_or_else(String::new, |value| format!(r#" rotWithShape="{value}""#));
    format!(
        r#"<a:outerShdw{namespace} blurRad="{blur}" dist="{distance}" dir="{angle}" sx="{sx}" sy="{sy}" kx="{kx}" ky="{ky}" algn="{anchor}"{rotate}>{paint}</a:outerShdw>"#
    )
}

fn patch_outer_shadow(
    list: Node<'_, '_>,
    xml: &str,
    next: &TemplateOuterShadow,
    before: Option<&TemplateOuterShadow>,
    namespace: &str,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let Some(node) = outer_shadow_node(list) else {
        if matches!(next, TemplateOuterShadow::Enabled { .. }) {
            let at = list
                .children()
                .find(|child| {
                    ["prstShdw", "reflection", "softEdge"]
                        .iter()
                        .any(|tag| child.has_tag_name((DRAWING, *tag)))
                })
                .map(|child| child.range().start)
                .map_or_else(|| closing_start(list, xml), Ok)?;
            spans.push((at..at, outer_shadow_xml(Some(next), namespace)));
        }
        return Ok(());
    };
    let TemplateOuterShadow::Enabled { shadow } = next else {
        spans.push((node.range(), String::new()));
        return Ok(());
    };
    let Some(TemplateOuterShadow::Enabled { shadow: before }) = before else {
        anyhow::bail!("无法解析原有背景外阴影");
    };
    if shadow.preset != before.preset {
        spans.push((node.range(), outer_shadow_xml(Some(next), namespace)));
        return Ok(());
    }
    patch_shadow_attributes(node, xml, &shadow.shadow, &before.shadow, spans)
}

fn reflection_attributes(reflection: &BackgroundReflection) -> [(&'static str, String); 13] {
    let ratio = |value: f64| ((value * 100000.).round() as i32).to_string();
    let skew = |value: f64| ((value * 60000.).round() as i32).to_string();
    let [x, y] = reflection.anchor.map(|value| usize::from(value / 50));
    let anchor = SHADOW_ANCHORS
        .get(y)
        .and_then(|row| row.get(x))
        .unwrap_or(&"b");
    [
        ("blurRad", native_distance(reflection.blur_radius)),
        ("dist", native_distance(reflection.distance)),
        ("dir", native_angle(reflection.angle)),
        ("fadeDir", native_angle(reflection.fade_angle)),
        ("stA", ratio(reflection.opacity[0])),
        ("endA", ratio(reflection.opacity[1])),
        ("stPos", ratio(reflection.positions[0])),
        ("endPos", ratio(reflection.positions[1])),
        ("sx", ratio(reflection.scale[0])),
        ("sy", ratio(reflection.scale[1])),
        ("kx", skew(reflection.skew[0])),
        ("ky", skew(reflection.skew[1])),
        ("algn", (*anchor).into()),
    ]
}

fn reflection_xml(value: Option<&TemplateReflection>, namespace: &str) -> String {
    let Some(TemplateReflection::Enabled { reflection }) = value else {
        return String::new();
    };
    let attributes = reflection_attributes(reflection)
        .into_iter()
        .chain(
            reflection
                .rotate_with_shape
                .map(|rotate| ("rotWithShape", rotate.to_string())),
        )
        .map(|(name, value)| format!(r#" {name}="{value}""#))
        .collect::<String>();
    format!("<a:reflection{namespace}{attributes}/>")
}

fn patch_reflection(
    list: Node<'_, '_>,
    xml: &str,
    next: &TemplateReflection,
    before: Option<&TemplateReflection>,
    namespace: &str,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let Some(node) = reflection_node(list) else {
        if matches!(next, TemplateReflection::Enabled { .. }) {
            let at = effect_node(list, "softEdge")
                .map(|node| node.range().start)
                .map_or_else(|| closing_start(list, xml), Ok)?;
            spans.push((at..at, reflection_xml(Some(next), namespace)));
        }
        return Ok(());
    };
    let TemplateReflection::Enabled { reflection } = next else {
        spans.push((node.range(), String::new()));
        return Ok(());
    };
    let Some(TemplateReflection::Enabled { reflection: before }) = before else {
        anyhow::bail!("无法解析原有背景倒影");
    };
    let changed = reflection_attributes(reflection)
        .into_iter()
        .zip(reflection_attributes(before))
        .filter_map(|((name, next), (_, before))| (next != before).then_some((name, Some(next))));
    super::patch_attributes(node, xml, changed, spans)
}

fn glow_color(glow: &BackgroundGlow) -> EffectColor<'_> {
    (
        glow.paint.color.as_deref().unwrap_or("#FFFFFF"),
        glow.paint.opacity,
        glow.paint.binding.as_ref(),
    )
}

fn glow_xml(glow: Option<&TemplateGlow>, namespace: &str) -> String {
    let Some(TemplateGlow::Enabled { glow }) = glow else {
        return String::new();
    };
    let (color, opacity, binding) = glow_color(glow);
    let paint = geometry::color_xml(color, opacity, binding);
    let radius = native_distance(glow.radius);
    format!(r#"<a:glow{namespace} rad="{radius}">{paint}</a:glow>"#)
}

fn patch_glow(
    list: Node<'_, '_>,
    xml: &str,
    next: &TemplateGlow,
    before: Option<&TemplateGlow>,
    namespace: &str,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let Some(node) = glow_node(list) else {
        if matches!(next, TemplateGlow::Enabled { .. }) {
            let at = list
                .children()
                .filter(Node::is_element)
                .find(|node| !matches!(node.tag_name().name(), "blur" | "fillOverlay"))
                .map(|node| node.range().start)
                .map_or_else(|| closing_start(list, xml), Ok)?;
            spans.push((at..at, glow_xml(Some(next), namespace)));
        }
        return Ok(());
    };
    let TemplateGlow::Enabled { glow } = next else {
        spans.push((node.range(), String::new()));
        return Ok(());
    };
    let Some(TemplateGlow::Enabled { glow: before }) = before else {
        anyhow::bail!("无法解析原有背景发光");
    };
    if glow.radius != before.radius {
        super::patch_attributes(
            node,
            xml,
            [("rad", Some(native_distance(glow.radius)))],
            spans,
        )?;
    }
    patch_color(node, xml, glow_color(glow), glow_color(before), spans)
}

type EffectColor<'a> = (&'a str, f64, Option<&'a PaintBinding>);

fn patch_color(
    node: Node<'_, '_>,
    xml: &str,
    next: EffectColor<'_>,
    before: EffectColor<'_>,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let color = node.first_element_child().context("背景效果缺少颜色")?;
    let (next_color, next_opacity, next_binding) = next;
    let (old_color, old_opacity, old_binding) = before;
    if next_binding != old_binding || (next_binding.is_none() && next_color != old_color) {
        let mut replacement = geometry::color_xml(next_color, next_opacity, next_binding);
        if node.lookup_namespace_uri(Some("a")) != Some(DRAWING) {
            let at = replacement.find([' ', '>']).context("背景效果颜色无效")?;
            replacement.insert_str(at, &format!(r#" xmlns:a="{DRAWING}""#));
        }
        spans.push((color.range(), replacement));
    } else if next_opacity != old_opacity {
        let alpha = ((next_opacity * 100000.).round() as u32).to_string();
        if let Some(node) = color
            .children()
            .filter(|child| child.has_tag_name((DRAWING, "alpha")))
            .last()
        {
            super::patch_attributes(node, xml, [("val", Some(alpha))], spans)?;
        } else {
            let ns = if color.lookup_namespace_uri(Some("a")) == Some(DRAWING) {
                String::new()
            } else {
                format!(r#" xmlns:a="{DRAWING}""#)
            };
            let child = format!(r#"<a:alpha{ns} val="{alpha}"/>"#);
            let end = super::opening_end(color, xml)?;
            if xml.as_bytes()[end - 1] == b'/' {
                let tag = xml[color.range().start + 1..end - 1]
                    .split_whitespace()
                    .next()
                    .context("背景效果颜色无效")?;
                spans.push((end - 1..end + 1, format!(">{child}</{tag}>")));
            } else {
                let at = closing_start(color, xml)?;
                spans.push((at..at, child));
            }
        }
    }
    Ok(())
}

pub(super) fn read_overlay(list: Node<'_, '_>, theme: &SlideTheme) -> Option<BackgroundOverlay> {
    let overlay = overlay_node(list)?;
    let fill = geometry::paint_node(overlay)?;
    let paint = geometry::read_paint(Some(fill), theme, None, true).ok()?;
    let mode = match overlay.attribute("blend")? {
        "darken" => BackgroundBlend::Darken,
        "lighten" => BackgroundBlend::Lighten,
        "mult" => BackgroundBlend::Multiply,
        "screen" => BackgroundBlend::Screen,
        "over" => BackgroundBlend::Overlay,
        _ => return None,
    };
    Some(BackgroundOverlay {
        mode,
        color: paint
            .color
            .or_else(|| paint.gradient.as_ref().map(|_| "#000000".into()))?,
        opacity: paint.opacity,
        after_inner_shadow: list.attribute("type") == Some("tree")
            && shadow_node(list).is_some_and(|shadow| shadow.range().start < overlay.range().start),
        binding: paint.binding,
        gradient: paint.gradient,
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn previews_supported_background_chains_without_flattening_branches() {
        for (effects, expected) in [
            (
                r#"<a:fillOverlay blend="over"><a:noFill/></a:fillOverlay>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:cont type="tree"><a:cont><a:blur rad="19050"/></a:cont></a:cont>"#,
                Some("cont"),
            ),
            (r#"<a:softEdge rad="19050"/>"#, Some("effectDag")),
            (
                r#"<a:innerShdw><a:srgbClr val="000000"/></a:innerShdw>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:cont type="tree"><a:softEdge rad="19050"/><a:blur rad="19050"/></a:cont>"#,
                Some("cont"),
            ),
            (
                r#"<a:cont name="one"><a:blur rad="19050"/></a:cont><a:cont name="two"><a:softEdge rad="38100"/></a:cont>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:cont type="tree"><a:cont><a:blur rad="19050"/><a:softEdge rad="38100"/></a:cont><a:cont/></a:cont>"#,
                None,
            ),
            (
                r#"<a:cont><a:blur rad="19050"/></a:cont><a:cont><a:blur rad="38100"/></a:cont>"#,
                None,
            ),
            (
                r#"<a:cont><a:blur rad="19050"/><a:softEdge rad="19050"/></a:cont>"#,
                None,
            ),
            (
                r#"<a:blur rad="19050"/><a:softEdge rad="19050"/>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:innerShdw><a:srgbClr val="000000"/></a:innerShdw><a:fillOverlay blend="over"><a:noFill/></a:fillOverlay>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:blur rad="19050"/><a:fillOverlay blend="over"><a:noFill/></a:fillOverlay>"#,
                None,
            ),
            (r#"<a:blur rad="19050"/><a:blur rad="38100"/>"#, None),
            (
                r#"<a:effect ref="fill"/><a:cont><a:blur rad="19050"/></a:cont>"#,
                Some("effectDag"),
            ),
            (r#"<a:blur rad="19050"/><a:effect ref="fill"/>"#, None),
            (
                r#"<a:effect ref="fill"/><a:effect ref="fill"/><a:blur rad="19050"/>"#,
                None,
            ),
            (
                r#"<a:cont type="sib"><a:effect ref="fill"/><a:blur rad="19050"/></a:cont>"#,
                None,
            ),
            (r#"<a:effect ref="other"/>"#, None),
            (
                r#"<a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:cont><a:outerShdw><a:srgbClr val="000000"/></a:outerShdw></a:cont>"#,
                Some("cont"),
            ),
            (
                r#"<a:softEdge rad="19050"/><a:outerShdw><a:srgbClr val="000000"/></a:outerShdw>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:outerShdw><a:srgbClr val="000000"/></a:outerShdw><a:softEdge rad="19050"/>"#,
                None,
            ),
            (
                r#"<a:softEdge rad="19050"/><a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:fillOverlay blend="mult"><a:noFill/></a:fillOverlay><a:softEdge rad="19050"/><a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow><a:softEdge rad="19050"/>"#,
                None,
            ),
            (
                r#"<a:blur rad="19050"/><a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:blur rad="19050"/><a:softEdge rad="19050"/><a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow><a:outerShdw><a:srgbClr val="000000"/></a:outerShdw>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:outerShdw><a:srgbClr val="000000"/></a:outerShdw><a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow>"#,
                Some("effectDag"),
            ),
            (
                r#"<a:outerShdw><a:srgbClr val="000000"/></a:outerShdw><a:softEdge rad="19050"/><a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow>"#,
                None,
            ),
            (
                r#"<a:glow rad="19050"><a:srgbClr val="FF0000"/></a:glow><a:blur rad="19050"/>"#,
                None,
            ),
        ] {
            let xml = format!(
                r#"<p:bg xmlns:p="{}" xmlns:a="{}"><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectDag type="tree">{effects}</a:effectDag></p:bgPr></p:bg>"#,
                super::insert::P,
                super::DRAWING,
            );
            let document = roxmltree::Document::parse(&xml).unwrap();
            let bg = document.root_element();
            assert_eq!(
                super::preview(bg).map(|node| node.tag_name().name()),
                expected,
                "{effects}"
            );
            assert_eq!(super::editable(bg).is_some(), expected.is_some());
        }
    }

    use super::*;

    #[test]
    fn edits_native_reflection_ramp_without_changing_its_geometry() -> Result<()> {
        let source = format!(
            r#"<p:bg xmlns:p="{}" xmlns:d="{DRAWING}"><p:bgPr><d:solidFill><d:srgbClr val="102030"/></d:solidFill><d:effectDag type="tree" name="reflection"><d:effect ref="fill"/><d:cont name="mirror"><d:reflection stA="70%" endA="20000" stPos="20000" endPos="70000" dir="2700000" dist="38100" fadeDir="10800000" sx="-100000" sy="50000" kx="900000" algn="ctr" rotWithShape="0"/></d:cont></d:effectDag></p:bgPr></p:bg>"#,
            insert::P
        );
        let doc = roxmltree::Document::parse(&source)?;
        let bg = doc.root_element();
        let (container, kinds) = effect_chain(bg).context("缺少倒影阶段")?;
        assert_eq!(kinds, [BackgroundEffectNode::Reflection]);
        let earlier = reflection(container).context("无法解析倒影")?;
        assert_eq!(earlier.scale, [-1., 0.5]);
        assert_eq!(earlier.anchor, [50, 50]);
        assert_eq!(earlier.skew, [15., 0.]);
        assert_eq!(earlier.opacity, [0.7, 0.2]);
        assert_eq!(earlier.positions, [0.2, 0.7]);
        assert_eq!(earlier.rotate_with_shape, Some(false));
        let before = TemplateReflection::Enabled {
            reflection: earlier,
        };
        let mut next = before.clone();
        next.apply(crate::document::BackgroundReflectionEdit {
            distance: Some(8.),
            end_opacity: Some(0.35),
            ..Default::default()
        })?;
        let mut spans = Vec::new();
        patch_effects(
            bg,
            &source,
            None,
            None,
            None,
            None,
            None,
            Some((&next, Some(&before))),
            &mut spans,
        )?;
        let mut edited = source.clone();
        spans.sort_by_key(|(range, _)| range.start);
        for (range, text) in spans.into_iter().rev() {
            edited.replace_range(range, &text);
        }
        assert_eq!(
            edited,
            source
                .replace(r#"dist="38100""#, r#"dist="76200""#)
                .replace(r#"endA="20000""#, r#"endA="35000""#)
        );
        let doc = roxmltree::Document::parse(&edited)?;
        assert_eq!(
            TemplateReflection::Enabled {
                reflection: reflection(preview(doc.root_element()).unwrap()).unwrap(),
            },
            next
        );
        Ok(())
    }

    #[test]
    fn double_background_presets_read_both_layers_and_preserve_native_identifier() -> Result<()> {
        for (preset, expected_offset) in [(13, 16.), (17, -8.), (18, -8.)] {
            let xml = format!(
                r#"<p:bg xmlns:p="{}" xmlns:a="{DRAWING}"><p:bgPr><a:solidFill><a:srgbClr val="8899AA"/></a:solidFill><a:effectLst><a:prstShdw prst="shdw{preset}" dist="76200" dir="0"><a:srgbClr val="1830CC"><a:alpha val="70000"/></a:srgbClr></a:prstShdw></a:effectLst></p:bgPr></p:bg>"#,
                insert::P,
            );
            let doc = roxmltree::Document::parse(&xml)?;
            let bg = doc.root_element();
            let shadow = outer_shadow(preview(bg).unwrap(), &SlideTheme::default()).unwrap();
            let derived = shadow.clone().rendered();
            assert_eq!(derived.offset, [8., 0.]);
            let light = derived.secondary.unwrap();
            assert_eq!(light.offset, [expected_offset, 0.]);
            assert_eq!(light.paint.color.as_deref(), Some("#7E96FF"));
            assert_eq!(light.paint.opacity, 0.7);
            let before = TemplateOuterShadow::Enabled { shadow };
            let mut next = before.clone();
            assert!(
                next.apply(crate::document::BackgroundShadowEdit {
                    blur_radius: Some(4.),
                    ..Default::default()
                })
                .is_err()
            );
            assert_eq!(next, before);
            next.apply(crate::document::BackgroundShadowEdit {
                distance: Some(12.),
                ..Default::default()
            })?;
            let mut spans = Vec::new();
            patch_effects(
                bg,
                &xml,
                None,
                None,
                None,
                None,
                Some((&next, Some(&before))),
                None,
                &mut spans,
            )?;
            let [(range, replacement)] = spans.as_slice() else {
                panic!("expected single distance patch");
            };
            let mut edited = xml.clone();
            edited.replace_range(range.clone(), replacement);
            assert_eq!(edited, xml.replace("76200", "114300"));
        }
        Ok(())
    }

    #[test]
    fn preset_background_shadow_keeps_native_preset_and_converts_for_blur() -> Result<()> {
        let theme = SlideTheme::default();
        for (effect, attrs) in [
            ("effectLst", ""),
            ("effectDag", r#" type="tree" name="shadow tree""#),
        ] {
            let xml = format!(
                r#"<p:bg xmlns:p="{}" xmlns:d="{DRAWING}"><p:bgPr><d:solidFill><d:srgbClr val="8899AA"/></d:solidFill><d:{effect}{attrs}><d:prstShdw prst="shdw9" dist="76200" dir="5400000"><d:srgbClr val="305890"><d:alpha val="64000"/></d:srgbClr></d:prstShdw></d:{effect}></p:bgPr></p:bg>"#,
                insert::P,
            );
            let doc = roxmltree::Document::parse(&xml)?;
            let bg = doc.root_element();
            let shadow = outer_shadow(preview(bg).unwrap(), &theme).unwrap();
            assert_eq!(shadow.preset, Some(9));
            assert_eq!(shadow.scale, [0.75, 0.75]);
            assert_eq!(shadow.anchor, [0, 0]);
            assert_eq!(shadow.shadow.distance, 8.);
            assert_eq!(shadow.shadow.color, "#305890");
            assert_eq!(shadow.shadow.opacity, 0.64);
            let previous = TemplateOuterShadow::Enabled { shadow };
            let mut next = previous.clone();
            next.apply(crate::document::BackgroundShadowEdit {
                distance: Some(12.),
                ..Default::default()
            })?;
            let mut spans = Vec::new();
            patch_effects(
                bg,
                &xml,
                None,
                None,
                None,
                None,
                Some((&next, Some(&previous))),
                None,
                &mut spans,
            )?;
            let mut edited = xml.clone();
            for (range, replacement) in spans.into_iter().rev() {
                edited.replace_range(range, &replacement);
            }
            assert_eq!(edited, xml.replace("76200", "114300"));
            let edited_doc = roxmltree::Document::parse(&edited)?;
            let mut blurred = next.clone();
            blurred.apply(crate::document::BackgroundShadowEdit {
                blur_radius: Some(4.),
                ..Default::default()
            })?;
            let mut spans = Vec::new();
            patch_effects(
                edited_doc.root_element(),
                &edited,
                None,
                None,
                None,
                None,
                Some((&blurred, Some(&next))),
                None,
                &mut spans,
            )?;
            let [(range, replacement)] = spans.as_slice() else {
                panic!("expected native type conversion");
            };
            let mut final_xml = edited.clone();
            final_xml.replace_range(range.clone(), replacement);
            assert!(!final_xml.contains("prstShdw"));
            let opened = roxmltree::Document::parse(&final_xml)?;
            let explicit = outer_shadow(preview(opened.root_element()).unwrap(), &theme).unwrap();
            assert_eq!(TemplateOuterShadow::Enabled { shadow: explicit }, blurred);
            let mut undo = Vec::new();
            patch_effects(
                opened.root_element(),
                &final_xml,
                None,
                None,
                None,
                None,
                Some((&next, Some(&blurred))),
                None,
                &mut undo,
            )?;
            let [(range, replacement)] = undo.as_slice() else {
                panic!("expected native preset restoration");
            };
            final_xml.replace_range(range.clone(), replacement);
            assert!(final_xml.contains(r#"prst="shdw9""#));
            assert!(final_xml.contains(r#"dist="114300""#));
            if effect == "effectDag" {
                assert!(final_xml.contains(r#"name="shadow tree""#));
            }
        }
        Ok(())
    }

    #[test]
    fn serial_glow_uses_the_preceding_blur_and_shadow_stages() -> Result<()> {
        let glow_stage = r#"<a:glow rad="228600"><a:srgbClr val="24ACCF"/></a:glow>"#;
        let shadow_stage = r#"<a:outerShdw><a:srgbClr val="000000"/></a:outerShdw>"#;
        for (tag, kind, serial, glow_first) in [
            ("effectLst", "", false, true),
            ("effectDag", r#" type="tree""#, true, true),
            ("effectDag", r#" type="tree""#, true, false),
        ] {
            let [first, second] = if glow_first {
                [glow_stage, shadow_stage]
            } else {
                [shadow_stage, glow_stage]
            };
            let xml = format!(
                r#"<p:bg xmlns:p="{}" xmlns:a="{DRAWING}"><p:bgPr><a:solidFill><a:srgbClr val="808080"/></a:solidFill><a:{tag}{kind}><a:blur rad="457200" grow="0"/>{first}{second}</a:{tag}></p:bgPr></p:bg>"#,
                insert::P,
            );
            let doc = roxmltree::Document::parse(&xml)?;
            let container = preview(doc.root_element()).unwrap();
            let effect = glow(container, &SlideTheme::default()).unwrap();
            assert_eq!(effect.after_blur, serial);
            assert_eq!(effect.casts_shadow, serial && glow_first);
            assert_eq!(effect.after_outer_shadow, serial && !glow_first);
            assert_eq!(edges(container).blur_radius, 48.);
        }
        Ok(())
    }

    #[test]
    fn edits_terminal_glow_after_softening() -> Result<()> {
        let xml = format!(
            r#"<p:bg xmlns:p="{}" xmlns:d="{DRAWING}"><p:bgPr><d:solidFill><d:srgbClr val="808080"><d:alpha val="65000"/></d:srgbClr></d:solidFill><d:effectDag type="tree" name="background"><d:cont type="tree" name="paint"><d:fillOverlay blend="screen"><d:solidFill><d:srgbClr val="C08060"/></d:solidFill></d:fillOverlay><d:innerShdw dist="38100"><d:srgbClr val="330066"/></d:innerShdw></d:cont><d:cont name="edge"><d:softEdge rad="38100"/></d:cont><d:cont name="glow"><d:glow rad="95250"><d:srgbClr val="24ACCF"><d:alpha val="50000"/></d:srgbClr></d:glow></d:cont></d:effectDag></p:bgPr></p:bg>"#,
            insert::P,
        );
        let doc = roxmltree::Document::parse(&xml)?;
        let bg = doc.root_element();
        let (container, kinds) = effect_chain(bg).unwrap();
        assert_eq!(
            kinds,
            [
                BackgroundEffectNode::Overlay,
                BackgroundEffectNode::InnerShadow,
                BackgroundEffectNode::SoftEdge,
                BackgroundEffectNode::Glow,
            ]
        );
        assert_eq!(edges(container).soft_edge_radius, 4.);
        let theme = SlideTheme::default();
        assert_eq!(
            read_overlay(container, &theme).unwrap().mode,
            BackgroundBlend::Screen
        );
        assert_eq!(inner_shadow(container, &theme).unwrap().distance, 4.);
        let mut effect = glow(container, &theme).unwrap();
        assert_eq!(effect.paint.opacity, 0.5);
        let before = TemplateGlow::Enabled {
            glow: effect.clone(),
        };
        effect.radius = 12.;
        let next = TemplateGlow::Enabled {
            glow: effect.clone(),
        };
        let mut changes = Vec::new();
        patch_effects(
            bg,
            &xml,
            None,
            None,
            None,
            Some((&next, Some(&before))),
            None,
            None,
            &mut changes,
        )?;
        let [(range, replacement)] = changes.as_slice() else {
            panic!("expected one attribute patch");
        };
        let mut edited = xml.clone();
        edited.replace_range(range.clone(), replacement);
        assert_eq!(edited, xml.replace("95250", "114300"));
        let reopened = roxmltree::Document::parse(&edited)?;
        assert_eq!(
            glow(preview(reopened.root_element()).unwrap(), &theme),
            Some(effect),
        );
        Ok(())
    }

    #[test]
    fn edits_terminal_outer_shadow_after_nested_edge_effects() -> Result<()> {
        let xml = format!(
            r#"<p:bg xmlns:p="{}" xmlns:d="{DRAWING}"><p:bgPr><d:solidFill><d:srgbClr val="234567"><d:alpha val="60000"/></d:srgbClr></d:solidFill><d:effectDag type="tree" name="background"><d:cont type="tree" name="edges"><d:blur rad="19050"/><d:softEdge rad="38100"/></d:cont><d:cont name="cast"><d:outerShdw dist="95250" sx="81000" kx="600000" algn="ctr" rotWithShape="0"><d:srgbClr val="123456"><d:alpha val="45000"/></d:srgbClr></d:outerShdw></d:cont></d:effectDag></p:bgPr></p:bg>"#,
            insert::P,
        );
        let doc = roxmltree::Document::parse(&xml)?;
        let bg = doc.root_element();
        let (container, kinds) = effect_chain(bg).unwrap();
        assert_eq!(
            kinds,
            [
                BackgroundEffectNode::Blur,
                BackgroundEffectNode::SoftEdge,
                BackgroundEffectNode::OuterShadow,
            ]
        );
        assert!(edges(container).blur_before_soft_edge);
        let theme = SlideTheme::default();
        let mut shadow = outer_shadow(container, &theme).unwrap();
        assert_eq!(shadow.shadow.distance, 10.);
        assert_eq!(shadow.shadow.opacity, 0.45);
        let before = TemplateOuterShadow::Enabled {
            shadow: shadow.clone(),
        };
        shadow.shadow.distance = 12.;
        let next = TemplateOuterShadow::Enabled {
            shadow: shadow.clone(),
        };
        let mut changes = Vec::new();
        patch_effects(
            bg,
            &xml,
            None,
            None,
            None,
            None,
            Some((&next, Some(&before))),
            None,
            &mut changes,
        )?;
        let [(range, replacement)] = changes.as_slice() else {
            panic!("expected one attribute patch");
        };
        let mut edited = xml.clone();
        edited.replace_range(range.clone(), replacement);
        assert_eq!(edited, xml.replace("95250", "114300"));
        let reopened = roxmltree::Document::parse(&edited)?;
        assert_eq!(
            outer_shadow(preview(reopened.root_element()).unwrap(), &theme),
            Some(shadow),
        );
        Ok(())
    }

    #[test]
    fn edits_stages_inside_nested_sequential_containers() -> Result<()> {
        let xml = format!(
            r#"<p:bg xmlns:p="{}" xmlns:d="{DRAWING}"><p:bgPr><d:solidFill><d:srgbClr val="FFFFFF"/></d:solidFill><d:effectDag type="tree" name="original"><d:cont name="blur"><d:blur rad="19050"/></d:cont><d:cont name="soften"><d:softEdge rad="38100"/></d:cont></d:effectDag></p:bgPr></p:bg>"#,
            insert::P,
        );
        let doc = roxmltree::Document::parse(&xml)?;
        let bg = doc.root_element();
        let current = editable(bg).unwrap();
        assert_eq!((current.blur_radius, current.soft_edge_radius), (2., 4.));
        assert!(current.blur_before_soft_edge);
        let mut changes = Vec::new();
        patch_effects(
            bg,
            &xml,
            Some(BackgroundEdges {
                soft_edge_radius: 6.,
                ..current
            }),
            None,
            None,
            None,
            None,
            None,
            &mut changes,
        )?;
        let [(range, replacement)] = changes.as_slice() else {
            panic!("expected one attribute patch");
        };
        let mut edited = xml.clone();
        edited.replace_range(range.clone(), replacement);
        assert_eq!(edited, xml.replace("38100", "57150"));
        Ok(())
    }

    #[test]
    fn changes_radius_without_replacing_the_effect_container() -> Result<()> {
        for (tag, next) in [
            (
                "blur",
                BackgroundEdges {
                    blur_radius: 6.,
                    ..Default::default()
                },
            ),
            (
                "softEdge",
                BackgroundEdges {
                    soft_edge_radius: 6.,
                    ..Default::default()
                },
            ),
        ] {
            let xml = format!(
                r#"<p:bg xmlns:p="{}" xmlns:d="{DRAWING}"><p:bgPr><d:solidFill><d:srgbClr val="FFFFFF"/></d:solidFill><d:effectDag type="tree" name="original"><d:effect ref="fill"/><d:cont type="sib"><d:{tag} rad="19050"/></d:cont></d:effectDag></p:bgPr></p:bg>"#,
                insert::P,
            );
            let doc = roxmltree::Document::parse(&xml)?;
            let mut changes = Vec::new();
            patch_effects(
                doc.root_element(),
                &xml,
                Some(next),
                None,
                None,
                None,
                None,
                None,
                &mut changes,
            )?;
            let [(range, replacement)] = changes.as_slice() else {
                panic!("expected one attribute patch");
            };
            let mut edited = xml.clone();
            edited.replace_range(range.clone(), replacement);
            assert_eq!(edited, xml.replace("19050", "57150"));
        }
        Ok(())
    }

    #[test]
    fn over_reads_partial_and_zero_opacity() -> Result<()> {
        for opacity in [0, 50000, 100000] {
            let xml = format!(
                r#"<a:effectLst xmlns:a="{DRAWING}"><a:fillOverlay blend="over"><a:solidFill><a:srgbClr val="BD128C"><a:alpha val="{opacity}"/></a:srgbClr></a:solidFill></a:fillOverlay></a:effectLst>"#
            );
            let doc = roxmltree::Document::parse(&xml)?;
            let overlay = read_overlay(doc.root_element(), &SlideTheme::default()).unwrap();
            assert_eq!(overlay.mode, BackgroundBlend::Overlay);
            assert_eq!(overlay.color, "#BD128C");
            assert_eq!(overlay.opacity, f64::from(opacity) / 100000.);
        }
        Ok(())
    }
}
