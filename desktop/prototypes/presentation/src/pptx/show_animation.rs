use super::P;
use crate::document::{
    AnimationReference, AnimationTiming, MotionPathCommand, MotionPathOrigin, ShowAnimation,
    ShowAnimationKind, ShowAnimationStep, ShowHideAfter, ShowMotionPath, ShowScaleEmphasis,
    ShowColorEmphasis, ShowColorReveal, ShowCompositeColor, ShowCompositeColorTrack, ShowTextEmphasis, ShowTextEmphasisTrack, ShowSpin, ShowTrajectoryTrack, ShowWipeDirection, ShowZoom, ShowZoomAnchor,
};
use anyhow::{Context, Result, ensure};
use roxmltree::Node;
use std::{
    collections::{BTreeMap, VecDeque},
    ops::Range,
};

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
mod structure;
mod trajectory_formula;
pub(crate) use structure::{
    AnimationStart, StepDirection, StructureChange, apply_structure, edit_structure,
    import_fixed_layout_paths, restore_structure, restore_native_timings, structure_key, MOTION_PRESETS_JSON,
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
        if is_compound_preset(effect.attribute("presetClass"), effect.attribute("presetID")) {
            let (old, tracks) = composite_entrance_tracks(animations).context("缺少组合动画时序")?;
            if effect.attribute("presetClass") == Some("exit") {
                let hidden = animations.children().find(|action| visibility_set(*action, "hidden"))
                    .and_then(|action| child(action, "cBhvr"))
                    .and_then(|behavior| child(behavior, "cTn"))
                    .filter(|timing| simple_delay(*timing) == Some(old - 1))
                    .context("找不到退出动画的隐藏时刻")?;
                patch_delay(hidden, xml, duration.saturating_sub(1), spans)?;
            }
            let scaled = |value: u32| (u64::from(value) * u64::from(duration)).div_ceil(u64::from(old)) as u32;
            for (track, offset, length) in tracks {
                let start = scaled(offset).min(duration.saturating_sub(1));
                let finish = scaled(offset + length);
                let next_length = finish.saturating_sub(start);
                let next_length = if auto_reverses_track(track) { next_length / 2 } else { next_length }.max(1);
                super::patch_attributes(track, xml, [("dur", Some(next_length.to_string()))], spans)?;
                if offset != start {
                    patch_delay(track, xml, start, spans)?;
                }
            }
            continue;
        }
        let behaviors = match (
            effect.attribute("presetClass"),
            effect.attribute("presetID"),
        ) {
            (Some("entr" | "exit"), Some("27")) => color_reveal_tracks(animations)
                .context("缺少颜色显现行为")?.into_iter()
                .map(|track| child(track, "cBhvr").context("缺少颜色显现时序"))
                .collect::<Result<Vec<_>>>()?,
            (Some("entr" | "exit"), Some("24")) => vec![
                random_behavior(animations).context("缺少随机动画时序")?,
            ],
            (Some(class @ ("entr" | "exit")), Some("11")) => vec![
                flash_behavior(animations, class == "entr").context("缺少闪现动画时序")?,
            ],
            (Some("emph"), Some(id)) if text_emphasis_kind(id).is_some() || composite_color_kind(id).is_some() => animations
                .children().filter(Node::is_element)
                .map(|track| child(track, "cBhvr").context("缺少文字强调时序"))
                .collect::<Result<Vec<_>>>()?,
            (Some("emph"), Some(id @ ("1" | "3" | "7"))) => {
                let (_, property) = color_emphasis_preset(id).unwrap();
                let color = color_emphasis_animation(animations, property).context("缺少颜色行为")?;
                animations.children().filter(|node| *node == color || node.has_tag_name((P, "set")))
                    .map(|node| child(node, "cBhvr").context("缺少颜色动画时序"))
                    .collect::<Result<Vec<_>>>()?
            }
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
            (Some("entr" | "exit"), Some("12" | "42" | "45" | "47")) => animations
                .children()
                .filter(|node| node.has_tag_name((P, "animEffect")) || node.has_tag_name((P, "anim")))
                .map(|node| child(node, "cBhvr").context("缺少动画行为"))
                .collect::<Result<Vec<_>>>()?,
            (Some("entr" | "exit"), Some("2" | "7" | "17" | "19" | "23")) => animations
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

fn trajectory_preset(id: &str, entering: bool) -> Option<ShowAnimationKind> {
    use ShowAnimationKind::*;
    let (start, end) = match id {
        "15" => (SpiralIn, SpiralOut),
        "26" if !entering => return Some(BounceOut),
        "25" => (BoomerangIn, BoomerangOut),
        "34" => (LightSpeedIn, LightSpeedOut),
        "38" => (SwingIn, SwingOut),
        "56" => (FlipIn, FlipOut),
        "30" if !entering => return Some(FloatOut),
        "28" => (CreditsIn, CreditsOut),
        "29" => (EaseIn, EaseOut),
        "37" => (RiseIn, RiseOut),
        "40" => (CenterRevolveIn, CenterRevolveOut),
        "43" => (ArcIn, ArcOut),
        "55" => (ExpandIn, ExpandOut),
        "31" => (GrowAndTurnIn, GrowAndTurnOut),
        "35" => (PinwheelIn, PinwheelOut),
        "49" => (SpinnerIn, SpinnerOut),
        "50" => (StretchyIn, StretchyOut),
        "53" => (FadedZoomIn, FadedZoomOut),
        "54" => (GlideIn, GlideOut),
        "58" => (FoldIn, FoldOut),
        "39" => (ThinLineIn, ThinLineOut),
        "41" => (WhipIn, WhipOut),
        "48" => (SlingIn, SlingOut),
        "51" => (ZipIn, ZipOut),
        "52" => (ArcUpIn, ArcUpOut),
        _ => return None,
    };
    Some(if entering { start } else { end })
}

fn trajectory_duration(timing: Node<'_, '_>) -> Option<u32> {
    let duration = timing.attribute("dur")?.parse::<u32>().ok()?;
    duration.checked_mul(if auto_reverses_track(timing) { 2 } else { 1 })
}

fn auto_reverses_track(timing: Node<'_, '_>) -> bool {
    matches!(timing.attribute("autoRev"), Some("1" | "true"))
}

fn visibility_set(node: Node<'_, '_>, value: &str) -> bool {
    node.has_tag_name((P, "set"))
        && child(node, "cBhvr").and_then(|behavior| child(behavior, "attrNameLst"))
            .and_then(|names| child(names, "attrName")).and_then(|name| name.text()) == Some("style.visibility")
        && child(node, "to").and_then(|to| child(to, "strVal"))
            .and_then(|value| value.attribute("val")) == Some(value)
}

fn composite_color_kind(id: &str) -> Option<ShowAnimationKind> {
    use ShowAnimationKind::*;
    Some(match id {
        "14" => Blast,
        "28" => GrowWithColor,
        "33" => VerticalGrow,
        "16" => BrushOnColor,
        "19" => ColorBlend,
        "20" => ColorWave,
        "21" => ComplementaryColor,
        "22" => ComplementaryColor2,
        "23" => ContrastingColor,
        "24" => Darken,
        "25" => Desaturate,
        "27" => Flicker,
        "30" => Lighten,
        _ => return None,
    })
}

fn is_mixed_emphasis(effect: Node<'_, '_>) -> bool {
    effect.attribute("presetClass") == Some("emph")
        && matches!(effect.attribute("presetID"), Some("14" | "28" | "33"))
}

fn time_filter(timing: Node<'_, '_>) -> Option<Vec<[f64; 2]>> {
    let Some(filter) = timing.attribute("tmFilter") else { return Some(Vec::new()); };
    let points = filter.split(';').map(|pair| {
        let (time, value) = pair.split_once(',')?;
        Some([time.trim().parse::<f64>().ok()?, value.trim().parse::<f64>().ok()?])
    }).collect::<Option<Vec<_>>>()?;
    if points.first() != Some(&[0.0, 0.0]) || points.last()?.first() != Some(&1.0)
        || points.iter().flatten().any(|coordinate| !(0.0..=1.0).contains(coordinate))
        || points.windows(2).any(|pair| pair[0][0] >= pair[1][0])
    {
        return None;
    }
    Some(points)
}

fn read_composite_color(
    effect: Node<'_, '_>,
    animations: Node<'_, '_>,
    theme: &super::table_theme::SlideTheme,
) -> Option<ShowCompositeColor> {
    let mut tracks = Vec::new();
    let mut target_xml = None;
    let first = child(animations.first_element_child()?, "cBhvr")?;
    let first_timing = child(first, "cTn")?;
    let duration = first_timing.attribute("dur")?.parse::<u32>().ok()?;
    let reverse = auto_reverse(effect, first_timing);
    let delay = simple_delay(first_timing)?;
    let filter = time_filter(first_timing)?;
    let hold = holds_after_effect(effect, first_timing) && !reverse;
    for track in animations.children().filter(Node::is_element) {
        let behavior = child(track, "cBhvr")?;
        let target = child(behavior, "tgtEl")?;
        let xml = &target.document().input_text()[target.range()];
        if target_xml.replace(xml).is_some_and(|previous| previous != xml) { return None; }
        let timing = child(behavior, "cTn")?;
        let name = child(behavior, "attrNameLst").and_then(|names| child(names, "attrName")).and_then(|name| name.text());
        let property = match name.map(str::to_ascii_lowercase).as_deref() {
            Some("style.color") => "text",
            Some("fillcolor") => "fill",
            Some("stroke.color") => "line",
            Some("fill.type" | "fill.on") if track.has_tag_name((P, "set")) => continue,
            _ if is_mixed_emphasis(effect) && (track.has_tag_name((P, "animScale")) || name == Some("style.fontSize")) => continue,
            _ => return None,
        };
        if simple_delay(timing)? != delay || timing.attribute("dur")?.parse::<u32>().ok()? != duration
            || auto_reverse(effect, timing) != reverse || time_filter(timing)? != filter
        {
            return None;
        }
        let discrete = track.has_tag_name((P, "set"));
        let (target, hsl_delta) = if discrete {
            (theme.color(child(child(track, "to")?, "clrVal")?), None)
        } else if track.has_tag_name((P, "animClr")) && child(track, "from").is_none() {
            match (track.attribute("clrSpc"), child(track, "to"), child(track, "by")) {
                (None | Some("rgb"), Some(to), None) => (theme.color(to), None),
                (Some("hsl"), None, Some(by)) => {
                    let hsl = child(by, "hsl")?;
                    let component = |name, divisor| Some(f64::from(hsl.attribute(name)?.parse::<i32>().ok()?) / divisor);
                    (None, Some([component("h", 60000.0)?, component("s", 100000.0)?, component("l", 100000.0)?]))
                }
                _ => return None,
            }
        } else { return None; };
        tracks.push(ShowCompositeColorTrack { property, target, hsl_delta, discrete });
    }
    let letter_delay_ms = if let Some(iterate) = child(effect, "iterate") {
        if iterate.attribute("type") != Some("lt") { return None; }
        let percent = child(iterate, "tmPct")?.attribute("val")?.parse::<u32>().ok()?;
        f64::from(duration) * f64::from(percent) / 100000.0
    } else { 0.0 };
    (!tracks.is_empty()).then_some(ShowCompositeColor {
        tracks, delay_ms: delay, duration_ms: duration, speed: read_speed(first_timing, first_timing),
        time_filter: filter, letter_delay_ms, auto_reverse: reverse, hold,
    })
}

fn text_emphasis_kind(id: &str) -> Option<ShowAnimationKind> {
    use ShowAnimationKind::*;
    Some(match id {
        "2" => ChangeFont,
        "4" => ChangeFontSize,
        "5" => ChangeFontStyle,
        "10" => BoldFlash,
        "15" => BoldReveal,
        "18" => Underline,
        "31" => StyleEmphasis,
        _ => return None,
    })
}

fn read_text_emphasis(
    effect: Node<'_, '_>,
    animations: Node<'_, '_>,
    theme: &super::table_theme::SlideTheme,
) -> Option<ShowTextEmphasis> {
    let mut tracks = Vec::new();
    let mut target_xml = None;
    let mut duration = None;
    for track in animations.children().filter(Node::is_element) {
        let behavior = child(track, "cBhvr")?;
        if is_mixed_emphasis(effect) && child(behavior, "attrNameLst")
            .and_then(|names| child(names, "attrName")).and_then(|name| name.text()) != Some("style.fontSize") {
            continue;
        }
        let target = child(behavior, "tgtEl")?;
        let xml = &target.document().input_text()[target.range()];
        if target_xml.replace(xml).is_some_and(|previous| previous != xml) { return None; }
        let timing = child(behavior, "cTn")?;
        let length = match timing.attribute("dur")? {
            "indefinite" => 0,
            value => value.parse::<u32>().ok()?,
        };
        if simple_delay(timing)? != 0 || duration.replace(length).is_some_and(|before| before != length) {
            return None;
        }
        let property = match child(child(behavior, "attrNameLst")?, "attrName")?.text()? {
            "style.fontFamily" => "fontFamily",
            "style.fontSize" => "fontSize",
            "style.fontStyle" => "fontStyle",
            "style.fontWeight" => "fontWeight",
            "style.textDecorationUnderline" => "textDecorationLine",
            "style.color" => "color",
            _ => return None,
        };
        let value = |node| {
            if property == "color" {
                return Some(theme.color(child(node, "clrVal")?).unwrap_or_default());
            }
            let text = child(node, "strVal")?.attribute("val")?;
            match property {
                "textDecorationLine" => match text {
                    "true" | "1" => Some("underline".into()),
                    "false" | "0" => Some("none".into()),
                    _ => None,
                },
                _ => Some(text.to_owned()),
            }
        };
        let frames = if track.has_tag_name((P, "set")) {
            let target = value(child(track, "to")?)?;
            vec![(0.0, target.clone()), (1.0, target)]
        } else if track.has_tag_name((P, "anim")) && property == "fontSize"
            && track.attribute("calcmode") == Some("lin")
            && track.attribute("from").is_none() && track.attribute("by").is_none()
        {
            let factor = track.attribute("to")?.parse::<f64>().ok()?;
            if !(0.01..=50.0).contains(&factor) { return None; }
            vec![(0.0, "1".into()), (1.0, factor.to_string())]
        } else if track.has_tag_name((P, "anim")) && track.attribute("calcmode") == Some("discrete") {
            child(track, "tavLst")?.children().filter(Node::is_element).map(|frame| {
                let time = frame.attribute("tm")?.parse::<u32>().ok()?;
                Some((f64::from(time) / 100000.0, value(child(frame, "val")?)?))
            }).collect::<Option<Vec<_>>>()?
        } else {
            return None;
        };
        if frames.first()?.0 != 0.0 || frames.last()?.0 != 1.0
            || frames.windows(2).any(|pair| pair[0].0 >= pair[1].0)
        {
            return None;
        }
        let hold = length == 0 || timing.attribute("fill") == Some("hold");
        tracks.push(ShowTextEmphasisTrack { property, frames, hold });
    }
    let duration = duration?;
    let letter_delay_ms = if let Some(iterate) = child(effect, "iterate") {
        if iterate.attribute("type") != Some("lt") { return None; }
        if let Some(absolute) = child(iterate, "tmAbs") {
            f64::from(absolute.attribute("val")?.parse::<u32>().ok()?)
        } else {
            let percent = child(iterate, "tmPct")?.attribute("val")?.parse::<u32>().ok()?;
            f64::from(duration) * f64::from(percent) / 100000.0
        }
    } else { 0.0 };
    Some(ShowTextEmphasis { tracks, letter_delay_ms })
}

fn color_reveal_tracks<'a, 'i>(animations: Node<'a, 'i>) -> Option<[Node<'a, 'i>; 3]> {
    let find = |kind, property| animations.children().find(|track| {
        track.has_tag_name((P, kind))
            && child(*track, "cBhvr").and_then(|behavior| child(behavior, "attrNameLst"))
                .and_then(|names| child(names, "attrName")).and_then(|name| name.text()) == Some(property)
    });
    let text = find("anim", "style.color")?;
    let fill = find("anim", "fillcolor")?;
    let solid = find("set", "fill.type")?;
    if [text, fill].iter().any(|track| track.attribute("calcmode") != Some("discrete")
        || track.attribute("valueType") != Some("clr") || reveal_color_frames(*track).is_none())
        || child(child(solid, "to")?, "strVal")?.attribute("val") != Some("solid")
    {
        return None;
    }
    let timing = |track| child(child(track, "cBhvr")?, "cTn");
    let duration = timing(text)?.attribute("dur")?;
    [text, fill, solid].iter().all(|track| timing(*track).is_some_and(|timing| {
        timing.attribute("dur") == Some(duration) && simple_delay(timing) == Some(0)
    })).then_some([text, fill, solid])
}

fn reveal_color_frames<'a, 'i>(track: Node<'a, 'i>) -> Option<[Node<'a, 'i>; 2]> {
    let mut frames = child(track, "tavLst")?.children().filter(Node::is_element);
    let mut read_frame = |time| {
        let frame = frames.next()?;
        if frame.attribute("tm") != Some(time) { return None; }
        child(child(frame, "val")?, "clrVal")
    };
    let colors = [read_frame("0")?, read_frame("50000")?];
    frames.next().is_none().then_some(colors)
}

fn read_color_reveal(
    effect: Node<'_, '_>,
    tracks: [Node<'_, '_>; 3],
    theme: &super::table_theme::SlideTheme,
) -> Option<ShowColorReveal> {
    let letter_interval = match child(effect, "iterate") {
        None => 0.0,
        Some(iterate) if iterate.attribute("type") == Some("lt") => {
            let value = child(iterate, "tmPct")?.attribute("val")?.parse::<u32>().ok()?;
            f64::from(value) / 100000.0
        }
        _ => return None,
    };
    let colors = |track| {
        let [first, second] = reveal_color_frames(track)?;
        Some([theme.color(first)?, theme.color(second)?])
    };
    Some(ShowColorReveal { text: colors(tracks[0]), fill: colors(tracks[1]), letter_interval })
}

fn random_behavior<'a, 'i>(animations: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let animation = child(animations, "anim")?;
    let behavior = child(animation, "cBhvr")?;
    let name = child(child(behavior, "attrNameLst")?, "attrName")?;
    (animation.attribute("to") == Some("")
        && animation.attribute("calcmode") == Some("lin")
        && animation.attribute("valueType") == Some("num")
        && name.text().is_none()).then_some(behavior)
}

fn flash_behavior<'a, 'i>(animations: Node<'a, 'i>, entering: bool) -> Option<Node<'a, 'i>> {
    if entering {
        let set = child(animations, "set")?;
        let behavior = child(set, "cBhvr")?;
        let timing = child(behavior, "cTn")?;
        return (visibility_set(set, "visible") && timing.attribute("fill") != Some("hold")).then_some(behavior);
    }
    let discrete = child(animations, "anim")?;
    let behavior = child(discrete, "cBhvr")?;
    if discrete.attribute("calcmode") != Some("discrete")
        || child(child(behavior, "attrNameLst")?, "attrName")?.text() != Some("style.visibility")
    {
        return None;
    }
    let mut frames = child(discrete, "tavLst")?.children().filter(Node::is_element);
    for (time, visibility) in [("0", "hidden"), ("50000", "visible")] {
        let frame = frames.next()?;
        if frame.attribute("tm") != Some(time)
            || child(child(frame, "val")?, "strVal")?.attribute("val") != Some(visibility)
        {
            return None;
        }
    }
    (frames.next().is_none() && exit_visibility(animations, behavior).is_some()).then_some(behavior)
}

fn geometry_emphasis_kind(id: &str) -> Option<ShowAnimationKind> {
    use ShowAnimationKind::*;
    Some(match id {
        "26" => FlashBulb,
        "32" => Teeter,
        "34" => Wave,
        "36" => Shimmer,
        _ => return None,
    })
}

fn letter_interval(effect: Node<'_, '_>, duration: u32) -> Option<f64> {
    let Some(iterate) = child(effect, "iterate") else { return Some(0.0); };
    if iterate.attribute("type") != Some("lt") { return None; }
    let percent = child(iterate, "tmPct")?.attribute("val")?.parse::<u32>().ok()?;
    Some(f64::from(duration) * f64::from(percent) / 100000.0)
}

fn is_compound_preset(class: Option<&str>, id: Option<&str>) -> bool {
    let Some(id) = id else { return false };
    matches!((class, id), (Some("entr"), "26" | "30")) ||
        class == Some("emph") && (geometry_emphasis_kind(id).is_some() || matches!(id, "14" | "33")) ||
        matches!(class, Some("entr" | "exit")) && trajectory_preset(id, class == Some("entr")).is_some()
}

fn spiral_samples(axis: &str, frames: Node<'_, '_>) -> Option<Vec<[f64; 6]>> {
    let mut frames = frames.children().filter(Node::is_element);
    let first = frames.next()?;
    let last = frames.next()?;
    let formula = match axis {
        "ppt_x" => "#ppt_x+(cos(-2*pi*(1-$))*-#ppt_x-sin(-2*pi*(1-$))*(1-#ppt_y))*(1-$)",
        "ppt_y" => "#ppt_y+(sin(-2*pi*(1-$))*-#ppt_x+cos(-2*pi*(1-$))*(1-#ppt_y))*(1-$)",
        _ => return None,
    };
    if first.attribute("tm") != Some("0") || first.attribute("fmla") != Some(formula)
        || last.attribute("tm") != Some("100000") || last.attribute("fmla").is_some()
        || frames.next().is_some()
    {
        return None;
    }
    Some((0..=100).map(|index| {
        let progress = f64::from(index) / 100.0;
        let radius = 1.0 - progress;
        let (sin, cos) = (-std::f64::consts::TAU * radius).sin_cos();
        if axis == "ppt_x" {
            [progress, 1.0 - radius * cos, -radius * sin, 0.0, 0.0, radius * sin]
        } else {
            [progress, 1.0 - radius * cos, radius * cos, 0.0, 0.0, -radius * sin]
        }
    }).collect())
}

fn sample_trajectory<const N: usize>(samples: &[[f64; N]], progress: f64) -> [f64; N] {
    let right = samples.partition_point(|point| point[0] < progress);
    if right == 0 { return samples[0]; }
    if right == samples.len() { return samples[right - 1]; }
    let from = samples[right - 1];
    let to = samples[right];
    let amount = (progress - from[0]) / (to[0] - from[0]);
    std::array::from_fn(|index| from[index] + (to[index] - from[index]) * amount)
}

fn read_trajectory<'a, 'i>(animations: Node<'a, 'i>, entering: bool)
    -> Option<(u32, Node<'a, 'i>, Vec<ShowTrajectoryTrack>)>
{
    let (duration, _) = composite_entrance_tracks(animations)?;
    let mut target = None;
    let mut tracks = Vec::new();
    for track in animations.children().filter(Node::is_element) {
        let behavior = child(track, "cBhvr")?;
        if animations.parent().is_some_and(is_mixed_emphasis) && (
            track.has_tag_name((P, "animClr")) || track.has_tag_name((P, "set"))
        ) {
            continue;
        }
        let node = child(child(behavior, "tgtEl")?, "spTgt")?;
        let source = &node.document().input_text()[node.range()];
        if target.replace(source).is_some_and(|previous| source != previous) { return None; }
        let name = || child(child(behavior, "attrNameLst")?, "attrName")?.text();
        let is_set = track.has_tag_name((P, "set"));
        if is_set && name()? == "style.visibility" { continue; }
        let timing = child(behavior, "cTn")?;
        let start = simple_delay(timing)?;
        let length = trajectory_duration(timing)?;
        if length == 0 || start.checked_add(length)? > duration { return None; }
        let time_filter = time_filter(timing)?;
        let phase_start = f64::from(start) / f64::from(duration);
        let preceding = |tracks: &[ShowTrajectoryTrack], property| {
            let track = tracks.iter().rev().find(|track| track.property == property && track.offset < phase_start)?;
            let phase = ((phase_start - track.offset) / track.span).min(1.0);
            let progress = if track.auto_reverse { 1.0 - (2.0 * phase - 1.0).abs() } else { phase };
            let progress = if track.time_filter.is_empty() { progress } else { sample_trajectory(&track.time_filter, progress)[1] };
            Some(sample_trajectory(&track.samples, progress))
        };
        let timing_fields = |property, samples, commands| ShowTrajectoryTrack {
            property, offset: f64::from(start) / f64::from(duration),
            span: f64::from(length) / f64::from(duration),
            speed: read_speed(timing, timing), auto_reverse: auto_reverses_track(timing),
            samples, time_filter: time_filter.clone(), commands,
        };
        if track.has_tag_name((P, "animMotion")) {
            if track.attribute("origin") != Some("layout")
                || track.attribute("pathEditMode") != Some("relative")
                || track.attribute("rAng").is_some()
            {
                return None;
            }
            let commands = motion_commands(track.attribute("path")?)?;
            tracks.push(timing_fields("motion", Vec::new(), commands));
            continue;
        }
        if track.has_tag_name((P, "animRot")) {
            let degrees = f64::from(track.attribute("by")?.parse::<i32>().ok()?) / 60000.0;
            let before = preceding(&tracks, "rotation").map_or(0.0, |frame| frame[2]);
            let samples = vec![[0.0, 0.0, before, 0.0, 0.0, 0.0], [1.0, 0.0, before + degrees, 0.0, 0.0, 0.0]];
            tracks.push(timing_fields("rotation", samples, Vec::new()));
            continue;
        }
        if track.has_tag_name((P, "animScale")) {
            let from = child(track, "from");
            let to = child(track, "to");
            let by = child(track, "by");
            for (property, axis) in [("width", "x"), ("height", "y")] {
                let factor = |node: Node| Some(f64::from(node.attribute(axis)?.parse::<i32>().ok()?) / 100000.0);
                let initial = if let Some(from) = from { factor(from)? }
                    else { preceding(&tracks, property).map_or(1.0, |frame| frame[1]) };
                let final_factor = if let Some(to) = to { factor(to)? } else { initial * factor(by?)? };
                let samples = vec![[0.0, initial, 0.0, 0.0, 0.0, 0.0], [1.0, final_factor, 0.0, 0.0, 0.0, 0.0]];
                tracks.push(timing_fields(property, samples, Vec::new()));
            }
            continue;
        }
        let (property, samples) = if track.has_tag_name((P, "animEffect")) {
            if track.attribute("transition") != Some(if entering { "in" } else { "out" }) { return None; }
            let property = match (track.attribute("filter")?, track.attribute("prLst")) {
                ("fade", None) => "opacity",
                ("wipe(down)", None) if !entering => "wipeDown",
                ("wipe(right)", Some("gradientSize: 0.1")) if entering => "softWipe",
                _ => return None,
            };
            (property, vec![[0.0; 6], [1.0, 0.0, 1.0, 0.0, 0.0, 0.0]])
        } else if is_set || track.has_tag_name((P, "anim")) && track.attribute("calcmode") == Some("lin") {
            let axis = name()?;
            let property = match axis {
                "ppt_x" => "x", "ppt_y" => "y", "ppt_w" => "width", "ppt_h" => "height",
                "style.rotation" => "rotation",
                "xshear" => "shearX",
                _ => return None,
            };
            let preceding = preceding(&tracks, property);
            let sample = |time, value: &str| {
                let [mut factor, mut offset, mut height, mut width, mut opposite] = trajectory_formula::coefficients(axis, value)?;
                // Unqualified references start from the value at the phase boundary.
                if !value.contains('#') && let Some([_, base_factor, base_offset, base_height, base_width, base_opposite]) = preceding {
                    offset += factor * base_offset;
                    height += factor * base_height;
                    width += factor * base_width;
                    opposite += factor * base_opposite;
                    factor *= base_factor;
                }
                Some([time, factor, offset, height, width, opposite])
            };
            let mut samples = if let Some(frames) = child(track, "tavLst") {
                if frames.children().any(|frame| frame.attribute("fmla").is_some()) {
                    spiral_samples(axis, frames)?
                } else {
                    frames.children().filter(Node::is_element).map(|frame| {
                        let time = frame.attribute("tm")?.parse::<u32>().ok()?;
                        let value = child(frame, "val")?.first_element_child()?.attribute("val")?;
                        sample(f64::from(time) / 100000.0, value)
                    }).collect::<Option<Vec<_>>>()?
                }
            } else if is_set {
                let value = child(track, "to")?.first_element_child()?.attribute("val")?;
                vec![sample(0.0, value)?, sample(1.0, value)?]
            } else if let Some(by) = track.attribute("by") {
                let mut end = sample(1.0, by)?;
                end[1] += 1.0;
                vec![[0.0, 1.0, 0.0, 0.0, 0.0, 0.0], end]
            } else {
                vec![sample(0.0, track.attribute("from")?)?, sample(1.0, track.attribute("to")?)?]
            };
            samples.dedup();
            (property, samples)
        } else { return None; };
        if samples.first()?.first() != Some(&0.0) || samples.last()?.first() != Some(&1.0)
            || samples.windows(2).any(|pair| pair[0][0] >= pair[1][0])
            || samples.iter().flatten().any(|n| !n.is_finite())
        {
            return None;
        }
        tracks.push(timing_fields(property, samples, Vec::new()));
    }
    tracks.sort_by(|a, b| a.offset.total_cmp(&b.offset));
    let behavior = animations.children()
        .filter(|node| !node.has_tag_name((P, "set")))
        .filter_map(|node| child(node, "cBhvr"))
        .find(|node| child(*node, "cTn").and_then(simple_delay) == Some(0))?;
    (!tracks.is_empty()).then_some((duration, behavior, tracks))
}

fn composite_entrance_tracks<'a, 'i>(animations: Node<'a, 'i>) -> Option<(u32, Vec<(Node<'a, 'i>, u32, u32)>)> {
    let tracks = animations.children()
        .filter(|node| match node.tag_name().name() {
            "anim" | "animEffect" | "animScale" | "animMotion" | "animRot" | "animClr" => true,
            "set" => child(*node, "cBhvr").and_then(|behavior| child(behavior, "attrNameLst"))
                .and_then(|names| child(names, "attrName")).and_then(|name| name.text()) != Some("style.visibility"),
            _ => false,
        })
        .map(|node| {
            let timing = child(child(node, "cBhvr")?, "cTn")?;
            Some((timing, simple_delay(timing)?, trajectory_duration(timing)?))
        })
        .collect::<Option<Vec<_>>>()?;
    let duration = tracks.iter().map(|(_, start, length)| start.checked_add(*length))
        .collect::<Option<Vec<_>>>()?.into_iter().max()?;
    (duration > 0).then_some((duration, tracks))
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

fn peek_pose(subtype: &str, entering: bool) -> Option<([i8; 2], &'static str, String, String, &'static str)> {
    let (edge, axis, size, sign, forward, reverse) = match subtype {
        "1" => ([0, -1], "ppt_y", "ppt_h", "-", "wipe(down)", "wipe(up)"),
        "2" => ([1, 0], "ppt_x", "ppt_w", "+", "wipe(left)", "wipe(right)"),
        "4" => ([0, 1], "ppt_y", "ppt_h", "+", "wipe(up)", "wipe(down)"),
        "8" => ([-1, 0], "ppt_x", "ppt_w", "-", "wipe(right)", "wipe(left)"),
        _ => return None,
    };
    let rest = format!("#{axis}");
    let outside = format!("{rest}{sign}#{size}*1.125000");
    Some(if entering { (edge, axis, outside, rest, forward) } else { (edge, axis, rest, outside, reverse) })
}

fn read_peek<'a, 'i>(animations: Node<'a, 'i>, subtype: &str, entering: bool) -> Option<(Node<'a, 'i>, [i8; 2])> {
    let (edge, axis, from, to, filter) = peek_pose(subtype, entering)?;
    let reveal = visual_effect(animations, entering)?;
    if reveal.attribute("filter") != Some(filter) {
        return None;
    }
    let track = child(animations, "anim")?;
    let behavior = child(track, "cBhvr")?;
    let mask = child(reveal, "cBhvr")?;
    let time = child(behavior, "cTn")?;
    let mask_time = child(mask, "cTn")?;
    if track.attribute("calcmode") != Some("lin")
        || child(child(behavior, "attrNameLst")?, "attrName")?.text()? != axis
        || time.attribute("dur") != mask_time.attribute("dur")
        || simple_delay(time)? != simple_delay(mask_time)?
        || child(child(behavior, "tgtEl")?, "spTgt")?.attribute("spid")
            != child(child(mask, "tgtEl")?, "spTgt")?.attribute("spid")
    {
        return None;
    }
    let mut frames = child(track, "tavLst")?.children().filter(Node::is_element);
    for (time, value) in [("0", from), ("100000", to)] {
        let frame = frames.next()?;
        if frame.attribute("tm") != Some(time) || frame.attribute("fmla").is_some()
            || child(child(frame, "val")?, "strVal")?.attribute("val")? != value
        {
            return None;
        }
    }
    frames.next().is_none().then_some((behavior, edge))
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

fn stretch_tracks(subtype: &str, entering: bool) -> Option<(BTreeMap<&'static str, String>, [i8; 2])> {
    let edge = match subtype {
        "1" => [0, -1],
        "2" => [1, 0],
        "4" => [0, 1],
        "8" => [-1, 0],
        "10" => [0, 0],
        _ => return None,
    };
    let prefix = if entering { "#" } else { "" };
    let [x, y] = edge;
    let mut tracks = BTreeMap::from([
        ("ppt_w", if y == 0 { "0".into() } else { format!("{prefix}ppt_w") }),
        ("ppt_h", if y == 0 { format!("{prefix}ppt_h") } else { "0".into() }),
    ]);
    if edge != [0, 0] {
        let side = |axis, dimension, amount| {
            let rest = format!("{prefix}ppt_{axis}");
            if amount == 0 { rest }
            else { format!("{rest}{}{prefix}ppt_{dimension}/2", if amount < 0 { "-" } else { "+" }) }
        };
        tracks.insert("ppt_x", side("x", "w", x));
        tracks.insert("ppt_y", side("y", "h", y));
    }
    Some((tracks, edge))
}

const SWIVEL_EXIT: [f64; 21] = [
    1., 0.92, 0.71, 0.38, 0., -0.38, -0.71, -0.92, -1., -0.92, -0.71,
    -0.38, 0., 0.38, 0.71, 0.92, 1., 0.92, 0.71, 0.38, 0.,
];

fn read_swivel<'a, 'i>(animations: Node<'a, 'i>, entering: bool, faded: bool) -> Option<Node<'a, 'i>> {
    let mut axes = BTreeMap::new();
    for axis in animations.children().filter(|node| node.has_tag_name((P, "anim"))) {
        if axis.attribute("calcmode") != Some("lin") { return None; }
        let behavior = child(axis, "cBhvr")?;
        let property = child(child(behavior, "attrNameLst")?, "attrName")?.text()?;
        if axes.insert(property, (axis, behavior)).is_some() { return None; }
    }
    if axes.len() != 2 { return None; }
    let (width, behavior) = axes.remove("ppt_w")?;
    let (height, height_behavior) = axes.remove("ppt_h")?;
    let compatible = |other| {
        let own = child(behavior, "cTn")?;
        let timing = child(other, "cTn")?;
        let target = |node| child(child(node, "tgtEl")?, "spTgt");
        let raw = |node: Node<'a, 'i>| &node.document().input_text()[node.range()];
        (own.attribute("dur") == timing.attribute("dur")
            && simple_delay(own)? == simple_delay(timing)?
            && raw(target(behavior)?) == raw(target(other)?)).then_some(())
    };
    compatible(height_behavior)?;
    if faded {
        let visual = visual_effect(animations, entering)?;
        if visual.attribute("filter") != Some("fade") { return None; }
        compatible(child(visual, "cBhvr")?)?;
    }
    let mut height_frames = child(height, "tavLst")?.children().filter(Node::is_element);
    for time in ["0", "100000"] {
        let frame = height_frames.next()?;
        let expected = if entering { "#ppt_h" } else { "ppt_h" };
        if frame.attribute("tm") != Some(time) || frame.attribute("fmla").is_some()
            || child(child(frame, "val")?, "strVal")?.attribute("val")? != expected
        { return None; }
    }
    if height_frames.next().is_some() { return None; }
    let width_frames: Vec<_> = child(width, "tavLst")?.children().filter(Node::is_element).collect();
    if entering {
        let [start, end] = width_frames.as_slice() else { return None; };
        if start.attribute("tm") != Some("0") || start.attribute("fmla") != Some("#ppt_w*sin(2.5*pi*$)")
            || end.attribute("tm") != Some("100000") || end.attribute("fmla").is_some()
            || child(child(*end, "val")?, "fltVal")?.attribute("val")? != "1"
        { return None; }
    } else {
        if width_frames.len() != SWIVEL_EXIT.len() { return None; }
        for (index, (frame, factor)) in width_frames.into_iter().zip(SWIVEL_EXIT).enumerate() {
            let value = child(frame, "val")?.first_element_child()?;
            let value = value.attribute("val")?;
            let expected = match factor {
                1. => "ppt_w".into(),
                -1. => "-ppt_w".into(),
                0. => "0".into(),
                _ => format!("{factor}*ppt_w"),
            };
            if frame.attribute("tm")?.parse::<usize>().ok()? != index * 5000
                || frame.attribute("fmla").is_some() || value != expected
            { return None; }
        }
    }
    Some(behavior)
}

fn read_zoom<'a, 'i>(
    animations: Node<'a, 'i>,
    subtype: &str,
    entering: bool,
) -> Option<(Node<'a, 'i>, ShowZoom)> {
    let (tracks, pose) = zoom_tracks(subtype, entering)?;
    Some((read_linear_axes(animations, tracks, entering)?, pose))
}

fn read_linear_axes<'a, 'i>(
    animations: Node<'a, 'i>,
    mut tracks: BTreeMap<&str, String>,
    entering: bool,
) -> Option<Node<'a, 'i>> {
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
    tracks.is_empty().then_some(reference?)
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

fn color_emphasis_preset(id: &str) -> Option<(ShowAnimationKind, &'static str)> {
    Some(match id {
        "1" => (ShowAnimationKind::FillColor, "fillcolor"),
        "3" => (ShowAnimationKind::FontColor, "style.color"),
        "7" => (ShowAnimationKind::LineColor, "stroke.color"),
        _ => return None,
    })
}

fn color_emphasis_animation<'a, 'i>(
    animations: Node<'a, 'i>,
    property: &str,
) -> Option<Node<'a, 'i>> {
    let animation = child(animations, "animClr")?;
    let behavior = child(animation, "cBhvr")?;
    child(child(behavior, "attrNameLst")?, "attrName")?.text()?
        .eq_ignore_ascii_case(property).then_some(animation)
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
    let mut stretch_edge = None;
    let mut zoom = None;
    let mut scale_emphasis = None;
    let mut spin = None;
    let mut opacity = None;
    let mut color_emphasis = None;
    let mut color_reveal = None;
    let mut text_emphasis = None;
    let mut composite_color = None;
    let mut reveal_inward = None;
    let mut reveal_vertical = None;
    let mut strip_edge = None;
    let mut wheel_spokes = None;
    let mut motion_path = None;
    let mut composite_duration = None;
    let mut trajectory = Vec::new();
    let mut trajectory_letter_delay_ms = 0.0;
    let (kind, behavior, wipe_direction) = match (class, effect.attribute("presetID")) {
        ("emph", Some(id)) if geometry_emphasis_kind(id).is_some() => {
            let kind = geometry_emphasis_kind(id)?;
            let (duration, behavior, tracks) = read_trajectory(animations, false)?;
            trajectory_letter_delay_ms = letter_interval(effect, duration)?;
            composite_duration = Some(duration);
            trajectory = tracks;
            (kind, behavior, None)
        }
        ("emph", Some(id)) if composite_color_kind(id).is_some() => {
            let kind = composite_color_kind(id)?;
            let theme = super::table_theme::SlideTheme::default();
            composite_color = Some(read_composite_color(effect, animations, &theme)?);
            let behavior = if matches!(kind, ShowAnimationKind::Blast | ShowAnimationKind::VerticalGrow) {
                let (duration, behavior, tracks) = read_trajectory(animations, false)?;
                composite_duration = Some(duration);
                trajectory = tracks;
                behavior
            } else {
                if kind == ShowAnimationKind::GrowWithColor {
                    text_emphasis = Some(read_text_emphasis(effect, animations, &theme)?);
                }
                child(animations.first_element_child()?, "cBhvr")?
            };
            (kind, behavior, None)
        }
        ("emph", Some(id)) if text_emphasis_kind(id).is_some() => {
            let kind = text_emphasis_kind(id)?;
            let behavior = child(animations.first_element_child()?, "cBhvr")?;
            if child(behavior, "cTn")?.attribute("dur") == Some("indefinite") {
                composite_duration = Some(0);
            }
            text_emphasis = Some(read_text_emphasis(effect, animations, &super::table_theme::SlideTheme::default())?);
            (kind, behavior, None)
        }
        ("emph", Some(id @ ("1" | "3" | "7"))) => {
            let (kind, property) = color_emphasis_preset(id)?;
            let animation = color_emphasis_animation(animations, property)?;
            if !matches!(animation.attribute("clrSpc"), None | Some("rgb"))
                || child(animation, "from").is_some()
                || child(animation, "by").is_some()
            {
                return None;
            }
            let to = child(animation, "to")?;
            let behavior = child(animation, "cBhvr")?;
            let timing = child(behavior, "cTn")?;
            color_emphasis = Some(ShowColorEmphasis {
                color: super::table_theme::SlideTheme::default().color(to),
                hold: holds_after_effect(effect, timing),
                auto_reverse: auto_reverse(effect, timing),
            });
            (kind, behavior, None)
        }
        ("emph", Some("9")) => {
            let assignment = child(animations, "set")?;
            let behavior = child(assignment, "cBhvr")?;
            if child(child(behavior, "attrNameLst")?, "attrName")?.text()? != "style.opacity" {
                return None;
            }
            let amount = child(child(assignment, "to")?, "strVal")?.attribute("val")?.parse().ok()?;
            if !(0.0..=1.0).contains(&amount) {
                return None;
            }
            opacity = Some(amount);
            (ShowAnimationKind::Transparency, behavior, None)
        }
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
                preset_id: effect.attribute("presetID").and_then(|id| id.parse().ok()),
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
        ("entr" | "exit", Some("27")) => {
            let kind = if class == "entr" { ShowAnimationKind::ColorRevealIn } else { ShowAnimationKind::ColorRevealOut };
            let tracks = color_reveal_tracks(animations)?;
            let behavior = child(tracks[0], "cBhvr")?;
            let target = child(behavior, "tgtEl")?;
            if !tracks[1..].iter().all(|track| child(*track, "cBhvr").and_then(|b| child(b, "tgtEl"))
                .is_some_and(|node| node.document().input_text()[node.range()] == target.document().input_text()[target.range()]))
                || class == "exit" && exit_visibility(animations, behavior).is_none()
            {
                return None;
            }
            color_reveal = Some(read_color_reveal(effect, tracks, &super::table_theme::SlideTheme::default())?);
            (kind, behavior, None)
        }
        ("entr" | "exit", Some("24")) => {
            let kind = if class == "entr" { ShowAnimationKind::RandomEffectIn } else { ShowAnimationKind::RandomEffectOut };
            (kind, random_behavior(animations)?, None)
        }
        ("entr" | "exit", Some("11")) => {
            let entering = class == "entr";
            let kind = if entering { ShowAnimationKind::FlashOnceIn } else { ShowAnimationKind::FlashOnceOut };
            (kind, flash_behavior(animations, entering)?, None)
        }
        ("entr", Some(id @ ("26" | "30"))) => {
            let visual = visual_effect(animations, true)?;
            let (kind, filter) = if id == "26" {
                (ShowAnimationKind::BounceIn, "wipe(down)")
            } else {
                (ShowAnimationKind::FloatIn, "fade")
            };
            if visual.attribute("filter") != Some(filter) {
                return None;
            }
            composite_duration = Some(composite_entrance_tracks(animations)?.0);
            (kind, child(visual, "cBhvr")?, None)
        }
        ("entr" | "exit", Some(id)) if trajectory_preset(id, class == "entr").is_some() => {
            let entering = class == "entr";
            let kind = trajectory_preset(id, entering)?;
            let (duration, behavior, tracks) = read_trajectory(animations, entering)?;
            composite_duration = Some(duration);
            trajectory = tracks;
            (kind, behavior, None)
        }
        ("entr" | "exit", Some(id @ ("42" | "47"))) => {
            let entering = class == "entr";
            let visual = visual_effect(animations, entering)?;
            if visual.attribute("filter") != Some("fade") {
                return None;
            }
            let behavior = child(visual, "cBhvr")?;
            let kind = match (id, entering) {
                ("42", true) => ShowAnimationKind::AscendIn,
                ("42", false) => ShowAnimationKind::AscendOut,
                (_, true) => ShowAnimationKind::DescendIn,
                (_, false) => ShowAnimationKind::DescendOut,
            };
            (kind, behavior, None)
        }
        ("entr" | "exit", Some(id @ ("2" | "7" | "12"))) => {
            use ShowAnimationKind::*;
            let entering = class == "entr";
            let (behavior, edge) = if id == "12" {
                read_peek(animations, effect.attribute("presetSubtype")?, entering)?
            } else {
                fly_motion(animations, entering)?
            };
            fly_edge = Some(edge);
            let kind = match (id, entering) {
                ("2", true) => FlyIn,
                ("2", false) => FlyOut,
                ("7", true) => CrawlIn,
                ("7", false) => CrawlOut,
                (_, true) => PeekIn,
                (_, false) => PeekOut,
            };
            (kind, behavior, None)
        }
        ("entr" | "exit", Some("17")) => {
            let entering = class == "entr";
            let (tracks, edge) = stretch_tracks(effect.attribute("presetSubtype")?, entering)?;
            let behavior = read_linear_axes(animations, tracks, entering)?;
            stretch_edge = Some(edge);
            (if entering { ShowAnimationKind::StretchIn } else { ShowAnimationKind::StretchOut }, behavior, None)
        }
        ("entr" | "exit", Some(id @ ("19" | "45"))) => {
            use ShowAnimationKind::*;
            let entering = class == "entr";
            let faded = id == "45";
            let behavior = read_swivel(animations, entering, faded)?;
            let kind = match (faded, entering) {
                (false, true) => SwivelIn,
                (false, false) => SwivelOut,
                (true, true) => FadedSwivelIn,
                (true, false) => FadedSwivelOut,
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
        ShowAnimationKind::Appear | ShowAnimationKind::Disappear | ShowAnimationKind::Transparency => 0,
        _ => match composite_duration {
            Some(duration) => duration,
            None => timing.attribute("dur")?.parse().ok()?,
        },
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
        stretch_edge,
        trajectory,
        trajectory_letter_delay_ms,
        zoom,
        scale_emphasis,
        spin,
        opacity,
        color_emphasis,
        color_reveal,
        text_emphasis,
        composite_color,
        reveal_inward,
        reveal_vertical,
        strip_edge,
        wheel_spokes,
        motion_path,
        offset_ms: local_offset_ms,
        delay_ms: simple_delay(effect)?,
        duration_ms,
        repeat: read_repeat(effect, timing),
        speed: read_speed(effect, if composite_duration.is_some() { effect } else { timing }),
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

pub(super) fn resolve_animation_colors(
    root: Node<'_, '_>,
    steps: &mut [ShowAnimationStep],
    theme: &super::table_theme::SlideTheme,
) {
    if !steps.iter().flat_map(|step| &step.effects).any(|effect| effect.color_emphasis.is_some() || effect.color_reveal.is_some() || effect.text_emphasis.is_some() || effect.composite_color.is_some()) {
        return;
    }
    let Some(timing) = child(root, "timing") else { return };
    let mut colors = BTreeMap::new();
    let mut reveals = BTreeMap::new();
    let mut text = BTreeMap::new();
    let mut composite = BTreeMap::new();
    for effect in timing.descendants().filter(|node| node.has_tag_name((P, "cTn"))) {
        if matches!(effect.attribute("presetClass"), Some("entr" | "exit")) && effect.attribute("presetID") == Some("27") {
            if let Some((id, colors)) = effect.attribute("id").and_then(|id| id.parse::<u32>().ok())
                .zip(child(effect, "childTnLst").and_then(color_reveal_tracks)
                    .and_then(|tracks| read_color_reveal(effect, tracks, theme)))
            {
                reveals.insert(id, colors);
            }
            continue;
        }
        if effect.attribute("presetClass") != Some("emph") {
            continue;
        }
        if effect.attribute("presetID").and_then(composite_color_kind).is_some() {
            if let Some((id, tracks)) = effect.attribute("id").and_then(|id| id.parse::<u32>().ok())
                .zip(child(effect, "childTnLst").and_then(|animations| read_composite_color(effect, animations, theme)))
            {
                composite.insert(id, tracks);
            }
            continue;
        }
        if effect.attribute("presetID").and_then(text_emphasis_kind).is_some() {
            if let Some((id, tracks)) = effect.attribute("id").and_then(|id| id.parse::<u32>().ok())
                .zip(child(effect, "childTnLst").and_then(|animations| read_text_emphasis(effect, animations, theme)))
            {
                text.insert(id, tracks);
            }
            continue;
        }
        let Some((_, property)) = effect.attribute("presetID").and_then(color_emphasis_preset) else {
            continue;
        };
        if let Some((id, color)) = effect.attribute("id").and_then(|id| id.parse::<u32>().ok())
            .zip(child(effect, "childTnLst")
                .and_then(|animations| color_emphasis_animation(animations, property))
                .and_then(|animation| child(animation, "to"))
                .and_then(|to| theme.color(to)))
        {
            colors.insert(id, color);
        }
    }
    for effect in steps.iter_mut().flat_map(|step| &mut step.effects) {
        if let Some((target, tracks)) = effect.composite_color.as_mut()
            .zip(effect.timing_id.and_then(|id| composite.remove(&id)))
        {
            *target = tracks;
        }
        if let Some((target, tracks)) = effect.text_emphasis.as_mut()
            .zip(effect.timing_id.and_then(|id| text.remove(&id)))
        {
            *target = tracks;
        }
        if let Some((reveal, colors)) = effect.color_reveal.as_mut()
            .zip(effect.timing_id.and_then(|id| reveals.remove(&id)))
        {
            *reveal = colors;
        }
        if let Some((font, color)) = effect.color_emphasis.as_mut()
            .zip(effect.timing_id.and_then(|id| colors.get(&id)))
        {
            font.color = Some(color.clone());
        }
    }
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
