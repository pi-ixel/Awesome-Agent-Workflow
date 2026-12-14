mod background_effect;
pub(crate) mod object_effects;
pub(crate) mod chart;
mod create;
pub(crate) mod drawing_color;
mod geometry;
pub(crate) use geometry::{CustomCommands, CustomGeometry, CustomNodeEdit, FreeformPath};
mod group;
pub(crate) use create::blank_deck;
mod insert;
pub(crate) mod layout;
mod media;
mod pattern;
pub(crate) use media::aiff;
pub(crate) use media::mime as clip_mime;
pub(crate) use media::probe_duration as clip_duration;
pub(crate) use media::replace_parts as replace_media_parts;
pub(crate) use media::{
    DEFAULT_MEDIA_POSTER, MAX_INSERT_MEDIA, inspect_upload as inspect_media_upload,
};
pub(crate) mod notes;
pub(crate) mod print_fields;
pub(crate) use insert::append_slides;
pub(crate) use insert::{append_edit_images, append_objects, append_transition_audio};
mod picture;
pub(crate) mod placeholder;
pub(crate) use insert::inserted_textbox;
pub(crate) use picture::density as picture_density;
pub(crate) use picture::physical_size as physical_picture_size;
pub(crate) use picture::{MAX_INSERT_IMAGE, inspect_upload};
pub(crate) use picture::{
    bytes as picture_bytes, preview as picture_preview, render as render_picture,
};
pub(crate) use placeholder::graphic_slot_bounds;
pub(crate) use placeholder::inserted_shape as inserted_placeholder_shape;
pub(crate) use placeholder::picture_frame as picture_slot_frame;
mod remove;
pub(crate) use remove::check_delete as check_deleted_object;
pub(crate) use remove::check_object as check_removed_object;
mod rich_text;
pub(crate) mod show_action;
pub(crate) mod show_animation;
pub(crate) mod show_settings;
mod table;
pub(crate) use table::{
    NativeTable, TableOp, TableSpec, style_gallery, cell_picture_relation, edit_table, new_table, plan_table,
    read_new_table, reflow_table, reposition_table, restore_table, translate_table,
};
mod table_theme;
mod text_outline;
pub(crate) mod theme;
use crate::document::*;
use anyhow::{Context, Result, bail, ensure};
use roxmltree::{Document, Node};
use std::io::{Cursor, Read, Write};
pub(crate) use text_outline::{edit_color as edit_text_color, text_rgb};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

pub(crate) fn font_families(bytes: &[u8]) -> Result<Vec<String>> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let mut names = std::collections::BTreeSet::new();
    let mut xml = String::new();
    for index in 0..archive.len() {
        let mut part = archive.by_index(index)?;
        if !part.name().starts_with("ppt/") || !part.name().ends_with(".xml") {
            continue;
        }
        xml.clear();
        part.read_to_string(&mut xml)?;
        let Ok(document) = Document::parse(&xml) else { continue };
        names.extend(document.descendants().filter(|node| node.is_element())
            .filter(|node| !node.has_tag_name((geometry::A, "font")) || !node.has_attribute("script"))
            .filter_map(|node| node.attribute("typeface"))
            .map(str::trim)
            .filter(|value| !value.is_empty() && !value.starts_with('+'))
            .map(str::to_owned));
    }
    Ok(names.into_iter().collect())
}

fn named<'a, 'b>(n: Node<'a, 'b>, name: &str) -> Option<Node<'a, 'b>> {
    n.descendants()
        .find(|c| c.is_element() && c.tag_name().name() == name)
}
fn opening_end(node: Node<'_, '_>, xml: &str) -> Result<usize> {
    let range = node.range();
    let from = node
        .attributes()
        .last()
        .map_or(range.start, |a| a.range().end);
    let end = xml[from..range.end].find('>').context("XML 标签不完整")?;
    Ok(from + end)
}

fn patch_attributes(
    node: Node<'_, '_>,
    xml: &str,
    updates: impl IntoIterator<Item = (&'static str, Option<String>)>,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let mut added = String::new();
    for (key, value) in updates {
        match (node.attribute_node(key), value) {
            (Some(attr), Some(value)) => spans.push((attr.range_value(), value)),
            (Some(attr), None) => spans.push((attr.range(), String::new())),
            (None, Some(value)) => added.push_str(&format!(" {key}=\"{value}\"")),
            (None, None) => {}
        }
    }
    if !added.is_empty() {
        let end = opening_end(node, xml)?;
        let at = end - usize::from(xml.as_bytes()[end - 1] == b'/');
        spans.push((at..at, added));
    }
    Ok(())
}

fn patch_text_anchor(
    node: Node<'_, '_>,
    xml: &str,
    anchor: &str,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let anchor = TextBodyAnchor::parse_edit(anchor)?.map(TextBodyAnchor::native);
    let current = node.attribute("anchor");
    if current != anchor && !(node.has_tag_name("tcPr") && current.is_none() && anchor == Some("t"))
    {
        patch_attributes(node, xml, [("anchor", anchor.map(str::to_owned))], spans)?;
    }
    Ok(())
}

fn patch_text_orientation(
    node: Node<'_, '_>,
    xml: &str,
    orientation: &str,
    explicit_default: bool,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let orientation =
        TextBodyOrientation::parse_edit(orientation)?.map(TextBodyOrientation::native);
    let current = node.attribute("vert");
    if current != orientation
        && (explicit_default || current.is_some() || orientation != Some("horz"))
    {
        patch_attributes(node, xml, [("vert", orientation.map(str::to_owned))], spans)?;
    }
    Ok(())
}

fn patch_auto_fit(
    body: Node<'_, '_>,
    xml: &str,
    fit: ShapeTextAutoFit,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    if let Some(current) = named(body, "normAutofit") {
        return patch_attributes(
            current,
            xml,
            [("fontScale", Some(fit.font_scale.to_string()))],
            spans,
        );
    }
    let drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
    let child = format!(
        r#"<a:normAutofit xmlns:a="{drawing}" fontScale="{}" lnSpcReduction="{}"/>"#,
        fit.font_scale, fit.line_reduction
    );
    let end = opening_end(body, xml)?;
    if xml.as_bytes()[end - 1] == b'/' {
        let tag = xml[body.range().start + 1..end - 1]
            .split_whitespace()
            .next()
            .context("文字对象缺少体属性")?;
        spans.push((end - 1..end + 1, format!(">{child}</{tag}>")));
    } else {
        // 适配选择位于 prstTxWarp 之后，三维变换和扩展之前。
        let at = named(body, "prstTxWarp").map_or(end + 1, |warp| warp.range().end);
        spans.push((at..at, child));
    }
    Ok(())
}

fn shape_color_span(sp: Node<'_, '_>) -> Result<std::ops::Range<usize>> {
    let style = named(sp, "rPr")
        .or_else(|| named(sp, "defRPr"))
        .context("缺少样式")?;
    let color = text_color(style)
        .and_then(|c| c.attribute_node("val"))
        .context("缺少显式颜色")?;
    Ok(color.range_value())
}
fn text_color<'a, 'b>(style: Node<'a, 'b>) -> Option<Node<'a, 'b>> {
    style
        .children()
        .find(|n| n.has_tag_name("solidFill"))?
        .children()
        .find(|n| n.has_tag_name("srgbClr"))
}
fn fixed_percentage(amount: &str) -> Result<u32> {
    let units = if let Some(percent) = amount.strip_suffix('%') {
        let percent = percent.parse::<f64>()?;
        ensure!(
            (0. ..=100.).contains(&percent),
            "百分比须在 0% 到 100% 之间"
        );
        (percent * 1000.).round() as u32
    } else {
        amount.parse()?
    };
    ensure!(units <= 100000, "百分比须在 0% 到 100% 之间");
    Ok(units)
}

fn attr(n: Node<'_, '_>, key: &str) -> Result<f64> {
    let value: f64 = n.attribute(key).context("坐标缺失")?.parse()?;
    ensure!(value.is_finite(), "坐标不是有限数值");
    Ok(value)
}
fn part(z: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> Result<String> {
    let mut out = String::new();
    let mut entry = z.by_name(name)?;
    ensure!(entry.size() <= 32 * 1024 * 1024, "页面过大");
    entry.read_to_string(&mut out)?;
    Ok(out)
}
struct SlidePart {
    path: String,
    relationship_id: String,
}

fn pages(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    d: &Document<'_>,
) -> Result<(f64, f64, Vec<SlidePart>)> {
    let links = part(z, "ppt/_rels/presentation.xml.rels")?;
    let rel = Document::parse(&links)?;
    let sz = named(d.root(), "sldSz").context("缺少页面尺寸")?;
    let mut paths = Vec::<SlidePart>::new();
    for s in named(d.root(), "sldIdLst")
        .unwrap_or(d.root_element())
        .children()
        .filter(|c| c.is_element() && c.tag_name().name() == "sldId")
    {
        let id = s.attribute((R, "id")).context("缺少关系")?;
        let t = rel
            .descendants()
            .find(|c| {
                c.attribute("Id") == Some(id) && c.attribute("TargetMode") != Some("External")
            })
            .and_then(|c| c.attribute("Target"))
            .context("页面关系缺失")?;
        let path = if t.starts_with('/') {
            t.trim_start_matches('/').to_owned()
        } else {
            format!("ppt/{t}")
        };
        ensure!(
            !path.contains("..") && !paths.iter().any(|part| part.path == path),
            "无效或重复页面关系"
        );
        paths.push(SlidePart {
            path,
            relationship_id: id.to_owned(),
        });
    }
    Ok((attr(sz, "cx")? / 9525., attr(sz, "cy")? / 9525., paths))
}
fn color(n: Node<'_, '_>, default: &str) -> String {
    named(n, "srgbClr")
        .and_then(|c| c.attribute("val"))
        .filter(|v| v.len() == 6 && v.bytes().all(|b| b.is_ascii_hexdigit()))
        .map(|v| format!("#{v}"))
        .unwrap_or_else(|| default.into())
}
fn id(path: &str, sp: Node<'_, '_>) -> Result<String> {
    Ok(format!(
        "{path}#{}",
        named(sp, "cNvPr")
            .and_then(|n| n.attribute("id"))
            .context("对象缺少 ID")?
    ))
}
fn first_slide_number(presentation: &Document<'_>) -> i32 {
    presentation
        .root_element()
        .attribute("firstSlideNum")
        .and_then(|value| value.parse().ok())
        .unwrap_or(1)
}

struct ParsedScene {
    scene: TemplateScene,
    other_placeholder_indices: Vec<u32>,
    graphic_slot_sources: std::collections::BTreeMap<u32, u32>,
    theme: std::sync::Arc<table_theme::SlideTheme>,
    transition_sound: Option<TransitionSound>,
}

fn unavailable_object(sp: Node<'_, '_>, reason: String) -> Option<UnavailableObject> {
    let transform = named(sp, "xfrm").unwrap_or(sp);
    let off = named(transform, "off")?;
    let ext = named(transform, "ext")?;
    let bounds = [attr(off, "x").ok()?, attr(off, "y").ok()?, attr(ext, "cx").ok()?, attr(ext, "cy").ok()?]
        .map(|v| v / EMU_PER_PIXEL);
    let rotation = transform.attribute("rot").and_then(|v| v.parse::<i32>().ok()).unwrap_or(0);
    Some(UnavailableObject { bounds, reason, rotation: f64::from(rotation) / UNITS_PER_DEGREE })
}

fn read_scene(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    path: &str,
    root: Node<'_, '_>,
    defaults: Option<Node<'_, '_>>,
    text_flows: &std::collections::BTreeSet<&str>,
    issues: &mut Vec<(Option<String>, String)>,
    bullet_assets: &mut std::collections::BTreeMap<String, Picture>,
) -> Result<ParsedScene> {
    let tree = named(root, "spTree").context("缺少对象树")?;
    let template = matches!(root.tag_name().name(), "sldMaster" | "sldLayout");
    let (mut objects, grouping) = group::scene(tree)?;
    if template {
        objects.retain(|shape| placeholder::marker(*shape).is_none());
    }
    let graphic_slot_sources = tree
        .children()
        .filter_map(|shape| {
            let index = placeholder::graphic_source_index(shape)?;
            let number = named(shape, "cNvPr")?.attribute("id")?.parse().ok()?;
            Some((index, number))
        })
        .collect();
    let is_empty_graphic_slot = |shape: Node<'_, '_>| {
        shape.parent() == Some(tree) && placeholder::empty_graphic_index(shape).is_some()
    };
    let mut other_placeholder_indices: Vec<u32> = objects
        .iter()
        .filter(|shape| !is_empty_graphic_slot(**shape))
        .filter_map(|shape| placeholder::occupied_index(*shape))
        .collect();
    let mut shapes = Vec::new();
    let mut tables = vec![];
    let has_tables = objects.iter().any(|shape| named(*shape, "tbl").is_some());
    let (theme, sources) = if template {
        table_theme::SlideTheme::load_template(z, path, root, has_tables)?
    } else {
        table_theme::SlideTheme::load_with_sources(z, path, root, has_tables)?
    };
    let theme = std::sync::Arc::new(theme);
    let has_placeholders = objects
        .iter()
        .any(|shape| placeholder::marker(*shape).is_some());
    let (placeholder_layout, placeholder_master) = if has_placeholders {
        (
            sources.layout.as_deref().map(Document::parse).transpose()?,
            sources.master.as_deref().map(Document::parse).transpose()?,
        )
    } else {
        (None, None)
    };
    let mut bullet_pictures = Vec::new();
    let bullet_sources = [
        (Some(path), Some(root.document().root())),
        (
            sources.layout_part.as_deref(),
            placeholder_layout.as_ref().map(Document::root),
        ),
        (
            sources.master_part.as_deref(),
            placeholder_master.as_ref().map(Document::root),
        ),
        (Some("ppt/presentation.xml"), defaults),
    ];
    for (part, doc) in bullet_sources {
        if let (Some(part), Some(doc)) = (part, doc) {
            let links = picture::bullet_links(z, part, doc, bullet_assets)?;
            if !links.is_empty() {
                bullet_pictures.push((doc.document().root(), links));
            }
        }
    }
    let format = theme.format()?;
    let matrix = format
        .as_ref()
        .and_then(|doc| named(doc.root(), "fmtScheme"));
    let picture_links = if objects.iter().any(|s| {
        s.has_tag_name("pic")
            || (matches!(s.tag_name().name(), "sp" | "graphicFrame")
                && s.descendants().any(|node| node.has_tag_name("blipFill")))
    }) {
        std::sync::Arc::new(picture::links(z, path)?)
    } else {
        Default::default()
    };
    let has_media = objects.iter().any(|shape| media::kind(*shape).is_some());
    let sound = (!template)
        .then(|| transition_node(root))
        .flatten()
        .and_then(transition_sound_node);
    let media_links = if has_media || sound.is_some() {
        media::links(z, path)?
    } else {
        Default::default()
    };
    let transition_sound =
        sound.and_then(|sound| read_transition_sound(z, sound, &media_links, None));
    let timing = if has_media {
        media::timing(root)
    } else {
        Default::default()
    };
    let action_targets = if objects.iter().copied().any(show_action::needs_targets) {
        show_action::targets(z, path)?
    } else {
        Default::default()
    };
    let mut unavailable = Vec::new();
    for (layer, sp) in objects.into_iter().enumerate() {
        if is_empty_graphic_slot(sp) {
            continue;
        }
        let mut warn = |reason: String| issues.push((id(path, sp).ok(), reason));
        // 单个对象的导入错误不得中断整个页面，保留原始对象用于保存校验。
        let imported = (|| -> Result<()> {
            match sp.tag_name().name() {
                "graphicFrame" if named(sp, "tbl").is_some() => {
                    tables.push(table::read(
                        path,
                        sp,
                        layer,
                        &theme,
                        text_flows,
                        &bullet_pictures,
                        &picture_links,
                    ).context("表格无法显示")?);
                    return Ok(());
                }
                "graphicFrame" if chart::reference(sp).is_some() => {
                    shapes.push(chart::read_frame(z, path, sp, layer, &theme)?);
                    return Ok(());
                }
                "sp" | "pic" | "cxnSp" => {}
                other => anyhow::bail!("包含暂未呈现的对象 {other}"),
            }
            let media = media::kind(sp).map(|kind| {
                let node = named(sp, "cNvPr")
                    .and_then(|prop| prop.attribute("id"))
                    .and_then(|id| timing.get(id).copied());
                media::read(z, sp, kind, &media_links, node)
            });
            let inheritance = placeholder::Inheritance::resolve(
                sp,
                placeholder_layout.as_ref().map(Document::root_element),
                placeholder_master.as_ref().map(Document::root_element),
            );
            let local_transform = named(sp, "xfrm");
            let frames = || {
                local_transform
                    .or_else(|| inheritance.is_none().then_some(sp))
                    .into_iter()
                    .chain(
                        inheritance
                            .iter()
                            .flat_map(placeholder::Inheritance::frames),
                    )
            };
            let picture = if sp.tag_name().name() == "pic" {
                let transform = local_transform
                    .or_else(|| inheritance.as_ref().and_then(|item| item.frames().next()));
                match picture::read(sp, transform, &picture_links, &theme) {
                    Ok(p) => {
                        if z.index_for_name(&p.part).is_none()
                            && p.fallback_part
                                .as_ref()
                                .is_none_or(|part| z.index_for_name(part).is_none())
                        {
                            if media.is_some() {
                                None
                            } else {
                                anyhow::bail!("图片资源不存在");
                            }
                        } else {
                            Some(p)
                        }
                    }
                    Err(_) if media.is_some() => None,
                    Err(e) => {
                        anyhow::bail!("图片暂不可编辑：{e}");
                    }
                }
            } else {
                None
            };
            let offset = frames().find_map(|frame| named(frame, "off"));
            let extent = frames().find_map(|frame| named(frame, "ext"));
            let (Some(off), Some(ext)) = (offset, extent) else {
                // 放映中空占位符不显示，原件中的占位符仍由版式管理。
                if sp.has_tag_name((insert::P, "sp"))
                    && named(sp, "ph").is_some()
                    && !sp.descendants().any(|node| {
                        node.has_tag_name("t") && node.text().is_some_and(|text| !text.is_empty())
                    })
                {
                    return Ok(());
                }
                warn("使用继承布局".into());
                return Ok(());
            };
            let transform = frames().next().unwrap_or(sp);
            let ph = inheritance
                .as_ref()
                .map(|inherited| -> Result<Placeholder> {
                    Ok(Placeholder {
                        paint: inherited.fill(sp, &theme),
                        ..inherited.model(sp)?
                    })
                })
                .transpose()?;
            let runs: Vec<_> = sp
                .descendants()
                .filter(|n| n.is_element() && n.tag_name().name() == "t")
                .collect();
            let style = named(sp, "rPr").or_else(|| named(sp, "defRPr"));
            let textbox = named(sp, "cNvSpPr")
                .and_then(|n| n.attribute("txBox"))
                .is_some_and(|v| matches!(v, "1" | "true"));
            let mut geometry_supported = true;
            let geometry =
                if (!textbox || named(sp, "spPr").is_some_and(geometry::empty_solid_stroke))
                    && picture.is_none()
                    && media.is_none()
                    && named(sp, "ph").is_none()
                {
                    match geometry::read(
                        sp,
                        transform,
                        !runs.is_empty(),
                        &theme,
                        matrix,
                        false,
                        &picture_links,
                    ) {
                        Ok(model) => model,
                        Err(error) => {
                            if runs.is_empty() {
                                return Err(error);
                            }
                            warn(error.to_string());
                            geometry_supported = false;
                            None
                        }
                    }
                } else {
                    None
                };
            let is_line = geometry.as_ref().is_some_and(|g| g.kind.is_connector());
            let text = runs
                .iter()
                .map(|n| n.text().unwrap_or(""))
                .collect::<Vec<_>>()
                .join("");
            let shape_id = id(path, sp)?;
            let seed_text =
                geometry.as_ref().is_some_and(Geometry::has_text_region) || placeholder::seed_text(sp);
            let style = style.or_else(|| {
                if seed_text {
                    named(sp, "endParaRPr")
                } else {
                    None
                }
            });
            let mut paragraphs = rich_text::read(
                sp,
                defaults,
                &theme,
                seed_text,
                inheritance.as_ref(),
                &bullet_pictures,
            );
            if geometry.as_ref().is_some_and(|g| !g.has_text) {
                paragraphs.clear();
            }
            let plain = paragraphs.len() == 1
                && paragraphs[0].runs.len() == 1
                && paragraphs[0].runs[0].editable;
            let plain_flow =
                (plain && !text_flows.contains(shape_id.as_str())).then(|| paragraphs.pop().unwrap());
            let editable = geometry_supported && (picture.is_some()
                || media.is_some()
                || geometry.is_some()
                || (ph.is_some() && seed_text && plain_flow.is_some())
                || if paragraphs.is_empty() {
                    runs.len() == 1
                } else {
                    paragraphs.iter().flat_map(|p| &p.runs).any(|r| r.editable)
                });
            use show_action::Trigger;
            let show_action = show_action::read(sp, &action_targets, Trigger::Click);
            let show_hover_action = show_action::read(sp, &action_targets, Trigger::Hover);
            let can_edit_actions = !template && media.is_none() && !is_line;
            let can_edit_show_action = can_edit_actions
                && (show_action.is_some() || !show_action::has_link(sp, Trigger::Click));
            let can_edit_show_hover_action = can_edit_actions
                && (show_hover_action.is_some() || !show_action::has_link(sp, Trigger::Hover));
            let mut shape = Shape {
                covered_content: false,
                effects: object_effects::Effects::load(sp,&theme),
                effects_version: 0,
                id: shape_id,
                show_action,
                can_edit_show_action,
                show_action_version: 0,
                show_hover_action,
                can_edit_show_hover_action,
                show_hover_action_version: 0,
                textbox,
                textbox_body: textbox.then(|| geometry::read_text_body(sp)),
                text_anchor_version: 0,
                text_orientation_version: 0,
                text_rotation_version: 0,
                text_upright_version: 0,
                text_anchor_center_version: 0,
                text_edge_paragraph_spacing_version: 0,
                text_overflow_version: 0,
                text_columns_version: 0,
                text_body_layout: (textbox
                    || ph.is_some()
                    || geometry
                        .as_ref()
                        .is_some_and(|geometry| geometry.text_body.is_some()))
                .then(|| geometry::text_body_node(sp).and_then(geometry::text_layout))
                .flatten(),
                text_body_layout_version: 0,
                has_geometry_text_anchor: geometry.as_ref().is_some_and(|g| g.text_body.is_some())
                    && geometry::text_body_node(sp).is_some(),
                placeholder: ph,
                name: named(sp, "cNvPr")
                    .and_then(|n| n.attribute("name"))
                    .unwrap_or_default()
                    .into(),
                name_version: 0,
                layer,
                cell: None,
                picture,
                media,
                chart: None,
                geometry,
                endpoints: None,
                endpoints_version: 0,
                straight_frame: None,
                connections: [None; 2],
                connections_version: 0,
                ports: Vec::new(),
                route_version: 0,
                fill_version: 0,
                stroke_version: 0,
                arrow_versions: [0; 2],
                text,
                paragraphs,
                has_text_flow: false,
                plain_flow,
                x: attr(off, "x")? / 9525.,
                y: attr(off, "y")? / 9525.,
                w: attr(ext, "cx")? / 9525.,
                h: attr(ext, "cy")? / 9525.,
                size: style
                    .and_then(|s| s.attribute("sz"))
                    .and_then(|s| s.parse::<f64>().ok())
                    .unwrap_or(1800.)
                    / 75.,
                font: style
                    .and_then(|s| named(s, "latin"))
                    .and_then(|n| n.attribute("typeface"))
                    .and_then(|face| theme.latin_font(face))
                    .unwrap_or("Microsoft YaHei")
                    .into(),
                color: style
                    .and_then(text_color)
                    .map(|s| color(s, "#000000"))
                    .unwrap_or_else(|| "#000000".into()),
                editable,
                version: 0,
                color_version: 0,
                geometry_versions: [0; 4],
                rotation: (transform.attribute("rot").unwrap_or("0").parse::<i32>()? as f64 / 60000.)
                    .rem_euclid(360.),
                rotation_version: 0,
                text_flips: ["flipH", "flipV"]
                    .map(|key| matches!(transform.attribute(key), Some("1" | "true"))),
                can_color: false,
            };
            if shape.paragraphs.is_empty() {
                shape.can_color =
                    (!seed_text || !runs.is_empty()) && style.and_then(text_color).is_some();
            } else {
                shape.refresh_text();
            }
            if is_line {
                shape.connections = geometry::connections(sp)?;
                let g = shape.geometry.as_mut().unwrap();
                let points = line_points(
                    [shape.x, shape.y, shape.w, shape.h],
                    g.flip_h,
                    g.flip_v,
                    shape.rotation,
                );
                g.flip_h = false;
                g.flip_v = false;
                if g.route.is_none() {
                    if shape.rotation != 0. {
                        shape.straight_frame = Some(StraightFrame {
                            bounds: [shape.x, shape.y, shape.w, shape.h]
                                .map(|value| (value * EMU_PER_PIXEL).round() as i64),
                            rotation: (shape.rotation * UNITS_PER_DEGREE).round() as i32,
                            flips: shape.text_flips,
                        });
                    }
                    shape.rotation = 0.;
                }
                shape.set_endpoints(points, 0);
                if !template
                    && named(sp, "prstGeom").and_then(|node| node.attribute("prst")) == Some("line")
                {
                    shape.ports = vec![[-0.5, -0.5], [0.5, 0.5]];
                }
            }
            shape.update_ports();
            shapes.push(shape);
            Ok(())
        })();
        if let Err(error) = imported {
            let reason = format!("{error:#}");
            warn(reason.clone());
            if let Some(object) = unavailable_object(sp, reason) {
                unavailable.push(object);
            }
        }
    }
    other_placeholder_indices.retain(|index| {
        !shapes
            .iter()
            .any(|shape| shape.placeholder_index() == Some(*index))
            && !tables.iter().any(|table| {
                table
                    .placeholder
                    .as_ref()
                    .is_some_and(|slot| slot.index == *index)
            })
    });
    Ok(ParsedScene {
        scene: TemplateScene {
            unavailable,
            shapes,
            tables,
            grouping,
        },
        other_placeholder_indices,
        graphic_slot_sources,
        theme,
        transition_sound,
    })
}

pub(super) fn show_master_shapes(root: Node<'_, '_>) -> bool {
    !matches!(root.attribute("showMasterSp"), Some("0" | "false"))
}

const P: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const P14: &str = "http://schemas.microsoft.com/office/powerpoint/2010/main";
const P15: &str = "http://schemas.microsoft.com/office/powerpoint/2012/main";
const P159: &str = "http://schemas.microsoft.com/office/powerpoint/2015/09/main";
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";

fn transition_container<'a, 'i>(root: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    root.children().find(|child| {
        child.has_tag_name((P, "transition"))
            || (child.has_tag_name((MC, "AlternateContent"))
                && child.children().any(|branch| {
                    (branch.has_tag_name((MC, "Choice")) || branch.has_tag_name((MC, "Fallback")))
                        && branch
                            .children()
                            .any(|node| node.has_tag_name((P, "transition")))
                }))
    })
}

fn transition_node<'a, 'i>(root: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    transition_container(root).and_then(|child| {
        if child.has_tag_name((P, "transition")) {
            return Some(child);
        }
        if !child.has_tag_name((MC, "AlternateContent")) {
            return None;
        }
        child
            .children()
            .filter(|branch| {
                branch.has_tag_name((MC, "Choice"))
                    && branch.attribute("Requires").is_some_and(|namespaces| {
                        namespaces.split_whitespace().all(|prefix| {
                            let namespace = branch.lookup_namespace_uri(Some(prefix));
                            matches!(namespace, Some(P | P14))
                                || (matches!(namespace, Some(P15 | P159))
                                    && branch
                                        .children()
                                        .filter(|node| node.has_tag_name((P, "transition")))
                                        .filter_map(transition_effect)
                                        .any(|effect| {
                                            namespace == Some(P15) && is_box_transition(effect)
                                                || namespace == Some(P159)
                                                    && effect.has_tag_name((P159, "morph"))
                                        }))
                        })
                    })
            })
            .chain(
                child
                    .children()
                    .filter(|branch| branch.has_tag_name((MC, "Fallback"))),
            )
            .find_map(|branch| {
                branch
                    .children()
                    .find(|node| node.has_tag_name((P, "transition")))
            })
    })
}

fn transition_sound_node<'a, 'input>(transition: Node<'a, 'input>) -> Option<Node<'a, 'input>> {
    transition
        .children()
        .find(|node| node.has_tag_name((P, "sndAc")))
}

pub(crate) fn restore_transition_sound(
    bytes: &[u8],
    slide: &str,
    native: &str,
    sound_part: Option<&str>,
) -> Result<Option<TransitionSound>> {
    if native.is_empty() {
        return Ok(None);
    }
    let (mut archive, xml) = transition_document(bytes, slide, native)?;
    let document = Document::parse(&xml)?;
    let Some(action) = transition_node(document.root_element()).and_then(transition_sound_node)
    else {
        return Ok(None);
    };
    let links = media::links(&mut archive, slide)?;
    Ok(read_transition_sound(
        &mut archive,
        action,
        &links,
        sound_part,
    ))
}

fn read_transition_sound(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    action: Node<'_, '_>,
    links: &std::collections::BTreeMap<String, String>,
    pending: Option<&str>,
) -> Option<TransitionSound> {
    if action
        .children()
        .any(|node| node.has_tag_name((P, "endSnd")))
    {
        return Some(TransitionSound::Stop);
    }
    let start = action
        .children()
        .find(|node| node.has_tag_name((P, "stSnd")))?;
    let sound = start
        .children()
        .find(|node| node.has_tag_name((P, "snd")))?;
    let part = pending
        .filter(|part| {
            transition_sound_id(part)
                .is_some_and(|id| sound.attribute((R, "embed")) == Some(id.as_str()))
        })
        .or_else(|| {
            [sound.attribute((R, "embed")), sound.attribute((R, "link"))]
                .into_iter()
                .flatten()
                .filter_map(|id| links.get(id))
                .find(|target| media::playable_part(archive, target, MediaKind::Audio))
                .map(String::as_str)
        });
    let repeating = matches!(start.attribute("loop"), Some("1" | "true"));
    Some(TransitionSound::Start {
        name: sound.attribute("name").map(str::to_owned),
        clip: Media {
            kind: MediaKind::Audio,
            part: part.map(str::to_owned),
            asset: part.map(|path| Media::embedded_asset(path)),
            playback: MediaPlayback {
                volume: 1.,
                repeat_count: repeating.then(|| "indefinite".into()),
                ..Default::default()
            },
            can_trim: false,
            can_edit_playback: false,
            can_edit_autoplay: false,
            version: 0,
        },
    })
}

fn slide_transition(root: Node<'_, '_>) -> Option<SlideTransition> {
    let transition = transition_node(root)?;
    let effect = transition_effect(transition);
    let box_transition = effect.is_some_and(is_box_transition);
    Some(SlideTransition {
        effect: effect.map(|child| {
            (if box_transition {
                "box"
            } else {
                child.tag_name().name()
            })
            .into()
        }),
        direction: effect
            .and_then(|child| {
                if box_transition {
                    let inverted = ["invX", "invY"]
                        .into_iter()
                        .all(|name| matches!(child.attribute(name), Some("true" | "1")));
                    Some(if inverted { "out" } else { "in" })
                } else {
                    child.attribute("dir")
                }
            })
            .map(str::to_owned),
        orientation: effect
            .filter(|child| child.has_tag_name((P, "split")))
            .and_then(|child| child.attribute("orient"))
            .map(str::to_owned),
        spokes: effect
            .filter(|child| {
                child.has_tag_name((P, "wheel")) || child.has_tag_name((P14, "wheelReverse"))
            })
            .and_then(|child| child.attribute("spokes"))
            .and_then(|value| value.parse().ok()),
        through_black: effect
            .is_some_and(|child| matches!(child.attribute("thruBlk"), Some("1" | "true"))),
        prism_content: effect.is_some_and(|child| {
            child.has_tag_name((P14, "prism"))
                && matches!(child.attribute("isContent"), Some("1" | "true"))
        }),
        prism_inverted: effect.is_some_and(|child| {
            child.has_tag_name((P14, "prism"))
                && matches!(child.attribute("isInverted"), Some("1" | "true"))
        }),
        glitter_pattern: effect
            .filter(|child| child.has_tag_name((P14, "glitter")))
            .and_then(|child| child.attribute("pattern"))
            .map(str::to_owned),
        shred_pattern: effect
            .filter(|child| child.has_tag_name((P14, "shred")))
            .and_then(|child| child.attribute("pattern"))
            .map(str::to_owned),
        flythrough_bounce: effect.is_some_and(|child| {
            child.has_tag_name((P14, "flythrough"))
                && matches!(child.attribute("hasBounce"), Some("1" | "true"))
        }),
        morph_option: effect
            .filter(|child| child.has_tag_name((P159, "morph")))
            .and_then(|child| child.attribute("option"))
            .map(str::to_owned),
        advance_click: !matches!(transition.attribute("advClick"), Some("0" | "false")),
        advance_time: transition
            .attribute("advTm")
            .and_then(|value| value.parse().ok()),
        transition_duration: transition
            .attribute((P14, "dur"))
            .and_then(|value| value.parse().ok()),
        transition_speed: transition.attribute("spd").map(str::to_owned),
    })
}

fn transition_value(root: Node<'_, '_>, xml: &str) -> SlideTransitionValue {
    SlideTransitionValue {
        settings: slide_transition(root),
        native: transition_container(root)
            .map_or_else(String::new, |node| xml[node.range()].to_owned()),
        sound_part: None,
    }
}

fn transition_effect<'a, 'i>(transition: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    transition
        .children()
        .find(|child| child.is_element() && !matches!(child.tag_name().name(), "sndAc" | "extLst"))
}

fn is_box_transition(node: Node<'_, '_>) -> bool {
    node.has_tag_name((P15, "prstTrans")) && node.attribute("prst") == Some("box")
}

fn transition_nodes<'a, 'i>(container: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    std::iter::once(container)
        .chain(
            container
                .children()
                .filter(|branch| {
                    branch.has_tag_name((MC, "Choice")) || branch.has_tag_name((MC, "Fallback"))
                })
                .flat_map(|branch| branch.children()),
        )
        .filter(|node| node.has_tag_name((P, "transition")))
}

fn transition_document<'a>(
    bytes: &'a [u8],
    slide: &str,
    native: &str,
) -> Result<(ZipArchive<Cursor<&'a [u8]>>, String)> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let mut xml = part(&mut archive, slide)?;
    let mut spans = vec![];
    add_transition_span(Document::parse(&xml)?.root_element(), native, &mut spans)?;
    for (range, text) in spans {
        xml.replace_range(range, &text);
    }
    Ok((archive, xml))
}

pub(crate) fn edit_slide_transition(
    bytes: &[u8],
    slide: &str,
    current: &str,
    previous: &SlideTransition,
    desired: &SlideTransition,
    sound: Option<&TransitionSoundEdit>,
) -> Result<SlideTransitionValue> {
    let (_, mut xml) = transition_document(bytes, slide, current)?;
    let mut spans = vec![];
    if transition_container(Document::parse(&xml)?.root_element()).is_none() {
        let root = Document::parse(&xml)?;
        add_transition_span(
            root.root_element(),
            &format!(r#"<p:transition xmlns:p="{P}"/>"#),
            &mut spans,
        )?;
        for (range, text) in spans.drain(..) {
            xml.replace_range(range, &text);
        }
    }
    let document = Document::parse(&xml)?;
    let root = document.root_element();
    let container = transition_container(root).context("缺少转场")?;
    let click = (previous.advance_click != desired.advance_click).then(|| {
        (
            "advClick",
            Some(u8::from(desired.advance_click).to_string()),
        )
    });
    let after = (previous.advance_time != desired.advance_time)
        .then(|| ("advTm", desired.advance_time.map(|ms| ms.to_string())));
    let effect_changed = previous.effect != desired.effect;
    let extension = match desired.effect.as_deref() {
        Some("box") => Some((P15, "aaw15")),
        Some("morph") => Some((P159, "aaw159")),
        Some(
            "flash" | "pan" | "conveyor" | "gallery" | "reveal" | "doors" | "window" | "flip"
            | "switch" | "ferris" | "prism" | "vortex" | "ripple" | "honeycomb" | "glitter"
            | "warp" | "flythrough" | "shred",
        ) => Some((P14, "aaw14")),
        _ => None,
    };
    let old_spokes = previous.spokes.map(|value| value.to_string());
    let new_spokes = desired.spokes.map(|value| value.to_string());
    let old_black = previous.through_black.then(|| "1".to_owned());
    let new_black = desired.through_black.then(|| "1".to_owned());
    let old_content = previous.prism_content.then(|| "1".to_owned());
    let new_content = desired.prism_content.then(|| "1".to_owned());
    let old_inverted = previous.prism_inverted.then(|| "1".to_owned());
    let new_inverted = desired.prism_inverted.then(|| "1".to_owned());
    let old_bounce = previous.flythrough_bounce.then(|| "1".to_owned());
    let new_bounce = desired.flythrough_bounce.then(|| "1".to_owned());
    let old_pattern = previous
        .glitter_pattern
        .as_ref()
        .or(previous.shred_pattern.as_ref())
        .cloned();
    let new_pattern = desired
        .glitter_pattern
        .as_ref()
        .or(desired.shred_pattern.as_ref())
        .cloned();
    let old_morph = previous
        .morph_option
        .clone()
        .or_else(|| (previous.effect.as_deref() == Some("morph")).then(|| "byObject".to_owned()));
    let new_morph = desired
        .morph_option
        .clone()
        .or_else(|| (desired.effect.as_deref() == Some("morph")).then(|| "byObject".to_owned()));
    let effect_attributes = [
        ("dir", &previous.direction, &desired.direction),
        ("orient", &previous.orientation, &desired.orientation),
        ("spokes", &old_spokes, &new_spokes),
        ("thruBlk", &old_black, &new_black),
        ("isContent", &old_content, &new_content),
        ("isInverted", &old_inverted, &new_inverted),
        ("pattern", &old_pattern, &new_pattern),
        ("hasBounce", &old_bounce, &new_bounce),
        ("option", &old_morph, &new_morph),
    ];
    for transition in transition_nodes(container) {
        patch_attributes(
            transition,
            &xml,
            [click.clone(), after.clone()].into_iter().flatten(),
            &mut spans,
        )?;
        let box_transition = desired.effect.as_deref() == Some("box");
        if box_transition && !effect_changed {
            if previous.direction != desired.direction
                && let Some(effect) =
                    transition_effect(transition).filter(|node| is_box_transition(*node))
            {
                let inverted =
                    (desired.direction.as_deref() == Some("out")).then(|| "1".to_owned());
                patch_attributes(
                    effect,
                    &xml,
                    [("invX", inverted.clone()), ("invY", inverted)],
                    &mut spans,
                )?;
            }
        } else if effect_changed && (extension.is_none() || transition_effect(transition).is_none())
        {
            let native = desired.effect.as_ref().map_or_else(String::new, |effect| {
                if extension.is_some() {
                    return format!(r#"<p:fade xmlns:p="{P}"/>"#);
                }
                let mut tag = format!(r#"<p:{effect} xmlns:p="{P}""#);
                for (name, _, value) in effect_attributes {
                    if let Some(value) = value {
                        tag.push_str(&format!(r#" {name}="{value}""#));
                    }
                }
                tag.push_str("/>");
                tag
            });
            if let Some(effect) = transition_effect(transition) {
                spans.push((effect.range(), native));
            } else if !native.is_empty() {
                let end = opening_end(transition, &xml)?;
                if xml.as_bytes()[end - 1] == b'/' {
                    let name = xml[transition.range()]
                        .trim_start_matches('<')
                        .split(|c: char| c.is_ascii_whitespace() || matches!(c, '/' | '>'))
                        .next()
                        .context("缺少转场标签")?;
                    spans.push((end - 1..end + 1, format!(">{native}</{name}>")));
                } else {
                    spans.push((end + 1..end + 1, native));
                }
            }
        } else if let Some(effect) = transition_effect(transition).filter(|node| {
            desired.effect.as_deref() == Some(node.tag_name().name())
                || (desired.effect.as_deref() == Some("wheelReverse")
                    && node.has_tag_name((P, "wheel")))
        }) {
            patch_attributes(
                effect,
                &xml,
                effect_attributes
                    .into_iter()
                    .filter(|(_, before, after)| before != after)
                    .map(|(name, _, value)| (name, value.clone())),
                &mut spans,
            )?;
        }
    }
    spans.sort_by_key(|(range, _)| range.start);
    for (range, text) in spans.drain(..).rev() {
        xml.replace_range(range, &text);
    }
    if let Some(sound) = sound {
        write_transition_sound(&mut xml, sound)?;
    }
    if effect_changed && let Some((namespace, prefix)) = extension {
        let markup = if namespace == P15 {
            let flags = if desired.direction.as_deref() == Some("out") {
                r#" invX="1" invY="1""#
            } else {
                ""
            };
            format!(r#"<{prefix}:prstTrans xmlns:{prefix}="{namespace}" prst="box"{flags}/>"#)
        } else {
            let effect = desired.effect.as_deref().context("缺少扩展转场效果")?;
            let mut tag = format!(r#"<{prefix}:{effect} xmlns:{prefix}="{namespace}""#);
            for (name, _, value) in effect_attributes {
                if let Some(value) = value {
                    tag.push_str(&format!(r#" {name}="{value}""#));
                }
            }
            tag.push_str("/>");
            tag
        };
        write_extension_transition(&mut xml, namespace, prefix, &markup)?;
    }
    if previous.transition_duration != desired.transition_duration {
        write_transition_duration(&mut xml, desired.transition_duration)?;
    }
    let document = Document::parse(&xml)?;
    Ok(transition_value(document.root_element(), &xml))
}

fn write_extension_transition(
    xml: &mut String,
    namespace: &str,
    prefix: &str,
    markup: &str,
) -> Result<()> {
    let document = Document::parse(xml)?;
    let root = document.root_element();
    let container = transition_container(root).context("缺少转场")?;
    let reusable = container
        .children()
        .filter(|branch| branch.has_tag_name((MC, "Choice")))
        .find_map(|branch| {
            let supported = branch.attribute("Requires").is_some_and(|requires| {
                let mut namespaces = requires
                    .split_whitespace()
                    .map(|prefix| branch.lookup_namespace_uri(Some(prefix)));
                namespaces.clone().any(|uri| uri == Some(namespace))
                    && namespaces.all(|uri| matches!(uri, Some(P | P14)) || uri == Some(namespace))
            });
            if !supported {
                return None;
            }
            branch
                .children()
                .find(|node| node.has_tag_name((P, "transition")))
                .map(|node| (branch, node))
        });
    let active = reusable
        .map(|(_, node)| node)
        .or_else(|| transition_node(root))
        .context("缺少兼容转场")?;
    let range = active.range();
    let mut primary = xml[range.clone()].to_owned();
    let effect = transition_effect(active).context("缺少兼容效果")?.range();
    primary.replace_range(effect.start - range.start..effect.end - range.start, markup);
    if let Some((branch, _)) = reusable {
        let branch_range = branch.range();
        let insert_at = opening_end(container, xml)? + 1;
        let mut updated = xml[branch_range.clone()].to_owned();
        updated.replace_range(
            range.start - branch_range.start..range.end - branch_range.start,
            &primary,
        );
        xml.replace_range(branch_range, "");
        xml.insert_str(insert_at, &updated);
    } else if container == active {
        let wrapped = format!(
            r#"<mc:AlternateContent xmlns:mc="{MC}" xmlns:{prefix}="{namespace}"><mc:Choice Requires="{prefix}">{primary}</mc:Choice><mc:Fallback>{fallback}</mc:Fallback></mc:AlternateContent>"#,
            fallback = &xml[range.clone()]
        );
        xml.replace_range(range, &wrapped);
    } else {
        // The existing transition may inherit prefixes from its compatibility branch.
        let namespaces = active
            .namespaces()
            .filter_map(|namespace| {
                let name = namespace.name()?;
                (!matches!(name, "xml" | "aawMc")
                    && name != prefix
                    && container.lookup_namespace_uri(Some(name)) != Some(namespace.uri()))
                .then(|| {
                    let uri = insert::escape(namespace.uri());
                    format!(r#" xmlns:{name}="{uri}""#)
                })
            })
            .collect::<String>();
        let default_namespace = active
            .lookup_namespace_uri(None)
            .filter(|uri| container.lookup_namespace_uri(None) != Some(*uri))
            .map(|uri| format!(r#" xmlns="{}""#, insert::escape(uri)))
            .unwrap_or_default();
        let choice = format!(
            r#"<aawMc:Choice xmlns:aawMc="{MC}" xmlns:{prefix}="{namespace}"{namespaces}{default_namespace} Requires="{prefix}">{primary}</aawMc:Choice>"#
        );
        let insert_at = opening_end(container, xml)? + 1;
        xml.insert_str(insert_at, &choice);
    }
    Ok(())
}

fn transition_sound_id(part: &str) -> Option<String> {
    let (MediaFormat::Wav, digest) = MediaFormat::from_part(part)? else {
        return None;
    };
    Some(format!("rId-aaw-transition-{digest}"))
}

fn write_transition_sound(xml: &mut String, edit: &TransitionSoundEdit) -> Result<()> {
    let document = Document::parse(xml)?;
    let root = document.root_element();
    let container = transition_container(root).context("缺少转场")?;
    let mut spans = vec![];
    for transition in transition_nodes(container) {
        let existing = transition_sound_node(transition);
        let native = match edit {
            TransitionSoundEdit::None => String::new(),
            TransitionSoundEdit::Stop => format!(r#"<p:sndAc xmlns:p="{P}"><p:endSnd/></p:sndAc>"#),
            TransitionSoundEdit::Import {
                part,
                name,
                looping,
            } => {
                let id = transition_sound_id(part).context("无效的转场声音部件")?;
                let flag = u8::from(*looping);
                let name = insert::escape(name);
                format!(
                    r#"<p:sndAc xmlns:p="{P}"><p:stSnd loop="{flag}"><p:snd xmlns:r="{R}" r:embed="{id}" name="{name}"/></p:stSnd></p:sndAc>"#
                )
            }
            TransitionSoundEdit::Once | TransitionSoundEdit::Loop => {
                let start = existing.and_then(|action| {
                    action
                        .children()
                        .find(|node| node.has_tag_name((P, "stSnd")))
                });
                if let Some(start) = start {
                    let value = matches!(edit, TransitionSoundEdit::Loop);
                    patch_attributes(
                        start,
                        xml,
                        [("loop", Some(u8::from(value).to_string()))],
                        &mut spans,
                    )?;
                }
                continue;
            }
        };
        if let Some(existing) = existing {
            spans.push((existing.range(), native));
        } else if !native.is_empty() {
            let end = opening_end(transition, xml)?;
            if xml.as_bytes()[end - 1] == b'/' {
                let name = xml[transition.range()]
                    .trim_start_matches('<')
                    .split(|c: char| c.is_ascii_whitespace() || matches!(c, '/' | '>'))
                    .next()
                    .context("缺少转场标签")?;
                spans.push((end - 1..end + 1, format!(">{native}</{name}>")));
            } else {
                let at = transition_effect(transition).map_or(end + 1, |effect| effect.range().end);
                spans.push((at..at, native));
            }
        }
    }
    for (range, text) in spans.into_iter().rev() {
        xml.replace_range(range, &text);
    }
    Ok(())
}

fn write_transition_duration(xml: &mut String, duration: Option<u32>) -> Result<()> {
    let document = Document::parse(xml)?;
    let container = transition_container(document.root_element()).context("缺少转场")?;
    let mut spans = vec![];
    if let Some(duration) = duration.filter(|_| {
        container.has_tag_name((P, "transition")) && container.attribute((P14, "dur")).is_none()
    }) {
        let range = container.range();
        let fallback = &xml[range.clone()];
        let opening = opening_end(container, xml)? - range.start;
        let at = opening - usize::from(fallback.as_bytes()[opening - 1] == b'/');
        let choice = format!(
            r#"{head} dur:dur="{duration}"{tail}"#,
            head = &fallback[..at],
            tail = &fallback[at..]
        );
        let wrapped = format!(
            r#"<mc:AlternateContent xmlns:mc="{MC}" xmlns:dur="{P14}"><mc:Choice Requires="dur">{choice}</mc:Choice><mc:Fallback>{fallback}</mc:Fallback></mc:AlternateContent>"#
        );
        spans.push((range, wrapped));
    } else {
        for transition in transition_nodes(container) {
            if let Some(attr) = transition.attribute_node((P14, "dur")) {
                if let Some(duration) = duration {
                    spans.push((attr.range_value(), duration.to_string()));
                } else {
                    spans.push((attr.range(), String::new()));
                }
            } else if let Some((duration, prefix)) = duration.zip(
                transition
                    .parent()
                    .filter(|p| p.has_tag_name((MC, "Choice")))
                    .and_then(|p| p.attribute("Requires"))
                    .and_then(|requires| {
                        requires.split_whitespace().find(|prefix| {
                            transition.lookup_namespace_uri(Some(prefix)) == Some(P14)
                        })
                    }),
            ) {
                let end = opening_end(transition, xml)?;
                let at = end - usize::from(xml.as_bytes()[end - 1] == b'/');
                spans.push((at..at, format!(r#" {prefix}:dur="{duration}""#)));
            } else if let Some(duration) = duration
                && transition_effect(transition).is_some_and(|effect| {
                    is_box_transition(effect) || effect.has_tag_name((P159, "morph"))
                })
            {
                let end = opening_end(transition, xml)?;
                let prefix = transition.lookup_prefix(P14).unwrap_or("aawDuration");
                let declaration = if transition.lookup_namespace_uri(Some(prefix)) == Some(P14) {
                    String::new()
                } else {
                    format!(r#" xmlns:{prefix}="{P14}""#)
                };
                spans.push((
                    end..end,
                    format!(r#"{declaration} {prefix}:dur="{duration}""#),
                ));
            }
        }
    }
    for (range, text) in spans.into_iter().rev() {
        xml.replace_range(range, &text);
    }
    Ok(())
}

pub(crate) fn visibility_key(slide: &str) -> String {
    format!("{slide}#slide-visibility")
}

pub(crate) fn slide_name_key(slide: &str) -> String {
    format!("{slide}#slide-name")
}

pub(crate) fn transition_key(slide: &str) -> String {
    format!("{slide}#transition")
}

fn add_transition_span(
    root: Node<'_, '_>,
    native: &str,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    if let Some(existing) = transition_container(root) {
        spans.push((existing.range(), native.to_owned()));
    } else if !native.is_empty() {
        let insertion_point = root
            .children()
            .rfind(|node| node.has_tag_name((P, "cSld")) || node.has_tag_name((P, "clrMapOvr")))
            .context("缺少幻灯片内容")?
            .range()
            .end;
        spans.push((insertion_point..insertion_point, native.to_owned()));
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn reads_compatibility_transition_and_ignores_animation_nodes() -> Result<()> {
    let xml = format!(
        r#"<p:sld xmlns:p="{P}" xmlns:mc="{MC}" xmlns:new="urn:unsupported" xmlns:office="{P14}">
        <p:cSld/><p:timing><p:transition advTm="9000"/></p:timing>
        <mc:AlternateContent>
          <mc:Choice Requires="new"><p:transition advTm="2000"/></mc:Choice>
          <mc:Choice Requires="office"><p:transition office:dur="1750" advTm="0" advClick="false"><p:fade/></p:transition></mc:Choice>
          <mc:Fallback><p:transition spd="fast"><p:wipe/><p:sndAc/></p:transition></mc:Fallback>
        </mc:AlternateContent></p:sld>"#
    );
    let root = Document::parse(&xml)?;
    let transition = slide_transition(root.root_element()).context("缺少转场")?;
    assert_eq!(transition.effect.as_deref(), Some("fade"));
    assert_eq!(transition.transition_duration, Some(1750));
    assert_eq!(transition.advance_time, Some(0));
    assert!(!transition.advance_click);
    let xml = xml.replace(r#"Requires="office""#, r#"Requires="new office""#);
    let root = Document::parse(&xml)?;
    let fallback = slide_transition(root.root_element()).context("缺少兼容转场")?;
    assert_eq!(fallback.effect.as_deref(), Some("wipe"));
    assert_eq!(fallback.transition_speed.as_deref(), Some("fast"));
    assert_eq!(fallback.advance_time, None);
    assert!(fallback.advance_click);
    Ok(())
}

#[cfg(test)]
#[test]
fn transition_effect_and_duration_preserve_native_sound_and_fallback() -> Result<()> {
    let slide = "ppt/slides/slide1.xml";
    let sound = "<p:sndAc><p:endSnd/></p:sndAc>";
    let native = format!(
        r#"<p:transition xmlns:p="{P}" spd="slow" advClick="0"><p:fade/>{sound}</p:transition>"#
    );
    let source = crate::document::render(
        &blank_deck()?,
        &[(transition_key(slide), native.clone())].into(),
        None,
        &Default::default(),
    )?;
    let previous = read(&source, &Default::default())?.slides[0]
        .transition
        .settings
        .clone()
        .context("缺少转场")?;
    let desired = SlideTransition {
        effect: Some("wipe".into()),
        transition_duration: Some(1600),
        ..previous.clone()
    };
    let edited = edit_slide_transition(&source, slide, &native, &previous, &desired, None)?;
    assert_eq!(edited.settings.as_ref(), Some(&desired));
    assert_eq!(edited.native.matches(sound).count(), 2);
    assert_eq!(edited.native.matches(r#"advClick="0""#).count(), 2);
    assert_eq!(edited.native.matches("<p:wipe ").count(), 2);
    assert!(!edited.native.contains("<p:fade"));
    let silent = edit_slide_transition(
        &source,
        slide,
        &edited.native,
        &desired,
        &desired,
        Some(&TransitionSoundEdit::None),
    )?;
    assert!(!silent.native.contains("sndAc"));
    let stopped = edit_slide_transition(
        &source,
        slide,
        &silent.native,
        &desired,
        &desired,
        Some(&TransitionSoundEdit::Stop),
    )?;
    assert_eq!(stopped.native.matches("<p:endSnd/>").count(), 2);
    assert_eq!(stopped.settings.as_ref(), Some(&desired));
    assert_eq!(
        restore_transition_sound(&source, slide, &stopped.native, None)?,
        Some(TransitionSound::Stop)
    );
    let removed = SlideTransition {
        effect: None,
        transition_duration: None,
        ..desired.clone()
    };
    let edited = edit_slide_transition(&source, slide, &edited.native, &desired, &removed, None)?;
    assert_eq!(edited.settings.as_ref(), Some(&removed));
    assert_eq!(edited.native.matches(sound).count(), 2);
    assert!(!edited.native.contains("<p:wipe "));
    Ok(())
}

#[cfg(test)]
#[test]
fn split_direction_edit_preserves_fallback_and_transition_sound() -> Result<()> {
    let slide = "ppt/slides/slide1.xml";
    let sound = "<p:sndAc><p:endSnd/></p:sndAc>";
    let native = format!(
        r#"<mc:AlternateContent xmlns:mc="{MC}" xmlns:p="{P}" xmlns:p14="{P14}">
        <mc:Choice Requires="p14"><p:transition p14:dur="900" advTm="2100"><p:split dir="out" orient="horz"/>{sound}</p:transition></mc:Choice>
        <mc:Fallback><p:transition advTm="2100"><p:wipe dir="u"/>{sound}</p:transition></mc:Fallback>
        </mc:AlternateContent>"#
    );
    let source = crate::document::render(
        &blank_deck()?,
        &[(transition_key(slide), native.clone())].into(),
        None,
        &Default::default(),
    )?;
    let previous = read(&source, &Default::default())?.slides[0]
        .transition
        .settings
        .clone()
        .context("缺少转场")?;
    assert_eq!(previous.direction.as_deref(), Some("out"));
    assert_eq!(previous.orientation.as_deref(), Some("horz"));
    let desired = SlideTransition {
        direction: Some("in".into()),
        orientation: Some("vert".into()),
        ..previous.clone()
    };
    let edited = edit_slide_transition(&source, slide, &native, &previous, &desired, None)?;
    assert_eq!(edited.settings.as_ref(), Some(&desired));
    assert!(
        edited
            .native
            .contains(r#"<p:split dir="in" orient="vert"/>"#)
    );
    assert!(edited.native.contains(r#"<p:wipe dir="u"/>"#));
    assert_eq!(edited.native.matches(sound).count(), 2);
    assert_eq!(edited.native.matches(r#"advTm="2100""#).count(), 2);
    Ok(())
}

#[cfg(test)]
#[test]
fn box_transition_preserves_fallback_and_reuses_its_choice() -> Result<()> {
    let source = blank_deck()?;
    let slide = "ppt/slides/slide1.xml";
    let native = format!(
        r#"<p:transition xmlns:p="{P}" advTm="2000"><p:wipe dir="u"/><p:sndAc><p:endSnd/></p:sndAc></p:transition>"#
    );
    let previous = SlideTransition {
        effect: Some("wipe".into()),
        direction: Some("u".into()),
        advance_time: Some(2000),
        ..Default::default()
    };
    let inside = SlideTransition {
        effect: Some("box".into()),
        direction: Some("in".into()),
        ..previous.clone()
    };
    let boxed = edit_slide_transition(&source, slide, &native, &previous, &inside, None)?;
    assert_eq!(boxed.settings.as_ref(), Some(&inside));
    assert!(
        boxed
            .native
            .contains(&format!("<mc:Fallback>{native}</mc:Fallback>"))
    );
    let outside = SlideTransition {
        direction: Some("out".into()),
        transition_duration: Some(1500),
        ..inside.clone()
    };
    let inverted = edit_slide_transition(&source, slide, &boxed.native, &inside, &outside, None)?;
    assert_eq!(inverted.settings.as_ref(), Some(&outside));
    assert!(inverted.native.contains(r#"prst="box" invX="1" invY="1""#));
    assert!(
        inverted
            .native
            .contains(&format!("<mc:Fallback>{native}</mc:Fallback>"))
    );
    let faded = SlideTransition {
        effect: Some("fade".into()),
        direction: None,
        ..outside.clone()
    };
    let switched = edit_slide_transition(&source, slide, &inverted.native, &outside, &faded, None)?;
    let outside_again =
        edit_slide_transition(&source, slide, &switched.native, &faded, &outside, None)?;
    assert_eq!(outside_again.settings.as_ref(), Some(&outside));
    assert_eq!(outside_again.native.matches("<mc:Choice").count(), 1);
    assert_eq!(outside_again.native.matches("endSnd").count(), 2);
    Ok(())
}

fn template_scene(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    path: &str,
    root: Node<'_, '_>,
    defaults: Option<Node<'_, '_>>,
    bullet_assets: &mut std::collections::BTreeMap<String, Picture>,
) -> Option<TemplateScene> {
    let tree = named(root, "spTree")?;
    if !tree.children().any(|shape| {
        shape.is_element()
            && !matches!(shape.tag_name().name(), "nvGrpSpPr" | "grpSpPr" | "extLst")
            && placeholder::marker(shape).is_none()
    }) {
        return None;
    }
    let mut warnings = vec![];
    let scene = read_scene(
        z,
        path,
        root,
        defaults,
        &Default::default(),
        &mut warnings,
        bullet_assets,
    )
    .ok()?
    .scene;
    if scene.shapes.is_empty() && scene.tables.is_empty() && scene.unavailable.is_empty() {
        return None;
    }
    Some(scene)
}

fn show_properties(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    presentation: Node<'_, '_>,
    parts: &[SlidePart],
) -> Result<ShowProperties> {
    let xml = layout::related(z, "ppt/presentation.xml", "presProps")?
        .filter(|path| z.index_for_name(path).is_some())
        .map(|path| part(z, &path))
        .transpose()?;
    let doc = xml.as_deref().map(Document::parse).transpose()?;
    let show = doc.as_ref().and_then(|doc| {
        doc.root_element()
            .children()
            .find(|node| node.has_tag_name((P, "showPr")))
    });
    let value = |key| show.and_then(|node| node.attribute(key));
    let slide_range = show
        .and_then(|node| {
            node.children()
                .find(|child| child.has_tag_name((P, "sldRg")))
        })
        .and_then(|range| {
            let start = range.attribute("st")?.parse::<usize>().ok()?;
            let end = range.attribute("end")?.parse::<usize>().ok()?;
            (start > 0 && start <= end).then_some([start, end])
        });
    let custom_show = show
        .and_then(|node| {
            node.children()
                .find(|child| child.has_tag_name((P, "custShow")))
        })
        .and_then(|show| show.attribute("id")?.parse().ok());
    let custom_shows = show_settings::catalogue(presentation, parts);
    Ok(ShowProperties {
        settings: ShowSettings {
            show_type: show_settings::show_type(show),
            looping: matches!(value("loop"), Some("true" | "1")),
            use_timings: !matches!(value("useTimings"), Some("false" | "0")),
            show_animation: !matches!(value("showAnimation"), Some("false" | "0")),
            slide_range,
            custom_show,
            custom_shows,
        },
        version: 0,
    })
}

pub fn read(bytes: &[u8], text_flows: &std::collections::BTreeSet<&str>) -> Result<Deck> {
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let presentation = part(&mut z, "ppt/presentation.xml")?;
    let presentation = Document::parse(&presentation)?;
    let (width, height, paths) = pages(&mut z, &presentation)?;
    let show_properties = show_properties(&mut z, presentation.root_element(), &paths)?;
    let defaults = named(presentation.root(), "defaultTextStyle");
    let mut slides = Vec::new();
    let mut bullet_pictures = std::collections::BTreeMap::new();
    let (masters, layouts, mut themes) =
        layout::catalog(&mut z, &presentation, &mut bullet_pictures)?;
    let mut warnings = Vec::new();
    let mut import_restrictions = std::collections::BTreeMap::<_, std::collections::BTreeSet<_>>::new();
    for SlidePart { path, .. } in paths {
        let xml = part(&mut z, &path)?;
        let d = Document::parse(&xml)?;
        let mut issues = Vec::new();
        let ParsedScene {
            scene:
                TemplateScene {
                    unavailable,
                    shapes,
                    tables,
                    grouping,
                },
            other_placeholder_indices,
            graphic_slot_sources,
            theme,
            transition_sound,
        } = read_scene(
            &mut z,
            &path,
            d.root_element(),
            defaults,
            text_flows,
            &mut issues,
            &mut bullet_pictures,
        )?;
        for (object, reason) in issues {
            import_restrictions.entry(path.clone()).or_default().insert(object);
            let warning = format!("{path} {reason}");
            if !warnings.contains(&warning) {
                warnings.push(warning);
            }
        }
        let theme_part = theme.palette.as_ref().map(|(part, palette)| {
            themes
                .entry(part.clone())
                .or_insert_with(|| palette.clone());
            part.clone()
        });
        let notes = notes::read(&mut z, &path)?;
        use table_theme::ResolvedBackground;
        let (background, background_gradient, background_picture, background_pattern) = match theme
            .background
            .as_ref()
        {
            Some(ResolvedBackground::Paint(paint)) => {
                (paint.color.clone(), paint.gradient.clone(), None, None)
            }
            Some(ResolvedBackground::Picture(picture)) => (None, None, Some(picture.view()), None),
            Some(ResolvedBackground::Pattern(pattern)) => (None, None, None, Some(pattern.clone())),
            None => (None, None, None, None),
        };
        let mut slide = Slide {
            unavailable,
            appearance: layout::page_appearance(&mut z, &path, d.root_element(), Some(&theme)),
            id: path,
            theme: theme_part,
            layout: theme.layout.clone(),
            layout_version: 0,
            show_master_shapes: show_master_shapes(d.root_element()),
            transition: transition_value(d.root_element(), &xml),
            transition_version: 0,
            transition_sound,
            hidden_in_show: matches!(d.root_element().attribute("show"), Some("0" | "false")),
            visibility_version: 0,
            name: named(d.root(), "cSld")
                .and_then(|common| common.attribute("name"))
                .unwrap_or_default()
                .to_owned(),
            name_version: 0,
            show_animations: show_animation::read(d.root_element()),
            animation_version: 0,
            animation_native: None,
            other_placeholder_indices,
            graphic_slot_sources,
            notes,
            tables,
            grouping,
            grouping_version: 0,
            background: background.unwrap_or_else(|| "#ffffff".into()),
            background_gradient,
            background_picture,
            background_pattern,
            background_overlay: theme.background_overlay.clone(),
            background_inner_shadow: theme.background_inner_shadow.clone(),
            background_glow: theme.background_glow.clone(),
            background_outer_shadow: theme.background_outer_shadow.clone(),
            background_reflection: theme.background_reflection.clone(),
            background_opacity: match &theme.background {
                Some(ResolvedBackground::Paint(paint))
                    if paint.color.is_some() && paint.opacity < 1. =>
                {
                    Some(paint.opacity)
                }
                _ => None,
            },
            background_edges: theme.background_edges,
            shapes,
        };
        show_animation::import_fixed_layout_paths(d.root_element(), &mut slide, [width, height])?;
        show_animation::resolve_animation_colors(d.root_element(), &mut slide.show_animations, &theme);
        slides.push(slide);
    }
    let mut deck = Deck {
        width,
        height,
        first_slide_number: first_slide_number(&presentation),
        slides,
        show_properties,
        bullet_pictures,
        warnings,
        import_restrictions,
        themes,
        masters,
        layouts,
        print_masters: print_fields::read(&mut z)?,
    };
    deck.refresh_slide_numbers(0);
    Ok(deck)
}
fn text_span(
    node: Node<'_, '_>,
    xml: &str,
    replacement: String,
) -> Result<(std::ops::Range<usize>, String)> {
    let range = node.range();
    let body = &xml[range.clone()];
    if let Some(open) = body.strip_suffix("/>") {
        let name = open
            .trim_start_matches('<')
            .split_whitespace()
            .next()
            .context("缺少 XML 标签名")?;
        return Ok((range, format!("{open}>{replacement}</{name}>")));
    }
    let pos = range.start + body.rfind("</").context("缺少结束标签")?;
    let span = if matches!(node.tag_name().name(), "t" | "v")
        || node.has_tag_name((chart::chart_ex::CX, "pt"))
    {
        let mut text = node.children().filter(|n| n.is_text());
        let span = text.next().map(|n| n.range()).unwrap_or(pos..pos);
        ensure!(text.next().is_none(), "暂不支持分散的文字内容");
        span
    } else {
        pos..pos
    };
    Ok((span, replacement))
}
const PAGE_SIZE_KEY: &str = "ppt/presentation.xml#page-size";

pub(crate) fn page_size_px(value: f64) -> f64 {
    (value * 9525.).round() / 9525.
}

pub(crate) fn page_size_value(deck: &crate::document::Deck) -> (String, String) {
    (
        PAGE_SIZE_KEY.into(),
        serde_json::json!([deck.width, deck.height]).to_string(),
    )
}

pub fn save(
    bytes: &[u8],
    edits: &Edits,
    order: Option<&[usize]>,
    deleted_objects: &std::collections::BTreeSet<String>,
) -> Result<Vec<u8>> {
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let presentation = if order.is_some() || edits.keys().any(|key| key.ends_with(":flow")) {
        Some(part(&mut z, "ppt/presentation.xml")?)
    } else {
        None
    };
    let presentation = presentation.as_deref().map(Document::parse).transpose()?;
    let defaults = presentation
        .as_ref()
        .and_then(|doc| named(doc.root(), "defaultTextStyle"));
    let mut slide_numbers = std::collections::BTreeMap::new();
    if let (Some(order), Some(presentation)) = (order, &presentation) {
        let (_, _, paths) = pages(&mut z, presentation)?;
        let first = i64::from(first_slide_number(presentation));
        for (index, &source) in order.iter().enumerate() {
            let path = paths.get(source).context("原件页序不匹配")?;
            slide_numbers.insert(path.path.clone(), (first + index as i64).to_string());
        }
    }
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    let mut applied = 0;
    let mut removed = remove::collect(&mut z, order, deleted_objects)?;
    out.set_raw_comment(z.comment().into());
    for i in 0..z.len() {
        let mut f = z.by_index(i)?;
        let path = f.name().to_owned();
        if removed.parts.contains(&path) {
            continue;
        }
        let mut spans = removed.spans.remove(&path).unwrap_or_default();
        let page_order = order.filter(|_| path == "ppt/presentation.xml");
        let slide_number = slide_numbers.get(&path);
        if page_order.is_none()
            && spans.is_empty()
            && !edits
                .keys()
                .any(|k| k.rsplit_once('#').map(|(p, _)| p) == Some(path.as_str()))
        {
            if let Some(number) = slide_number {
                let mut xml = String::new();
                f.read_to_string(&mut xml)?;
                if rich_text::update_slide_numbers(&mut xml, number)? {
                    out.start_file(
                        path,
                        SimpleFileOptions::default().compression_method(f.compression()),
                    )?;
                    out.write_all(xml.as_bytes())?;
                } else {
                    drop(f);
                    out.raw_copy_file(z.by_index(i)?)?;
                }
            } else {
                out.raw_copy_file(f)?;
            }
            continue;
        }
        let mut xml = String::new();
        f.read_to_string(&mut xml)?;
        let compression = f.compression();
        drop(f);
        let d = Document::parse(&xml)?;
        if path == "ppt/presentation.xml"
            && let Some(size) = edits.get(PAGE_SIZE_KEY)
        {
            let [width, height] = serde_json::from_str::<[f64; 2]>(size)?;
            let pixels_to_emu = |pixels| format!("{:.0}", pixels * 9525.);
            let node = named(d.root_element(), "sldSz").context("缺少页面尺寸")?;
            patch_attributes(
                node,
                &xml,
                [
                    ("cx", Some(pixels_to_emu(width))),
                    ("cy", Some(pixels_to_emu(height))),
                    ("type", None),
                ],
                &mut spans,
            )?;
            applied += 1;
        }
        let picture_theme = (edits
            .keys()
            .any(|key| key.starts_with(&path) && key.ends_with(":picture-appearance"))
            && d.descendants()
                .any(|node| node.has_tag_name((placeholder::A, "duotone"))))
        .then(|| table_theme::SlideTheme::load(&mut z, &path, d.root_element(), false).ok())
        .flatten();
        if let Some(name) = edits.get(&slide_name_key(&path)) {
            let common = named(d.root(), "cSld").context("幻灯片缺少内容部件")?;
            patch_attributes(
                common,
                &xml,
                [(
                    "name",
                    (!name.is_empty()).then(|| insert::escape(name).replace('\'', "&apos;")),
                )],
                &mut spans,
            )?;
            applied += 1;
        }
        if let Some(visibility) = edits.get(&visibility_key(&path)) {
            let hidden: bool = visibility.parse()?;
            patch_attributes(
                d.root_element(),
                &xml,
                [("show", hidden.then(|| "0".into()))],
                &mut spans,
            )?;
            applied += 1;
        }
        if let Some(transition) = edits.get(&transition_key(&path)) {
            add_transition_span(d.root_element(), transition, &mut spans)?;
            applied += 1;
        }
        if let Some(settings) = edits.get(&show_animation::key(&path)) {
            show_animation::patch_timing(d.root_element(), &xml, settings, &mut spans)?;
            applied += 1;
        }
        let timing = edits
            .keys()
            .any(|key| key.starts_with(&path) && key.ends_with(":media-playback"))
            .then(|| media::timing(d.root_element()));
        if let Some(order) = page_order {
            let list = named(d.root(), "sldIdLst").context("缺少页面列表")?;
            let ids: Vec<_> = list
                .children()
                .filter(|n| n.is_element() && n.tag_name().name() == "sldId")
                .map(|n| n.range())
                .collect();
            ensure!(order.iter().all(|&i| i < ids.len()), "原件页序不匹配");
            let removed_ids: std::collections::BTreeSet<_> = list
                .children()
                .filter(|n| n.is_element() && n.tag_name().name() == "sldId")
                .enumerate()
                .filter(|(i, _)| !order.contains(i))
                .filter_map(|(_, n)| n.attribute("id"))
                .collect();
            for n in d.descendants().filter(|n| {
                n.is_element()
                    && n.tag_name().name() == "sldId"
                    && n.parent() != Some(list)
                    && n.attribute("id").is_some_and(|id| removed_ids.contains(id))
            }) {
                spans.push((n.range(), String::new()));
            }
            for slot in ids.iter().skip(order.len()) {
                spans.push((slot.clone(), String::new()));
            }
            for (slot, &source) in ids.iter().zip(order) {
                spans.push((slot.clone(), xml[ids[source].clone()].to_owned()));
            }
        }
        let mut existing_tables = std::collections::BTreeSet::new();
        for frame in d
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "graphicFrame")
        {
            if let Some(tbl) = named(frame, "tbl") {
                existing_tables.insert(id(&path, frame)?);
                applied += table::patch_frame(&path, frame, tbl, &xml, edits, &mut spans)?;
            }
        }
        let added_tables = edits
            .iter()
            .filter_map(|(key, layout)| {
                let id = key.strip_suffix(":table-layout")?;
                let (page, number) = id.rsplit_once('#')?;
                (page == path && !existing_tables.contains(id))
                    .then(|| number.parse::<u32>().ok().map(|n| (n, id, layout)))
                    .flatten()
            })
            .collect::<Vec<_>>();
        if !added_tables.is_empty() {
            let tree = named(d.root(), "spTree").context("缺少对象树")?;
            let end = tree
                .children()
                .find(|node| node.has_tag_name("extLst"))
                .map(|node| node.range().start)
                .or_else(|| {
                    xml[tree.range()]
                        .rfind("</")
                        .map(|i| tree.range().start + i)
                })
                .context("对象树无法插入表格")?;
            let mut ordered = added_tables;
            ordered.sort_by_key(|(number, _, _)| *number);
            let mut insertions = std::collections::BTreeMap::<usize, String>::new();
            for (number, id, layout) in ordered {
                let at = tree
                    .children()
                    .find(|node| {
                        named(*node, "cNvPr")
                            .and_then(|shape| shape.attribute("id"))
                            .and_then(|value| value.parse::<u32>().ok())
                            .is_some_and(|next| next > number)
                    })
                    .map_or(end, |node| node.range().start);
                let (markup, count, slot) = table::render_frame(&path, id, layout, edits)?;
                let replaced = if let Some(slot) = slot {
                    insert::replace_graphic_frame(&xml, &markup, slot.index, number)?
                } else {
                    None
                };
                if let Some(replaced) = replaced {
                    spans.extend(replaced);
                } else {
                    insertions.entry(at).or_default().push_str(&markup);
                }
                applied += count;
            }
            spans.extend(insertions.into_iter().map(|(at, markup)| (at..at, markup)));
        }
        for sp in d.descendants().filter(|n| {
            n.is_element()
                && (matches!(n.tag_name().name(), "sp" | "pic" | "cxnSp")
                    || (n.tag_name().name() == "graphicFrame" && chart::reference(*n).is_some()))
        }) {
            let object = id(&path, sp)?;
            if let Some(name) = edits.get(&Field::ObjectName.key(&object)) {
                let properties = named(sp, "cNvPr").context("缺少对象的非可视属性")?;
                patch_attributes(
                    properties,
                    &xml,
                    [("name", Some(insert::escape(name).replace('\'', "&apos;")))],
                    &mut spans,
                )?;
                applied += 1;
            }
            if let Some(value) = edits.get(&Field::PlaceholderFrame.key(&object)) {
                placeholder::patch_frame(sp, &xml, value, &mut spans)?;
                applied += 1;
            }
            if let Some(value) = edits.get(&Field::PlaceholderFill.key(&object)) {
                let fill = PlaceholderFill::decode(value)?;
                placeholder::patch_fill(sp, &xml, fill.as_ref(), &mut spans)?;
                applied += 1;
            }
            let rotation = edits
                .get(&Field::Rotation.key(&object))
                .map(|value| value.parse::<f64>())
                .transpose()?;
            let endpoints = edits
                .get(&Field::Endpoints.key(&object))
                .map(|text| serde_json::from_str::<[f64; 4]>(text))
                .transpose()?;
            let straight_frame = edits
                .get(&Field::StraightFrame.key(&object))
                .map(|text| serde_json::from_str::<Option<StraightFrame>>(text))
                .transpose()?;
            if endpoints.is_some() || straight_frame.flatten().is_some() {
                geometry::patch_endpoints(
                    sp,
                    &xml,
                    endpoints,
                    rotation,
                    straight_frame.flatten(),
                    &mut spans,
                )?;
            }
            applied += usize::from(endpoints.is_some()) + usize::from(straight_frame.is_some());
            let arrows = arrow_edits(edits, &object)?;
            let paint = PaintEdits::read(edits, &object)?;
            let changed = arrows.iter().flatten().count() + paint.len();
            if changed > 0 {
                geometry::patch_paint(sp, &xml, paint, arrows, &mut spans)?;
                applied += changed;
            }
            if let Some(value) = edits.get(&Field::Connections.key(&object)) {
                geometry::patch_connections(sp, &xml, serde_json::from_str(value)?, &mut spans)?;
                applied += 1;
            }
            let route = edits.get(&Field::Route.key(&object));
            if let Some(value) = edits.get(&Field::ShapePreset.key(&object)) {
                let outline = PresetOutline::decode_shape(value)?;
                geometry::patch_preset(sp, outline, &mut spans)?;
                applied += 1 + usize::from(route.is_some());
            } else if let Some(value) = route {
                let route: Vec<f64> = serde_json::from_str(value)?;
                geometry::patch_route(sp, &route, &mut spans)?;
                applied += 1;
            }
            if let Some(value) = edits.get(&Field::CustomCommands.key(&object)) {
                geometry::patch_custom_commands(sp, serde_json::from_str(value)?, &mut spans)?;
                applied += 1;
            }
            applied += rich_text::patch(sp, &object, &xml, defaults, edits, &mut spans)?;
            if let Some(value) = edits.get(&Field::Crop.key(&object)) {
                spans.push(picture::crop(sp, value)?);
                applied += 1;
            }
            if let Some(value) = edits.get(&Field::PictureMask.key(&object)) {
                picture::patch_mask(
                    sp,
                    &xml,
                    PresetOutline::decode_picture_mask(value)?,
                    &mut spans,
                )?;
                applied += 1;
            }
            let appearance = edits.get(&Field::PictureAppearance.key(&object));
            let tile = edits
                .get(&Field::PictureTile.key(&object))
                .map(|value| PictureTile::decode(value))
                .transpose()?;
            if appearance.is_some() || tile.is_some() {
                applied += usize::from(appearance.is_some()) + usize::from(tile.is_some());
                let before = picture::read_picture_appearance(sp, picture_theme.as_ref())?;
                let appearance = appearance
                    .map(|value| PictureAppearance::decode_against(value, &before))
                    .transpose()?;
                picture::patch_fill(sp, &xml, before, appearance, tile, &mut spans)?;
            }
            if let Some(value) = edits.get(&Field::MediaPlayback.key(&object)) {
                let number = object.rsplit_once('#').context("媒体对象缺少编号")?.1;
                let node = timing.as_ref().and_then(|nodes| nodes.get(number)).copied();
                media::patch(sp, node, &xml, value, &mut spans)?;
                applied += 1;
            }
            let flips = edits
                .get(&Field::Flips.key(&object))
                .map(|text| serde_json::from_str::<[bool; 2]>(text))
                .transpose()?;
            if rotation.is_some() || flips.is_some() {
                let xfrm = named(sp, "xfrm").context("缺少对象变换")?;
                let mut added = String::new();
                let mut set = |key, value: String| {
                    if let Some(at) = xfrm.attribute_node(key) {
                        spans.push((at.range_value(), value));
                    } else {
                        added.push_str(&format!(" {key}=\"{value}\""));
                    }
                };
                if let Some(rotation) = rotation {
                    set(
                        "rot",
                        ((rotation * UNITS_PER_DEGREE).round() as i32).to_string(),
                    );
                    applied += 1;
                }
                if let Some([horizontal, vertical]) = flips {
                    set("flipH", u8::from(horizontal).to_string());
                    set("flipV", u8::from(vertical).to_string());
                    applied += 1;
                }
                if !added.is_empty() {
                    let at = xfrm.range().start
                        + xml[xfrm.range()]
                            .find([' ', '>', '\n', '\r', '\t'])
                            .context("无效的变换标签")?;
                    spans.push((at..at, added));
                }
            }
            for (f, node, attr) in [
                (Field::X, "off", "x"),
                (Field::Y, "off", "y"),
                (Field::Width, "ext", "cx"),
                (Field::Height, "ext", "cy"),
            ] {
                if let Some(value) = edits.get(&f.key(&object)) {
                    let a = named(named(sp, "xfrm").unwrap_or(sp), node)
                        .and_then(|n| n.attribute_node(attr))
                        .context("缺少对象坐标")?;
                    spans.push((
                        a.range_value(),
                        (value.parse::<f64>()? * 9525.).round().to_string(),
                    ));
                    applied += 1;
                }
            }
            if let Some(anchor) = edits.get(&Field::TextAnchor.key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                patch_text_anchor(body, &xml, anchor, &mut spans)?;
                applied += 1;
            }
            if let Some(orientation) = edits.get(&Field::TextOrientation.key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                patch_text_orientation(
                    body,
                    &xml,
                    orientation,
                    named(sp, "ph").is_some(),
                    &mut spans,
                )?;
                applied += 1;
            }
            if let Some(rotation) = edits.get(&Field::TextRotation.key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                let angle = rotation.parse::<i32>()?;
                patch_attributes(
                    body,
                    &xml,
                    [("rot", (angle != 0).then(|| angle.to_string()))],
                    &mut spans,
                )?;
                applied += 1;
            }
            if let Some(upright) = edits.get(&Field::TextUpright.key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                patch_attributes(
                    body,
                    &xml,
                    [("upright", upright.parse::<bool>()?.then(|| "1".into()))],
                    &mut spans,
                )?;
                applied += 1;
            }
            if let Some(centered) = edits.get(&Field::TextAnchorCenter.key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                patch_attributes(
                    body,
                    &xml,
                    [("anchorCtr", centered.parse::<bool>()?.then(|| "1".into()))],
                    &mut spans,
                )?;
                applied += 1;
            }
            if let Some(spacing) = edits.get(&Field::TextEdgeParagraphSpacing.key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                patch_attributes(
                    body,
                    &xml,
                    [(
                        "spcFirstLastPara",
                        spacing.parse::<bool>()?.then(|| "1".into()),
                    )],
                    &mut spans,
                )?;
                applied += 1;
            }
            if let Some(value) = edits.get(&Field::TextOverflow.key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                let overflow: ShapeTextOverflow = serde_json::from_str(value)?;
                patch_attributes(
                    body,
                    &xml,
                    overflow
                        .attributes()
                        .map(|(name, value)| (name, Some(value.into()))),
                    &mut spans,
                )?;
                applied += 1;
            }
            if let Some(fit) = edits.get(&ShapeTextAutoFit::key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                patch_auto_fit(body, &xml, serde_json::from_str(fit)?, &mut spans)?;
                applied += 1;
            }
            if let Some(value) = edits.get(&Field::TextColumns.key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                let columns = ShapeTextColumns::decode(value)?;
                patch_attributes(
                    body,
                    &xml,
                    [
                        ("numCol", Some(columns.count.to_string())),
                        ("spcCol", Some(columns.spacing.to_string())),
                        ("rtlCol", Some(if columns.rtl { "1" } else { "0" }.into())),
                    ],
                    &mut spans,
                )?;
                applied += 1;
            }
            if let Some(value) = edits.get(&Field::TextBodyLayout.key(&object)) {
                let body = geometry::text_body_node(sp).context("文字对象缺少体属性")?;
                let layout: TextBodyLayout = serde_json::from_str(value)?;
                let updates = layout
                    .attributes()
                    .filter(|(name, value)| value.as_deref() != body.attribute(*name));
                patch_attributes(body, &xml, updates, &mut spans)?;
                applied += 1;
            }
            if let Some(col) = edits.get(&Field::Color.key(&object))
                && !edits.contains_key(&Field::TextFlow.key(&object))
            {
                spans.push((
                    shape_color_span(sp)?,
                    col.trim_start_matches('#').to_owned(),
                ));
                applied += 1;
            }
        }
        spans.sort_by_key(|(span, _)| span.start);
        for (range, text) in spans.into_iter().rev() {
            xml.replace_range(range, &text)
        }
        let layout = edits.get(&format!("{path}#group-layout")).map(|s| serde_json::from_str::<Grouping>(s)).transpose()?;
        if let Some(layout) = &layout {
            group::write(&mut xml, layout.clone())?;
            applied += 1;
        }
        applied += object_effects::write(&mut xml, &path, edits, layout.as_ref())?;
        if let Some(number) = slide_number {
            rich_text::update_slide_numbers(&mut xml, number)?;
        }
        out.start_file(
            path,
            SimpleFileOptions::default().compression_method(compression),
        )?;
        out.write_all(xml.as_bytes())?;
    }
    ensure!(applied == edits.len(), "对象定位失败");
    Ok(out.finish()?.into_inner())
}

pub(crate) fn verify_imported_content(
    source: &[u8],
    candidate: &[u8],
    restrictions: &std::collections::BTreeMap<String, std::collections::BTreeSet<Option<String>>>,
) -> Result<()> {
    if restrictions.is_empty() {
        return Ok(());
    }
    let mut source = ZipArchive::new(Cursor::new(source))?;
    let mut candidate = ZipArchive::new(Cursor::new(candidate))?;
    for (path, objects) in restrictions {
        let before = part(&mut source, path)?;
        let after = part(&mut candidate, path)?;
        let raw_before = Document::parse(&before)?;
        let raw_after = Document::parse(&after)?;
        let mut relation_ids = std::collections::BTreeSet::new();
        for target in objects {
            if let Some(target) = target {
                let local = target.split_once('#').context("无效的对象标识")?.1;
                let find = |doc: &Document<'_>| {
                    doc.descendants()
                        .find(|node| node.has_tag_name((insert::P, "cNvPr")) && node.attribute("id") == Some(local))?
                        .parent()?.parent().map(|node| node.range())
                };
                let left = find(&raw_before).context("找不到原始对象")?;
                let right = find(&raw_after).context("保存结果缺少受保护的对象")?;
                ensure!(before[left.clone()] == after[right], "保存结果改写了受保护的对象 {target}");
                relation_ids.extend(raw_before.descendants()
                    .filter(|node| left.contains(&node.range().start))
                    .flat_map(|node| node.attributes())
                    .filter(|attr| attr.namespace() == Some(R))
                    .map(|attr| attr.value()));
            } else {
                ensure!(before == after, "保存结果改写了受保护的页面 {path}");
                relation_ids.extend(raw_before.descendants()
                    .flat_map(|node| node.attributes())
                    .filter(|attr| attr.namespace() == Some(R))
                    .map(|attr| attr.value()));
            }
        }
        if relation_ids.is_empty() {
            continue;
        }
        let (dir, file) = path.rsplit_once('/').context("无效的页面部件路径")?;
        let rels = format!("{dir}/_rels/{file}.rels");
        let get = |zip: &mut ZipArchive<Cursor<&[u8]>>| {
            if zip.index_for_name(&rels).is_some() { part(zip, &rels) } else { Ok("<Relationships/>".into()) }
        };
        let left = get(&mut source)?;
        let right = get(&mut candidate)?;
        let read = |xml: &str| -> Result<std::collections::BTreeMap<String, (String, String, String)>> {
            Ok(Document::parse(xml)?.root_element().children().filter_map(|node| {
                let id = node.attribute("Id")?;
                relation_ids.contains(id).then(|| (
                    id.into(),
                    (node.attribute("Type").unwrap_or_default().into(),
                     node.attribute("Target").unwrap_or_default().into(),
                     node.attribute("TargetMode").unwrap_or_default().into()),
                ))
            }).collect())
        };
        let left = read(&left)?;
        ensure!(left == read(&right)?, "保存结果改写了受保护的页面关系 {path}");
        for (kind, target, mode) in left.values() {
            if mode != "External" {
                let resource = remove::target(path, target)?;
                let signature = |zip: &mut ZipArchive<Cursor<&[u8]>>| {
                    let item = zip.by_name(&resource).ok()?;
                    if kind.ends_with("/slide") { Some((0, 0)) } else { Some((item.crc32(), item.size())) }
                };
                ensure!(signature(&mut source) == signature(&mut candidate), "保存结果改写了受保护的资源 {resource}");
            }
        }
    }
    Ok(())
}
