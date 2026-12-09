use super::P;
use crate::document::{
    AnimationReference, AnimationTiming, MotionPathCommand, MotionPathOrigin, ShowAnimation,
    ShowAnimationKind, ShowAnimationStep, ShowHideAfter, ShowMotionPath, ShowScaleEmphasis,
    ShowSpin, ShowWipeDirection, ShowZoom, ShowZoomAnchor,
};
use anyhow::{Context, Result, ensure};
use roxmltree::Node;
use std::{
    collections::{BTreeMap, VecDeque},
    ops::Range,
};

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
mod structure;
pub(crate) use structure::{
    AnimationStart, StepDirection, StructureChange, apply_structure, edit_structure,
    import_fixed_layout_paths, restore_structure, structure_key,
};

pub(crate) fn key(slide: &str) -> String {
    format!("{slide}#animation-timing")
}

pub(super) fn patch_timing(
    root: Node<'_, '_>,
    xml: &str,
    serialized: &str,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let mut settings: BTreeMap<u32, AnimationTiming> = serde_json::from_str(serialized)?;
    let timing = child(root, "timing").context("缺少放映时间线")?;
    for effect in timing
        .descendants()
        .filter(|node| node.has_tag_name((P, "cTn")))
    {
        let Some(id) = effect.attribute("id").and_then(|id| id.parse::<u32>().ok()) else {
            continue;
        };
        let Some(change) = settings.remove(&id) else {
            continue;
        };
        if let Some(delay) = change.delay_ms {
            patch_delay(effect, xml, delay, spans)?;
        }
        let Some(duration) = change.duration_ms else {
            continue;
        };
        let animations = child(effect, "childTnLst").context("缺少动画行为")?;
        let behaviors = match (
            effect.attribute("presetClass"),
            effect.attribute("presetID"),
        ) {
            (Some("emph"), Some("6")) => vec![
                child(animations, "animScale")
                    .and_then(|node| child(node, "cBhvr"))
                    .context("缺少放大缩小行为")?,
            ],
            (Some("emph"), Some("8")) => vec![
                child(animations, "animRot")
                    .and_then(|node| child(node, "cBhvr"))
                    .context("缺少旋转行为")?,
            ],
            (Some("path"), _) => vec![
                child(animations, "animMotion")
                    .and_then(|node| child(node, "cBhvr"))
                    .context("缺少动作路径行为")?,
            ],
            (_, Some("2" | "23")) => animations
                .children()
                .filter(|node| node.has_tag_name((P, "anim")))
                .map(|node| child(node, "cBhvr").context("缺少动画行为"))
                .collect::<Result<Vec<_>>>()?,
            (
                _,
                Some(
                    "3" | "4" | "5" | "6" | "8" | "9" | "10" | "13" | "14" | "16" | "18" | "20"
                    | "21" | "22",
                ),
            ) => vec![
                visual_effect(animations, effect.attribute("presetClass") == Some("entr"))
                    .and_then(|node| child(node, "cBhvr"))
                    .context("缺少动画行为")?,
            ],
            _ => anyhow::bail!("动画不支持时长编辑"),
        };
        ensure!(!behaviors.is_empty(), "缺少动画行为");
        if effect.attribute("presetClass") == Some("exit")
            && let Some(timing) = exit_visibility(animations, behaviors[0])
        {
            patch_delay(timing, xml, duration.saturating_sub(1), spans)?;
        }
        let duration = duration.to_string();
        for behavior in behaviors {
            let timing = child(behavior, "cTn").context("缺少动画时长")?;
            if timing.attribute("dur") != Some(duration.as_str()) {
                super::patch_attributes(timing, xml, [("dur", Some(duration.clone()))], spans)?;
            }
        }
    }
    ensure!(settings.is_empty(), "找不到待保存的动画");
    Ok(())
}

fn patch_delay(
    effect: Node<'_, '_>,
    xml: &str,
    delay: u32,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    if simple_delay(effect) == Some(delay) {
        return Ok(());
    }
    if let Some(condition) = start_condition(effect) {
        ensure!(simple_delay(effect).is_some(), "动画延迟使用了复合触发条件");
        return super::patch_attributes(
            condition,
            xml,
            [("delay", Some(delay.to_string()))],
            spans,
        );
    }
    ensure!(
        child(effect, "stCondLst").is_none(),
        "动画延迟使用了复合触发条件"
    );
    let at = effect
        .children()
        .find(Node::is_element)
        .context("缺少动画行为")?
        .range()
        .start;
    spans.push((
        at..at,
        format!(r#"<p:stCondLst xmlns:p="{P}"><p:cond delay="{delay}"/></p:stCondLst>"#),
    ));
    Ok(())
}

fn child<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|child| child.has_tag_name((P, name)))
}

fn visual_effect<'a, 'i>(animations: Node<'a, 'i>, entering: bool) -> Option<Node<'a, 'i>> {
    child(animations, "animEffect")
        .filter(|node| node.attribute("transition") == Some(if entering { "in" } else { "out" }))
}

fn exit_visibility<'a, 'i>(animations: Node<'a, 'i>, motion: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let target = child(motion, "tgtEl")?;
    let last_frame = child(motion, "cTn")?
        .attribute("dur")?
        .parse::<u32>()
        .ok()?
        .checked_sub(1)?;
    animations
        .children()
        .filter(|node| node.has_tag_name((P, "set")))
        .find_map(|set| {
            let behavior = child(set, "cBhvr")?;
            let visibility_target = child(behavior, "tgtEl")?;
            let xml = target.document().input_text();
            let timing = child(behavior, "cTn")?;
            (xml[target.range()] == xml[visibility_target.range()]
                && child(child(behavior, "attrNameLst")?, "attrName")?.text()?
                    == "style.visibility"
                && child(child(set, "to")?, "strVal")?.attribute("val")? == "hidden"
                && simple_delay(timing) == Some(last_frame))
            .then_some(timing)
        })
}

fn start_condition<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let mut conditions = child(node, "stCondLst")?
        .children()
        .filter(Node::is_element);
    let condition = conditions.next()?;
    (condition.has_tag_name((P, "cond")) && conditions.next().is_none()).then_some(condition)
}

fn simple_delay(node: Node<'_, '_>) -> Option<u32> {
    if child(node, "stCondLst").is_none() {
        return Some(0);
    }
    let condition = start_condition(node)?;
    if condition.attribute("evt").is_some() || condition.children().any(|node| node.is_element()) {
        return None;
    }
    condition.attribute("delay").unwrap_or("0").parse().ok()
}

fn is_click_group(group: Node<'_, '_>) -> bool {
    start_condition(group).is_some_and(|condition| {
        condition.attribute("delay") == Some("indefinite")
            && condition.attribute("evt").is_none()
            && !condition.children().any(|node| node.is_element())
    })
}

fn relative_delay(node: Node<'_, '_>) -> Option<(AnimationReference, u32)> {
    let condition = start_condition(node)?;
    let after_end = match condition.attribute("evt")? {
        "begin" => false,
        "end" => true,
        _ => return None,
    };
    let mut targets = condition.children().filter(Node::is_element);
    let target = targets.next()?;
    if !target.has_tag_name((P, "tn")) || targets.next().is_some() {
        return None;
    }
    let timing_id = target.attribute("val")?.parse().ok()?;
    Some((
        AnimationReference {
            timing_id,
            after_end,
        },
        condition.attribute("delay").unwrap_or("0").parse().ok()?,
    ))
}

fn fly_motion<'a, 'i>(animations: Node<'a, 'i>, entering: bool) -> Option<(Node<'a, 'i>, [i8; 2])> {
    let mut edges = [None; 2];
    let mut reference = None;
    for animation in animations
        .children()
        .filter(|node| node.has_tag_name((P, "anim")))
    {
        if animation.attribute("calcmode") != Some("lin") {
            return None;
        }
        let behavior = child(animation, "cBhvr")?;
        let axis = child(child(behavior, "attrNameLst")?, "attrName")?.text()?;
        let (index, position, half_size) = match axis {
            "ppt_x" => (0, "ppt_x", "ppt_w/2"),
            "ppt_y" => (1, "ppt_y", "ppt_h/2"),
            _ => return None,
        };
        let mut samples = child(animation, "tavLst")?
            .children()
            .filter(Node::is_element);
        let first = samples.next()?;
        let last = samples.next()?;
        if samples.next().is_some()
            || first.attribute("tm") != Some("0")
            || last.attribute("tm") != Some("100000")
            || first.attribute("fmla").is_some()
            || last.attribute("fmla").is_some()
        {
            return None;
        }
        let value = |sample| child(child(sample, "val")?, "strVal")?.attribute("val");
        let (rest, outside) = if entering {
            (value(last)?, value(first)?)
        } else {
            (value(first)?, value(last)?)
        };
        let rest = rest.strip_prefix('#').unwrap_or(rest);
        let edge = if rest == outside.strip_prefix('#').unwrap_or(outside)
            && (rest == position || rest.parse::<f64>().is_ok_and(f64::is_finite))
        {
            0
        } else if rest != position {
            return None;
        } else {
            let (edge, extent) = if let Some(extent) = outside.strip_prefix("1+") {
                (1, extent)
            } else {
                (
                    -1,
                    outside
                        .strip_prefix("0-")
                        .or_else(|| outside.strip_prefix('-'))?,
                )
            };
            if extent.strip_prefix('#').unwrap_or(extent) != half_size {
                return None;
            }
            edge
        };
        if edges[index].replace(edge).is_some() {
            return None;
        }
        if let Some(other) = reference {
            let timing = child(behavior, "cTn")?;
            let other_timing = child(other, "cTn")?;
            let target = child(child(behavior, "tgtEl")?, "spTgt")?;
            let other_target = child(child(other, "tgtEl")?, "spTgt")?;
            let subtarget = |node: Node<'a, 'i>| {
                node.children()
                    .filter(Node::is_element)
                    .map(|child| &child.document().input_text()[child.range()])
            };
            if timing.attribute("dur") != other_timing.attribute("dur")
                || simple_delay(timing)? != simple_delay(other_timing)?
                || target.attribute("spid") != other_target.attribute("spid")
                || !subtarget(target).eq(subtarget(other_target))
            {
                return None;
            }
        }
        reference = Some(behavior);
    }
    let edges = edges.map(|value| value.unwrap_or(0));
    (edges != [0, 0]).then_some((reference?, edges))
}

fn motion_commands(path: &str) -> Option<Vec<MotionPathCommand>> {
    use MotionPathCommand::*;
    let mut words = path
        .split(|ch: char| ch.is_ascii_whitespace() || ch == ',')
        .filter(|word| !word.is_empty());
    let mut commands = Vec::new();
    let mut current = [0.0; 2];
    let mut start = current;
    while let Some(command) = words.next() {
        let absolute = command.as_bytes().first()?.is_ascii_uppercase();
        let point = |words: &mut dyn Iterator<Item = &str>| -> Option<[f64; 2]> {
            let [x, y] = [
                words.next()?.parse::<f64>().ok()?,
                words.next()?.parse::<f64>().ok()?,
            ];
            let point = if absolute {
                [x, y]
            } else {
                [x + current[0], y + current[1]]
            };
            point.iter().all(|value| value.is_finite()).then_some(point)
        };
        if !matches!(command, "M" | "m") && commands.is_empty() {
            return None;
        }
        let next = match command {
            "M" | "m" if commands.is_empty() => {
                start = point(&mut words)?;
                M(start)
            }
            "L" | "l" => L(point(&mut words)?),
            "C" | "c" => {
                let [x1, y1] = point(&mut words)?;
                let [x2, y2] = point(&mut words)?;
                let [x, y] = point(&mut words)?;
                C([x1, y1, x2, y2, x, y])
            }
            "Z" | "z" => Z,
            "E" | "e" => break,
            _ => return None,
        };
        current = match next {
            M(point) | L(point) => point,
            C([_, _, _, _, x, y]) => [x, y],
            Z => start,
        };
        commands.push(next);
    }
    commands
        .iter()
        .any(|command| matches!(command, L(_) | C(_)))
        .then_some(commands)
}

fn zoom_tracks(
    subtype: &str,
    entering: bool,
) -> Option<(BTreeMap<&'static str, String>, ShowZoom)> {
    use ShowZoomAnchor::{Bottom, Center};
    let (scale, multiplier, anchor) = match (entering, subtype) {
        (true, "16") | (false, "32") => (Some(0.), "0", None),
        (true, "32") | (false, "16") => (Some(4.), "4", None),
        (true, "272") | (false, "288") => (Some(2. / 3.), "2/3", None),
        (true, "288") | (false, "272") => (Some(4. / 3.), "4/3", None),
        (true, "528") | (false, "544") => (Some(0.), "0", Some(Center)),
        (true, "36") | (false, "20") => (None, "", Some(Bottom)),
        _ => return None,
    };
    let hash = if entering { "#" } else { "" };
    let area = format!("(6*min(max({hash}ppt_w*{hash}ppt_h,.3),1)-7.4)/-.7");
    let mut tracks = BTreeMap::new();
    for axis in ["ppt_w", "ppt_h"] {
        let outside = match scale {
            Some(0.) => "0".to_string(),
            Some(_) => format!("{multiplier}*{hash}{axis}"),
            None => format!("{area}*{hash}{axis}"),
        };
        tracks.insert(axis, outside);
    }
    if anchor == Some(Center) || (entering && anchor == Some(Bottom)) {
        tracks.insert("ppt_x", "0.5".to_string());
    }
    match anchor {
        Some(Center) => {
            tracks.insert("ppt_y", "0.5".to_string());
        }
        Some(Bottom) => {
            tracks.insert("ppt_y", format!("1+{area}*{hash}ppt_h/2"));
        }
        None => {}
    }
    Some((tracks, ShowZoom { scale, anchor }))
}

fn read_zoom<'a, 'i>(
    animations: Node<'a, 'i>,
    subtype: &str,
    entering: bool,
) -> Option<(Node<'a, 'i>, ShowZoom)> {
    let (mut tracks, pose) = zoom_tracks(subtype, entering)?;
    let hash = if entering { "#" } else { "" };
    let mut reference = None;
    for animation in animations
        .children()
        .filter(|node| node.has_tag_name((P, "anim")))
    {
        if animation.attribute("calcmode") != Some("lin") {
            return None;
        }
        let behavior = child(animation, "cBhvr")?;
        let axis = child(child(behavior, "attrNameLst")?, "attrName")?.text()?;
        let outside = tracks.remove(axis)?;
        let mut keyframes = child(animation, "tavLst")?
            .children()
            .filter(Node::is_element);
        let first = keyframes.next()?;
        let last = keyframes.next()?;
        if keyframes.next().is_some()
            || first.attribute("tm") != Some("0")
            || last.attribute("tm") != Some("100000")
            || first.attribute("fmla").is_some()
            || last.attribute("fmla").is_some()
        {
            return None;
        }
        let (rest, extent) = if entering {
            (last, first)
        } else {
            (first, last)
        };
        let rest = child(child(rest, "val")?, "strVal")?.attribute("val")?;
        let extent = child(extent, "val")?.first_element_child()?;
        let value = extent.attribute("val")?;
        let valid_extent = if let Ok(number) = outside.parse::<f64>() {
            extent.has_tag_name((P, "fltVal")) && value.parse::<f64>().ok() == Some(number)
        } else {
            extent.has_tag_name((P, "strVal")) && value == outside
        };
        if rest != format!("{hash}{axis}") || !valid_extent {
            return None;
        }
        let timing = child(behavior, "cTn")?;
        let target = |node| child(child(node, "tgtEl")?, "spTgt");
        let raw = |node: Node<'a, 'i>| &node.document().input_text()[node.range()];
        if let Some(other) = reference {
            let previous = child(other, "cTn")?;
            if timing.attribute("dur") != previous.attribute("dur")
                || simple_delay(timing)? != simple_delay(previous)?
                || raw(target(behavior)?) != raw(target(other)?)
            {
                return None;
            }
        }
        reference = Some(behavior);
    }
    tracks.is_empty().then_some((reference?, pose))
}

fn after_effect_timing<'a, 'i>(
    node: Node<'a, 'i>,
    target: Node<'a, 'i>,
    property: &str,
) -> Option<Node<'a, 'i>> {
    let behavior = child(node, "cBhvr")?;
    let after_target = child(child(behavior, "tgtEl")?, "spTgt")?;
    if after_target.attribute("spid") != target.attribute("spid")
        || target.children().any(|node| node.is_element())
        || after_target.children().any(|node| node.is_element())
        || child(child(behavior, "attrNameLst")?, "attrName")?.text()? != property
    {
        return None;
    }
    let timing = child(behavior, "cTn")?;
    matches!(timing.attribute("afterEffect"), Some("1" | "true")).then_some(timing)
}

fn read_dim_on_next_click(effect: Node<'_, '_>, target: Node<'_, '_>) -> Option<String> {
    child(effect, "subTnLst")?.children().find_map(|node| {
        if !node.has_tag_name((P, "animClr")) {
            return None;
        }
        let timing = after_effect_timing(node, target, "ppt_c")?;
        if timing.attribute("masterRel") != Some("nextClick")
            || child(timing, "stCondLst").is_some()
        {
            return None;
        }
        let color = child(node, "to")?.first_element_child()?;
        if !color.has_tag_name((A, "srgbClr")) {
            return None;
        }
        super::theme::color(color.attribute("val")?)
    })
}

fn read_hide_after(effect: Node<'_, '_>, target: Node<'_, '_>) -> Option<ShowHideAfter> {
    child(effect, "subTnLst")?.children().find_map(|node| {
        if !node.has_tag_name((P, "set"))
            || child(child(node, "to")?, "strVal")?.attribute("val")? != "hidden"
        {
            return None;
        }
        let timing = after_effect_timing(node, target, "style.visibility")?;
        match timing.attribute("masterRel")? {
            "nextClick" if child(timing, "stCondLst").is_none() => Some(ShowHideAfter::NextClick),
            "sameClick" => {
                let (reference, delay) = relative_delay(timing)?;
                (reference.after_end
                    && delay == 0
                    && effect.attribute("id")?.parse::<u32>().ok()? == reference.timing_id)
                    .then_some(ShowHideAfter::AnimationEnd)
            }
            _ => None,
        }
    })
}

#[cfg(test)]
#[test]
fn reads_native_dim_after_effect_for_the_same_target() -> Result<()> {
    let xml = format!(
        r#"<p:cTn xmlns:p="{P}" xmlns:a="{A}" id="5" presetClass="entr" presetID="10" nodeType="clickEffect">
      <p:childTnLst><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="7" dur="350"/>
      <p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst>
      <p:subTnLst><p:animClr clrSpc="rgb" dir="cw"><p:cBhvr override="childStyle">
      <p:cTn dur="1" fill="hold" display="0" masterRel="nextClick" afterEffect="1"/>
      <p:tgtEl><p:spTgt spid="2"/></p:tgtEl><p:attrNameLst><p:attrName>ppt_c</p:attrName></p:attrNameLst></p:cBhvr>
      <p:to><a:srgbClr val="607890"/></p:to></p:animClr></p:subTnLst></p:cTn>"#
    );
    let read_dim = |markup: &str| -> Result<Option<String>> {
        let document = roxmltree::Document::parse(markup)?;
        let node = document.root_element();
        Ok(read_effect(node, node).unwrap().dim_on_next_click)
    };
    assert_eq!(read_dim(&xml)?.as_deref(), Some("#607890"));
    assert_eq!(read_dim(&xml.replace("nextClick", "sameClick"))?, None);
    assert_eq!(
        read_dim(&xml.replace("afterEffect=\"1\"", "afterEffect=\"0\""))?,
        None
    );
    Ok(())
}

#[cfg(test)]
#[test]
fn reads_native_visibility_after_effects() -> Result<()> {
    let cases = [
        (
            "sameClick",
            r#"<p:stCondLst><p:cond evt="end" delay="0"><p:tn val="5"/></p:cond></p:stCondLst>"#,
            "2",
            Some(ShowHideAfter::AnimationEnd),
        ),
        ("nextClick", "", "2", Some(ShowHideAfter::NextClick)),
        ("nextClick", "", "3", None),
        ("sameClick", "", "2", None),
    ];
    for (relation, condition, hide_target, expected) in cases {
        let xml = format!(
            r#"<p:cTn xmlns:p="{P}" id="5" presetClass="entr" presetID="10" nodeType="clickEffect">
            <p:childTnLst><p:animEffect transition="in" filter="fade"><p:cBhvr><p:cTn id="7" dur="500"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr></p:animEffect></p:childTnLst>
            <p:subTnLst><p:set><p:cBhvr override="childStyle"><p:cTn dur="1" fill="hold" masterRel="{relation}" afterEffect="1">{condition}</p:cTn>
            <p:tgtEl><p:spTgt spid="{hide_target}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr>
            <p:to><p:strVal val="hidden"/></p:to></p:set></p:subTnLst></p:cTn>"#
        );
        let document = roxmltree::Document::parse(&xml)?;
        let effect = document.root_element();
        assert_eq!(read_effect(effect, effect).unwrap().hide_after, expected);
    }
    Ok(())
}

fn read_effect(effect: Node<'_, '_>, group: Node<'_, '_>) -> Option<ShowAnimation> {
    if !effect.has_tag_name((P, "cTn"))
        || !matches!(
            effect.attribute("nodeType"),
            Some("clickEffect" | "withEffect" | "afterEffect")
        )
    {
        return None;
    }
    let class = effect.attribute("presetClass")?;
    let animations = child(effect, "childTnLst")?;
    let mut fly_edge = None;
    let mut zoom = None;
    let mut scale_emphasis = None;
    let mut spin = None;
    let mut reveal_inward = None;
    let mut reveal_vertical = None;
    let mut strip_edge = None;
    let mut wheel_spokes = None;
    let mut motion_path = None;
    let (kind, behavior, wipe_direction) = match (class, effect.attribute("presetID")) {
        ("emph", Some("8")) => {
            let rotation = child(animations, "animRot")?;
            let degrees = f64::from(rotation.attribute("by")?.parse::<i32>().ok()?) / 60000.;
            let behavior = child(rotation, "cBhvr")?;
            let timing = child(behavior, "cTn")?;
            spin = Some(ShowSpin {
                degrees,
                hold: holds_after_effect(effect, timing),
                auto_reverse: auto_reverse(effect, timing),
            });
            (ShowAnimationKind::Spin, behavior, None)
        }
        ("emph", Some("6")) => {
            let scale = child(animations, "animScale")?;
            let by = child(scale, "by")?;
            let factor = |axis| {
                let raw = by.attribute(axis)?;
                let value = match raw.strip_suffix('%') {
                    Some(percent) => percent.parse::<f64>().ok()? / 100.,
                    None => f64::from(raw.parse::<i32>().ok()?) / 100000.,
                };
                value.is_finite().then_some(value)
            };
            let behavior = child(scale, "cBhvr")?;
            let timing = child(behavior, "cTn")?;
            scale_emphasis = Some(ShowScaleEmphasis {
                factor: [factor("x")?, factor("y")?],
                hold: holds_after_effect(effect, timing),
                auto_reverse: auto_reverse(effect, timing),
            });
            (ShowAnimationKind::GrowShrink, behavior, None)
        }
        ("path", _) => {
            let motion = child(animations, "animMotion")?;
            let origin = match motion.attribute("origin").unwrap_or("parent") {
                "layout" => MotionPathOrigin::Layout,
                "parent" => MotionPathOrigin::Parent,
                _ => return None,
            };
            if !matches!(
                (origin, motion.attribute("pathEditMode")),
                (_, None | Some("relative")) | (MotionPathOrigin::Parent, Some("fixed"))
            ) {
                return None;
            }
            let rotation = f64::from(
                motion
                    .attribute("rAng")
                    .unwrap_or("0")
                    .parse::<i32>()
                    .ok()?,
            ) / 60000.;
            let rotation_center = if rotation != 0. {
                child(motion, "rCtr").and_then(|center| {
                    let coordinate = |axis| {
                        let raw = center.attribute(axis)?;
                        if let Some(percent) = raw.strip_suffix('%') {
                            return Some(percent.parse::<f64>().ok()? / 100.);
                        }
                        Some(f64::from(raw.parse::<i32>().ok()?) / 100000.)
                    };
                    Some([coordinate("x")?, coordinate("y")?])
                        .filter(|point| point.iter().all(|value| value.is_finite()))
                })
            } else {
                None
            };
            let behavior = child(motion, "cBhvr")?;
            if let Some(names) = child(behavior, "attrNameLst")
                && !names
                    .children()
                    .filter(Node::is_element)
                    .zip(["ppt_x", "ppt_y"])
                    .all(|(node, expected)| node.text() == Some(expected))
            {
                return None;
            }
            let timing = child(behavior, "cTn")?;
            let speed = read_speed(effect, timing);
            motion_path = Some(ShowMotionPath {
                commands: motion_commands(motion.attribute("path")?)?,
                origin,
                rotation,
                rotation_center,
                hold: holds_after_effect(effect, timing),
                accelerate: speed.accelerate,
                decelerate: speed.decelerate,
            });
            (ShowAnimationKind::MotionPath, behavior, None)
        }
        ("entr" | "exit", Some("2")) => {
            let entering = class == "entr";
            let (behavior, edge) = fly_motion(animations, entering)?;
            fly_edge = Some(edge);
            let kind = if entering {
                ShowAnimationKind::FlyIn
            } else {
                ShowAnimationKind::FlyOut
            };
            (kind, behavior, None)
        }
        ("entr" | "exit", Some("23")) => {
            let entering = class == "entr";
            let kind = if entering {
                ShowAnimationKind::ZoomIn
            } else {
                ShowAnimationKind::ZoomOut
            };
            let (behavior, pose) =
                read_zoom(animations, effect.attribute("presetSubtype")?, entering)?;
            zoom = Some(pose);
            (kind, behavior, None)
        }
        (
            "entr" | "exit",
            Some(preset @ ("3" | "4" | "5" | "6" | "8" | "13" | "14" | "16" | "18" | "21")),
        ) => {
            use ShowAnimationKind::*;
            let entering = class == "entr";
            let animated = visual_effect(animations, entering)?;
            let (name, direction) = animated
                .attribute("filter")?
                .strip_suffix(')')?
                .split_once('(')?;
            let (prefix, enter, exit) = match preset {
                "3" => ("blinds", BlindsIn, BlindsOut),
                "4" => ("box", BoxIn, BoxOut),
                "5" => ("checkerboard", CheckerIn, CheckerOut),
                "6" => ("circle", CircleIn, CircleOut),
                "8" => ("diamond", DiamondIn, DiamondOut),
                "13" => ("plus", PlusIn, PlusOut),
                "14" => ("randombar", RandomBarsIn, RandomBarsOut),
                "18" => ("strips", StripsIn, StripsOut),
                "21" => ("wheel", WheelIn, WheelOut),
                _ => ("barn", SplitIn, SplitOut),
            };
            if name != prefix {
                return None;
            }
            match (preset, direction) {
                ("3" | "14", "horizontal" | "vertical") => {
                    reveal_vertical = Some(direction == "vertical")
                }
                ("5", "across" | "down") => reveal_vertical = Some(direction == "down"),
                ("18", "upLeft") => strip_edge = Some([-1, -1]),
                ("18", "upRight") => strip_edge = Some([1, -1]),
                ("18", "downLeft") => strip_edge = Some([-1, 1]),
                ("18", "downRight") => strip_edge = Some([1, 1]),
                ("16", "inVertical" | "outVertical" | "inHorizontal" | "outHorizontal") => {
                    reveal_inward = Some(direction.starts_with("in"));
                    reveal_vertical = Some(direction.ends_with("Vertical"));
                }
                ("4" | "6" | "8" | "13", "in" | "out") => reveal_inward = Some(direction == "in"),
                ("21", "1" | "2" | "3" | "4" | "8") => wheel_spokes = direction.parse().ok(),
                _ => return None,
            }
            let kind = if entering { enter } else { exit };
            (kind, child(animated, "cBhvr")?, None)
        }
        ("entr" | "exit", Some("9" | "10" | "20" | "22")) => {
            let entering = class == "entr";
            let animated = visual_effect(animations, entering)?;
            let filter = animated.attribute("filter")?;
            let (kind, direction) = if effect.attribute("presetID") == Some("9") {
                if filter != "dissolve" {
                    return None;
                }
                (
                    if entering {
                        ShowAnimationKind::DissolveIn
                    } else {
                        ShowAnimationKind::DissolveOut
                    },
                    None,
                )
            } else if effect.attribute("presetID") == Some("20") {
                if filter != "wedge" {
                    return None;
                }
                (
                    if entering {
                        ShowAnimationKind::WedgeIn
                    } else {
                        ShowAnimationKind::WedgeOut
                    },
                    None,
                )
            } else if effect.attribute("presetID") == Some("10") {
                if filter != "fade" {
                    return None;
                }
                (
                    if entering {
                        ShowAnimationKind::FadeIn
                    } else {
                        ShowAnimationKind::FadeOut
                    },
                    None,
                )
            } else {
                let direction = match filter {
                    "wipe(up)" => ShowWipeDirection::Up,
                    "wipe(right)" => ShowWipeDirection::Right,
                    "wipe(down)" => ShowWipeDirection::Down,
                    "wipe(left)" => ShowWipeDirection::Left,
                    _ => return None,
                };
                (
                    if entering {
                        ShowAnimationKind::WipeIn
                    } else {
                        ShowAnimationKind::WipeOut
                    },
                    Some(direction),
                )
            };
            (kind, child(animated, "cBhvr")?, direction)
        }
        ("entr" | "exit", Some("1")) => {
            let entering = class == "entr";
            let set = child(animations, "set")?;
            let behavior = child(set, "cBhvr")?;
            if child(child(behavior, "attrNameLst")?, "attrName")?.text()? != "style.visibility"
                || child(child(set, "to")?, "strVal")?.attribute("val")?
                    != if entering { "visible" } else { "hidden" }
            {
                return None;
            }
            (
                if entering {
                    ShowAnimationKind::Appear
                } else {
                    ShowAnimationKind::Disappear
                },
                behavior,
                None,
            )
        }
        _ => return None,
    };
    let target = child(child(behavior, "tgtEl")?, "spTgt")?;
    let background = child(target, "bg").is_some();
    let paragraph_range = if !background && target.children().any(|node| node.is_element()) {
        let range = child(child(target, "txEl")?, "pRg")?;
        let start = range.attribute("st")?.parse::<u32>().ok()?;
        let end = range.attribute("end")?.parse::<u32>().ok()?;
        if start > end {
            return None;
        }
        Some([start, end])
    } else {
        None
    };
    let timing = child(behavior, "cTn")?;
    let duration_ms = match kind {
        ShowAnimationKind::Appear | ShowAnimationKind::Disappear => 0,
        _ => timing.attribute("dur")?.parse().ok()?,
    };
    let mut relative = None;
    let mut local_offset_ms = simple_delay(timing)?;
    for node in effect
        .ancestors()
        .take_while(|node| node != &group)
        .filter(|node| node.has_tag_name((P, "cTn")))
    {
        if let Some(delay) = simple_delay(node) {
            if relative.is_none() {
                local_offset_ms = local_offset_ms.checked_add(delay)?;
            }
        } else {
            let (reference, delay) = relative_delay(node)?;
            if relative.replace(reference).is_some() {
                return None;
            }
            local_offset_ms = local_offset_ms.checked_add(delay)?;
        }
    }
    Some(ShowAnimation {
        timing_id: effect.attribute("id").and_then(|id| id.parse().ok()),
        target: target.attribute("spid")?.parse().ok()?,
        paragraph_range,
        background,
        kind,
        hide_after: read_hide_after(effect, target),
        dim_on_next_click: read_dim_on_next_click(effect, target),
        wipe_direction,
        fly_edge,
        zoom,
        scale_emphasis,
        spin,
        reveal_inward,
        reveal_vertical,
        strip_edge,
        wheel_spokes,
        motion_path,
        offset_ms: local_offset_ms,
        delay_ms: simple_delay(effect)?,
        duration_ms,
        repeat: read_repeat(effect, timing),
        speed: read_speed(effect, timing),
        local_offset_ms,
        relative,
        native_order: 0,
    })
}

fn holds_after_effect(effect: Node<'_, '_>, timing: Node<'_, '_>) -> bool {
    // PowerPoint rewinds the effect even when its behavior still holds.
    effect.attribute("fill") != Some("remove")
        && timing
            .attribute("fill")
            .or_else(|| effect.attribute("fill"))
            == Some("hold")
}

fn read_speed(effect: Node<'_, '_>, timing: Node<'_, '_>) -> crate::document::ShowAnimationSpeed {
    let percent = |key| {
        timing
            .attribute(key)
            .or_else(|| effect.attribute(key))
            .and_then(|value| value.parse::<u32>().ok())
            .unwrap_or(0)
            .min(100_000)
    };
    let accelerate = percent("accel");
    crate::document::ShowAnimationSpeed {
        accelerate,
        decelerate: percent("decel").min(100_000 - accelerate),
    }
}

fn read_repeat(effect: Node<'_, '_>, timing: Node<'_, '_>) -> crate::document::ShowAnimationRepeat {
    let owner = if ["repeatCount", "repeatDur"]
        .iter()
        .any(|key| effect.attribute(*key).is_some())
    {
        effect
    } else {
        timing
    };
    let count = owner.attribute("repeatCount");
    let duration = owner.attribute("repeatDur");
    crate::document::ShowAnimationRepeat {
        count_thousandths: count.and_then(|value| value.parse().ok()),
        duration_ms: duration.and_then(|value| value.parse().ok()),
        indefinite: count == Some("indefinite") || duration == Some("indefinite"),
    }
}

fn auto_reverse(effect: Node<'_, '_>, timing: Node<'_, '_>) -> bool {
    matches!(
        timing
            .attribute("autoRev")
            .or_else(|| effect.attribute("autoRev")),
        Some("1" | "true")
    )
}

fn effects_with_offset(group: Node<'_, '_>, offset: u32) -> Vec<ShowAnimation> {
    group
        .descendants()
        .filter_map(|node| {
            let mut effect = read_effect(node, group)?;
            if effect.relative.is_none() {
                effect.local_offset_ms = effect.local_offset_ms.checked_add(offset)?;
            }
            Some(effect)
        })
        .collect()
}

fn read_trigger(sequence: Node<'_, '_>) -> Option<ShowAnimationStep> {
    let condition = start_condition(sequence)?;
    if condition.attribute("evt") != Some("onClick") {
        return None;
    }
    let target = child(child(condition, "tgtEl")?, "spTgt")?;
    if target.children().any(|node| node.is_element()) {
        return None;
    }
    let trigger = target.attribute("spid")?.parse().ok()?;
    let delay = condition.attribute("delay").unwrap_or("0").parse().ok()?;
    let effects = effects_with_offset(sequence, delay);
    (!effects.is_empty()).then_some(ShowAnimationStep {
        on_click: false,
        trigger: Some(trigger),
        can_move_earlier: false,
        can_move_later: false,
        effects,
    })
}

pub(super) fn read(root: Node<'_, '_>) -> Vec<ShowAnimationStep> {
    let Some(timing) = child(root, "timing") else {
        return Vec::new();
    };
    let sequences = timing
        .descendants()
        .filter(|node| node.has_tag_name((P, "cTn")));
    let main = sequences
        .clone()
        .find(|node| node.attribute("nodeType") == Some("mainSeq"));
    let mut steps = main.map(read_main).unwrap_or_default();
    steps.extend(
        sequences
            .filter(|node| node.attribute("nodeType") == Some("interactiveSeq"))
            .filter_map(read_trigger),
    );
    for step in &mut steps {
        for (index, effect) in step.effects.iter_mut().enumerate() {
            effect.native_order = index;
        }
        let offsets = effective_offsets(&step.effects);
        let mut index = 0;
        step.effects.retain_mut(|effect| {
            let offset = offsets[index];
            index += 1;
            if let Some(offset) = offset {
                effect.offset_ms = offset;
                true
            } else {
                false
            }
        });
        sort_effects(&mut step.effects);
    }
    steps.retain(|step| !step.effects.is_empty());
    steps
}

fn sort_effects(effects: &mut [ShowAnimation]) {
    effects.sort_by_key(|effect| (effect.offset_ms, effect.native_order));
}

fn effective_offsets(effects: &[ShowAnimation]) -> Vec<Option<u32>> {
    if effects.iter().all(|effect| effect.relative.is_none()) {
        return effects
            .iter()
            .map(|effect| Some(effect.local_offset_ms))
            .collect();
    }
    let indexes: BTreeMap<_, _> = effects
        .iter()
        .enumerate()
        .filter_map(|(index, effect)| Some((effect.timing_id?, index)))
        .collect();
    let mut children = vec![vec![]; effects.len()];
    let mut offsets = vec![None; effects.len()];
    let mut ready = VecDeque::new();
    for (index, effect) in effects.iter().enumerate() {
        if let Some(relative) = effect.relative {
            if let Some(parent) = indexes.get(&relative.timing_id) {
                children[*parent].push((index, relative.after_end));
            }
        } else {
            offsets[index] = Some(effect.local_offset_ms);
            ready.push_back(index);
        }
    }
    while let Some(parent) = ready.pop_front() {
        for &(index, after_end) in &children[parent] {
            let end = if after_end {
                effects[parent].playback_duration_ms()
            } else {
                0
            };
            let start = offsets[parent].unwrap();
            offsets[index] = if start == u32::MAX || end == u32::MAX {
                // A dependency on an animation with no end never starts on its own.
                Some(u32::MAX)
            } else {
                start
                    .checked_add(end)
                    .and_then(|offset| offset.checked_add(effects[index].local_offset_ms))
            };
            if offsets[index].is_some() {
                ready.push_back(index);
            }
        }
    }
    offsets
}

pub(crate) fn reschedule(effects: &mut [ShowAnimation]) -> Result<()> {
    let offsets = effective_offsets(effects);
    ensure!(
        offsets.iter().all(Option::is_some),
        "动画引用无法解析或开始时间超出范围"
    );
    for (effect, offset) in effects.iter_mut().zip(offsets.into_iter().flatten()) {
        effect.offset_ms = offset;
    }
    sort_effects(effects);
    Ok(())
}

fn slide_open_condition<'a, 'i>(group: Node<'a, 'i>, main: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let id = main.attribute("id")?;
    child(group, "stCondLst")?.children().find(|condition| {
        condition.has_tag_name((P, "cond"))
            && condition.attribute("evt") == Some("onBegin")
            && child(*condition, "tn").and_then(|tn| tn.attribute("val")) == Some(id)
    })
}

fn read_main(main: Node<'_, '_>) -> Vec<ShowAnimationStep> {
    let mut automatic = Vec::new();
    let mut clicks = Vec::new();
    for entry in child(main, "childTnLst")
        .into_iter()
        .flat_map(|list| list.children())
    {
        let Some(group) = child(entry, "cTn") else {
            continue;
        };
        let (on_click, offset) = if let Some(condition) = slide_open_condition(group, main) {
            let Ok(delay) = condition.attribute("delay").unwrap_or("0").parse::<u32>() else {
                continue;
            };
            (false, delay)
        } else if is_click_group(group) {
            (true, 0)
        } else {
            continue;
        };
        let effects = effects_with_offset(group, offset);
        if effects.is_empty() {
            continue;
        }
        if on_click {
            clicks.push(ShowAnimationStep {
                on_click,
                trigger: None,
                can_move_earlier: structure::click_step_neighbor(entry, StepDirection::Earlier)
                    .is_ok(),
                can_move_later: structure::click_step_neighbor(entry, StepDirection::Later).is_ok(),
                effects,
            });
        } else {
            automatic.extend(effects);
        }
    }
    if !automatic.is_empty() {
        clicks.insert(
            0,
            ShowAnimationStep {
                on_click: false,
                trigger: None,
                can_move_earlier: false,
                can_move_later: false,
                effects: automatic,
            },
        );
    }
    clicks
}

#[test]
fn reads_relative_segments_and_preserves_closed_motion_path() {
    use MotionPathCommand::*;
    assert_eq!(
        motion_commands("M 0 0 l 0.25 0 c 0 0.25 0.25 0.25 0.25 0 Z E"),
        Some(vec![
            M([0.0, 0.0]),
            L([0.25, 0.0]),
            C([0.25, 0.25, 0.5, 0.25, 0.5, 0.0]),
            Z
        ]),
    );
    assert!(motion_commands("M 0 0 C 0.25 0.25 0.5 0.25 E").is_none());
    assert!(motion_commands("M 0 0 L NaN 0 E").is_none());
    assert!(motion_commands("M 0 0 Z E").is_none());
}

#[test]
fn exposes_native_motion_rotation_without_rewriting_path_points() -> Result<()> {
    let xml = format!(
        r#"<p:cTn xmlns:p="{P}" id="5" nodeType="clickEffect" presetClass="path"><p:childTnLst>
        <p:animMotion origin="parent" pathEditMode="fixed" rAng="-5400000" path="M 0.5 0.3 L 0.5 0.6 E">
        <p:cBhvr><p:cTn id="6" dur="2000" fill="hold"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr>
        <p:rCtr x="50000" y="40000"/></p:animMotion></p:childTnLst></p:cTn>"#
    );
    let parsed = roxmltree::Document::parse(&xml)?;
    let effect = parsed.root_element();
    let motion = read_effect(effect, effect).unwrap().motion_path.unwrap();
    assert_eq!(motion.rotation, -90.);
    assert_eq!(motion.rotation_center, Some([0.5, 0.4]));
    assert_eq!(motion.commands[1], MotionPathCommand::L([0.5, 0.6]));
    assert_eq!(
        serde_json::to_value(motion)?["rotationCenter"],
        serde_json::json!([0.5, 0.4])
    );
    Ok(())
}

#[cfg(test)]
#[test]
fn changing_local_delay_keeps_group_offset_and_native_tie_order() -> Result<()> {
    let xml = format!(
        r#"<p:sld xmlns:p="{P}"><p:timing><p:tnLst><p:seq><p:cTn id="1" nodeType="mainSeq"><p:childTnLst>
        <p:par><p:cTn id="2"><p:stCondLst><p:cond delay="indefinite"/></p:stCondLst><p:childTnLst>
        <p:par><p:cTn id="3"><p:stCondLst><p:cond delay="25"/></p:stCondLst><p:childTnLst>
        <p:par><p:cTn id="9" presetClass="entr" presetID="1" nodeType="clickEffect">
        <p:stCondLst><p:cond delay="80"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="10" dur="1"/><p:tgtEl><p:spTgt spid="4"/></p:tgtEl>
        <p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst>
        </p:cTn></p:par>
        <p:par><p:cTn id="6" presetClass="exit" presetID="10" nodeType="withEffect"><p:childTnLst>
        <p:animEffect transition="out" filter="fade"><p:cBhvr><p:cTn id="7" dur="400"/><p:tgtEl><p:spTgt spid="4"/></p:tgtEl></p:cBhvr></p:animEffect>
        </p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>
        </p:childTnLst></p:cTn></p:seq></p:tnLst></p:timing></p:sld>"#
    );
    let source = roxmltree::Document::parse(&xml)?;
    let before = read(source.root_element());
    assert_eq!(
        before[0]
            .effects
            .iter()
            .map(|effect| (effect.timing_id, effect.offset_ms))
            .collect::<Vec<_>>(),
        [(Some(6), 25), (Some(9), 105)]
    );

    let mut spans = Vec::new();
    // 数值是已有草稿中只保存时长的旧格式。
    patch_timing(
        source.root_element(),
        &xml,
        r#"{"9":{"delayMs":0},"6":400}"#,
        &mut spans,
    )?;
    assert_eq!(spans.len(), 1);
    let mut edited = xml.clone();
    let (range, value) = spans.pop().unwrap();
    edited.replace_range(range, &value);
    assert!(edited.contains(r#"<p:cond delay="indefinite"/>"#));
    assert!(edited.contains(r#"<p:cond delay="25"/>"#));
    let reopened = roxmltree::Document::parse(&edited)?;
    let after = read(reopened.root_element());
    assert_eq!(
        after[0]
            .effects
            .iter()
            .map(|effect| (effect.timing_id, effect.offset_ms))
            .collect::<Vec<_>>(),
        [(Some(9), 25), (Some(6), 25)]
    );
    assert!(after[0].on_click);
    Ok(())
}
