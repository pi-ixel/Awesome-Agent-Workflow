use super::{Document, Node, P, R, insert, named, part, remove};
use crate::document::{Edits, ShowAction, Slide};
use anyhow::{Context, Result};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Cursor,
    ops::Range,
};
use zip::ZipArchive;

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const SHOW: &str = "ppaction://hlinkshowjump?jump=";
const SLIDE: &str = "ppaction://hlinksldjump";
const CUSTOM: &str = "ppaction://customshow?id=";

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Trigger {
    Click,
    Hover,
}

impl Trigger {
    fn tag(self) -> &'static str {
        match self {
            Self::Click => "hlinkClick",
            Self::Hover => "hlinkHover",
        }
    }

    fn suffix(self) -> &'static str {
        match self {
            Self::Click => ":show-action",
            Self::Hover => ":show-hover-action",
        }
    }
}

fn link<'a, 'i>(shape: Node<'a, 'i>, trigger: Trigger) -> Option<Node<'a, 'i>> {
    named(shape, "cNvPr")?
        .children()
        .find(|node| node.has_tag_name((A, trigger.tag())))
}
pub(super) fn has_link(shape: Node<'_, '_>, trigger: Trigger) -> bool {
    link(shape, trigger).is_some()
}

pub(super) fn needs_targets(shape: Node<'_, '_>) -> bool {
    [Trigger::Click, Trigger::Hover].into_iter().any(|trigger| {
        link(shape, trigger).and_then(|link| link.attribute("action")) == Some(SLIDE)
    })
}

pub(super) fn targets(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    base: &str,
) -> Result<BTreeMap<String, String>> {
    let path = insert::rel_path(base)?;
    if z.index_for_name(&path).is_none() {
        return Ok(BTreeMap::new());
    }
    let xml = part(z, &path)?;
    slide_links(&xml, base)
}

fn slide_links(xml: &str, base: &str) -> Result<BTreeMap<String, String>> {
    let doc = Document::parse(xml)?;
    Ok(doc
        .root_element()
        .children()
        .filter_map(|node| {
            if !node.has_tag_name((insert::REL, "Relationship"))
                || node.attribute("TargetMode") == Some("External")
                || node.attribute("Type")?.rsplit('/').next()? != "slide"
            {
                return None;
            }
            Some((
                node.attribute("Id")?.to_owned(),
                remove::target(base, node.attribute("Target")?).ok()?,
            ))
        })
        .collect())
}

pub(super) fn read(
    shape: Node<'_, '_>,
    targets: &BTreeMap<String, String>,
    trigger: Trigger,
) -> Option<ShowAction> {
    let link = link(shape, trigger)?;
    let action = link.attribute("action")?;
    if action == SLIDE {
        let target = targets.get(link.attribute((R, "id"))?)?.clone();
        return Some(ShowAction::Slide { target });
    }
    if let Some(target) = action.strip_prefix(CUSTOM) {
        let (id, return_to_caller) = target.strip_suffix("&return=true").map_or(
            (
                target.strip_suffix("&return=false").unwrap_or(target),
                false,
            ),
            |id| (id, true),
        );
        return Some(ShowAction::Custom {
            id: id.parse().ok()?,
            return_to_caller,
        });
    }
    Some(match action.strip_prefix(SHOW)? {
        "firstslide" => ShowAction::First,
        "previousslide" => ShowAction::Previous,
        "nextslide" => ShowAction::Next,
        "lastslide" => ShowAction::Last,
        "lastslideviewed" => ShowAction::Return,
        "endshow" => ShowAction::End,
        _ => return None,
    })
}

fn native_action(action: &ShowAction) -> String {
    let jump = match action {
        ShowAction::First => "firstslide",
        ShowAction::Previous => "previousslide",
        ShowAction::Next => "nextslide",
        ShowAction::Last => "lastslide",
        ShowAction::Return => "lastslideviewed",
        ShowAction::End => "endshow",
        ShowAction::Slide { .. } => return SLIDE.into(),
        ShowAction::Custom {
            id,
            return_to_caller,
        } => {
            let suffix = if *return_to_caller {
                "&amp;return=true"
            } else {
                ""
            };
            return format!("{CUSTOM}{id}{suffix}");
        }
    };
    format!("{SHOW}{jump}")
}

fn link_xml(action: &str, id: &str, trigger: Trigger) -> String {
    format!(
        r#"<a:{} xmlns:a="{A}" xmlns:r="{R}" r:id="{id}" action="{action}"/>"#,
        trigger.tag()
    )
}

pub(super) fn markup(action: &ShowAction) -> String {
    link_xml(&native_action(action), "", Trigger::Click)
}

fn update_link(
    property: Node<'_, '_>,
    xml: &str,
    replacement: Option<(&str, &str)>,
    trigger: Trigger,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let original = property
        .children()
        .find(|node| node.has_tag_name((A, trigger.tag())));
    match (original, replacement) {
        (Some(old), None) => spans.push((old.range(), String::new())),
        (Some(old), Some((action, id))) => {
            let action_attribute = old.attribute_node("action").context("原放映动作缺少类型")?;
            spans.push((action_attribute.range_value(), action.into()));
            if let Some(attr) = old.attribute_node((R, "id")) {
                spans.push((attr.range_value(), id.into()));
            } else if !id.is_empty() {
                let span = old.range();
                let end = xml[span.clone()].find('>').context("放映动作标签无效")? + span.start;
                let at = end - usize::from(xml.as_bytes()[end - 1] == b'/');
                spans.push((
                    at..at,
                    format!(r#" xmlns:aawActionRel="{R}" aawActionRel:id="{id}""#),
                ));
            }
        }
        (None, Some((action, id))) => {
            let span = property.range();
            let fragment = link_xml(action, id, trigger);
            let mut properties = xml[span.clone()].to_owned();
            let before = property
                .children()
                .find(|node| {
                    node.is_element()
                        && (trigger == Trigger::Click
                            || !node.has_tag_name((A, Trigger::Click.tag())))
                })
                .map(|node| node.range().start - span.start);
            insert::insert_at(&mut properties, 0..span.len(), before, &fragment)?;
            spans.push((span, properties));
        }
        (None, None) => {}
    }
    Ok(())
}

pub(crate) fn apply(bytes: &[u8], edits: &mut Edits, slides: &[Slide]) -> Result<Option<Vec<u8>>> {
    let mut plans = BTreeMap::<String, BTreeMap<Trigger, Vec<(String, Option<ShowAction>)>>>::new();
    for trigger in [Trigger::Click, Trigger::Hover] {
        let suffix = trigger.suffix();
        for (key, value) in edits.extract_if(.., |key, _| key.ends_with(suffix)) {
            let (owner, object) = key
                .strip_suffix(suffix)
                .and_then(|key| key.rsplit_once('#'))
                .context("放映动作缺少对象位置")?;
            let action: Option<ShowAction> = serde_json::from_str(&value)?;
            let action = action.filter(|action| {
                !matches!(action, ShowAction::Slide { target }
                    if !slides.iter().any(|slide| &slide.id == target))
            });
            plans
                .entry(owner.to_owned())
                .or_default()
                .entry(trigger)
                .or_default()
                .push((object.to_owned(), action));
        }
    }
    if plans.is_empty() {
        return Ok(None);
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let mut entries = BTreeMap::new();
    for (owner, triggers) in plans {
        let mut xml = part(&mut zip, &owner)?;
        let rel_path = insert::rel_path(&owner)?;
        let original_rels = if zip.index_for_name(&rel_path).is_some() {
            part(&mut zip, &rel_path)?
        } else {
            format!(r#"<Relationships xmlns="{}"/>"#, insert::REL)
        };
        let mut rels = original_rels.clone();
        let mut links = slide_links(&rels, &owner)?;
        let mut old_links = BTreeSet::new();
        for (trigger, actions) in triggers {
            let doc = Document::parse(&xml)?;
            let properties: BTreeMap<_, _> = doc
                .descendants()
                .filter(|node| node.has_tag_name((P, "cNvPr")))
                .filter_map(|node| Some((node.attribute("id")?, node)))
                .collect();
            let mut spans = Vec::new();
            for (number, action) in actions {
                let property = properties
                    .get(number.as_str())
                    .context("放映动作对象不存在")?;
                if let Some(id) = property
                    .children()
                    .find(|node| node.has_tag_name((A, trigger.tag())))
                    .and_then(|node| node.attribute((R, "id")))
                    .filter(|id| links.contains_key(*id))
                {
                    old_links.insert(id.to_owned());
                }
                let relation = if let Some(ShowAction::Slide { target }) = &action {
                    if let Some((id, _)) = links.iter().find(|(_, value)| *value == target) {
                        id.clone()
                    } else {
                        let id = insert::link(&mut rels, "slide", target)?;
                        links.insert(id.clone(), target.clone());
                        id
                    }
                } else {
                    String::new()
                };
                let native = action.as_ref().map(native_action);
                update_link(
                    *property,
                    &xml,
                    native.as_deref().map(|action| (action, relation.as_str())),
                    trigger,
                    &mut spans,
                )?;
            }
            spans.sort_by_key(|(span, _)| span.start);
            for (span, text) in spans.into_iter().rev() {
                xml.replace_range(span, &text);
            }
        }
        if !old_links.is_empty() {
            for attribute in Document::parse(&xml)?
                .descendants()
                .flat_map(|node| node.attributes())
            {
                if attribute.namespace() == Some(R) {
                    old_links.remove(attribute.value());
                }
            }
            let unused: Vec<_> = Document::parse(&rels)?
                .root_element()
                .children()
                .filter(|node| {
                    node.attribute("Id")
                        .is_some_and(|id| old_links.contains(id))
                })
                .map(|node| node.range())
                .collect();
            for span in unused.into_iter().rev() {
                rels.replace_range(span, "");
            }
        }
        entries.insert(owner, xml.into_bytes());
        if rels != original_rels {
            entries.insert(rel_path, rels.into_bytes());
        }
    }
    insert::write_parts(zip, entries).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hover_and_click_read_separately_with_internal_relationships() -> Result<()> {
        let xml = format!(
            r#"<sp xmlns:a="{A}" xmlns:r="{R}"><cNvPr>
            <a:hlinkClick r:id="" action="{SHOW}nextslide"/>
            <a:hlinkHover r:id="rId3" action="{SLIDE}"/>
            </cNvPr></sp>"#
        );
        let document = Document::parse(&xml)?;
        let shape = document.root_element();
        let links = BTreeMap::from([("rId3".into(), "ppt/slides/slide3.xml".into())]);
        assert!(needs_targets(shape));
        assert_eq!(read(shape, &links, Trigger::Click), Some(ShowAction::Next));
        assert_eq!(
            read(shape, &links, Trigger::Hover),
            Some(ShowAction::Slide {
                target: "ppt/slides/slide3.xml".into(),
            })
        );
        assert_eq!(read(shape, &BTreeMap::new(), Trigger::Hover), None);
        Ok(())
    }

    #[test]
    fn show_navigation_roundtrips_and_requires_a_package_slide_target() -> Result<()> {
        for action in [
            ShowAction::First,
            ShowAction::Previous,
            ShowAction::Next,
            ShowAction::Last,
            ShowAction::Return,
            ShowAction::End,
        ] {
            let xml = format!(
                r#"<sp xmlns:a="{A}"><cNvPr>{}</cNvPr></sp>"#,
                markup(&action)
            );
            assert_eq!(
                read(
                    Document::parse(&xml)?.root_element(),
                    &BTreeMap::new(),
                    Trigger::Click
                ),
                Some(action)
            );
        }
        let links = BTreeMap::from([("r1".to_owned(), "ppt/slides/hidden.xml".to_owned())]);
        for (action, allowed) in [(SLIDE, true), ("ppaction://program", false)] {
            let xml = format!(
                r#"<sp xmlns:a="{A}" xmlns:r="{R}"><cNvPr><a:hlinkClick r:id="r1" action="{action}"/></cNvPr></sp>"#
            );
            let doc = Document::parse(&xml)?;
            assert_eq!(
                read(doc.root_element(), &links, Trigger::Click),
                allowed.then(|| ShowAction::Slide {
                    target: "ppt/slides/hidden.xml".to_owned(),
                })
            );
            assert_eq!(
                read(doc.root_element(), &BTreeMap::new(), Trigger::Click),
                None
            );
        }
        Ok(())
    }
}
