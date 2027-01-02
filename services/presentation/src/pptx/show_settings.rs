use super::*;
use std::collections::BTreeMap;

pub(crate) const KEY: &str = "ppt/presentation.xml:show-settings";
const PRESENTATION: &str = "ppt/presentation.xml";
const BROWSE_MODE_URI: &str = "{F99C55AA-B7CB-42B0-86F8-08522FDF87E8}";

fn browse_mode_markup() -> String {
    format!(
        r#"<p:ext xmlns:p="{P}" uri="{BROWSE_MODE_URI}"><p14:browseMode xmlns:p14="{P14}" showStatus="0"/></p:ext>"#
    )
}

fn mode_node<'a, 'i>(show: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    show.children().find(|node| {
        node.tag_name().namespace() == Some(P)
            && matches!(node.tag_name().name(), "present" | "browse" | "kiosk")
    })
}

pub(super) fn show_type(show: Option<Node<'_, '_>>) -> ShowType {
    match show.and_then(mode_node).map(|node| node.tag_name().name()) {
        Some("browse") => ShowType::Browse,
        Some("kiosk") => ShowType::Kiosk,
        _ => ShowType::Speaker,
    }
}

pub(crate) fn apply(bytes: &[u8], edits: &mut Edits) -> Result<Option<Vec<u8>>> {
    let Some(settings) = edits.remove(KEY) else {
        return Ok(None);
    };
    let settings: ShowSettings = serde_json::from_str(&settings)?;
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let mut entries = BTreeMap::new();
    if let Some(xml) = patch_catalogue(&mut zip, &settings.custom_shows)? {
        entries.insert(PRESENTATION.into(), xml.into_bytes());
    }
    let path = if let Some(path) = layout::related(&mut zip, PRESENTATION, "presProps")? {
        path
    } else {
        let path = if zip.index_for_name("ppt/presProps.xml").is_none() {
            "ppt/presProps.xml".into()
        } else {
            format!("ppt/aaw-show-{}.xml", uuid::Uuid::new_v4().simple())
        };
        let rels = insert::rel_path(PRESENTATION)?;
        let mut links = part(&mut zip, &rels)?;
        insert::link(&mut links, "presProps", &path)?;
        entries.insert(rels, links.into_bytes());
        path
    };
    let xml = if zip.index_for_name(&path).is_some() {
        part(&mut zip, &path)?
    } else {
        let types_path = "[Content_Types].xml";
        let mut types = part(&mut zip, types_path)?;
        if !Document::parse(&types)?
            .root_element()
            .children()
            .any(|node| {
                node.attribute("PartName").and_then(|p| p.strip_prefix('/')) == Some(path.as_str())
            })
        {
            insert::insert_children(
                &mut types,
                "Types",
                &format!(
                    r#"<Override xmlns="http://schemas.openxmlformats.org/package/2006/content-types" PartName="/{}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>"#,
                    insert::escape(&path)
                ),
            )?;
            entries.insert(types_path.into(), types.into_bytes());
        }
        format!(r#"<p:presentationPr xmlns:p="{P}"/>"#)
    };
    entries.insert(path, patch(xml, &settings)?.into_bytes());
    Ok(Some(insert::write_parts(zip, entries)?))
}

fn patch_catalogue(
    zip: &mut ZipArchive<Cursor<&[u8]>>,
    shows: &[CustomShow],
) -> Result<Option<String>> {
    let mut xml = part(zip, PRESENTATION)?;
    let doc = Document::parse(&xml)?;
    let root = doc.root_element();
    let (_, _, slides) = pages(zip, &doc)?;
    let before = catalogue(root, &slides);
    if before == shows {
        return Ok(None);
    }
    let list = root
        .children()
        .find(|node| node.has_tag_name((P, "custShowLst")));
    let native: BTreeMap<_, _> = list
        .into_iter()
        .flat_map(|node| node.children())
        .filter(|node| node.has_tag_name((P, "custShow")))
        .filter_map(|node| Some((node.attribute("id")?.parse::<u32>().ok()?, node)))
        .collect();
    let by_path: BTreeMap<_, _> = slides
        .iter()
        .map(|slide| (slide.path.as_str(), slide.relationship_id.as_str()))
        .collect();
    let mut rows = String::new();
    for show in shows {
        let old = native.get(&show.id).copied();
        if let Some(node) = old
            && before.iter().any(|current| current == show)
        {
            rows.push_str(&xml[node.range()]);
            continue;
        }
        let mut links = format!(r#"<p:sldLst xmlns:p="{P}" xmlns:r="{R}">"#);
        for slide in &show.slides {
            if let Some(id) = by_path.get(slide.as_str()) {
                links.push_str(&format!(r#"<p:sld r:id="{}"/>"#, insert::escape(id)));
            }
        }
        links.push_str("</p:sldLst>");
        let name = insert::escape(&show.name);
        if let Some(node) = old
            && let Some(body) = node
                .children()
                .find(|child| child.has_tag_name((P, "sldLst")))
        {
            let span = node.range();
            let mut edits = vec![(body.range(), links)];
            patch_attributes(node, &xml, [("name", Some(name))], &mut edits)?;
            edits.sort_by_key(|(range, _)| std::cmp::Reverse(range.start));
            let mut native = xml[span.clone()].to_owned();
            for (range, replacement) in edits {
                native.replace_range(
                    range.start - span.start..range.end - span.start,
                    &replacement,
                );
            }
            rows.push_str(&native);
        } else {
            rows.push_str(&format!(
                r#"<p:custShow xmlns:p="{P}" id="{}" name="{name}">{links}</p:custShow>"#,
                show.id
            ));
        }
    }
    if let Some(list) = list {
        let span = list.range();
        if shows.is_empty() {
            xml.replace_range(span, "");
        } else {
            let mut text = xml[span.clone()].to_owned();
            for node in list
                .children()
                .filter(|child| child.has_tag_name((P, "custShow")))
                .rev()
            {
                let child = node.range();
                text.replace_range(child.start - span.start..child.end - span.start, "");
            }
            let length = text.len();
            insert::insert_at(&mut text, 0..length, None, &rows)?;
            xml.replace_range(span, &text);
        }
    } else {
        let before = root
            .children()
            .find(|node| {
                node.tag_name().namespace() == Some(P)
                    && matches!(
                        node.tag_name().name(),
                        "photoAlbum"
                            | "custDataLst"
                            | "kinsoku"
                            | "defaultTextStyle"
                            | "modifyVerifier"
                            | "extLst"
                    )
            })
            .map(|node| node.range().start);
        let span = root.range();
        insert::insert_at(
            &mut xml,
            span,
            before,
            &format!(r#"<p:custShowLst xmlns:p="{P}">{rows}</p:custShowLst>"#),
        )?;
    }
    Ok(Some(xml))
}

fn patch(mut xml: String, settings: &ShowSettings) -> Result<String> {
    let doc = Document::parse(&xml)?;
    let root = doc.root_element();
    ensure!(root.has_tag_name((P, "presentationPr")), "放映设置部件无效");
    let mode = settings.show_type.native();
    let restart = if settings.show_type == ShowType::Kiosk {
        r#" restart="4294967295""#
    } else {
        ""
    };
    let mode_markup = format!(r#"<p:{mode} xmlns:p="{P}"{restart}/>"#);
    let range = if let Some([start, end]) = settings.slide_range {
        format!(r#"<p:sldRg xmlns:p="{P}" st="{start}" end="{end}"/>"#)
    } else if let Some(id) = settings.custom_show {
        format!(r#"<p:custShow xmlns:p="{P}" id="{id}"/>"#)
    } else {
        format!(r#"<p:sldAll xmlns:p="{P}"/>"#)
    };
    let Some(show) = root
        .children()
        .find(|node| node.has_tag_name((P, "showPr")))
    else {
        let browse_extension = if settings.show_type == ShowType::Browse {
            format!("<p:extLst>{}</p:extLst>", browse_mode_markup())
        } else {
            String::new()
        };
        insert::insert_children(
            &mut xml,
            "presentationPr",
            &format!(
                r#"<p:showPr xmlns:p="{P}" loop="{}" useTimings="{}" showAnimation="{}">{}{range}{browse_extension}</p:showPr>"#,
                settings.looping,
                settings.use_timings,
                settings.show_animation,
                if settings.show_type.is_speaker() {
                    ""
                } else {
                    &mode_markup
                },
            ),
        )?;
        return Ok(xml);
    };
    let mut spans = Vec::new();
    let flags = [
        ("loop", settings.looping, false),
        ("useTimings", settings.use_timings, true),
        ("showAnimation", settings.show_animation, true),
    ];
    let changes = flags.into_iter().filter_map(|(key, value, default)| {
        let before = match show.attribute(key) {
            Some("true" | "1") => true,
            Some("false" | "0") => false,
            _ => default,
        };
        (before != value).then(|| (key, Some(value.to_string())))
    });
    patch_attributes(show, &xml, changes, &mut spans)?;
    let changed_mode = show_type(Some(show)) != settings.show_type;
    let mode_range = mode_node(show).map(|node| node.range());
    if changed_mode && let Some(range) = &mode_range {
        spans.push((range.clone(), mode_markup.clone()));
    }
    let old = show.children().find(|node| {
        node.tag_name().namespace() == Some(P)
            && matches!(node.tag_name().name(), "sldAll" | "sldRg" | "custShow")
    });
    let needs_range =
        old.is_none() && (settings.slide_range.is_some() || settings.custom_show.is_some());
    if let Some(node) = old {
        let same = match node.tag_name().name() {
            "sldAll" => settings.slide_range.is_none() && settings.custom_show.is_none(),
            "sldRg" => settings.slide_range.is_some_and(|[start, end]| {
                node.attribute("st").and_then(|value| value.parse().ok()) == Some(start)
                    && node.attribute("end").and_then(|value| value.parse().ok()) == Some(end)
            }),
            _ => settings.custom_show.is_some_and(|id| {
                node.attribute("id").and_then(|value| value.parse().ok()) == Some(id)
            }),
        };
        if !same {
            spans.push((node.range(), range.clone()));
        }
    }
    spans.sort_by_key(|(span, _)| std::cmp::Reverse(span.start));
    for (span, replacement) in spans {
        xml.replace_range(span, &replacement);
    }
    if changed_mode && mode_range.is_none() {
        let parsed = Document::parse(&xml)?;
        let show = named(parsed.root(), "showPr").context("缺少放映设置")?;
        let before = show.first_element_child().map(|node| node.range().start);
        let span = show.range();
        insert::insert_at(&mut xml, span, before, &mode_markup)?;
    }
    if needs_range {
        let doc = Document::parse(&xml)?;
        let show = named(doc.root_element(), "showPr").context("缺少放映设置")?;
        let before = show
            .children()
            .find(|node| node.has_tag_name((P, "penClr")) || node.has_tag_name((P, "extLst")))
            .map(|node| node.range().start);
        let span = show.range();
        insert::insert_at(&mut xml, span, before, &range)?;
    }
    if changed_mode {
        let doc = Document::parse(&xml)?;
        let show = named(doc.root_element(), "showPr").context("缺少放映设置")?;
        let extensions = show
            .children()
            .find(|node| node.has_tag_name((P, "extLst")));
        let browse = extensions.and_then(|list| {
            list.children().find(|node| {
                node.has_tag_name((P, "ext"))
                    && node.attribute("uri") == Some(BROWSE_MODE_URI)
                    && node
                        .children()
                        .any(|child| child.has_tag_name((P14, "browseMode")))
            })
        });
        if settings.show_type == ShowType::Browse && browse.is_none() {
            let (span, markup) = match extensions {
                Some(list) => (list.range(), browse_mode_markup()),
                None => (
                    show.range(),
                    format!(
                        r#"<p:extLst xmlns:p="{P}">{}</p:extLst>"#,
                        browse_mode_markup()
                    ),
                ),
            };
            insert::insert_at(&mut xml, span, None, &markup)?;
        } else if settings.show_type != ShowType::Browse
            && let Some(browse) = browse
        {
            let span = browse.range();
            xml.replace_range(span, "");
        }
    }
    Ok(xml)
}

pub(super) fn catalogue(presentation: Node<'_, '_>, parts: &[SlidePart]) -> Vec<CustomShow> {
    let by_relationship: std::collections::BTreeMap<_, _> = parts
        .iter()
        .map(|part| (part.relationship_id.as_str(), &part.path))
        .collect();
    presentation
        .children()
        .find(|node| node.has_tag_name((P, "custShowLst")))
        .into_iter()
        .flat_map(|list| list.children())
        .filter(|node| node.has_tag_name((P, "custShow")))
        .filter_map(|show| {
            let id = show.attribute("id")?.parse().ok()?;
            let slides: Vec<_> = show
                .children()
                .find(|node| node.has_tag_name((P, "sldLst")))?
                .children()
                .filter(|node| node.has_tag_name((P, "sld")))
                .filter_map(|node| {
                    by_relationship
                        .get(node.attribute((R, "id"))?)
                        .map(|p| (*p).clone())
                })
                .collect();
            Some(CustomShow {
                id,
                name: show.attribute("name").unwrap_or("自定义放映").to_owned(),
                slides,
            })
        })
        .collect()
}

#[test]
fn native_show_modes_keep_unrelated_show_settings_and_kiosk_restart() -> Result<()> {
    let original = format!(
        r#"<p:presentationPr xmlns:p="{P}"><p:showPr loop="0" showNarration="1"><p:browse showScrollbar="0"/><p:sldRg st="2" end="4"/><p:penClr/><p:extLst/></p:showPr></p:presentationPr>"#
    );
    let mut settings: ShowSettings = serde_json::from_value(serde_json::json!({
        "showType": "kiosk",
        "looping": false,
        "useTimings": true,
        "showAnimation": true,
        "slideRange": [2, 4]
    }))?;
    let kiosk = patch(original.clone(), &settings)?;
    let expected = original.replace(
        r#"<p:browse showScrollbar="0"/>"#,
        &format!(r#"<p:kiosk xmlns:p="{P}" restart="4294967295"/>"#),
    );
    assert_eq!(kiosk, expected);
    let finite = kiosk.replace("4294967295", "1700");
    settings.use_timings = false;
    let edited = patch(finite, &settings)?;
    let doc = Document::parse(&edited)?;
    let show = named(doc.root(), "showPr").unwrap();
    assert_eq!(show_type(Some(show)), ShowType::Kiosk);
    assert_eq!(mode_node(show).unwrap().attribute("restart"), Some("1700"));
    assert_eq!(show.attribute("loop"), Some("0"));
    assert_eq!(show.attribute("useTimings"), Some("false"));
    settings.show_type = ShowType::Speaker;
    let speaker = patch(edited, &settings)?;
    let doc = Document::parse(&speaker)?;
    let show = named(doc.root(), "showPr").unwrap();
    assert!(mode_node(show).unwrap().has_tag_name((P, "present")));
    settings.show_type = ShowType::Browse;
    let browsed = patch(speaker, &settings)?;
    assert!(browsed.contains(r#"showStatus="0""#));
    let chrome = browsed.replace(r#"showStatus="0""#, r#"showStatus="1""#);
    settings.use_timings = true;
    assert!(patch(chrome, &settings)?.contains(r#"showStatus="1""#));
    settings.show_type = ShowType::Speaker;
    assert!(!patch(browsed, &settings)?.contains(BROWSE_MODE_URI));
    Ok(())
}
