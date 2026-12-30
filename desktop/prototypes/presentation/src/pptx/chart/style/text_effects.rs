use super::{A, C, ChartXmlEdits, child, drawing, text};
use crate::{
    document::{
        ChartEffectOverride, ChartStyle, ChartTitleEffectPatch, ChartTitleEffects, ChartTitleGlow,
        ChartTitleShadow, Paint,
    },
    pptx::{Document, Node, geometry, insert, table_theme::SlideTheme, text_rgb},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

const EFFECT_TAIL: &[&str] = &[
    "highlight",
    "uLnTx",
    "uLn",
    "uFillTx",
    "uFill",
    "latin",
    "ea",
    "cs",
    "sym",
    "hlinkClick",
    "hlinkMouseOver",
    "rtl",
    "extLst",
];

pub(crate) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> bool {
    let key = match key.to_ascii_lowercase().as_str() {
        "title.glow" | "titleglow" => "titleGlow",
        "title.shadow" | "titleshadow" => "titleShadow",
        _ => return false,
    };
    patch.insert(key.into(), json!(value));
    true
}

fn points(value: &str) -> Result<u32> {
    let value = value.trim();
    let points: f64 = value.strip_suffix("pt").unwrap_or(value).trim().parse()?;
    ensure!(
        (0. ..=i32::MAX as f64 / 12700.).contains(&points),
        "标题特效长度超出范围"
    );
    Ok((points * 12700.).round() as u32)
}

fn paint(color: &str, opacity: &str) -> Result<Paint> {
    let opacity: f64 = opacity.trim().parse()?;
    ensure!(
        (0. ..=100.).contains(&opacity),
        "标题特效不透明度须在 0 到 100 之间"
    );
    Ok(Paint {
        color: Some(text_rgb(color.trim())?),
        opacity: (opacity * 1000.).round() / 100000.,
        ..Paint::default()
    })
}

pub(in crate::pptx::chart) fn edit(
    effects: &mut ChartTitleEffects,
    glow: Option<&Value>,
    shadow: Option<&Value>,
) -> Result<()> {
    if let Some(glow) = glow {
        let value = glow.as_str().context("标题发光需要文本参数")?.trim();
        effects.glow = if value.eq_ignore_ascii_case("none") {
            None
        } else {
            let parts: Vec<_> = value.split('-').collect();
            let [color, radius, opacity] = parts.as_slice() else {
                anyhow::bail!("标题发光格式为 颜色-半径-不透明度");
            };
            Some(ChartTitleGlow {
                radius: points(radius)?,
                paint: paint(color, opacity)?,
            })
        };
    }
    if let Some(shadow) = shadow {
        effects.shadow = parse_shadow(shadow)?;
    }
    Ok(())
}

pub(super) fn parse_shadow(value: &Value) -> Result<Option<ChartTitleShadow>> {
    let value = value.as_str().context("阴影需要文本参数")?.trim();
    if value.eq_ignore_ascii_case("none") {
        return Ok(None);
    }
    let (style, opacity) = value
        .rsplit_once('-')
        .context("阴影格式为 颜色-模糊-角度-距离-不透明度")?;
    let (style, distance) = style.rsplit_once('-').context("缺少阴影距离")?;
    let (color, style) = style.split_once('-').context("缺少阴影颜色")?;
    let (blur, angle) = style.split_once('-').context("缺少阴影角度")?;
    let angle: f64 = angle.trim().parse()?;
    ensure!(angle.is_finite(), "阴影角度须为有限数值");
    Ok(Some(ChartTitleShadow {
        blur: points(blur)?,
        angle: ((angle.rem_euclid(360.) * 60000.).round() as u32) % 21600000,
        distance: points(distance)?,
        paint: paint(color, opacity)?,
    }))
}

pub(in crate::pptx::chart) fn read(
    title: Option<Node<'_, '_>>,
    theme: &SlideTheme,
) -> ChartTitleEffects {
    let Some(title) = title else {
        return ChartTitleEffects::default();
    };
    let paragraph = child(title, "tx")
        .and_then(|tx| child(tx, "rich"))
        .and_then(|rich| drawing(rich, "p"));
    let run = paragraph.and_then(|p| p.children().find(|run| drawing(*run, "t").is_some()));
    read_scopes(&text::format_scopes(title, paragraph, run), theme)
}

fn effect_container<'a, 'i>(scopes: &[Option<Node<'a, 'i>>]) -> Option<Node<'a, 'i>> {
    scopes
        .iter()
        .flatten()
        .find_map(|scope| drawing(*scope, "effectLst").or_else(|| drawing(*scope, "effectDag")))
}

pub(super) fn read_scopes(
    scopes: &[Option<Node<'_, '_>>],
    theme: &SlideTheme,
) -> ChartTitleEffects {
    let list =
        effect_container(scopes).filter(|container| container.has_tag_name((A, "effectLst")));
    let effect = |tag| drawing(list?, tag);
    let number = |node: Node<'_, '_>, key| node.attribute(key).unwrap_or("0").parse::<u32>().ok();
    ChartTitleEffects {
        glow: effect("glow").and_then(|node| {
            Some(ChartTitleGlow {
                radius: number(node, "rad")?,
                paint: geometry::solid_paint(node, theme, None).ok()?,
            })
        }),
        shadow: effect("outerShdw").and_then(|node| {
            Some(ChartTitleShadow {
                blur: number(node, "blurRad")?,
                angle: number(node, "dir")?,
                distance: number(node, "dist")?,
                paint: geometry::solid_paint(node, theme, None).ok()?,
            })
        }),
    }
}

pub(super) fn edit_scoped(style: &mut ChartStyle, changes: Value) -> Result<()> {
    let changes = changes.as_object().context("标题区间特效无效")?;
    for (address, change) in changes {
        text::editable_run(&style.title_runs, address)?;
        let change = change.as_object().context("标题区间特效无效")?;
        let glow = change.get("glow");
        let shadow = change.get("shadow");
        ensure!(
            !change.is_empty()
                && change
                    .keys()
                    .all(|key| matches!(key.as_str(), "glow" | "shadow")),
            "标题区间特效无效"
        );
        let mut effects = ChartTitleEffects::default();
        edit(&mut effects, glow, shadow)?;
        let patch = style
            .title_scoped_effects
            .entry(address.clone())
            .or_default();
        if glow.is_some() {
            patch.glow = Some(
                effects
                    .glow
                    .map_or(ChartEffectOverride::Remove, ChartEffectOverride::Set),
            );
        }
        if shadow.is_some() {
            patch.shadow = Some(
                effects
                    .shadow
                    .map_or(ChartEffectOverride::Remove, ChartEffectOverride::Set),
            );
        }
    }
    Ok(())
}

fn scoped_list_markup(
    xml: &str,
    list: Option<Node<'_, '_>>,
    patch: &ChartTitleEffectPatch,
) -> String {
    let mut namespaces = String::new();
    if let Some(list) = list {
        for ns in list
            .namespaces()
            .filter(|ns| !matches!(ns.name(), Some("a" | "xml")))
        {
            let name = ns
                .name()
                .map_or_else(|| "xmlns".to_owned(), |prefix| format!("xmlns:{prefix}"));
            namespaces.push_str(&format!(r#" {name}="{}""#, insert::escape(ns.uri())));
        }
    }
    let native = |tag| {
        list.and_then(|list| drawing(list, tag))
            .map(|node| xml[node.range()].to_owned())
    };
    let body = [
        "blur",
        "fillOverlay",
        "glow",
        "innerShdw",
        "outerShdw",
        "prstShdw",
        "reflection",
        "softEdge",
    ]
    .into_iter()
    .filter_map(|tag| match (tag, &patch.glow, &patch.shadow) {
        ("glow", Some(ChartEffectOverride::Set(value)), _) => Some(glow_xml(value)),
        ("outerShdw", _, Some(ChartEffectOverride::Set(value))) => Some(shadow_xml(value)),
        ("glow", Some(ChartEffectOverride::Remove), _)
        | ("outerShdw", _, Some(ChartEffectOverride::Remove)) => None,
        _ => native(tag),
    })
    .collect::<String>();
    // 空列表也要保留，否则此区间会重新继承段落特效。
    format!(r#"<a:effectLst xmlns:a="{A}"{namespaces}>{body}</a:effectLst>"#)
}

pub(in crate::pptx::chart) fn write_scoped(
    xml: String,
    patches: &BTreeMap<String, ChartTitleEffectPatch>,
) -> Result<String> {
    if patches.is_empty() {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let title = child(doc.root_element(), "chart")
        .and_then(|chart| child(chart, "title"))
        .context("标题没有可编辑的文字区间")?;
    let rich = child(title, "tx")
        .and_then(|tx| child(tx, "rich"))
        .context("标题没有可编辑的文字区间")?;
    let lines = text::native_run_lines(rich.children().filter(|p| p.has_tag_name((A, "p"))));
    let mut edits = ChartXmlEdits::default();
    for (address, patch) in patches {
        let run = text::native_editable_run(&lines, address)?;
        let scopes = text::format_scopes(title, run.parent(), Some(run));
        let inherited = effect_container(&scopes);
        ensure!(
            !inherited.is_some_and(|node| node.has_tag_name((A, "effectDag"))),
            "此区间使用组合特效，无法单独替换"
        );
        let list = scoped_list_markup(&xml, inherited, patch);
        if let Some(properties) = scopes[0] {
            edits.node(
                &xml,
                properties,
                drawing(properties, "effectLst"),
                EFFECT_TAIL,
                Some(list),
            )?;
        } else {
            edits.insert(
                &xml,
                run,
                &["t"],
                format!(r#"<a:rPr xmlns:a="{A}">{list}</a:rPr>"#),
            )?;
        }
    }
    Ok(edits.write(xml))
}

pub(super) fn color_xml(paint: &Paint) -> String {
    geometry::color_xml(
        paint.color.as_deref().unwrap_or("#000000"),
        paint.opacity,
        paint.binding.as_ref(),
    )
}

fn glow_xml(glow: &ChartTitleGlow) -> String {
    format!(
        r#"<a:glow xmlns:a="{A}" rad="{}">{}</a:glow>"#,
        glow.radius,
        color_xml(&glow.paint)
    )
}

pub(super) fn shadow_xml(shadow: &ChartTitleShadow) -> String {
    format!(
        r#"<a:outerShdw xmlns:a="{A}" blurRad="{}" dir="{}" dist="{}">{}</a:outerShdw>"#,
        shadow.blur,
        shadow.angle,
        shadow.distance,
        color_xml(&shadow.paint)
    )
}

pub(super) fn markup(effects: &ChartTitleEffects) -> String {
    let glow = effects.glow.as_ref().map_or_else(String::new, glow_xml);
    let shadow = effects.shadow.as_ref().map_or_else(String::new, shadow_xml);
    if glow.is_empty() && shadow.is_empty() {
        String::new()
    } else {
        format!(r#"<a:effectLst xmlns:a="{A}">{glow}{shadow}</a:effectLst>"#)
    }
}

pub(in crate::pptx::chart) fn write(
    xml: String,
    before: &ChartTitleEffects,
    after: &ChartTitleEffects,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let Some(title) = child(doc.root_element(), "chart").and_then(|chart| child(chart, "title"))
    else {
        return Ok(xml);
    };
    let mut edits = ChartXmlEdits::default();
    let patch = [
        (
            "glow",
            before.glow != after.glow,
            after.glow.as_ref().map(glow_xml),
        ),
        (
            "outerShdw",
            before.shadow != after.shadow,
            after.shadow.as_ref().map(shadow_xml),
        ),
    ];
    let additions: String = patch
        .iter()
        .filter(|(_, changed, _)| *changed)
        .filter_map(|(_, _, value)| value.as_deref())
        .collect();
    let update = |edits: &mut ChartXmlEdits, properties| -> Result<()> {
        if let Some(list) = drawing(properties, "effectLst") {
            for (tag, changed, value) in &patch {
                if *changed {
                    let following = if *tag == "glow" {
                        &[
                            "innerShdw",
                            "outerShdw",
                            "prstShdw",
                            "reflection",
                            "softEdge",
                        ][..]
                    } else {
                        &["prstShdw", "reflection", "softEdge"][..]
                    };
                    edits.node(&xml, list, drawing(list, tag), following, value.clone())?;
                }
            }
        } else {
            ensure!(
                drawing(properties, "effectDag").is_none(),
                "此标题使用组合特效，无法单独替换"
            );
            if !additions.is_empty() {
                edits.insert(
                    &xml,
                    properties,
                    EFFECT_TAIL,
                    format!(r#"<a:effectLst xmlns:a="{A}">{additions}</a:effectLst>"#),
                )?;
            }
        }
        Ok(())
    };
    let rich = child(title, "tx").and_then(|tx| child(tx, "rich"));
    let tx_pr = child(title, "txPr");
    for owner in [rich, tx_pr].into_iter().flatten() {
        for p in owner.children().filter(|node| node.has_tag_name((A, "p"))) {
            if let Some(defaults) = drawing(p, "pPr").and_then(|p| drawing(p, "defRPr")) {
                update(&mut edits, defaults)?;
            }
            for run in p.children().filter(|run| drawing(*run, "t").is_some()) {
                if let Some(properties) = drawing(run, "rPr") {
                    update(&mut edits, properties)?;
                } else if !additions.is_empty() {
                    edits.insert(
                        &xml,
                        run,
                        &["t"],
                        format!(r#"<a:rPr xmlns:a="{A}">{additions}</a:rPr>"#),
                    )?;
                }
            }
        }
    }
    if rich.is_none() && !markup(after).is_empty() {
        let effect = markup(after);
        if let Some(tx_pr) = tx_pr {
            if let Some(p) = drawing(tx_pr, "p") {
                if let Some(properties) = drawing(p, "pPr") {
                    if drawing(properties, "defRPr").is_none() {
                        edits.insert(
                            &xml,
                            properties,
                            &["extLst"],
                            format!(r#"<a:defRPr xmlns:a="{A}">{effect}</a:defRPr>"#),
                        )?;
                    }
                } else {
                    edits.insert(
                        &xml,
                        p,
                        &["r", "br", "fld", "endParaRPr"],
                        format!(r#"<a:pPr xmlns:a="{A}"><a:defRPr>{effect}</a:defRPr></a:pPr>"#),
                    )?;
                }
            }
        } else {
            edits.insert(&xml, title, &["extLst"], format!(r#"<c:txPr xmlns:c="{C}" xmlns:a="{A}"><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr>{effect}</a:defRPr></a:pPr></a:p></c:txPr>"#))?;
        }
    }
    Ok(edits.write(xml))
}
