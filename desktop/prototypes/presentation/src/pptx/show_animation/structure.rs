use super::{P, child, effects_with_offset, is_click_group, read, simple_delay};
use crate::document::{
    AnimationReference, AnimationTiming, Edits, MotionPathCommand, MotionPathOrigin, ShowAnimation,
    ShowAnimationKind, ShowAnimationRepeat, ShowAnimationStep, Slide, object_number,
};
use anyhow::{Context, Result, ensure};
use roxmltree::{Document, Node};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Cursor,
    ops::Range,
};
use zip::ZipArchive;

#[derive(Clone)]
pub(crate) enum StructureChange {
    Add {
        target: u32,
        effect: ShowAnimationKind,
    },
    AddMany {
        targets: Vec<u32>,
        effect: ShowAnimationKind,
        motion_preset: Option<u32>,
    },
    Reorder(Vec<u32>),
    Copy { source: u32, targets: Vec<u32> },
    Remove(u32),
    ReplaceEffect {
        motion_preset: Option<u32>,
        animation: u32,
        effect: ShowAnimationKind,
    },
    Direction {
        animation: u32,
        direction: AnimationDirection,
    },
    MotionPath {
        animation: u32,
        path: String,
        origin: Option<MotionPathOrigin>,
    },
    ScaleEmphasis {
        animation: u32,
        width_percent: Option<f64>,
        height_percent: Option<f64>,
        auto_reverse: Option<bool>,
    },
    Spin {
        animation: u32,
        degrees: Option<f64>,
        auto_reverse: Option<bool>,
    },
    Rewind {
        animation: u32,
        enabled: bool,
    },
    Repeat {
        animation: u32,
        repeat: ShowAnimationRepeat,
    },
    Speed {
        animation: u32,
        changes: [Option<u32>; 2],
    },
    MoveClickStep {
        animation: u32,
        direction: StepDirection,
    },
    Trigger {
        animation: u32,
        start: AnimationStart,
        timing: AnimationTiming,
    },
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum StepDirection {
    Earlier,
    Later,
}

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AnimationDirection {
    Top,
    Bottom,
    Left,
    Right,
    TopLeft,
    TopRight,
    BottomLeft,
    BottomRight,
    Inward,
    Outward,
    Horizontal,
    Vertical,
    InwardHorizontal,
    InwardVertical,
    OutwardHorizontal,
    OutwardVertical,
    ZoomIn,
    ZoomOut,
    ZoomInSlightly,
    ZoomOutSlightly,
    ZoomCenter,
    ZoomBottom,
    Wheel1,
    Wheel2,
    Wheel3,
    Wheel4,
    Wheel8,
}

impl AnimationDirection {
    fn edge(self) -> Option<[i8; 2]> {
        use AnimationDirection::*;
        Some(match self {
            Top => [0, -1],
            Bottom => [0, 1],
            Left => [-1, 0],
            Right => [1, 0],
            TopLeft => [-1, -1],
            TopRight => [1, -1],
            BottomLeft => [-1, 1],
            BottomRight => [1, 1],
            _ => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AnimationStart {
    SlideClick,
    SlideOpen,
    ObjectClick(u32),
    Relative(AnimationReference),
}

impl AnimationStart {
    pub(crate) fn of(step: &ShowAnimationStep, effect: &ShowAnimation) -> Self {
        match (effect.relative, step.trigger) {
            (Some(relative), _) => Self::Relative(relative),
            (_, Some(target)) => Self::ObjectClick(target),
            (_, None) if step.on_click => Self::SlideClick,
            _ => Self::SlideOpen,
        }
    }
}

pub(crate) fn structure_key(slide: &str) -> String {
    format!("{slide}#animation-structure")
}

pub(crate) fn import_fixed_layout_paths(
    root: Node<'_, '_>,
    slide: &mut Slide,
    size: [f64; 2],
) -> Result<()> {
    let Some(timing) = child(root, "timing") else {
        return Ok(());
    };
    let source = root.document().input_text();
    let mut edits = Vec::new();
    for motion in timing.descendants().filter(|node| {
        node.has_tag_name((P, "animMotion"))
            && node.attribute("origin") == Some("layout")
            && node.attribute("pathEditMode") == Some("fixed")
            && node
                .parent()
                .and_then(|list| list.parent())
                .is_some_and(|effect| effect.attribute("presetClass") == Some("path"))
    }) {
        let Some(target) = child(motion, "cBhvr")
            .and_then(|behavior| child(behavior, "tgtEl"))
            .and_then(|target| child(target, "spTgt"))
            .and_then(|shape| shape.attribute("spid")?.parse::<u32>().ok())
        else {
            continue;
        };
        let Some([x, y, w, h]) = slide
            .visible_shapes()
            .find(|shape| object_number(&shape.id) == Some(target))
            .map(|shape| [shape.x, shape.y, shape.w, shape.h])
            .or_else(|| {
                slide
                    .tables
                    .iter()
                    .find(|table| object_number(&table.id) == Some(target))
                    .map(|table| table.bounds)
            })
        else {
            continue;
        };
        let mut center = [x + w / 2., y + h / 2.];
        let mut object = target;
        while let Some(group) = slide.grouping.parent(object) {
            if let Some([a, b, c, d, tx, ty]) = group.matrix() {
                let [x, y] = center;
                center = [a * x + c * y + tx, b * x + d * y + ty];
            }
            object = group.id;
        }
        let Some(commands) = motion.attribute("path").and_then(super::motion_commands) else {
            continue;
        };
        let center = [center[0] / size[0], center[1] / size[1]];
        let mut path = Vec::new();
        for command in &commands {
            let (name, points) = match command {
                MotionPathCommand::M(points) => ("M", points.as_slice()),
                MotionPathCommand::L(points) => ("L", points.as_slice()),
                MotionPathCommand::C(points) => ("C", points.as_slice()),
                MotionPathCommand::Z => ("Z", &[][..]),
            };
            path.push(name.to_owned());
            path.extend(
                points
                    .iter()
                    .enumerate()
                    .map(|(index, value)| (value + center[index % 2]).to_string()),
            );
        }
        path.push("E".into());
        super::super::patch_attributes(
            motion,
            source,
            [
                ("origin", Some("parent".into())),
                ("path", Some(path.join(" "))),
            ],
            &mut edits,
        )?;
    }
    if !edits.is_empty() {
        let mut normalized = source.to_owned();
        apply_effect_patches(&mut normalized, edits);
        let doc = Document::parse(&normalized)?;
        let root = doc.root_element();
        slide.show_animations = read(root);
        slide.animation_native =
            child(root, "timing").map(|node| normalized[node.range()].to_owned());
    }
    Ok(())
}

fn replace_timing(xml: &mut String, native: &str) -> Result<()> {
    let doc = Document::parse(xml)?;
    let root = doc.root_element();
    if let Some(old) = child(root, "timing") {
        xml.replace_range(old.range(), native);
    } else if !native.is_empty() {
        let before = child(root, "extLst").map(|node| node.range().start);
        super::super::insert::insert_at(xml, root.range(), before, native)?;
    }
    Ok(())
}

fn slide_xml(bytes: &[u8], slide: &str, native: Option<&str>) -> Result<String> {
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let mut xml = super::super::part(&mut zip, slide)?;
    if let Some(native) = native {
        replace_timing(&mut xml, native)?;
    }
    Ok(xml)
}

fn read_structure(
    bytes: &[u8],
    slide: &str,
    root: Node<'_, '_>,
) -> Result<Vec<ShowAnimationStep>> {
    let mut steps = read(root);
    if steps.iter().flat_map(|step| &step.effects)
        .any(|effect| effect.color_reveal.is_some() || effect.text_emphasis.is_some() || effect.composite_color.is_some() || effect.color_emphasis.as_ref().is_some_and(|font| font.color.is_none()))
    {
        let mut zip = ZipArchive::new(Cursor::new(bytes))?;
        let theme = super::super::table_theme::SlideTheme::load(&mut zip, slide, root, false)?;
        super::resolve_animation_colors(root, &mut steps, &theme);
    }
    Ok(steps)
}

pub(crate) fn restore_structure(
    bytes: &[u8],
    slide: &str,
    native: Option<&str>,
) -> Result<Vec<ShowAnimationStep>> {
    let xml = slide_xml(bytes, slide, native)?;
    read_structure(bytes, slide, Document::parse(&xml)?.root_element())
}

pub(crate) fn restore_native_timings(
    bytes: &[u8],
    slide: &str,
    native: Option<&str>,
    timings: &BTreeMap<u32, AnimationTiming>,
) -> Result<Vec<ShowAnimationStep>> {
    let mut xml = slide_xml(bytes, slide, native)?;
    let doc = Document::parse(&xml)?;
    let mut edits = Vec::new();
    super::patch_timing(doc.root_element(), &xml, &serde_json::to_string(timings)?, &mut edits)?;
    apply_effect_patches(&mut xml, edits);
    read_structure(bytes, slide, Document::parse(&xml)?.root_element())
}

pub(crate) fn edit_structure(
    bytes: &[u8],
    slide: &str,
    native: Option<&str>,
    change: StructureChange,
) -> Result<(String, Vec<ShowAnimationStep>)> {
    let mut xml = slide_xml(bytes, slide, native)?;
    match change {
        StructureChange::Add { target, effect } => add_animation(&mut xml, target, effect)?,
        StructureChange::AddMany { targets, effect, motion_preset } => {
            let path = resolve_motion_preset(effect, motion_preset)?;
            for target in targets {
                add_animation_with_preset(&mut xml, target, effect, path)?;
            }
        }
        StructureChange::Copy { source, targets } => {
            for target in targets {
                copy_effect(&mut xml, source, target)?;
            }
        }
        StructureChange::Reorder(order) => reorder_effects(&mut xml, &order)?,
        StructureChange::Remove(id) => remove_animation(&mut xml, id)?,
        StructureChange::ReplaceEffect { animation, effect, motion_preset } => {
            replace_effect(&mut xml, animation, effect, resolve_motion_preset(effect, motion_preset)?)?
        }
        StructureChange::Direction {
            animation,
            direction,
        } => set_effect_direction(&mut xml, animation, direction)?,
        StructureChange::MotionPath {
            animation,
            path,
            origin,
        } => set_motion_path(&mut xml, animation, &path, origin)?,
        StructureChange::ScaleEmphasis {
            animation,
            width_percent,
            height_percent,
            auto_reverse,
        } => set_scale_emphasis(
            &mut xml,
            animation,
            [width_percent, height_percent],
            auto_reverse,
        )?,
        StructureChange::Spin {
            animation,
            degrees,
            auto_reverse,
        } => set_spin(&mut xml, animation, degrees, auto_reverse)?,
        StructureChange::Rewind { animation, enabled } => set_rewind(&mut xml, animation, enabled)?,
        StructureChange::Repeat { animation, repeat } => set_repeat(&mut xml, animation, repeat)?,
        StructureChange::Speed { animation, changes } => set_speed(&mut xml, animation, changes)?,
        StructureChange::MoveClickStep {
            animation,
            direction,
        } => move_click_step(&mut xml, animation, direction)?,
        StructureChange::Trigger {
            animation, start, ..
        } => change_trigger(&mut xml, animation, start)?,
    }
    let document = Document::parse(&xml)?;
    let root = document.root_element();
    let native =
        child(root, "timing").map_or_else(String::new, |timing| xml[timing.range()].to_owned());
    Ok((native, read_structure(bytes, slide, root)?))
}

pub(crate) fn apply_structure(bytes: &[u8], edits: &mut Edits) -> Result<Option<Vec<u8>>> {
    let structures: Vec<_> = edits
        .keys()
        .filter(|key| key.ends_with("#animation-structure"))
        .cloned()
        .collect();
    if structures.is_empty() {
        return Ok(None);
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let mut parts = BTreeMap::new();
    for key in structures {
        let slide = key.strip_suffix("#animation-structure").unwrap();
        if let Some(native) = serde_json::from_str::<Option<String>>(&edits.remove(&key).unwrap())?
        {
            let mut xml = super::super::part(&mut zip, slide)?;
            replace_timing(&mut xml, &native)?;
            parts.insert(slide.to_owned(), xml.into_bytes());
        }
    }
    if parts.is_empty() {
        return Ok(None);
    }
    super::super::insert::write_parts(zip, parts).map(Some)
}

fn max_id(timing: Option<Node<'_, '_>>) -> u32 {
    timing
        .into_iter()
        .flat_map(|node| node.descendants())
        .filter(|node| node.has_tag_name((P, "cTn")))
        .filter_map(|node| node.attribute("id")?.parse::<u32>().ok())
        .max()
        .unwrap_or(0)
}

pub(crate) const MOTION_PRESETS_JSON: &str = include_str!("motion_presets.json");

#[derive(serde::Deserialize)]
struct MotionPreset {
    id: u32,
    path: String,
}

#[derive(serde::Deserialize)]
struct TrajectoryPreset {
    preset: u32,
    entering: bool,
    xml: String,
    accel: Option<u32>,
    decel: Option<u32>,
}

#[derive(serde::Deserialize)]
struct EmphasisPreset {
    preset: u32,
    xml: String,
    iterate: String,
}

fn emphasis_template(preset: u32) -> Option<&'static EmphasisPreset> {
    static PRESETS: std::sync::OnceLock<Vec<EmphasisPreset>> = std::sync::OnceLock::new();
    PRESETS.get_or_init(|| serde_json::from_str(include_str!("emphasis_presets.json"))
        .expect("invalid built-in emphasis presets"))
        .iter().find(|entry| entry.preset == preset)
}

fn trajectory_template(preset: u32, entering: bool) -> Option<&'static TrajectoryPreset> {
    static PRESETS: std::sync::OnceLock<Vec<TrajectoryPreset>> = std::sync::OnceLock::new();
    PRESETS.get_or_init(|| serde_json::from_str(include_str!("trajectory_presets.json"))
        .expect("invalid built-in trajectory presets"))
        .iter().find(|entry| entry.preset == preset && entry.entering == entering)
}

fn motion_presets() -> &'static [MotionPreset] {
    static PRESETS: std::sync::OnceLock<Vec<MotionPreset>> = std::sync::OnceLock::new();
    PRESETS.get_or_init(|| serde_json::from_str(MOTION_PRESETS_JSON).expect("invalid built-in motion presets"))
}

fn add_animation(xml: &mut String, target: u32, effect: ShowAnimationKind) -> Result<()> {
    add_animation_with_preset(xml, target, effect, None)
}

fn add_animation_with_preset(
    xml: &mut String,
    target: u32,
    effect: ShowAnimationKind,
    path: Option<&MotionPreset>,
) -> Result<()> {
    let document = Document::parse(xml)?;
    let timing = child(document.root_element(), "timing");
    let max = max_id(timing);
    let target_text = target.to_string();
    let has_target_build = timing.and_then(|timing| child(timing, "bldLst")).is_some_and(|builds| {
        builds.children().any(|build| build.attribute("spid") == Some(target_text.as_str()))
    });
    ensure!(max <= u32::MAX - 20, "已用尽动画编号");
    let last_effect_id = max + match effect {
        ShowAnimationKind::BounceIn => 16,
        ShowAnimationKind::Blast => 8,
        ShowAnimationKind::VerticalGrow => 6,
        ShowAnimationKind::GrowWithColor => 5,
        ShowAnimationKind::Teeter | ShowAnimationKind::Wave => 6,
        ShowAnimationKind::Shimmer => 5,
        ShowAnimationKind::StyleEmphasis | ShowAnimationKind::ColorBlend |
        ShowAnimationKind::ComplementaryColor | ShowAnimationKind::ComplementaryColor2 |
        ShowAnimationKind::ContrastingColor | ShowAnimationKind::Darken |
        ShowAnimationKind::Desaturate | ShowAnimationKind::Flicker |
        ShowAnimationKind::Lighten => 5,
        ShowAnimationKind::BounceOut => 18,
        ShowAnimationKind::SpiralIn | ShowAnimationKind::SpiralOut => 6,
        ShowAnimationKind::ColorRevealIn | ShowAnimationKind::ColorRevealOut => 5,
        ShowAnimationKind::BoomerangIn | ShowAnimationKind::BoomerangOut => 10,
        ShowAnimationKind::FloatOut => 8,
        ShowAnimationKind::LightSpeedIn | ShowAnimationKind::LightSpeedOut => 6,
        ShowAnimationKind::SwingIn | ShowAnimationKind::SwingOut |
        ShowAnimationKind::FlipIn | ShowAnimationKind::FlipOut => 7,
        ShowAnimationKind::ZipIn | ShowAnimationKind::ZipOut => 9,
        ShowAnimationKind::ArcUpIn | ShowAnimationKind::ArcUpOut => 5,
        ShowAnimationKind::FloatIn => 8,
        ShowAnimationKind::FadedSwivelIn | ShowAnimationKind::FadedSwivelOut => 5,
        ShowAnimationKind::RiseIn | ShowAnimationKind::RiseOut => 6,
        ShowAnimationKind::ArcIn | ShowAnimationKind::ArcOut |
        ShowAnimationKind::GlideIn | ShowAnimationKind::GlideOut |
        ShowAnimationKind::FoldIn | ShowAnimationKind::FoldOut => 7,
        ShowAnimationKind::GrowAndTurnIn | ShowAnimationKind::GrowAndTurnOut |
        ShowAnimationKind::PinwheelIn | ShowAnimationKind::PinwheelOut |
        ShowAnimationKind::SpinnerIn | ShowAnimationKind::SpinnerOut => 6,
        ShowAnimationKind::WhipIn | ShowAnimationKind::WhipOut => 7,
        ShowAnimationKind::ThinLineIn | ShowAnimationKind::ThinLineOut |
        ShowAnimationKind::SlingIn | ShowAnimationKind::SlingOut => 6,
        ShowAnimationKind::StretchyIn | ShowAnimationKind::StretchyOut |
        ShowAnimationKind::FadedZoomIn | ShowAnimationKind::FadedZoomOut => 5,
        ShowAnimationKind::EaseIn | ShowAnimationKind::EaseOut |
        ShowAnimationKind::CenterRevolveIn | ShowAnimationKind::CenterRevolveOut |
        ShowAnimationKind::ExpandIn | ShowAnimationKind::ExpandOut => 5,
        _ => 4,
    };
    insert_scheduled(
        xml,
        last_effect_id,
        AnimationStart::SlideClick,
        animation_effect_with_preset(max + 1, target, effect, path),
    )?;
    if requires_shape_build(effect) || has_target_build {
        register_shape_build(xml, max + 1, target, false)?;
    }
    Ok(())
}

fn requires_shape_build(kind: ShowAnimationKind) -> bool {
    use ShowAnimationKind::*;
    matches!(
        kind,
        ZoomIn
            | ZoomOut
            | GrowShrink
            | Spin
            | CheckerIn
            | CheckerOut
            | DissolveIn
            | DissolveOut
            | RandomBarsIn
            | RandomBarsOut
            | StripsIn
            | StripsOut
            | PlusIn
            | PlusOut
            | WedgeIn
            | WedgeOut
            | WheelIn
            | WheelOut
    )
}

fn register_shape_build(
    xml: &mut String,
    id: u32,
    target: u32,
    reuse_existing: bool,
) -> Result<()> {
    let source = xml.clone();
    let document = Document::parse(&source)?;
    let (timing, effect) = animation_node(document.root_element(), id)?;
    let builds = child(timing, "bldLst");
    let target = target.to_string();
    if reuse_existing
        && builds.is_some_and(|list| {
            list.children().any(|build| {
                build.has_tag_name((P, "bldP"))
                    && build.attribute("spid") == Some(target.as_str())
                    && build.attribute("grpId") == effect.attribute("grpId")
            })
        })
    {
        return Ok(());
    }
    let group = timing
        .descendants()
        .filter_map(|node| node.attribute("grpId")?.parse::<u32>().ok())
        .max()
        .unwrap_or(0)
        .checked_add(1)
        .context("已用尽动画构建编号")?
        .to_string();
    let build = format!(r#"<p:bldP xmlns:p="{P}" spid="{target}" grpId="{group}" animBg="1"/>"#);
    let mut edits = Vec::new();
    super::super::patch_attributes(effect, &source, [("grpId", Some(group))], &mut edits)?;
    if let Some(list) = builds {
        insert_timing_child(xml, list, &build)?;
    } else {
        insert_timing_child(
            xml,
            timing,
            &format!(r#"<p:bldLst xmlns:p="{P}">{build}</p:bldLst>"#),
        )?;
    }
    apply_effect_patches(xml, edits);
    Ok(())
}

fn insert_scheduled(
    xml: &mut String,
    max: u32,
    start: AnimationStart,
    effect: String,
) -> Result<()> {
    ensure!(max <= u32::MAX - 4, "已用尽动画编号");
    let source = xml.clone();
    let document = Document::parse(&source)?;
    let slide = document.root_element();
    let timing = child(slide, "timing");
    let list = timing.and_then(|node| child(node, "tnLst"));
    let group = max + 3;
    if let AnimationStart::Relative(reference) = start {
        let (_, anchor) = animation_node(slide, reference.timing_id)?;
        let scope = anchor
            .ancestors()
            .filter(|node| node.has_tag_name((P, "childTnLst")))
            .find(|list| {
                list.parent().is_some_and(|owner| {
                    owner.has_tag_name((P, "cTn"))
                        && (owner.attribute("nodeType") == Some("interactiveSeq")
                            || owner
                                .parent()
                                .and_then(|node| node.parent())
                                .and_then(|node| node.parent())
                                .is_some_and(|main| {
                                    main.has_tag_name((P, "cTn"))
                                        && main.attribute("nodeType") == Some("mainSeq")
                                }))
                })
            })
            .context("找不到参照动画所在的播放组")?;
        let event = if reference.after_end { "end" } else { "begin" };
        let id = reference.timing_id;
        let condition = format!(r#"<p:cond evt="{event}" delay="0"><p:tn val="{id}"/></p:cond>"#);
        return insert_timing_child(xml, scope, &timed_group(group, &condition, &effect));
    }
    let start_now = r#"<p:cond delay="0"/>"#;
    let subgroup = timed_group(group + 1, start_now, &effect);
    if let AnimationStart::ObjectClick(target) = start {
        let id = max + 2;
        let click = format!(
            r#"<p:cond evt="onClick" delay="0"><p:tgtEl><p:spTgt spid="{target}"/></p:tgtEl></p:cond>"#
        );
        let content = timed_group(group, start_now, &subgroup);
        let sequence = format!(
            r#"<p:seq xmlns:p="{P}" concurrent="1" nextAc="seek"><p:cTn id="{id}" restart="whenNotActive" fill="hold" evtFilter="cancelBubble" nodeType="interactiveSeq"><p:stCondLst>{click}</p:stCondLst><p:endSync evt="end" delay="0"><p:rtn val="all"/></p:endSync><p:childTnLst>{content}</p:childTnLst></p:cTn><p:nextCondLst>{click}</p:nextCondLst></p:seq>"#
        );
        return insert_root_child(xml, slide, timing, list, max + 1, sequence);
    }
    let main = timing.and_then(|node| {
        node.descendants().find(|part| {
            part.has_tag_name((P, "cTn")) && part.attribute("nodeType") == Some("mainSeq")
        })
    });
    let id = max + 2;
    let condition = if start == AnimationStart::SlideOpen {
        let main_id = if let Some(main) = main {
            main.attribute("id")
                .context("缺少主动画序列编号")?
                .parse::<u32>()?
        } else {
            id
        };
        format!(
            r#"<p:cond delay="indefinite"/><p:cond evt="onBegin" delay="0"><p:tn val="{main_id}"/></p:cond>"#
        )
    } else {
        r#"<p:cond delay="indefinite"/>"#.to_owned()
    };
    // PowerPoint 要求主序列和对象触发序列保留外层组与组内计时。
    let mut markup = timed_group(group, &condition, &subgroup);
    let parent = if let Some((main, children)) =
        main.and_then(|node| child(node, "childTnLst").map(|children| (node, children)))
    {
        if start == AnimationStart::SlideOpen {
            let before = children
                .children()
                .filter(Node::is_element)
                .find(|node| {
                    !child(*node, "cTn")
                        .and_then(|group| super::slide_open_condition(group, main))
                        .is_some()
                })
                .map(|node| node.range().start);
            return super::super::insert::insert_at(xml, children.range(), before, &markup);
        }
        children
    } else {
        markup = format!(r#"<p:childTnLst xmlns:p="{P}">{markup}</p:childTnLst>"#);
        if let Some(main) = main {
            main
        } else {
            markup = format!(
                r#"<p:seq xmlns:p="{P}" concurrent="1" nextAc="seek"><p:cTn id="{id}" dur="indefinite" nodeType="mainSeq">{markup}</p:cTn><p:prevCondLst><p:cond evt="onPrev" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:prevCondLst><p:nextCondLst><p:cond evt="onNext" delay="0"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:nextCondLst></p:seq>"#
            );
            return insert_root_child(xml, slide, timing, list, max + 1, markup);
        }
    };
    insert_timing_child(xml, parent, &markup)
}

fn insert_root_child(
    xml: &mut String,
    slide: Node<'_, '_>,
    timing: Option<Node<'_, '_>>,
    list: Option<Node<'_, '_>>,
    root_id: u32,
    mut markup: String,
) -> Result<()> {
    let root = list.and_then(|node| {
        node.children()
            .filter_map(|candidate| child(candidate, "cTn"))
            .find(|node| node.attribute("nodeType") == Some("tmRoot"))
    });
    let parent = if let Some(children) = root.and_then(|node| child(node, "childTnLst")) {
        children
    } else {
        markup = format!(r#"<p:childTnLst xmlns:p="{P}">{markup}</p:childTnLst>"#);
        if let Some(root) = root {
            root
        } else {
            markup = format!(
                r#"<p:par xmlns:p="{P}"><p:cTn id="{root_id}" dur="indefinite" restart="never" nodeType="tmRoot">{markup}</p:cTn></p:par>"#
            );
            if let Some(list) = list {
                list
            } else {
                markup = format!(r#"<p:tnLst xmlns:p="{P}">{markup}</p:tnLst>"#);
                if let Some(timing) = timing {
                    timing
                } else {
                    markup = format!(r#"<p:timing xmlns:p="{P}">{markup}</p:timing>"#);
                    slide
                }
            }
        }
    };
    insert_timing_child(xml, parent, &markup)
}

fn insert_timing_child(xml: &mut String, parent: Node<'_, '_>, markup: &str) -> Result<()> {
    let before = parent
        .children()
        .find(|node| matches!(node.tag_name().name(), "extLst" | "bldLst" | "subTnLst"))
        .map(|node| node.range().start);
    super::super::insert::insert_at(xml, parent.range(), before, markup)
}

fn timed_group(group: u32, condition: &str, effect: &str) -> String {
    format!(
        r#"<p:par xmlns:p="{P}"><p:cTn id="{group}" fill="hold"><p:stCondLst>{condition}</p:stCondLst><p:childTnLst>{effect}</p:childTnLst></p:cTn></p:par>"#
    )
}

#[cfg(test)]
fn animation_effect(id: u32, target: u32, effect: ShowAnimationKind) -> String {
    animation_effect_with_preset(id, target, effect, None)
}

fn animation_effect_with_preset(id: u32, target: u32, effect: ShowAnimationKind, motion_preset: Option<&MotionPreset>) -> String {
    use ShowAnimationKind::*;
    let (preset, class, filter, subtype) = match effect {
        Appear => (1, "entr", "", 0),
        Disappear => (1, "exit", "", 0),
        FadeIn => (10, "entr", "fade", 0),
        FadeOut => (10, "exit", "fade", 0),
        BounceIn => (26, "entr", "", 0),
        FloatIn => (30, "entr", "", 0),
        AscendIn => (42, "entr", "fade", 0),
        AscendOut => (42, "exit", "fade", 0),
        DescendIn => (47, "entr", "fade", 0),
        DescendOut => (47, "exit", "fade", 0),
        WipeIn => (22, "entr", "wipe(right)", 8),
        WipeOut => (22, "exit", "wipe(right)", 2),
        FlyIn => (2, "entr", "", 8),
        FlyOut => (2, "exit", "", 2),
        CrawlIn => (7, "entr", "", 4),
        CrawlOut => (7, "exit", "", 4),
        PeekIn => (12, "entr", "", 4),
        PeekOut => (12, "exit", "", 4),
        StretchIn => (17, "entr", "", 10),
        StretchOut => (17, "exit", "", 10),
        SwivelIn => (19, "entr", "", 10),
        SwivelOut => (19, "exit", "", 10),
        FadedSwivelIn => (45, "entr", "fade", 0),
        FadedSwivelOut => (45, "exit", "fade", 0),
        CreditsIn => (28, "entr", "", 0),
        CreditsOut => (28, "exit", "", 0),
        EaseIn => (29, "entr", "", 0),
        EaseOut => (29, "exit", "", 0),
        RiseIn => (37, "entr", "", 0),
        RiseOut => (37, "exit", "", 0),
        CenterRevolveIn => (40, "entr", "", 0),
        CenterRevolveOut => (40, "exit", "", 0),
        ArcIn => (43, "entr", "", 0),
        ArcOut => (43, "exit", "", 0),
        ExpandIn => (55, "entr", "", 0),
        ExpandOut => (55, "exit", "", 0),
        GrowAndTurnIn => (31, "entr", "", 0),
        GrowAndTurnOut => (31, "exit", "", 0),
        PinwheelIn => (35, "entr", "", 0),
        PinwheelOut => (35, "exit", "", 0),
        SpinnerIn => (49, "entr", "", 0),
        SpinnerOut => (49, "exit", "", 0),
        StretchyIn => (50, "entr", "", 0),
        StretchyOut => (50, "exit", "", 0),
        FadedZoomIn => (53, "entr", "", 16),
        FadedZoomOut => (53, "exit", "", 32),
        GlideIn => (54, "entr", "", 0),
        GlideOut => (54, "exit", "", 0),
        FoldIn => (58, "entr", "", 0),
        FoldOut => (58, "exit", "", 0),
        ThinLineIn => (39, "entr", "", 0),
        ThinLineOut => (39, "exit", "", 0),
        WhipIn => (41, "entr", "", 0),
        WhipOut => (41, "exit", "", 0),
        SlingIn => (48, "entr", "", 0),
        SlingOut => (48, "exit", "", 0),
        ZipIn => (51, "entr", "", 0),
        ZipOut => (51, "exit", "", 0),
        ArcUpIn => (52, "entr", "", 0),
        ArcUpOut => (52, "exit", "", 0),
        BoomerangIn => (25, "entr", "", 0),
        BoomerangOut => (25, "exit", "", 0),
        FloatOut => (30, "exit", "", 0),
        SwingIn => (38, "entr", "", 0),
        SwingOut => (38, "exit", "", 0),
        FlipIn => (56, "entr", "", 0),
        FlipOut => (56, "exit", "", 0),
        FlashOnceIn => (11, "entr", "", 0),
        FlashOnceOut => (11, "exit", "", 0),
        LightSpeedIn => (34, "entr", "", 0),
        LightSpeedOut => (34, "exit", "", 0),
        ColorRevealIn => (27, "entr", "", 0),
        ColorRevealOut => (27, "exit", "", 0),
        RandomEffectIn => (24, "entr", "", 0),
        RandomEffectOut => (24, "exit", "", 0),
        SpiralIn => (15, "entr", "", 0),
        SpiralOut => (15, "exit", "", 0),
        BounceOut => (26, "exit", "", 0),
        BoxIn => (4, "entr", "box(out)", 32),
        BoxOut => (4, "exit", "box(out)", 32),
        CircleIn => (6, "entr", "circle(out)", 32),
        CircleOut => (6, "exit", "circle(out)", 32),
        DiamondIn => (8, "entr", "diamond(out)", 32),
        DiamondOut => (8, "exit", "diamond(out)", 32),
        BlindsIn => (3, "entr", "blinds(horizontal)", 10),
        BlindsOut => (3, "exit", "blinds(horizontal)", 10),
        CheckerIn => (5, "entr", "checkerboard(across)", 10),
        CheckerOut => (5, "exit", "checkerboard(across)", 10),
        DissolveIn => (9, "entr", "dissolve", 0),
        DissolveOut => (9, "exit", "dissolve", 0),
        RandomBarsIn => (14, "entr", "randombar(horizontal)", 10),
        RandomBarsOut => (14, "exit", "randombar(horizontal)", 10),
        StripsIn => (18, "entr", "strips(downLeft)", 12),
        StripsOut => (18, "exit", "strips(downLeft)", 12),
        PlusIn => (13, "entr", "plus(in)", 16),
        PlusOut => (13, "exit", "plus(out)", 32),
        WedgeIn => (20, "entr", "wedge", 0),
        WedgeOut => (20, "exit", "wedge", 0),
        WheelIn => (21, "entr", "wheel(1)", 1),
        WheelOut => (21, "exit", "wheel(1)", 1),
        SplitIn => (16, "entr", "barn(inVertical)", 21),
        SplitOut => (16, "exit", "barn(inVertical)", 21),
        ZoomIn => (23, "entr", "", 16),
        ZoomOut => (23, "exit", "", 16),
        GrowShrink => (6, "emph", "", 0),
        Spin => (8, "emph", "", 0),
        Transparency => (9, "emph", "", 0),
        FillColor => (1, "emph", "", 2),
        FlashBulb => (26, "emph", "", 0),
        Teeter => (32, "emph", "", 0),
        Wave => (34, "emph", "", 0),
        Shimmer => (36, "emph", "", 0),
        Blast => (14, "emph", "", 0),
        GrowWithColor => (28, "emph", "", 0),
        VerticalGrow => (33, "emph", "", 0),
        BrushOnColor => (16, "emph", "", 0),
        ColorBlend => (19, "emph", "", 0),
        ColorWave => (20, "emph", "", 0),
        ComplementaryColor => (21, "emph", "", 0),
        ComplementaryColor2 => (22, "emph", "", 0),
        ContrastingColor => (23, "emph", "", 0),
        Darken => (24, "emph", "", 0),
        Desaturate => (25, "emph", "", 0),
        Flicker => (27, "emph", "", 0),
        Lighten => (30, "emph", "", 0),
        ChangeFont => (2, "emph", "", 0),
        ChangeFontSize => (4, "emph", "", 2),
        ChangeFontStyle => (5, "emph", "", 1),
        BoldFlash => (10, "emph", "", 0),
        BoldReveal => (15, "emph", "", 0),
        Underline => (18, "emph", "", 0),
        StyleEmphasis => (31, "emph", "", 0),
        FontColor => (3, "emph", "", 2),
        LineColor => (7, "emph", "", 2),
        MotionPath => (motion_preset.map_or(42, |preset| preset.id), "path", "", 0),
    };
    let behavior_id = id + 1;
    let target_xml = format!(r#"<p:tgtEl><p:spTgt spid="{target}"/></p:tgtEl>"#);
    let visibility = |id, value, delay| {
        format!(
            r#"<p:set><p:cBhvr><p:cTn id="{id}" dur="1" fill="hold"><p:stCondLst><p:cond delay="{delay}"/></p:stCondLst></p:cTn>{target_xml}<p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="{value}"/></p:to></p:set>"#
        )
    };
    let entering = class == "entr";
    let duration = 500;
    let template = trajectory_template(preset, entering).filter(|_| class != "emph" && class != "path");
    let speed = template.into_iter().flat_map(|template| [("accel", template.accel), ("decel", template.decel)])
        .filter_map(|(name, value)| value.map(|value| format!(r#" {name}="{value}""#))).collect::<String>();
    let text = (class == "emph").then(|| emphasis_template(preset)).flatten();
    let iterate = if let Some(template) = text {
        &template.iterate
    } else if matches!(effect, ColorRevealIn | ColorRevealOut) {
        r#"<p:iterate type="lt"><p:tmPct val="50000"/></p:iterate>"#
    } else {
        ""
    };
    let content = if let Some(template) = text {
        let mut xml = template.xml.replace("@TARGET@", &target.to_string());
        for offset in 1..=7 {
            xml = xml.replace(&format!("@ID{offset}@"), &(id + offset).to_string());
        }
        xml
    } else if let Some(template) = template {
        let mut content = template.xml.replace("@TARGET@", &target.to_string());
        for offset in 1..=17 {
            content = content.replace(&format!("@ID{offset}@"), &(id + offset).to_string());
        }
        content
    } else if matches!(effect, BounceIn | FloatIn) {
        let template = if effect == BounceIn {
            include_str!("bounce_entrance.xml")
        } else {
            include_str!("float_entrance.xml")
        };
        let mut content = template.replace("@TARGET@", &target.to_string());
        for offset in 1..=15 {
            content = content.replace(&format!("@ID{offset}@"), &(id + offset).to_string());
        }
        content
    } else if effect == GrowShrink {
        format!(
            r#"<p:animScale><p:cBhvr><p:cTn id="{behavior_id}" dur="{duration}" fill="hold"/>{target_xml}</p:cBhvr><p:by x="150000" y="150000"/></p:animScale>"#
        )
    } else if effect == Spin {
        format!(
            r#"<p:animRot by="21600000"><p:cBhvr><p:cTn id="{behavior_id}" dur="{duration}" fill="hold"/>{target_xml}<p:attrNameLst><p:attrName>r</p:attrName></p:attrNameLst></p:cBhvr></p:animRot>"#
        )
    } else if matches!(effect, FillColor | FontColor | LineColor) {
        let (_, property) = super::color_emphasis_preset(&preset.to_string()).unwrap();
        let override_style = if effect == FontColor { r#" override="childStyle""# } else { "" };
        let mut color = format!(
            r#"<p:animClr clrSpc="rgb" dir="cw"><p:cBhvr{override_style}><p:cTn id="{behavior_id}" dur="2000" fill="hold"/>{target_xml}<p:attrNameLst><p:attrName>{property}</p:attrName></p:attrNameLst></p:cBhvr><p:to><a:schemeClr xmlns:a="{}" val="accent2"/></p:to></p:animClr>"#,
            super::A,
        );
        let settings: &[(&str, &str)] = match effect {
            FillColor => &[("fill.type", "solid"), ("fill.on", "true")],
            LineColor => &[("stroke.on", "true")],
            _ => &[],
        };
        for (index, (property, value)) in settings.iter().enumerate() {
            let setting = behavior_id + 1 + index as u32;
            color.push_str(&format!(
                r#"<p:set><p:cBhvr><p:cTn id="{setting}" dur="2000" fill="hold"/>{target_xml}<p:attrNameLst><p:attrName>{property}</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="{value}"/></p:to></p:set>"#,
            ));
        }
        color
    } else if effect == Transparency {
        format!(
            r#"<p:set><p:cBhvr><p:cTn id="{behavior_id}" dur="indefinite"/>{target_xml}<p:attrNameLst><p:attrName>style.opacity</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="0.5"/></p:to></p:set><p:animEffect filter="image" prLst="opacity: 0.5"><p:cBhvr rctx="IE"><p:cTn id="{image_id}" dur="indefinite"/>{target_xml}</p:cBhvr></p:animEffect>"#,
            image_id = behavior_id + 1,
        )
    } else if effect == MotionPath {
        let (path, duration) = motion_preset.map_or(("M 0 0 L 0 0.25 E", duration), |preset| (preset.path.as_str(), 2000));
        format!(
            r#"<p:animMotion origin="layout" path="{path}" pathEditMode="relative" ptsTypes=""><p:cBhvr><p:cTn id="{behavior_id}" dur="{duration}" fill="hold"/>{target_xml}<p:attrNameLst><p:attrName>ppt_x</p:attrName><p:attrName>ppt_y</p:attrName></p:attrNameLst></p:cBhvr></p:animMotion>"#
        )
    } else if matches!(effect, AscendIn | AscendOut | DescendIn | DescendOut) {
        let duration = 1000;
        let transition = if entering { "in" } else { "out" };
        let offset = if matches!(effect, AscendIn | AscendOut) { "+.1" } else { "-.1" };
        let prefix = if entering { "#" } else { "" };
        let axis = |axis_id, axis, from: &str, to: &str| {
            let hold = if entering { r#" fill="hold""# } else { "" };
            format!(
                r#"<p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn id="{axis_id}" dur="{duration}"{hold}/>{target_xml}<p:attrNameLst><p:attrName>{axis}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="{from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="{to}"/></p:val></p:tav></p:tavLst></p:anim>"#
            )
        };
        let x = format!("{prefix}ppt_x");
        let y = format!("{prefix}ppt_y");
        let outside = format!("{y}{offset}");
        let (from, to) = if entering { (&outside, &y) } else { (&y, &outside) };
        let motion = format!(
            r#"<p:animEffect transition="{transition}" filter="fade"><p:cBhvr><p:cTn id="{behavior_id}" dur="{duration}"/>{target_xml}</p:cBhvr></p:animEffect>{}{}"#,
            axis(behavior_id + 1, "ppt_x", &x, &x),
            axis(behavior_id + 2, "ppt_y", from, to),
        );
        if entering {
            visibility(behavior_id + 3, "visible", 0) + &motion
        } else {
            motion + &visibility(behavior_id + 3, "hidden", duration - 1)
        }
    } else if matches!(effect, FlyIn | FlyOut | CrawlIn | CrawlOut | PeekIn | PeekOut) {
        let crawl = matches!(effect, CrawlIn | CrawlOut);
        let peek = matches!(effect, PeekIn | PeekOut);
        let duration = if crawl { 5000 } else { duration };
        let prefix = if entering { "#" } else { "" };
        let fill = if entering && !peek { r#" fill="hold""# } else { "" };
        let axis = |axis_id, axis, from: &str, to: &str| {
            format!(
                r#"<p:anim calcmode="lin" valueType="num"><p:cBhvr additive="base"><p:cTn id="{axis_id}" dur="{duration}"{fill}/>{target_xml}<p:attrNameLst><p:attrName>{axis}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst><p:tav tm="0"><p:val><p:strVal val="{from}"/></p:val></p:tav><p:tav tm="100000"><p:val><p:strVal val="{to}"/></p:val></p:tav></p:tavLst></p:anim>"#
            )
        };
        let motion = if peek {
            let (_, name, from, to, filter) = super::peek_pose("4", entering).unwrap();
            let mask_id = behavior_id + 1;
            let transition = if entering { "in" } else { "out" };
            axis(behavior_id, name, &from, &to) + &format!(
                r#"<p:animEffect transition="{transition}" filter="{filter}"><p:cBhvr><p:cTn id="{mask_id}" dur="{duration}"/>{target_xml}</p:cBhvr></p:animEffect>"#,
            )
        } else {
            let x = format!("{prefix}ppt_x");
            let y = format!("{prefix}ppt_y");
            let (x_from, x_to, y_from, y_to) = match (crawl, entering) {
                (true, true) => (x.as_str(), x.as_str(), "1+#ppt_h/2", y.as_str()),
                (true, false) => (x.as_str(), x.as_str(), y.as_str(), "1+ppt_h/2"),
                (false, true) => ("0-#ppt_w/2", x.as_str(), y.as_str(), y.as_str()),
                (false, false) => (x.as_str(), "1+ppt_w/2", y.as_str(), y.as_str()),
            };
            axis(behavior_id, "ppt_x", x_from, x_to) +
                &axis(behavior_id + 1, "ppt_y", y_from, y_to)
        };
        if entering {
            visibility(behavior_id + 2, "visible", 0) + &motion
        } else {
            motion + &visibility(behavior_id + 2, "hidden", duration - 1)
        }
    } else if matches!(effect, SwivelIn | SwivelOut | FadedSwivelIn | FadedSwivelOut) {
        let faded = !filter.is_empty();
        let duration = if faded { 2000 } else { 5000 };
        let hold = if entering { r#" fill="hold""# } else { "" };
        let size = if entering { "#ppt_h" } else { "ppt_h" };
        let frame = |time, attributes: &str, value: String| format!(
            r#"<p:tav tm="{time}"{attributes}><p:val>{value}</p:val></p:tav>"#,
        );
        let plain = |value| format!(r#"<p:strVal val="{value}"/>"#);
        let numeric = |value| format!(r#"<p:fltVal val="{value}"/>"#);
        let width = if entering {
            frame(0, r##" fmla="#ppt_w*sin(2.5*pi*$)""##, numeric(0)) +
                &frame(100000, "", numeric(1))
        } else {
            super::SWIVEL_EXIT.iter().enumerate().map(|(index, factor)| {
                let value = match *factor {
                    0. => numeric(0),
                    1. => plain("ppt_w"),
                    -1. => plain("-ppt_w"),
                    _ => format!(r#"<p:strVal val="{factor}*ppt_w"/>"#),
                };
                frame(index * 5000, "", value)
            }).collect()
        };
        let axis = |axis_id, name, frames| format!(
            r#"<p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn id="{axis_id}" dur="{duration}"{hold}/>{target_xml}<p:attrNameLst><p:attrName>{name}</p:attrName></p:attrNameLst></p:cBhvr><p:tavLst>{frames}</p:tavLst></p:anim>"#,
        );
        let mut motion = axis(behavior_id, "ppt_w", width) +
            &axis(behavior_id + 1, "ppt_h", frame(0, "", plain(size)) + &frame(100000, "", plain(size)));
        if faded {
            let transition = if entering { "in" } else { "out" };
            let mask_id = behavior_id + 2;
            motion.push_str(&format!(
                r#"<p:animEffect transition="{transition}" filter="fade"><p:cBhvr><p:cTn id="{mask_id}" dur="{duration}"/>{target_xml}</p:cBhvr></p:animEffect>"#,
            ));
        }
        let visibility_id = behavior_id + if faded { 3 } else { 2 };
        if entering { visibility(visibility_id, "visible", 0) + &motion }
        else { motion + &visibility(visibility_id, "hidden", duration - 1) }
    } else if matches!(effect, ZoomIn | ZoomOut | StretchIn | StretchOut) {
        let tracks = if matches!(effect, StretchIn | StretchOut) {
            super::stretch_tracks("10", entering).unwrap().0
        } else {
            super::zoom_tracks("16", entering).unwrap().0
        };
        let axis = |axis_id, axis| {
            let fill = if entering { r#" fill="hold""# } else { "" };
            let frames = zoom_keyframes(axis, &tracks[axis], entering);
            format!(
                r#"<p:anim calcmode="lin" valueType="num"><p:cBhvr><p:cTn id="{axis_id}" dur="{duration}"{fill}/>{target_xml}<p:attrNameLst><p:attrName>{axis}</p:attrName></p:attrNameLst></p:cBhvr>{frames}</p:anim>"#
            )
        };
        let motion = axis(behavior_id, "ppt_w") + &axis(behavior_id + 1, "ppt_h");
        if entering {
            visibility(behavior_id + 2, "visible", 0) + &motion
        } else {
            motion + &visibility(behavior_id + 2, "hidden", duration - 1)
        }
    } else if filter.is_empty() {
        visibility(behavior_id, if entering { "visible" } else { "hidden" }, 0)
    } else {
        let transition = if entering { "in" } else { "out" };
        let motion = format!(
            r#"<p:animEffect transition="{transition}" filter="{filter}"><p:cBhvr><p:cTn id="{behavior_id}" dur="{duration}"/>{target_xml}</p:cBhvr></p:animEffect>"#
        );
        if entering {
            visibility(behavior_id + 1, "visible", 0) + &motion
        } else {
            motion + &visibility(behavior_id + 1, "hidden", duration - 1)
        }
    };
    let hold = match effect {
        Transparency => "",
        Flicker | VerticalGrow => r#" fill="remove""#,
        _ => r#" fill="hold""#,
    };
    format!(
        r#"<p:par><p:cTn id="{id}" presetID="{preset}" presetClass="{class}" presetSubtype="{subtype}"{speed}{hold} grpId="0" nodeType="clickEffect"><p:stCondLst><p:cond delay="0"/></p:stCondLst>{iterate}<p:childTnLst>{content}</p:childTnLst></p:cTn></p:par>"#
    )
}

fn remove_animation(xml: &mut String, id: u32) -> Result<()> {
    let doc = Document::parse(xml)?;
    let slide = doc.root_element();
    let (timing, effect) = animation_node(slide, id)?;
    let range = removal_range(timing, effect)?;
    let mut edits = Vec::new();
    if let (Some(group), Some(list)) = (effect.attribute("grpId"), child(timing, "bldLst")) {
        let mut unused: BTreeSet<_> = effect.descendants()
            .filter(|n| n.has_tag_name((P, "spTgt")))
            .filter_map(|n| n.attribute("spid")).collect();
        for other in timing.descendants().filter(|n| n.has_tag_name((P, "cTn"))
            && n.attribute("grpId") == Some(group) && *n != effect) {
            for id in other.descendants().filter_map(|n| n.attribute("spid")) {
                unused.remove(id);
            }
        }
        for build in list.children().filter(Node::is_element) {
            if build.has_tag_name((P, "bldP")) && build.attribute("grpId") == Some(group)
                && build.attribute("spid").is_some_and(|id| unused.contains(id)) {
                edits.push((build.range(), String::new()));
            }
        }
        if !edits.is_empty() && edits.len() == list.children().filter(Node::is_element).count() {
            edits = vec![(list.range(), String::new())];
        }
    }
    edits.push((range, String::new()));
    apply_effect_patches(xml, edits);
    Ok(())
}

fn resolve_motion_preset(effect: ShowAnimationKind, motion_preset: Option<u32>) -> Result<Option<&'static MotionPreset>> {
    motion_preset.map(|id| {
        ensure!(effect == ShowAnimationKind::MotionPath, "只有动作路径支持路径预设");
        motion_presets().iter().find(|preset| preset.id == id).context("未知动作路径预设")
    }).transpose()
}

fn replace_effect(xml: &mut String, id: u32, kind: ShowAnimationKind, preset: Option<&MotionPreset>) -> Result<()> {
    let document = Document::parse(xml)?;
    let slide = document.root_element();
    let (timing, native) = animation_node(slide, id)?;
    let behaviors = child(native, "childTnLst").context("缺少动画行为")?;
    let target = behaviors
        .descendants()
        .find(|node| node.has_tag_name((P, "spTgt")))
        .and_then(|node| node.attribute("spid"))
        .context("缺少动画目标")?;
    ensure!(
        behaviors
            .descendants()
            .filter(|node| node.has_tag_name((P, "spTgt")))
            .all(|node| node.attribute("spid") == Some(target)
                && !node.children().any(|child| child.is_element()))
            && behaviors
                .descendants()
                .filter(|node| node.has_tag_name((P, "tgtEl")))
                .all(|node| node
                    .children()
                    .filter(Node::is_element)
                    .all(|target| target.has_tag_name((P, "spTgt")))),
        "仅支持更换整对象动画的特效"
    );
    let exit_visibility = (native.attribute("presetClass") == Some("exit"))
        .then(|| {
            let motion = behaviors.children().find(|node| {
                node.has_tag_name((P, "anim")) || node.has_tag_name((P, "animEffect"))
            })?;
            super::exit_visibility(behaviors, child(motion, "cBhvr")?)
        })
        .flatten();
    ensure!(
        behaviors
            .children()
            .filter(Node::is_element)
            .all(|node| matches!(
                node.tag_name().name(),
                "anim" | "animClr" | "animEffect" | "animMotion" | "animScale" | "animRot" | "set"
            ) && node.tag_name().namespace() == Some(P)
                && child(node, "cBhvr")
                    .and_then(|behavior| child(behavior, "cTn"))
                    .is_some_and(|timing| {
                        Some(timing) == exit_visibility || simple_delay(timing) == Some(0)
                    }))
            && child(native, "subTnLst").is_none(),
        "此动画包含独立行为或内部延迟，无法直接更换特效"
    );
    let behavior_ids: BTreeSet<_> = behaviors
        .descendants()
        .filter(|node| node.has_tag_name((P, "cTn")))
        .filter_map(|node| node.attribute("id"))
        .collect();
    ensure!(
        !timing.descendants().any(|node| {
            node.has_tag_name((P, "tn"))
                && node
                    .attribute("val")
                    .is_some_and(|value| behavior_ids.contains(value))
        }),
        "动画的内部行为被原生计时引用，无法更换特效"
    );
    let max = max_id(Some(timing));
    ensure!(max <= u32::MAX - 20, "已用尽动画编号");
    let target = target.parse()?;
    let fresh = animation_effect_with_preset(max + 1, target, kind, preset).replacen(
        "<p:par>",
        &format!(r#"<p:par xmlns:p="{P}" xmlns:a="{}">"#, super::A),
        1,
    );
    let replacement = Document::parse(&fresh)?;
    let replacement = child(replacement.root_element(), "cTn").unwrap();
    let new_behaviors = child(replacement, "childTnLst").unwrap();
    let new_behaviors = fresh[new_behaviors.range()].replacen(
        "<p:childTnLst>",
        &format!(r#"<p:childTnLst xmlns:p="{P}" xmlns:a="{}">"#, super::A),
        1,
    );
    let iteration = child(replacement, "iterate").map(|node| {
        fresh[node.range()].replacen("<p:iterate", &format!(r#"<p:iterate xmlns:p="{P}""#), 1)
    }).unwrap_or_default();
    let mut edits = vec![(behaviors.range(), iteration + &new_behaviors)];
    if let Some(old) = child(native, "iterate") {
        edits.push((old.range(), String::new()));
    }
    super::super::patch_attributes(
        native,
        xml,
        ["presetID", "presetClass", "presetSubtype", "accel", "decel", "fill"]
            .map(|key| (key, replacement.attribute(key).map(str::to_owned))),
        &mut edits,
    )?;
    if native.attribute("presetClass") == Some("emph")
        && matches!(native.attribute("presetID"), Some("1" | "3" | "6" | "7" | "8"))
        && !matches!(
            kind,
            ShowAnimationKind::GrowShrink | ShowAnimationKind::Spin | ShowAnimationKind::FontColor
                | ShowAnimationKind::FillColor | ShowAnimationKind::LineColor
        )
    {
        super::super::patch_attributes(native, xml, [("autoRev", None)], &mut edits)?;
    }
    apply_effect_patches(xml, edits);
    if requires_shape_build(kind) {
        register_shape_build(xml, id, target, true)?;
    }
    Ok(())
}

fn set_motion_path(
    xml: &mut String,
    id: u32,
    path: &str,
    origin: Option<MotionPathOrigin>,
) -> Result<()> {
    let commands =
        super::motion_commands(path).context("路径需包含一个起点以及有效的直线或三次曲线")?;
    let source = Document::parse(xml)?;
    let (_, effect) = animation_node(source.root_element(), id)?;
    ensure!(
        effect.attribute("presetClass") == Some("path"),
        "此动画没有动作路径"
    );
    let motion = child(effect, "childTnLst")
        .and_then(|children| child(children, "animMotion"))
        .context("缺少动作路径行为")?;
    let original = motion
        .attribute("path")
        .and_then(super::motion_commands)
        .context("无法读取原有动作路径")?;
    let origin =
        origin.filter(|value| value.as_xml() != motion.attribute("origin").unwrap_or("parent"));
    if commands == original && origin.is_none() {
        return Ok(());
    }
    let same_topology = commands
        .iter()
        .map(std::mem::discriminant)
        .eq(original.iter().map(std::mem::discriminant));
    let mut changes = Vec::new();
    if commands != original {
        changes.push(("path", Some(path.to_owned())));
    }
    if let Some(origin) = origin {
        let mode = if origin == MotionPathOrigin::Parent {
            "fixed"
        } else {
            "relative"
        };
        changes.push(("origin", Some(origin.as_xml().to_owned())));
        changes.push(("pathEditMode", Some(mode.to_owned())));
    }
    if !same_topology && motion.attribute("ptsTypes").is_some() {
        changes.push(("ptsTypes", None));
    }
    let mut edits = Vec::new();
    super::super::patch_attributes(motion, xml, changes, &mut edits)?;
    apply_effect_patches(xml, edits);
    Ok(())
}

fn set_effect_direction(xml: &mut String, id: u32, direction: AnimationDirection) -> Result<()> {
    use AnimationDirection::*;
    let source = Document::parse(xml)?;
    let (timing, native) = animation_node(source.root_element(), id)?;
    let children = child(native, "childTnLst").context("缺少动画行为")?;
    let entering = native.attribute("presetClass") == Some("entr");
    let mut edits = Vec::new();
    let subtype = match native.attribute("presetID") {
        Some("23") => {
            let subtype = match (direction, entering) {
                (ZoomIn, _) => 16,
                (ZoomOut, _) => 32,
                (ZoomInSlightly, _) => 272,
                (ZoomOutSlightly, _) => 288,
                (ZoomCenter, true) => 528,
                (ZoomCenter, false) => 544,
                (ZoomBottom, true) => 36,
                (ZoomBottom, false) => 20,
                _ => anyhow::bail!("方向与当前缩放动画不匹配"),
            };
            let variant = native.attribute("presetSubtype").context("缺少缩放方向")?;
            let current = super::zoom_tracks(variant, entering).context("当前缩放方向暂不可编辑")?.0;
            let next = super::zoom_tracks(&subtype.to_string(), entering).unwrap().0;
            patch_linear_axes(xml, timing, children, entering, current, next, &mut edits)?;
            subtype
        }
        Some("17") => {
            let subtype = match direction {
                Top => 1, Right => 2, Bottom => 4, Left => 8, Horizontal => 10,
                _ => anyhow::bail!("伸展只支持四边与水平居中"),
            };
            let variant = native.attribute("presetSubtype").context("缺少伸展方向")?;
            let current = super::stretch_tracks(variant, entering).context("当前伸展方向暂不可编辑")?.0;
            let next = super::stretch_tracks(&subtype.to_string(), entering).unwrap().0;
            patch_linear_axes(xml, timing, children, entering, current, next, &mut edits)?;
            subtype
        }
        Some(preset @ ("3" | "4" | "5" | "6" | "8" | "13" | "14" | "16" | "18" | "21")) => {
            let (subtype, filter) = match (preset, direction) {
                ("3", Horizontal) => (10, "blinds(horizontal)".to_owned()),
                ("3", Vertical) => (5, "blinds(vertical)".to_owned()),
                ("5", Horizontal) => (10, "checkerboard(across)".to_owned()),
                ("5", Vertical) => (5, "checkerboard(down)".to_owned()),
                ("14", Horizontal) => (10, "randombar(horizontal)".to_owned()),
                ("14", Vertical) => (5, "randombar(vertical)".to_owned()),
                ("18", TopLeft) => (9, "strips(upLeft)".to_owned()),
                ("18", TopRight) => (3, "strips(upRight)".to_owned()),
                ("18", BottomLeft) => (12, "strips(downLeft)".to_owned()),
                ("18", BottomRight) => (6, "strips(downRight)".to_owned()),
                ("21", Wheel1 | Wheel2 | Wheel3 | Wheel4 | Wheel8) => {
                    let count = match direction {
                        Wheel1 => 1,
                        Wheel2 => 2,
                        Wheel3 => 3,
                        Wheel4 => 4,
                        _ => 8,
                    };
                    (count, format!("wheel({count})"))
                }
                ("16", InwardVertical) => (21, "barn(inVertical)".to_owned()),
                ("16", InwardHorizontal) => (26, "barn(inHorizontal)".to_owned()),
                ("16", OutwardVertical) => (37, "barn(outVertical)".to_owned()),
                ("16", OutwardHorizontal) => (42, "barn(outHorizontal)".to_owned()),
                ("4" | "6" | "8" | "13", Inward | Outward) => {
                    let shape = match preset {
                        "4" => "box",
                        "6" => "circle",
                        "13" => "plus",
                        _ => "diamond",
                    };
                    let (subtype, motion) = if matches!(direction, Inward) {
                        (16, "in")
                    } else {
                        (32, "out")
                    };
                    (subtype, format!("{shape}({motion})"))
                }
                _ => anyhow::bail!("方向与当前形状裁切动画不匹配"),
            };
            let behavior =
                super::visual_effect(children, entering).context("缺少形状裁切动画行为")?;
            super::super::patch_attributes(behavior, xml, [("filter", Some(filter))], &mut edits)?;
            subtype
        }
        Some("22") => {
            let (subtype, forward, reverse) = match direction {
                Top => (4, "down", "up"),
                Bottom => (1, "up", "down"),
                Left => (8, "right", "left"),
                Right => (2, "left", "right"),
                _ => anyhow::bail!("擦除只支持四边方向"),
            };
            let behavior = super::visual_effect(children, entering).context("缺少擦除行为")?;
            let filter = if entering { forward } else { reverse };
            super::super::patch_attributes(
                behavior,
                xml,
                [("filter", Some(format!("wipe({filter})")))],
                &mut edits,
            )?;
            subtype
        }
        Some("12") => {
            let subtype = match direction {
                Top => 1,
                Right => 2,
                Bottom => 4,
                Left => 8,
                _ => anyhow::bail!("探入与探出仅支持四边方向"),
            };
            let (_, name, from, to, filter) = super::peek_pose(&subtype.to_string(), entering).unwrap();
            let axis = child(children, "anim").context("缺少探入或探出轨迹")?;
            let axis_name = animation_axis_name(axis)
                .and_then(|node| node.children().find(Node::is_text))
                .context("缺少动画轴名称")?;
            edits.push((axis_name.range(), name.into()));
            let track = child(axis, "tavLst").context("缺少轨迹关键帧")?;
            let frames: Vec<_> = track.children().filter(Node::is_element).collect();
            let [first, last] = frames.as_slice() else {
                anyhow::bail!("探入与探出仅支持两个关键帧");
            };
            for (frame, value) in [(first, from), (last, to)] {
                let value_node = child(child(*frame, "val").context("缺少关键帧值")?, "strVal")
                    .context("缺少位置公式")?;
                super::super::patch_attributes(value_node, xml, [("val", Some(value))], &mut edits)?;
            }
            let mask = super::visual_effect(children, entering).context("缺少探入或探出遮罩")?;
            super::super::patch_attributes(mask, xml, [("filter", Some(filter.into()))], &mut edits)?;
            subtype
        }
        Some("2" | "7") => {
            let [x, y] = direction.edge().context("飞入飞出只支持边缘方向")?;
            let mut axes = [None, None];
            for axis in children
                .children()
                .filter(|node| node.has_tag_name((P, "anim")))
            {
                let name = animation_axis_name(axis).context("缺少飞行动画轴")?;
                let index = usize::from(name.text() == Some("ppt_y"));
                axes[index] = Some(axis);
            }
            let template = axes.into_iter().flatten().next().context("缺少飞行轨迹")?;
            for (index, (name, offset, half_size)) in
                [("ppt_x", x, "ppt_w/2"), ("ppt_y", y, "ppt_h/2")]
                    .into_iter()
                    .enumerate()
            {
                if let Some(axis) = axes[index] {
                    patch_fly_axis(xml, axis, entering, name, offset, half_size, &mut edits)?;
                } else if offset != 0 {
                    let range = template.range();
                    let mut new_axis = xml[range.clone()].to_owned();
                    let mut patches = Vec::new();
                    patch_fly_axis(
                        xml,
                        template,
                        entering,
                        name,
                        offset,
                        half_size,
                        &mut patches,
                    )?;
                    let axis_name = animation_axis_name(template).unwrap();
                    let text = axis_name
                        .children()
                        .find(Node::is_text)
                        .context("缺少飞行动画轴名称")?;
                    patches.push((text.range(), name.into()));
                    let mut times = template
                        .descendants()
                        .filter(|node| node.has_tag_name((P, "cTn")));
                    let time = times.next().context("缺少飞行动画时间节点")?;
                    ensure!(times.next().is_none(), "无法补齐含有多重计时的飞行动画轴");
                    let new_id = max_id(Some(timing))
                        .checked_add(1)
                        .context("已用尽动画编号")?;
                    super::super::patch_attributes(
                        time,
                        xml,
                        [("id", Some(new_id.to_string()))],
                        &mut patches,
                    )?;
                    apply_effect_patches(
                        &mut new_axis,
                        patches
                            .into_iter()
                            .map(|(span, value)| {
                                (span.start - range.start..span.end - range.start, value)
                            })
                            .collect(),
                    );
                    edits.push((range.end..range.end, new_axis));
                }
            }
            (match x {
                -1 => 8,
                1 => 2,
                _ => 0,
            }) + (match y {
                -1 => 1,
                1 => 4,
                _ => 0,
            })
        }
        _ => anyhow::bail!("此动画不支持修改方向"),
    };
    super::super::patch_attributes(
        native,
        xml,
        [("presetSubtype", Some(subtype.to_string()))],
        &mut edits,
    )?;
    apply_effect_patches(xml, edits);
    Ok(())
}

fn zoom_keyframes(axis: &str, extent: &str, entering: bool) -> String {
    let rest = if entering {
        format!("#{axis}")
    } else {
        axis.to_owned()
    };
    let rest = format!(r#"<p:strVal val="{rest}"/>"#);
    let outside = if extent.parse::<f64>().is_ok() {
        format!(r#"<p:fltVal val="{extent}"/>"#)
    } else {
        format!(r#"<p:strVal val="{extent}"/>"#)
    };
    let (from, to) = if entering {
        (outside, rest)
    } else {
        (rest, outside)
    };
    format!(
        r#"<p:tavLst xmlns:p="{P}"><p:tav tm="0"><p:val>{from}</p:val></p:tav><p:tav tm="100000"><p:val>{to}</p:val></p:tav></p:tavLst>"#
    )
}

fn patch_linear_axes(
    xml: &str,
    timing: Node<'_, '_>,
    children: Node<'_, '_>,
    entering: bool,
    current: BTreeMap<&str, String>,
    mut tracks: BTreeMap<&str, String>,
    edits: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    super::read_linear_axes(children, current, entering)
        .context("当前动画轨迹包含无法直接替换的原生行为")?;
    let axes: Vec<_> = children
        .children()
        .filter(|node| node.has_tag_name((P, "anim")))
        .collect();
    let template = axes[0];
    let mut inserted = String::new();
    for axis in &axes {
        let name = animation_axis_name(*axis)
            .and_then(|name| name.text())
            .unwrap();
        if let Some(extent) = tracks.remove(name) {
            edits.push((
                child(*axis, "tavLst").unwrap().range(),
                zoom_keyframes(name, &extent, entering),
            ));
        } else {
            let id = child(child(*axis, "cBhvr").unwrap(), "cTn")
                .unwrap()
                .attribute("id");
            ensure!(
                !timing.descendants().any(|node| node.has_tag_name((P, "tn"))
                    && id.is_some_and(|id| node.attribute("val") == Some(id))),
                "原生计时引用了该缩放位移轴，无法移除"
            );
            edits.push((axis.range(), String::new()));
        }
    }
    let mut id = max_id(Some(timing));
    for (name, extent) in tracks {
        id = id.checked_add(1).context("已用尽动画编号")?;
        let range = template.range();
        let mut track = xml[range.clone()].to_owned();
        let text = animation_axis_name(template)
            .unwrap()
            .children()
            .find(Node::is_text)
            .unwrap();
        let mut changes = vec![
            (text.range(), name.to_owned()),
            (
                child(template, "tavLst").unwrap().range(),
                zoom_keyframes(name, &extent, entering),
            ),
        ];
        let node = child(child(template, "cBhvr").unwrap(), "cTn").unwrap();
        super::super::patch_attributes(node, xml, [("id", Some(id.to_string()))], &mut changes)?;
        apply_effect_patches(
            &mut track,
            changes
                .into_iter()
                .map(|(span, value)| (span.start - range.start..span.end - range.start, value))
                .collect(),
        );
        inserted.push_str(&track);
    }
    if !inserted.is_empty() {
        let end = axes.last().unwrap().range().end;
        edits.push((end..end, inserted));
    }
    Ok(())
}

fn animation_axis_name<'a, 'i>(axis: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    child(child(child(axis, "cBhvr")?, "attrNameLst")?, "attrName")
}

fn patch_fly_axis(
    xml: &str,
    axis: Node<'_, '_>,
    entering: bool,
    name: &str,
    offset: i8,
    half_size: &str,
    edits: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let values = child(axis, "tavLst")
        .context("缺少飞行动画关键帧")?
        .children()
        .filter(|node| node.has_tag_name((P, "tav")))
        .filter_map(|node| child(child(node, "val")?, "strVal"))
        .collect::<Vec<_>>();
    let &[first, last] = values.as_slice() else {
        anyhow::bail!("仅支持两点式飞行动画");
    };
    let (outside, inside) = if entering {
        (first, last)
    } else {
        (last, first)
    };
    let variable_prefix = if entering { "#" } else { "" };
    let rest = format!("{variable_prefix}{name}");
    let edge = match offset {
        -1 => format!("0-{variable_prefix}{half_size}"),
        1 => format!("1+{variable_prefix}{half_size}"),
        _ => inside.attribute("val").context("缺少飞行位置")?.into(),
    };
    super::super::patch_attributes(outside, xml, [("val", Some(edge))], edits)?;
    if offset != 0 {
        super::super::patch_attributes(inside, xml, [("val", Some(rest))], edits)?;
    }
    Ok(())
}

fn apply_effect_patches(xml: &mut String, mut edits: Vec<(Range<usize>, String)>) {
    edits.sort_by_key(|(range, _)| std::cmp::Reverse(range.start));
    for (range, value) in edits {
        xml.replace_range(range, &value);
    }
}

fn set_scale_emphasis(
    xml: &mut String,
    id: u32,
    percentages: [Option<f64>; 2],
    auto_reverse: Option<bool>,
) -> Result<()> {
    ensure!(
        percentages.iter().any(Option::is_some) || auto_reverse.is_some(),
        "缺少缩放设置"
    );
    let doc = Document::parse(xml)?;
    let (_, effect) = animation_node(doc.root_element(), id)?;
    ensure!(
        effect.attribute("presetClass") == Some("emph")
            && effect.attribute("presetID") == Some("6"),
        "此动画不支持缩放设置"
    );
    let scale = child(effect, "childTnLst")
        .and_then(|list| child(list, "animScale"))
        .context("缺少放大缩小行为")?;
    let by = child(scale, "by").context("缺少放大缩小比例")?;
    let mut edits = Vec::new();
    for (axis, percent) in ["x", "y"].into_iter().zip(percentages) {
        if let Some(percent) = percent {
            let native = (percent * 1000.).round();
            ensure!(
                percent >= 0. && native <= f64::from(i32::MAX),
                "缩放比例超出允许范围"
            );
            super::super::patch_attributes(
                by,
                xml,
                [(axis, Some((native as i32).to_string()))],
                &mut edits,
            )?;
        }
    }
    if let Some(reverse) = auto_reverse {
        patch_auto_reverse(xml, effect, scale, reverse, &mut edits)?;
    }
    apply_effect_patches(xml, edits);
    Ok(())
}

fn set_spin(
    xml: &mut String,
    id: u32,
    degrees: Option<f64>,
    auto_reverse: Option<bool>,
) -> Result<()> {
    ensure!(degrees.is_some() || auto_reverse.is_some(), "缺少旋转设置");
    let doc = Document::parse(xml)?;
    let (_, effect) = animation_node(doc.root_element(), id)?;
    ensure!(
        effect.attribute("presetClass") == Some("emph")
            && effect.attribute("presetID") == Some("8"),
        "此动画不支持旋转设置"
    );
    let rotation = child(effect, "childTnLst")
        .and_then(|list| child(list, "animRot"))
        .context("缺少旋转行为")?;
    let mut edits = Vec::new();
    if let Some(degrees) = degrees {
        let angle = (degrees * 60000.).round();
        ensure!(
            (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&angle),
            "旋转角度超出允许范围"
        );
        super::super::patch_attributes(
            rotation,
            xml,
            [("by", Some((angle as i32).to_string()))],
            &mut edits,
        )?;
    }
    if let Some(reverse) = auto_reverse {
        patch_auto_reverse(xml, effect, rotation, reverse, &mut edits)?;
    }
    apply_effect_patches(xml, edits);
    Ok(())
}

fn patch_auto_reverse(
    xml: &str,
    effect: Node<'_, '_>,
    behavior: Node<'_, '_>,
    enabled: bool,
    edits: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let timing = child(behavior, "cBhvr")
        .and_then(|node| child(node, "cTn"))
        .context("缺少强调动画计时")?;
    let target = if timing.attribute("autoRev").is_some() {
        timing
    } else {
        effect
    };
    super::super::patch_attributes(
        target,
        xml,
        [("autoRev", Some(u8::from(enabled).to_string()))],
        edits,
    )
}

fn set_rewind(xml: &mut String, id: u32, enabled: bool) -> Result<()> {
    let doc = Document::parse(xml)?;
    let root = doc.root_element();
    let (_, effect) = animation_node(root, id)?;
    let behavior = match (
        effect.attribute("presetClass"),
        effect.attribute("presetID"),
    ) {
        (Some("emph"), Some("6")) => "animScale",
        (Some("emph"), Some("1" | "3" | "7")) => "animClr",
        (Some("emph"), Some("8")) => "animRot",
        (Some("path"), _) => "animMotion",
        _ => anyhow::bail!("此动画不支持结束后复位"),
    };
    let timing = child(effect, "childTnLst")
        .and_then(|list| child(list, behavior))
        .and_then(|animation| child(animation, "cBhvr"))
        .and_then(|behavior| child(behavior, "cTn"))
        .context("动画缺少行为计时")?;
    let fill = if enabled { "remove" } else { "hold" };
    let mut edits = Vec::new();
    super::super::patch_attributes(effect, xml, [("fill", Some(fill.to_owned()))], &mut edits)?;
    if !enabled && timing.attribute("fill").is_some_and(|fill| fill != "hold") {
        super::super::patch_attributes(
            timing,
            xml,
            [("fill", Some("hold".to_owned()))],
            &mut edits,
        )?;
    }
    apply_effect_patches(xml, edits);
    Ok(())
}

fn set_repeat(xml: &mut String, id: u32, repeat: ShowAnimationRepeat) -> Result<()> {
    ensure!(
        repeat.count_thousandths.is_none_or(|count| count >= 1000),
        "重复次数须至少为 1"
    );
    ensure!(repeat.duration_ms != Some(0), "重复时长必须大于 0 毫秒");
    ensure!(
        !repeat.indefinite || repeat.count_thousandths.is_none() && repeat.duration_ms.is_none(),
        "连续重复不能与次数或时长同时设置"
    );
    let doc = Document::parse(xml)?;
    let root = doc.root_element();
    let (_, effect) = animation_node(root, id)?;
    let current = read(root)
        .into_iter()
        .flat_map(|step| step.effects)
        .find(|animation| animation.duration_id() == Some(id) && animation.duration_ms > 0)
        .context("此动画没有可重复的播放时长")?;
    if current.repeat == repeat {
        return Ok(());
    }
    let mut candidates = effect.descendants().filter(|node| {
        node.has_tag_name((P, "cTn"))
            && (node.attribute("repeatCount").is_some() || node.attribute("repeatDur").is_some())
    });
    let owner = candidates.next().unwrap_or(effect);
    ensure!(candidates.next().is_none(), "此动画含多个独立重复计时节点");
    let mut edits = Vec::new();
    let count = if repeat.indefinite {
        Some("indefinite".into())
    } else {
        repeat.count_thousandths.map(|count| count.to_string())
    };
    super::super::patch_attributes(
        owner,
        xml,
        [
            ("repeatCount", count),
            ("repeatDur", repeat.duration_ms.map(|time| time.to_string())),
        ],
        &mut edits,
    )?;
    apply_effect_patches(xml, edits);
    Ok(())
}

fn set_speed(xml: &mut String, id: u32, changes: [Option<u32>; 2]) -> Result<()> {
    let doc = Document::parse(xml)?;
    let root = doc.root_element();
    let (_, effect) = animation_node(root, id)?;
    let current = read(root)
        .into_iter()
        .flat_map(|step| step.effects)
        .find(|animation| animation.duration_id() == Some(id) && animation.duration_ms > 0)
        .context("此动画没有可设置的播放时长")?
        .speed;
    let [accel, decel] = changes;
    let total = u64::from(accel.unwrap_or(current.accelerate))
        + u64::from(decel.unwrap_or(current.decelerate));
    ensure!(total <= 100_000, "加速与减速比例之和不能超过 100%");
    let mut nodes = BTreeMap::new();
    for (key, change) in ["accel", "decel"].into_iter().zip(changes) {
        let Some(value) = change else { continue };
        let mut behavior_nodes = effect.descendants().filter(|node| {
            *node != effect && node.has_tag_name((P, "cTn")) && node.attribute(key).is_some()
        });
        let owner = if super::is_compound_preset(effect.attribute("presetClass"), effect.attribute("presetID")) {
            effect
        } else {
            let owner = behavior_nodes.next().unwrap_or(effect);
            ensure!(behavior_nodes.next().is_none(), "此动画含多个独立的速度设置");
            owner
        };
        let (_, attributes) = nodes
            .entry(owner.range().start)
            .or_insert_with(|| (owner, Vec::new()));
        attributes.push((key, Some(value.to_string())));
    }
    let mut edits = Vec::new();
    for (_, (owner, attributes)) in nodes {
        super::super::patch_attributes(owner, xml, attributes, &mut edits)?;
    }
    apply_effect_patches(xml, edits);
    Ok(())
}

fn wrap_effect(effect: Node<'_, '_>, native: String) -> String {
    let mut prefix = "timing".to_string();
    while effect.lookup_namespace_uri(Some(&prefix)).is_some() {
        prefix.push('_');
    }
    let declarations = effect
        .namespaces()
        .filter(|ns| ns.name() != Some("xml"))
        .map(|ns| {
            let name = ns
                .name()
                .map_or_else(|| "xmlns".to_owned(), |prefix| format!("xmlns:{prefix}"));
            format!(r#" {name}="{}""#, super::super::insert::escape(ns.uri()))
        })
        .collect::<String>();
    format!(r#"<{prefix}:par xmlns:{prefix}="{P}"{declarations}>{native}</{prefix}:par>"#)
}

fn copy_effect(xml: &mut String, id: u32, target: u32) -> Result<()> {
    let doc = Document::parse(xml)?;
    let (timing, source) = animation_node(doc.root_element(), id)?;
    let mut next = max_id(Some(timing));
    let origin = source.range();
    let mut markup = xml[origin.clone()].to_owned();
    let mut patches = Vec::new();
    let mut replace = |range: Range<usize>, value: String| {
        patches.push((range.start-origin.start..range.end-origin.start, value));
    };
    let first = next.checked_add(1).context("已用尽动画编号")?;
    replace(source.attribute_node("nodeType").context("缺少触发类型")?.range_value(), "clickEffect".into());
    let mut targets = BTreeSet::new();
    for node in source.descendants() {
        ensure!(!node.has_tag_name((P,"tn")), "含内部引用的动画无法单独复制");
        if node.has_tag_name((P,"cTn")) {
            next = next.checked_add(1).context("已用尽动画编号")?;
            replace(node.attribute_node("id").context("缺少计时编号")?.range_value(), next.to_string());
        }
        if node.has_tag_name((P,"spTgt")) {
            ensure!(!node.children().any(|c| c.is_element()), "仅支持复制整对象动画");
            let attr = node.attribute_node("spid").context("缺少动画对象")?;
            targets.insert(attr.value());
            replace(attr.range_value(), target.to_string());
        }
    }
    ensure!(targets.len() == 1, "无法复制多对象动画");
    apply_effect_patches(&mut markup, patches);
    let wrapper = wrap_effect(source, markup);
    insert_scheduled(xml, next, AnimationStart::SlideClick, wrapper)?;
    register_shape_build(xml, first, target, false)
}

#[test]
fn copied_animation_has_independent_timing_and_target() -> Result<()> {
    let mut xml = slide_xml(&crate::pptx::blank_deck()?, "ppt/slides/slide1.xml", None)?;
    add_animation(&mut xml, 2, ShowAnimationKind::ColorRevealIn)?;
    let id = read(Document::parse(&xml)?.root_element())[0].effects[0].timing_id.unwrap();
    copy_effect(&mut xml, id, 3)?;
    let steps = read(Document::parse(&xml)?.root_element());
    assert_eq!(steps.len(), 2);
    assert_eq!(steps[1].effects[0].target, 3);
    assert_ne!(steps[1].effects[0].timing_id, Some(id));
    assert_eq!(steps[1].effects[0].kind, steps[0].effects[0].kind);
    Ok(())
}

fn reorder_effects(xml: &mut String, order: &[u32]) -> Result<()> {
    let doc = Document::parse(xml)?;
    let root = doc.root_element();
    let timing = child(root, "timing").context("缺少动画时间线")?;
    let steps = read(root);
    let ids: BTreeSet<_> = order.iter().copied().collect();
    ensure!(!ids.is_empty() && ids.len() == order.len(), "动画顺序重复或为空");
    let mut slots = Vec::new();
    let mut trigger = None;
    for step in &steps {
        for effect in &step.effects {
            if let Some(id) = effect.timing_id.filter(|id| ids.contains(id)) {
                ensure!(*trigger.get_or_insert(step.trigger) == step.trigger, "请在同一触发器内排序");
                slots.push(id);
            }
        }
    }
    ensure!(slots.len() == order.len(), "动画列表已变化");
    let mapping: BTreeMap<_, _> = slots.iter().copied().zip(order.iter().copied()).collect();
    let nodes: BTreeMap<_, _> = timing.descendants()
        .filter(|n| n.has_tag_name((P, "cTn")) && n.has_attribute("presetID"))
        .filter_map(|n| Some((n.attribute("id")?.parse::<u32>().ok()?, n)))
        .collect();
    ensure!(ids.iter().all(|id| nodes.contains_key(id)), "动画标识无效");
    let mut edits = Vec::new();
    for (&old, &new) in &mapping {
        if old == new { continue; }
        let (slot, effect) = (nodes[&old], nodes[&new]);
        let parent = slot.parent().context("动画缺少父节点")?;
        let mut declarations = String::new();
        for ns in effect.namespaces() {
            if parent.lookup_namespace_uri(ns.name()) == Some(ns.uri()) { continue; }
            let name = ns.name().map_or("xmlns".to_owned(), |p| format!("xmlns:{p}"));
            let tag = &xml[effect.range().start..effect.range().start + xml[effect.range()].find('>').unwrap()];
            if !tag.contains(&format!(" {name}=")) {
                declarations.push_str(&format!(r#" {name}="{}""#, super::super::insert::escape(ns.uri())));
            }
        }
        let origin = effect.range();
        let mut markup = xml[origin.clone()].to_owned();
        let kind = effect.attribute_node("nodeType").context("缺少动画类型")?.range_value();
        markup.replace_range(kind.start - origin.start..kind.end - origin.start,
            slot.attribute("nodeType").context("缺少动画类型")?);
        markup.insert_str(markup.find('>').context("无效的动画节点")?, &declarations);
        edits.push((slot.range(), markup));
    }
    for link in timing.descendants().filter(|n| n.has_tag_name((P, "tn"))) {
        let Some(attr) = link.attribute_node("val") else { continue };
        let Some(new) = attr.value().parse::<u32>().ok().and_then(|id| mapping.get(&id)) else { continue };
        ensure!(!edits.iter().any(|(range, _)| range.contains(&link.range().start)),
            "动画内部存在计时引用，无法安全排序");
        edits.push((attr.range_value(), new.to_string()));
    }
    apply_effect_patches(xml, edits);
    let updated = Document::parse(xml)?;
    let actual: Vec<_> = read(updated.root_element()).into_iter()
        .flat_map(|step| step.effects).filter_map(|effect| effect.timing_id)
        .filter(|id| ids.contains(id)).collect();
    ensure!(actual == order, "无法保留此页原生计时关系");
    Ok(())
}

#[test]
fn reorder_keeps_relative_slots_and_trigger_boundaries() -> Result<()> {
    let mut xml = slide_xml(&crate::pptx::blank_deck()?, "ppt/slides/slide1.xml", None)?;
    for target in 2..=4 { add_animation(&mut xml, target, ShowAnimationKind::FadeIn)?; }
    let ids: Vec<_> = read(Document::parse(&xml)?.root_element()).into_iter()
        .flat_map(|step| step.effects).filter_map(|effect| effect.timing_id).collect();
    change_trigger(&mut xml, ids[1], AnimationStart::Relative(AnimationReference {
        timing_id: ids[0], after_end: true,
    }))?;
    reorder_effects(&mut xml, &[ids[2], ids[0], ids[1]])?;
    let steps = read(Document::parse(&xml)?.root_element());
    assert_eq!(steps[0].effects[1].relative.unwrap().timing_id, ids[2]);
    assert_eq!(steps[0].effects[0].target, 4);
    change_trigger(&mut xml, ids[1], AnimationStart::ObjectClick(4))?;
    assert!(reorder_effects(&mut xml, &[ids[1], ids[2]]).is_err());
    Ok(())
}

fn move_click_step(xml: &mut String, id: u32, direction: StepDirection) -> Result<()> {
    let doc = Document::parse(xml)?;
    let (_, effect) = animation_node(doc.root_element(), id)?;
    let branch = effect
        .ancestors()
        .find(|node| {
            node.parent().is_some_and(|list| {
                list.has_tag_name((P, "childTnLst"))
                    && list.parent().is_some_and(|main| {
                        main.has_tag_name((P, "cTn"))
                            && main.attribute("nodeType") == Some("mainSeq")
                    })
            })
        })
        .filter(|node| child(*node, "cTn").is_some_and(is_click_group))
        .context("此动画不属于顺序点击播放步骤")?;
    let sibling = click_step_neighbor(branch, direction)?;
    let mut ranges = [branch.range(), sibling.range()];
    ranges.sort_by_key(|range| range.start);
    let [left, right] = ranges;
    let left_xml = xml[left.clone()].to_owned();
    let right_xml = xml[right.clone()].to_owned();
    xml.replace_range(right, &left_xml);
    xml.replace_range(left, &right_xml);
    Ok(())
}

pub(super) fn click_step_neighbor<'a, 'i>(
    branch: Node<'a, 'i>,
    direction: StepDirection,
) -> Result<Node<'a, 'i>> {
    let sibling = match direction {
        StepDirection::Earlier => branch.prev_siblings().skip(1).find(Node::is_element),
        StepDirection::Later => branch.next_siblings().skip(1).find(Node::is_element),
    }
    .filter(|node| {
        child(*node, "cTn")
            .is_some_and(|group| is_click_group(group) && !effects_with_offset(group, 0).is_empty())
    })
    .context("相邻步骤无法交换")?;

    for (from, to) in [(branch, sibling), (sibling, branch)] {
        let ids: BTreeSet<_> = to
            .descendants()
            .filter(|node| node.has_tag_name((P, "cTn")))
            .filter_map(|node| node.attribute("id"))
            .collect();
        ensure!(
            !from.descendants().any(|node| {
                node.has_tag_name((P, "tn"))
                    && node.attribute("val").is_some_and(|id| ids.contains(id))
            }),
            "相邻步骤存在互相引用，无法交换"
        );
    }
    Ok(sibling)
}

fn change_trigger(xml: &mut String, id: u32, start: AnimationStart) -> Result<()> {
    let doc = Document::parse(xml)?;
    let (timing, effect) = animation_node(doc.root_element(), id)?;
    let max = max_id(Some(timing));
    let removal = removal_range(timing, effect)?;
    let origin = effect.range();
    let mut native = xml[origin.clone()].to_string();
    let kind = effect
        .attribute_node("nodeType")
        .context("缺少动画类型")?
        .range_value();
    native.replace_range(
        kind.start - origin.start..kind.end - origin.start,
        match start {
            AnimationStart::Relative(AnimationReference {
                after_end: true, ..
            }) => "afterEffect",
            AnimationStart::Relative(_) | AnimationStart::SlideOpen => "withEffect",
            _ => "clickEffect",
        },
    );
    let effect = wrap_effect(effect, native);
    xml.replace_range(removal, "");
    insert_scheduled(xml, max, start, effect)
}

fn animation_node<'a, 'i>(slide: Node<'a, 'i>, id: u32) -> Result<(Node<'a, 'i>, Node<'a, 'i>)> {
    ensure!(
        read(slide).iter().any(|step| step
            .effects
            .iter()
            .any(|effect| effect.timing_id == Some(id))),
        "找不到可删除的动画"
    );
    let timing = child(slide, "timing").context("缺少放映时间线")?;
    let id = id.to_string();
    let mut candidates = timing
        .descendants()
        .filter(|node| node.has_tag_name((P, "cTn")) && node.attribute("id") == Some(id.as_str()));
    let effect = candidates.next().context("找不到原生动画")?;
    ensure!(candidates.next().is_none(), "动画标识重复");
    Ok((timing, effect))
}

fn removal_range(timing: Node<'_, '_>, effect: Node<'_, '_>) -> Result<Range<usize>> {
    let mut branch = effect
        .parent()
        .filter(|node| node.has_tag_name((P, "par")))
        .context("此动画的原生结构不支持删除")?;
    while let Some(list) = branch
        .parent()
        .filter(|node| node.has_tag_name((P, "childTnLst")))
    {
        if list.children().filter(Node::is_element).count() != 1 {
            break;
        }
        let Some(container) = list.parent().filter(|node| node.has_tag_name((P, "cTn"))) else {
            break;
        };
        let Some(wrapper) = container
            .parent()
            .filter(|node| node.has_tag_name((P, "par")) || node.has_tag_name((P, "seq")))
        else {
            break;
        };
        if matches!(container.attribute("nodeType"), Some("mainSeq" | "tmRoot"))
            || child(container, "subTnLst").is_some()
        {
            break;
        }
        branch = wrapper;
    }
    let ids: BTreeSet<_> = branch
        .descendants()
        .filter(|node| node.has_tag_name((P, "cTn")))
        .filter_map(|node| node.attribute("id"))
        .collect();
    let range = branch.range();
    ensure!(
        !timing.descendants().any(|node| node.has_tag_name((P, "tn"))
            && !range.contains(&node.range().start)
            && node.attribute("val").is_some_and(|id| ids.contains(id))),
        "此动画被其他计时引用"
    );
    Ok(range)
}

#[cfg(test)]
#[test]
fn adds_to_existing_timeline_and_preserves_referenced_effects() -> Result<()> {
    let audio = r#"<p:audio><p:cMediaNode><p:cTn id="6"/><p:tgtEl><p:spTgt spid="8"/></p:tgtEl></p:cMediaNode></p:audio>"#;
    let mut xml = format!(
        r#"<p:sld xmlns:p="{P}"><p:timing><p:tnLst><p:par><p:cTn id="1" nodeType="tmRoot"><p:childTnLst>{audio}</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing></p:sld>"#
    );
    add_animation(&mut xml, 2, ShowAnimationKind::FadeIn)?;
    add_animation(&mut xml, 3, ShowAnimationKind::Disappear)?;
    let doc = Document::parse(&xml)?;
    let effects = read(doc.root_element());
    let target = effects[0].effects[0].timing_id.unwrap();
    let retained = effects[1].effects[0].timing_id.unwrap();
    assert!(xml.contains(audio));
    let reference = format!(
        r#"<p:stCondLst><p:cond evt="onEnd" delay="0"><p:tn val="{target}"/></p:cond></p:stCondLst>"#
    );
    let mut linked = xml.replace(
        r#"<p:cTn id="6"/>"#,
        &format!(r#"<p:cTn id="6">{reference}</p:cTn>"#),
    );
    assert!(remove_animation(&mut linked, target).is_err());
    assert!(change_trigger(&mut linked, target, AnimationStart::SlideOpen).is_err());
    remove_animation(&mut xml, target)?;
    let doc = Document::parse(&xml)?;
    let remaining = read(doc.root_element());
    assert_eq!(remaining.len(), 1);
    assert_eq!(remaining[0].effects[0].timing_id, Some(retained));
    assert!(xml.contains(audio));
    Ok(())
}

#[cfg(test)]
#[test]
fn color_emphasis_resolves_theme_preserves_markup_and_rewinds() -> Result<()> {
    let source = crate::pptx::blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    let (native, steps) = edit_structure(&source, slide, None, StructureChange::Add {
        target: 2,
        effect: ShowAnimationKind::FontColor,
    })?;
    let effect = &steps[0].effects[0];
    assert_eq!(effect.kind, ShowAnimationKind::FontColor);
    assert_eq!(effect.duration_ms, 2000);
    let original = effect.color_emphasis.as_ref().unwrap();
    assert!(original.hold);
    assert!(original.color.as_deref().is_some_and(|value| value.starts_with('#')));
    assert!(native.contains("val=\"accent2\""));
    let (edited, steps) = edit_structure(&source, slide, Some(&native), StructureChange::Rewind {
        animation: effect.timing_id.unwrap(),
        enabled: true,
    })?;
    assert!(!steps[0].effects[0].color_emphasis.as_ref().unwrap().hold);
    assert!(edited.contains("val=\"accent2\""));
    let explicit = edited.replace("schemeClr", "srgbClr").replace("accent2", "6B31D2");
    let reopened = restore_structure(&source, slide, Some(&explicit))?;
    assert_eq!(reopened[0].effects[0].color_emphasis.as_ref().unwrap().color.as_deref(), Some("#6B31D2"));
    Ok(())
}

#[test]
fn shape_colors_retime_each_native_track_and_keep_theme_references() -> Result<()> {
    use ShowAnimationKind::{FillColor, LineColor};
    let source = crate::pptx::blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    for (kind, tracks, property) in [(FillColor, 3, "fillcolor"), (LineColor, 2, "stroke.color")] {
        let (native, steps) = edit_structure(&source, slide, None, StructureChange::Add { target: 2, effect: kind })?;
        let effect = &steps[0].effects[0];
        assert_eq!(effect.kind, kind);
        assert_eq!(effect.color_emphasis.as_ref().unwrap().color.as_deref(), Some("#008576"));
        assert!(native.contains(&format!("<p:attrName>{property}</p:attrName>")));
        let mut xml = slide_xml(&source, slide, Some(&native))?;
        let settings = serde_json::json!({effect.timing_id.unwrap().to_string(): {"durationMs":800}});
        let doc = Document::parse(&xml)?;
        let mut spans = Vec::new();
        super::patch_timing(doc.root_element(), &xml, &settings.to_string(), &mut spans)?;
        assert_eq!(spans.len(), tracks);
        apply_effect_patches(&mut xml, spans);
        assert_eq!(xml.matches("dur=\"800\"").count(), tracks);
        assert!(xml.contains("val=\"accent2\""));
    }
    Ok(())
}

#[test]
fn transparency_round_trips_native_opacity() -> Result<()> {
    use ShowAnimationKind::Transparency;
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, Transparency)?;
    for (markup, opacity) in [(xml.clone(), 0.5), (xml.replace("0.5", "0.25"), 0.25)] {
        let doc = Document::parse(&markup)?;
        let steps = super::read(doc.root_element());
        let animation = &steps[0].effects[0];
        assert_eq!(animation.kind, Transparency);
        assert_eq!(animation.target, 2);
        assert_eq!(animation.duration_ms, 0);
        assert_eq!(animation.opacity, Some(opacity));
    }
    Ok(())
}

#[test]
fn compound_entrances_round_trip_and_rescale_delayed_tracks() -> Result<()> {
    use ShowAnimationKind::*;
    let source = crate::pptx::blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    for (effect, duration, delayed) in [(BounceIn, 2000, 1834), (FloatIn, 1000, 800)] {
        let (native, steps) = edit_structure(&source, slide, None,
            StructureChange::Add { target: 2, effect })?;
        let tree = Document::parse(&native)?;
        let mut ids = BTreeSet::new();
        assert!(tree.descendants().filter(|node| node.has_tag_name((P, "cTn")))
            .all(|node| ids.insert(node.attribute("id").unwrap())));
        let entry = &steps[0].effects[0];
        assert_eq!(entry.kind, effect);
        assert_eq!(entry.duration_ms, duration);
        let mut xml = slide_xml(&source, slide, Some(&native))?;
        let settings = serde_json::json!({entry.timing_id.unwrap().to_string(): {"durationMs":duration / 2}});
        let doc = Document::parse(&xml)?;
        let mut spans = Vec::new();
        super::patch_timing(doc.root_element(), &xml, &settings.to_string(), &mut spans)?;
        spans.sort_unstable_by_key(|(range, _)| std::cmp::Reverse(range.start));
        for (range, replacement) in spans { xml.replace_range(range, &replacement); }
        assert!(xml.contains(&format!(r#"delay="{}""#, delayed / 2)));
        let reopened = Document::parse(&xml)?;
        let result = read(reopened.root_element());
        assert_eq!(result[0].effects[0].kind, effect);
        assert_eq!(result[0].effects[0].duration_ms, duration / 2);
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn paired_vertical_fades_round_trip_and_resize_every_timing_track() -> Result<()> {
    use ShowAnimationKind::*;
    let source = crate::pptx::blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    for (effect, preset, class) in [
        (AscendIn, "42", "entr"),
        (AscendOut, "42", "exit"),
        (DescendIn, "47", "entr"),
        (DescendOut, "47", "exit"),
    ] {
        let (native, steps) = edit_structure(
            &source,
            slide,
            None,
            StructureChange::Add { target: 2, effect },
        )?;
        assert_eq!(steps[0].effects[0].kind, effect);
        let doc = Document::parse(&native)?;
        let node = doc.descendants().find(|node| node.attribute("presetID") == Some(preset)).unwrap();
        assert_eq!(node.attribute("presetClass"), Some(class));
        assert_eq!(native.matches(r#"dur="1000""#).count(), 3);
        let mut xml = slide_xml(&source, slide, Some(&native))?;
        let settings = BTreeMap::from([(
            steps[0].effects[0].timing_id.unwrap(),
            crate::document::AnimationTiming { duration_ms: Some(1250), delay_ms: None },
        )]);
        let mut spans = Vec::new();
        let root = Document::parse(&xml)?;
        super::patch_timing(root.root_element(), &xml, &serde_json::to_string(&settings)?, &mut spans)?;
        spans.sort_unstable_by_key(|(range, _)| std::cmp::Reverse(range.start));
        for (range, replacement) in spans {
            xml.replace_range(range, &replacement);
        }
        assert_eq!(xml.matches(r#"dur="1250""#).count(), 3);
        let doc = Document::parse(&xml)?;
        let reopened = read(doc.root_element());
        assert_eq!(reopened[0].effects[0].duration_ms, 1250);
        assert_eq!(reopened[0].effects[0].kind, effect);
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn all_powerpoint_motion_presets_reopen_with_native_id_path_and_timing() -> Result<()> {
    let source = crate::pptx::blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    let presets = motion_presets();
    assert_eq!(presets.len(), 64);
    for (index, preset) in presets.iter().enumerate() {
        assert_eq!(usize::try_from(preset.id)?, index + 1);
        let (native, steps) = edit_structure(
            &source, slide, None,
            StructureChange::AddMany { targets: vec![2], effect: ShowAnimationKind::MotionPath, motion_preset: Some(preset.id) },
        )?;
        let effect = &steps[0].effects[0];
        let reopened = restore_structure(&source, slide, Some(&native))?;
        let path = reopened[0].effects[0].motion_path.as_ref().unwrap();
        assert_eq!(path.preset_id, Some(preset.id));
        assert_eq!(Some(&path.commands), super::motion_commands(&preset.path).as_ref());
        assert_eq!(effect.duration_ms, 2000);
        assert!(reopened[0].on_click);
        let next = &presets[(index + 1) % presets.len()];
        let (changed, _) = edit_structure(
            &source, slide, Some(&native),
            StructureChange::ReplaceEffect {
                animation: effect.timing_id.unwrap(),
                effect: ShowAnimationKind::MotionPath,
                motion_preset: Some(next.id),
            },
        )?;
        let replaced = restore_structure(&source, slide, Some(&changed))?;
        assert_eq!(replaced.len(), 1);
        let updated = &replaced[0].effects[0];
        assert_eq!(updated.timing_id, effect.timing_id);
        let path = updated.motion_path.as_ref().unwrap();
        assert_eq!(path.preset_id, Some(next.id));
        assert_eq!(Some(&path.commands), super::motion_commands(&next.path).as_ref());
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn adding_multiple_targets_keeps_prior_steps_and_appends_in_selection_order() -> Result<()> {
    let source = crate::pptx::blank_deck()?;
    let (native, first) = edit_structure(
        &source,
        "ppt/slides/slide1.xml",
        Some(""),
        StructureChange::Add {
            target: 2,
            effect: ShowAnimationKind::Appear,
        },
    )?;
    let (_, steps) = edit_structure(
        &source,
        "ppt/slides/slide1.xml",
        Some(&native),
        StructureChange::AddMany {
            targets: vec![9, 3, 2],
            effect: ShowAnimationKind::FadeIn,
            motion_preset: None,
        },
    )?;
    let effects = steps.iter().flat_map(|step| &step.effects).collect::<Vec<_>>();
    assert_eq!(effects[0].timing_id, first[0].effects[0].timing_id);
    assert_eq!(
        effects.iter().map(|effect| effect.target).collect::<Vec<_>>(),
        vec![2, 9, 3, 2],
    );
    assert!(steps.iter().all(|step| step.on_click));
    Ok(())
}

#[cfg(test)]
#[test]
fn appending_to_a_native_shape_build_allocates_each_effect_group() -> Result<()> {
    let source = crate::pptx::blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    let (native, _) = edit_structure(&source, slide, None, StructureChange::Add {
        target: 2, effect: ShowAnimationKind::Appear,
    })?;
    let native = native.replace("</p:timing>",
        r#"<p:bldLst><p:bldP spid="2" grpId="0" animBg="1"/></p:bldLst></p:timing>"#);
    let (native, _) = edit_structure(&source, slide, Some(&native), StructureChange::AddMany {
        targets: vec![2], effect: ShowAnimationKind::SpiralIn, motion_preset: None,
    })?;
    let (native, steps) = edit_structure(&source, slide, Some(&native), StructureChange::Add {
        target: 2, effect: ShowAnimationKind::VerticalGrow,
    })?;
    let xml = slide_xml(&source, slide, Some(&native))?;
    let doc = Document::parse(&xml)?;
    let timing = child(doc.root_element(), "timing").unwrap();
    let builds: Vec<_> = child(timing, "bldLst").unwrap().children().filter(Node::is_element)
        .map(|build| build.attribute("grpId").unwrap()).collect();
    let groups: Vec<_> = timing.descendants().filter(|node| node.attribute("presetID").is_some())
        .map(|effect| effect.attribute("grpId").unwrap()).collect();
    assert_eq!(steps.len(), 3);
    assert_eq!(builds, vec!["0", "1", "2"]);
    assert_eq!(groups, builds);
    Ok(())
}

#[test]
fn replacement_resets_iteration_and_preset_speed() -> Result<()> {
    use ShowAnimationKind::*;
    let mut xml = slide_xml(&crate::pptx::blank_deck()?, "ppt/slides/slide1.xml", None)?;
    add_animation(&mut xml, 2, FadeIn)?;
    let id = Document::parse(&xml)?.descendants().find(|n| n.has_attribute("presetID"))
        .unwrap().attribute("id").unwrap().parse()?;
    for kind in [ColorRevealIn, SpinnerIn, GlideIn, FadeIn] {
        replace_effect(&mut xml, id, kind, None)?;
        let doc = Document::parse(&xml)?;
        let (_, node) = animation_node(doc.root_element(), id)?;
        assert_eq!(child(node, "iterate").is_some(), kind == ColorRevealIn);
        assert_eq!(node.attribute("decel"), (kind == SpinnerIn).then_some("100000"));
        assert_eq!(node.attribute("accel"), (kind == GlideIn).then_some("100000"));
    }
    Ok(())
}

#[test]
fn removing_an_effect_preserves_shared_build_until_last_reference() -> Result<()> {
    let mut xml = slide_xml(&crate::pptx::blank_deck()?, "ppt/slides/slide1.xml", None)?;
    for _ in 0..2 {
        add_animation(&mut xml, 2, ShowAnimationKind::Appear)?;
    }
    xml = xml.replace("</p:timing>",
        r#"<p:bldLst><p:bldP spid="2" grpId="0" animBg="1"/></p:bldLst></p:timing>"#);
    let ids: Vec<u32> = Document::parse(&xml)?.descendants().filter(|n| n.has_attribute("presetID"))
        .map(|n| n.attribute("id").unwrap().parse().unwrap()).collect();
    remove_animation(&mut xml, ids[0])?;
    assert!(xml.contains("<p:bldP "));
    remove_animation(&mut xml, ids[1])?;
    assert!(!xml.contains("bldLst"));
    Ok(())
}

#[test]
fn trajectory_presets_keep_phase_tracks_and_unique_ids_when_retimed() -> Result<()> {
    use ShowAnimationKind::*;
    let source = crate::pptx::blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    let kinds = [
        CreditsIn, CreditsOut, EaseIn, EaseOut, RiseIn, RiseOut,
        CenterRevolveIn, CenterRevolveOut, ArcIn, ArcOut, ExpandIn, ExpandOut,
        GrowAndTurnIn, GrowAndTurnOut, PinwheelIn, PinwheelOut, SpinnerIn, SpinnerOut,
        StretchyIn, StretchyOut, FadedZoomIn, FadedZoomOut, GlideIn, GlideOut, FoldIn, FoldOut,
        ThinLineIn, ThinLineOut, WhipIn, WhipOut, SlingIn, SlingOut,
        ZipIn, ZipOut, ArcUpIn, ArcUpOut, BoomerangIn, BoomerangOut, SwingIn, SwingOut, FlipIn, FlipOut, LightSpeedIn, LightSpeedOut,
        FlashOnceIn, FlashOnceOut, SpiralIn, SpiralOut, RandomEffectIn, RandomEffectOut, ColorRevealIn, ColorRevealOut, FloatOut, BounceOut,
    ];
    let mut native = None;
    let mut settings = serde_json::Map::new();
    for kind in kinds {
        let (next, steps) = edit_structure(&source, slide, native.as_deref(), StructureChange::Add { target: 2, effect: kind })?;
        let animation = &steps.last().unwrap().effects[0];
        assert_eq!(animation.kind, kind);
        let default_duration = match kind {
            CreditsIn | CreditsOut => 15_000,
            RandomEffectIn | RandomEffectOut => 1,
            ColorRevealIn | ColorRevealOut => 80,
            PinwheelIn | PinwheelOut | ZipIn | ZipOut | BounceOut => 2000,
            SpinnerIn | SpinnerOut | FadedZoomIn | FadedZoomOut |
            GlideIn | GlideOut | FoldIn | FoldOut | ThinLineIn | ThinLineOut | WhipIn | WhipOut => 500,
            _ => 1000,
        };
        assert_eq!(animation.duration_ms, default_duration);
        if matches!(kind, RandomEffectIn | RandomEffectOut) {
            assert_eq!(animation.playback_duration_ms(), 500);
        }
        if kind == SpinnerIn || kind == GlideOut { assert_eq!(animation.speed.decelerate, 100_000); }
        if kind == SpinnerOut || kind == GlideIn { assert_eq!(animation.speed.accelerate, 100_000); }
        if !matches!(kind, FlashOnceIn | FlashOnceOut | RandomEffectIn | RandomEffectOut | ColorRevealIn | ColorRevealOut) {
            assert!(!animation.trajectory.is_empty());
        }
        settings.insert(animation.timing_id.unwrap().to_string(), serde_json::json!({"durationMs":1250}));
        native = Some(next);
    }
    let mut xml = slide_xml(&source, slide, native.as_deref())?;
    let doc = Document::parse(&xml)?;
    let mut ids = BTreeSet::new();
    assert!(doc.descendants().filter(|node| node.has_tag_name((P, "cTn")))
        .all(|node| ids.insert(node.attribute("id").unwrap())));
    let mut edits = Vec::new();
    super::patch_timing(doc.root_element(), &xml, &serde_json::to_string(&settings)?, &mut edits)?;
    apply_effect_patches(&mut xml, edits);
    let doc = Document::parse(&xml)?;
    let reopened = read(doc.root_element());
    assert_eq!(reopened.len(), kinds.len());
    for (step, kind) in reopened.iter().zip(kinds) {
        let effect = &step.effects[0];
        assert_eq!((effect.kind, effect.duration_ms), (kind, 1250));
        if matches!(kind, RiseIn | RiseOut | ArcIn | ArcOut) {
            assert!(effect.trajectory.iter().any(|track| track.offset > 0.0 && track.span < 1.0));
        }
    }
    assert_eq!(xml.matches("delay=\"1249\"").count(), kinds.len() / 2 + 1);
    Ok(())
}

#[test]
fn stretch_and_swivel_retime_every_native_track() -> Result<()> {
    use AnimationDirection::*;
    use ShowAnimationKind::*;
    let source = crate::pptx::blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    for (kind, duration) in [
        (StretchIn, 500), (StretchOut, 500), (SwivelIn, 5000), (SwivelOut, 5000),
        (FadedSwivelIn, 2000), (FadedSwivelOut, 2000),
    ] {
        let (native, steps) = edit_structure(&source, slide, None, StructureChange::Add { target: 2, effect: kind })?;
        let first = &steps[0].effects[0];
        assert_eq!((first.kind, first.duration_ms), (kind, duration));
        let id = first.timing_id.unwrap();
        let mut xml = slide_xml(&source, slide, Some(&native))?;
        let mut count = if matches!(kind, FadedSwivelIn | FadedSwivelOut) { 3 } else { 2 };
        if matches!(kind, StretchIn | StretchOut) {
            assert_eq!(first.stretch_edge, Some([0, 0]));
            for direction in [Top, Right, Bottom, Left, Horizontal, Bottom] {
                set_effect_direction(&mut xml, id, direction)?;
                let doc = Document::parse(&xml)?;
                let model = &read(doc.root_element())[0].effects[0];
                assert_eq!(model.timing_id, Some(id));
                assert_eq!(model.stretch_edge, direction.edge().or(Some([0, 0])));
            }
            count = 4;
        }
        let settings = serde_json::json!({id.to_string(): {"durationMs":1250}});
        let doc = Document::parse(&xml)?;
        let mut edits = Vec::new();
        super::patch_timing(doc.root_element(), &xml, &settings.to_string(), &mut edits)?;
        apply_effect_patches(&mut xml, edits);
        assert_eq!(xml.matches("dur=\"1250\"").count(), count);
        if matches!(kind, StretchOut | SwivelOut | FadedSwivelOut) {
            assert!(xml.contains("delay=\"1249\""));
        }
    }
    Ok(())
}

#[test]
fn crawl_and_peek_keep_direction_timing_and_visibility_on_all_sides() -> Result<()> {
    use AnimationDirection::*;
    use ShowAnimationKind::*;
    let source = crate::pptx::blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    for kind in [CrawlIn, CrawlOut, PeekIn, PeekOut] {
        let (native, steps) = edit_structure(&source, slide, None, StructureChange::Add { target: 2, effect: kind })?;
        let first = &steps[0].effects[0];
        let duration = if matches!(kind, CrawlIn | CrawlOut) { 5000 } else { 500 };
        assert_eq!(first.duration_ms, duration);
        assert_eq!(first.fly_edge, Some([0, 1]));
        let id = first.timing_id.unwrap();
        for direction in [Top, Right, Bottom, Left, TopLeft, TopRight, BottomRight, BottomLeft] {
            let changed = edit_structure(&source, slide, Some(&native), StructureChange::Direction {
                animation: id,
                direction,
            });
            if matches!(kind, PeekIn | PeekOut) && matches!(direction, TopLeft | TopRight | BottomRight | BottomLeft) {
                assert!(changed.is_err());
                continue;
            }
            let (changed, steps) = changed?;
            let motion = &steps[0].effects[0];
            assert_eq!((motion.kind, motion.timing_id, motion.fly_edge), (kind, Some(id), direction.edge()));
            let mut xml = slide_xml(&source, slide, Some(&changed))?;
            let settings = serde_json::json!({id.to_string(): {"durationMs":1234}});
            let doc = Document::parse(&xml)?;
            let mut edits = Vec::new();
            super::patch_timing(doc.root_element(), &xml, &settings.to_string(), &mut edits)?;
            apply_effect_patches(&mut xml, edits);
            assert_eq!(xml.matches("dur=\"1234\"").count(), 2);
            assert_eq!(read(Document::parse(&xml)?.root_element())[0].effects[0].duration_ms, 1234);
            if matches!(kind, CrawlOut | PeekOut) {
                assert!(xml.contains("delay=\"1233\""));
            }
        }
    }
    Ok(())
}

#[test]
fn moving_click_steps_preserves_internal_timing_and_rejects_cross_step_references() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    for target in [2, 3, 4] {
        add_animation(&mut xml, target, ShowAnimationKind::FadeIn)?;
    }
    let read_steps = |xml: &str| -> Result<Vec<ShowAnimationStep>> {
        Ok(read(Document::parse(xml)?.root_element()))
    };
    let steps = read_steps(&xml)?;
    let first = steps[0].effects[0].timing_id.unwrap();
    let follows = steps[1].effects[0].timing_id.unwrap();
    let last = steps[2].effects[0].timing_id.unwrap();
    change_trigger(
        &mut xml,
        follows,
        AnimationStart::Relative(AnimationReference {
            timing_id: first,
            after_end: true,
        }),
    )?;
    let before = xml.clone();
    let mut steps = read_steps(&xml)?;
    assert_eq!(steps[0].effects[1].timing_id, Some(follows));
    assert!(!steps[0].can_move_earlier && steps[0].can_move_later);
    assert!(steps[1].can_move_earlier && !steps[1].can_move_later);
    move_click_step(&mut xml, follows, StepDirection::Later)?;
    for step in &mut steps {
        std::mem::swap(&mut step.can_move_earlier, &mut step.can_move_later);
    }
    assert_eq!(read_steps(&xml)?, [steps[1].clone(), steps[0].clone()]);
    move_click_step(&mut xml, first, StepDirection::Earlier)?;
    assert_eq!(xml, before);
    assert!(move_click_step(&mut xml, first, StepDirection::Earlier).is_err());
    let doc = Document::parse(&xml)?;
    let (_, effect) = animation_node(doc.root_element(), last)?;
    let at = child(effect, "childTnLst").unwrap().range().start;
    xml.insert_str(at, &format!(r#"<p:endCondLst><p:cond evt="onEnd" delay="0"><p:tn val="{first}"/></p:cond></p:endCondLst>"#));
    let linked = xml.clone();
    let steps = read_steps(&linked)?;
    assert!(!steps[0].can_move_later && !steps[1].can_move_earlier);
    assert!(
        move_click_step(&mut xml, first, StepDirection::Later)
            .unwrap_err()
            .to_string()
            .contains("引用")
    );
    assert_eq!(xml, linked);
    Ok(())
}

#[cfg(test)]
#[test]
fn editing_direction_preserves_timing_ids_and_completes_single_axis_fly() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, ShowAnimationKind::FlyIn)?;
    add_animation(&mut xml, 3, ShowAnimationKind::WipeOut)?;
    let document = Document::parse(&xml)?;
    let steps = read(document.root_element());
    let fly = steps[0].effects[0].timing_id.unwrap();
    let wipe = steps[1].effects[0].timing_id.unwrap();
    let (_, effect) = animation_node(document.root_element(), fly)?;
    let behaviors = child(effect, "childTnLst").unwrap();
    let axes = behaviors
        .children()
        .filter(|node| node.has_tag_name((P, "anim")))
        .collect::<Vec<_>>();
    let first_time = child(child(axes[0], "cBhvr").unwrap(), "cTn").unwrap();
    let id = first_time.attribute("id").unwrap().to_owned();
    let missing = axes[1].range();
    xml.replace_range(missing, "");
    set_effect_direction(&mut xml, fly, AnimationDirection::BottomRight)?;
    set_effect_direction(&mut xml, wipe, AnimationDirection::Top)?;
    let document = Document::parse(&xml)?;
    let steps = read(document.root_element());
    assert_eq!(steps[0].effects[0].fly_edge, Some([1, 1]));
    assert_eq!(steps[0].effects[0].timing_id, Some(fly));
    assert_eq!(
        steps[1].effects[0].wipe_direction,
        Some(crate::document::ShowWipeDirection::Up)
    );
    let (_, effect) = animation_node(document.root_element(), fly)?;
    assert_eq!(effect.attribute("presetSubtype"), Some("6"));
    assert_eq!(
        effect
            .descendants()
            .filter(|node| node.attribute("id") == Some(&id))
            .count(),
        1
    );
    let (_, effect) = animation_node(document.root_element(), wipe)?;
    assert_eq!(effect.attribute("presetSubtype"), Some("4"));
    let before = xml.clone();
    assert!(set_effect_direction(&mut xml, wipe, AnimationDirection::TopLeft).is_err());
    assert_eq!(xml, before);
    Ok(())
}

#[cfg(test)]
#[test]
fn mask_effects_write_native_variants() -> Result<()> {
    use AnimationDirection::*;
    use ShowAnimationKind::*;
    let cases = [
        (DissolveIn, None, "dissolve", "0"),
        (DissolveOut, None, "dissolve", "0"),
        (
            RandomBarsIn,
            Some(Horizontal),
            "randombar(horizontal)",
            "10",
        ),
        (RandomBarsOut, Some(Vertical), "randombar(vertical)", "5"),
        (StripsIn, Some(TopLeft), "strips(upLeft)", "9"),
        (StripsIn, Some(TopRight), "strips(upRight)", "3"),
        (StripsOut, Some(BottomLeft), "strips(downLeft)", "12"),
        (StripsOut, Some(BottomRight), "strips(downRight)", "6"),
        (PlusIn, Some(Inward), "plus(in)", "16"),
        (PlusOut, Some(Outward), "plus(out)", "32"),
        (WedgeIn, None, "wedge", "0"),
        (WedgeOut, None, "wedge", "0"),
        (WheelIn, Some(Wheel1), "wheel(1)", "1"),
        (WheelIn, Some(Wheel2), "wheel(2)", "2"),
        (WheelIn, Some(Wheel3), "wheel(3)", "3"),
        (WheelOut, Some(Wheel4), "wheel(4)", "4"),
        (WheelOut, Some(Wheel8), "wheel(8)", "8"),
    ];
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    for (kind, direction, filter, subtype) in cases {
        add_animation(&mut xml, 2, kind)?;
        let doc = Document::parse(&xml)?;
        let id = read(doc.root_element()).last().unwrap().effects[0]
            .timing_id
            .unwrap();
        if let Some(direction) = direction {
            set_effect_direction(&mut xml, id, direction)?;
        }
        let doc = Document::parse(&xml)?;
        let parsed = read(doc.root_element());
        assert_eq!(parsed.last().unwrap().effects[0].kind, kind);
        let (timing, effect) = animation_node(doc.root_element(), id)?;
        assert_eq!(effect.attribute("presetSubtype"), Some(subtype));
        assert!(
            effect
                .descendants()
                .any(|node| node.attribute("filter") == Some(filter))
        );
        assert!(
            child(timing, "bldLst")
                .unwrap()
                .children()
                .any(|node| node.attribute("grpId") == effect.attribute("grpId")
                    && node.attribute("spid") == Some("2"))
        );
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn checker_animations_use_separate_builds_and_preserve_direction_and_duration() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, ShowAnimationKind::CheckerIn)?;
    add_animation(&mut xml, 2, ShowAnimationKind::CheckerOut)?;
    let doc = Document::parse(&xml)?;
    let entries = read(doc.root_element());
    let id = entries[1].effects[0].timing_id.unwrap();
    let original_group =
        animation_node(doc.root_element(), entries[0].effects[0].timing_id.unwrap())?
            .1
            .attribute("grpId")
            .unwrap()
            .to_owned();
    set_effect_direction(&mut xml, id, AnimationDirection::Vertical)?;
    let doc = Document::parse(&xml)?;
    let entries = read(doc.root_element());
    let exit = &entries[1].effects[0];
    assert_eq!(exit.kind, ShowAnimationKind::CheckerOut);
    assert_eq!(exit.reveal_vertical, Some(true));
    assert_eq!(exit.duration_ms, 500);
    let (timing, effect) = animation_node(doc.root_element(), id)?;
    let group = effect.attribute("grpId").unwrap();
    assert_ne!(group, original_group);
    assert!(
        child(timing, "bldLst")
            .unwrap()
            .children()
            .any(|entry| entry.attribute("spid") == Some("2")
                && entry.attribute("grpId") == Some(group))
    );
    Ok(())
}

#[cfg(test)]
#[test]
fn show_animation_spin_retains_signed_angle_and_auto_reverse() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, ShowAnimationKind::Spin)?;
    let document = Document::parse(&xml)?;
    let steps = read(document.root_element());
    let effect = &steps[0].effects[0];
    assert_eq!(effect.kind, ShowAnimationKind::Spin);
    assert_eq!(effect.spin.unwrap().degrees, 360.);
    let id = effect.timing_id.unwrap();
    set_spin(&mut xml, id, Some(-45.25), Some(true))?;
    let document = Document::parse(&xml)?;
    let steps = read(document.root_element());
    let effect = &steps[0].effects[0];
    let spin = effect.spin.unwrap();
    assert_eq!(spin.degrees, -45.25);
    assert!(spin.hold && spin.auto_reverse);
    assert_eq!(effect.playback_duration_ms(), 1000);
    let (timing, native) = animation_node(document.root_element(), id)?;
    assert!(
        child(timing, "bldLst")
            .unwrap()
            .children()
            .any(|entry| entry.attribute("spid") == Some("2")
                && entry.attribute("grpId") == native.attribute("grpId"))
    );
    let before = xml.clone();
    assert!(set_spin(&mut xml, id, Some(36000.), None).is_err());
    assert_eq!(xml, before);
    Ok(())
}

#[cfg(test)]
#[test]
fn rewind_changes_only_the_native_effect_fill_and_overrides_behavior_hold() -> Result<()> {
    for kind in [
        ShowAnimationKind::GrowShrink,
        ShowAnimationKind::Spin,
        ShowAnimationKind::MotionPath,
    ] {
        let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
        add_animation(&mut xml, 2, kind)?;
        let original = xml.clone();
        let original_effect = read(Document::parse(&xml)?.root_element())
            .remove(0)
            .effects
            .remove(0);
        let id = original_effect.timing_id.unwrap();
        set_rewind(&mut xml, id, true)?;
        let doc = Document::parse(&xml)?;
        let effect = read(doc.root_element()).remove(0).effects.remove(0);
        let (_, native) = animation_node(doc.root_element(), id)?;
        assert_eq!(native.attribute("fill"), Some("remove"));
        assert!(
            native
                .descendants()
                .any(|node| node.has_tag_name((P, "cTn"))
                    && node.attribute("dur").is_some()
                    && node.attribute("fill") == Some("hold"))
        );
        assert!(
            !effect
                .scale_emphasis
                .map(|value| value.hold)
                .or_else(|| effect.spin.map(|value| value.hold))
                .or_else(|| effect.motion_path.map(|value| value.hold))
                .unwrap()
        );
        set_rewind(&mut xml, id, false)?;
        assert_eq!(xml, original);
    }
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, ShowAnimationKind::FadeIn)?;
    let original = xml.clone();
    let id = read(Document::parse(&xml)?.root_element())[0].effects[0]
        .timing_id
        .unwrap();
    assert!(set_rewind(&mut xml, id, true).is_err());
    assert_eq!(xml, original);
    Ok(())
}

#[cfg(test)]
#[test]
fn speed_writes_both_percentages_and_rejects_invalid_partial_updates() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, ShowAnimationKind::FadeIn)?;
    let doc = Document::parse(&xml)?;
    let id = read(doc.root_element())[0].effects[0].timing_id.unwrap();
    set_speed(&mut xml, id, [Some(25_000), Some(50_000)])?;
    let doc = Document::parse(&xml)?;
    let steps = read(doc.root_element());
    assert_eq!(steps[0].effects[0].speed.accelerate, 25_000);
    assert_eq!(steps[0].effects[0].speed.decelerate, 50_000);
    assert_eq!(steps[0].effects[0].duration_ms, 500);
    let before = xml.clone();
    assert!(set_speed(&mut xml, id, [Some(51_000), None]).is_err());
    assert_eq!(xml, before);
    Ok(())
}

#[cfg(test)]
#[test]
fn animation_repeat_round_trips_without_changing_cycle_duration() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, ShowAnimationKind::Spin)?;
    let load = |xml: &str| -> Result<crate::document::ShowAnimation> {
        let doc = Document::parse(xml)?;
        Ok(read(doc.root_element()).remove(0).effects.remove(0))
    };
    let effect = load(&xml)?;
    let id = effect.duration_id().unwrap();
    let cycle = effect.duration_ms;
    let repeat = ShowAnimationRepeat {
        count_thousandths: Some(2500),
        duration_ms: Some(cycle * 2),
        indefinite: false,
    };
    set_repeat(&mut xml, id, repeat)?;
    let effect = load(&xml)?;
    assert_eq!(effect.repeat, repeat);
    assert_eq!(effect.duration_ms, cycle);
    assert_eq!(effect.playback_duration_ms(), cycle * 2);
    let repeat = ShowAnimationRepeat {
        indefinite: true,
        ..Default::default()
    };
    set_repeat(&mut xml, id, repeat)?;
    let effect = load(&xml)?;
    assert_eq!(effect.repeat, repeat);
    assert_eq!(effect.playback_duration_ms(), u32::MAX);
    set_repeat(&mut xml, id, ShowAnimationRepeat::default())?;
    assert_eq!(load(&xml)?.playback_duration_ms(), cycle);
    assert!(!xml.contains("repeatCount"));
    assert!(!xml.contains("repeatDur"));
    Ok(())
}

#[cfg(test)]
#[test]
fn show_animation_grow_shrink_reads_scale_and_preserves_shape_build() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, ShowAnimationKind::GrowShrink)?;
    let document = Document::parse(&xml)?;
    let steps = read(document.root_element());
    let effect = &steps[0].effects[0];
    assert_eq!(effect.kind, ShowAnimationKind::GrowShrink);
    assert_eq!(effect.scale_emphasis.unwrap().factor, [1.5, 1.5]);
    let (timing, native) = animation_node(document.root_element(), effect.timing_id.unwrap())?;
    assert!(
        child(timing, "bldLst")
            .unwrap()
            .children()
            .any(|entry| entry.attribute("spid") == Some("2")
                && entry.attribute("grpId") == native.attribute("grpId"))
    );

    let changed = xml
        .replace(
            "presetClass=\"emph\"",
            "presetClass=\"emph\" autoRev=\"true\"",
        )
        .replace("x=\"150000\" y=\"150000\"", "x=\"75000\" y=\"120%\"");
    let document = Document::parse(&changed)?;
    let steps = read(document.root_element());
    let effect = &steps[0].effects[0];
    let scale = effect.scale_emphasis.unwrap();
    assert_eq!(scale.factor, [0.75, 1.2]);
    assert!(scale.hold && scale.auto_reverse);
    assert_eq!(effect.playback_duration_ms(), 1000);

    let id = effect.timing_id.unwrap();
    let mut changed = changed;
    set_scale_emphasis(&mut changed, id, [None, Some(75.5)], Some(false))?;
    let document = Document::parse(&changed)?;
    let steps = read(document.root_element());
    let scale = steps[0].effects[0].scale_emphasis.unwrap();
    assert_eq!(scale.factor, [0.75, 0.755]);
    assert!(scale.hold && !scale.auto_reverse);
    let before = changed.clone();
    assert!(set_scale_emphasis(&mut changed, id, [Some(-1.), None], None).is_err());
    assert_eq!(changed, before);
    Ok(())
}

#[cfg(test)]
#[test]
fn zoom_direction_changes_preserve_builds_and_reject_removing_referenced_axes() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, ShowAnimationKind::ZoomIn)?;
    let document = Document::parse(&xml)?;
    let id = read(document.root_element())[0].effects[0]
        .timing_id
        .unwrap();
    set_effect_direction(&mut xml, id, AnimationDirection::ZoomCenter)?;
    let document = Document::parse(&xml)?;
    let (timing, effect) = animation_node(document.root_element(), id)?;
    let group = effect.attribute("grpId").unwrap();
    assert!(
        child(timing, "bldLst")
            .unwrap()
            .children()
            .any(|entry| entry.attribute("spid") == Some("2")
                && entry.attribute("grpId") == Some(group))
    );
    let x_axis = child(effect, "childTnLst")
        .unwrap()
        .children()
        .find(|axis| animation_axis_name(*axis).and_then(|name| name.text()) == Some("ppt_x"))
        .unwrap();
    let referenced = child(child(x_axis, "cBhvr").unwrap(), "cTn")
        .unwrap()
        .attribute("id")
        .unwrap();
    let after_condition = child(effect, "stCondLst").unwrap().range().end;
    let condition = format!(
        r#"<p:endCondLst><p:cond evt="end" delay="0"><p:tn val="{referenced}"/></p:cond></p:endCondLst>"#
    );
    xml.insert_str(after_condition, &condition);
    let before = xml.clone();
    assert!(set_effect_direction(&mut xml, id, AnimationDirection::ZoomOut).is_err());
    assert_eq!(xml, before);
    Ok(())
}

#[cfg(test)]
#[test]
fn replacing_effect_preserves_trigger_and_rejects_referenced_inner_nodes() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    add_animation(&mut xml, 2, ShowAnimationKind::FadeIn)?;
    add_animation(&mut xml, 3, ShowAnimationKind::Appear)?;
    let document = Document::parse(&xml)?;
    let steps = read(document.root_element());
    let anchor = steps[0].effects[0].timing_id.unwrap();
    let dependent = steps[1].effects[0].timing_id.unwrap();
    change_trigger(
        &mut xml,
        dependent,
        AnimationStart::Relative(AnimationReference {
            timing_id: anchor,
            after_end: true,
        }),
    )?;
    replace_effect(&mut xml, anchor, ShowAnimationKind::FlyIn, None)?;
    let document = Document::parse(&xml)?;
    let steps = read(document.root_element());
    assert_eq!(steps.len(), 1);
    let effects = &steps[0].effects;
    assert_eq!(effects[0].timing_id, Some(anchor));
    assert_eq!(effects[0].kind, ShowAnimationKind::FlyIn);
    assert_eq!(effects[0].target, 2);
    assert_eq!(effects[1].timing_id, Some(dependent));
    assert_eq!(effects[1].offset_ms, effects[0].duration_ms);
    let (_, native) = animation_node(document.root_element(), anchor)?;
    let behaviors = child(native, "childTnLst").unwrap();
    let inner = behaviors
        .descendants()
        .find(|node| node.has_tag_name((P, "cTn")))
        .unwrap()
        .attribute("id")
        .unwrap();
    let condition = format!(
        r#"<p:endCondLst><p:cond evt="onEnd" delay="0"><p:tn val="{inner}"/></p:cond></p:endCondLst>"#
    );
    let at = behaviors.range().start;
    xml.insert_str(at, &condition);
    let before = xml.clone();
    assert!(
        replace_effect(&mut xml, anchor, ShowAnimationKind::Appear, None)
            .unwrap_err()
            .to_string()
            .contains("内部行为")
    );
    assert_eq!(xml, before);
    Ok(())
}

#[cfg(test)]
#[test]
fn click_steps_do_not_cross_automatic_or_unreadable_native_groups() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    for target in [2, 3] {
        add_animation(&mut xml, target, ShowAnimationKind::Appear)?;
    }
    let doc = Document::parse(&xml)?;
    let steps = read(doc.root_element());
    let last = steps[1].effects[0].timing_id.unwrap();
    let (_, effect) = animation_node(doc.root_element(), last)?;
    let branch = effect
        .ancestors()
        .find(|node| {
            node.parent()
                .and_then(|list| list.parent())
                .is_some_and(|main| main.attribute("nodeType") == Some("mainSeq"))
        })
        .unwrap();
    let main = branch.parent().and_then(|list| list.parent()).unwrap();
    let main_id = main.attribute("id").unwrap();
    let visible_effect = animation_effect(997, 4, ShowAnimationKind::Appear);
    let auto_condition =
        format!(r#"<p:cond evt="onBegin" delay="0"><p:tn val="{main_id}"/></p:cond>"#);
    let auto = timed_group(
        999,
        &auto_condition,
        &visible_effect.replace("clickEffect", "withEffect"),
    );
    let unreadable = timed_group(
        999,
        r#"<p:cond delay="indefinite"/>"#,
        &visible_effect.replace(r#"presetID="1""#, r#"presetID="99""#),
    );
    for (group, total) in [(auto, 3), (unreadable, 2)] {
        let mut separated = xml.clone();
        separated.insert_str(branch.range().start, &group);
        let parsed = Document::parse(&separated)?;
        let steps = read(parsed.root_element());
        assert_eq!(steps.len(), total);
        assert!(!steps[total - 2].can_move_later && !steps[total - 1].can_move_earlier);
        let before = separated.clone();
        assert!(move_click_step(&mut separated, last, StepDirection::Earlier).is_err());
        assert_eq!(separated, before);
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn relative_chain_inherits_its_automatic_group_offset_once() -> Result<()> {
    let mut xml = format!(r#"<p:sld xmlns:p="{P}"/>"#);
    for target in [2, 3, 4] {
        add_animation(&mut xml, target, ShowAnimationKind::FadeIn)?;
    }
    let doc = Document::parse(&xml)?;
    let ids: Vec<_> = read(doc.root_element())
        .iter()
        .map(|step| step.effects[0].timing_id.unwrap())
        .collect();
    change_trigger(&mut xml, ids[0], AnimationStart::SlideOpen)?;
    change_trigger(
        &mut xml,
        ids[1],
        AnimationStart::Relative(AnimationReference {
            timing_id: ids[0],
            after_end: true,
        }),
    )?;
    change_trigger(
        &mut xml,
        ids[2],
        AnimationStart::Relative(AnimationReference {
            timing_id: ids[1],
            after_end: false,
        }),
    )?;
    let xml = xml.replacen(
        r#"evt="onBegin" delay="0""#,
        r#"evt="onBegin" delay="250""#,
        1,
    );
    let doc = Document::parse(&xml)?;
    let steps = read(doc.root_element());
    assert_eq!(steps.len(), 1);
    assert!(!steps[0].on_click);
    assert_eq!(
        steps[0]
            .effects
            .iter()
            .map(|effect| effect.offset_ms)
            .collect::<Vec<_>>(),
        [250, 750, 750]
    );
    Ok(())
}
