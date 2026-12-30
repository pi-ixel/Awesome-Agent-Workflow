use super::*;
use std::collections::BTreeSet;

const TYPES: &str = "[Content_Types].xml";

pub(crate) fn apply(
    bytes: &[u8],
    edits: &mut Edits,
    assets: &BTreeMap<String, std::sync::Arc<Vec<u8>>>,
) -> Result<Option<Vec<u8>>> {
    let mut pages = BTreeMap::<String, BTreeMap<String, String>>::new();
    edits.retain(|key, value| {
        let Some((page, id)) = key
            .strip_suffix(":media-source")
            .and_then(|key| key.rsplit_once('#'))
        else {
            return true;
        };
        pages
            .entry(page.to_owned())
            .or_default()
            .insert(id.to_owned(), value.clone());
        false
    });
    if pages.is_empty() {
        return Ok(None);
    }
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let mut entries = BTreeMap::new();
    let mut new_types = String::new();
    let mut unlinked = BTreeSet::new();
    for (page, mut objects) in pages {
        let mut xml = part(&mut z, &page)?;
        let doc = Document::parse(&xml)?;
        let mut removed_ids = BTreeSet::new();
        let mut links = String::new();
        let mut spans = Vec::new();
        for shape in doc
            .descendants()
            .filter(|node| node.has_tag_name((P, "pic")))
        {
            let object = id(&page, shape)?;
            let number = object.rsplit_once('#').context("媒体对象缺少编号")?.1;
            let Some(path) = objects.remove(number) else {
                continue;
            };
            let (format, digest) = MediaFormat::from_part(&path).context("媒体部件路径无效")?;
            let data = assets.get(digest).context("找不到替换媒体内容")?;
            ensure!(
                kind(shape) == Some(format.kind()),
                "替换媒体类型与对象不一致"
            );
            if z.index_for_name(&path).is_some() {
                let mut existing = Vec::new();
                z.by_name(&path)?
                    .take(data.len() as u64 + 1)
                    .read_to_end(&mut existing)?;
                ensure!(existing.as_slice() == data.as_slice(), "同名媒体内容不一致");
            } else if !entries.contains_key(&path) {
                new_types.push_str(&format!(r#"<Override xmlns="http://schemas.openxmlformats.org/package/2006/content-types" PartName="/{path}" ContentType="{}"/>"#, format.mime()));
                entries.insert(path.clone(), data.as_ref().clone());
            }
            let rid = format!("rId-aaw-{}", uuid::Uuid::new_v4().simple());
            let embed = extension(shape)
                .and_then(|node| node.attribute_node((R, "embed")))
                .context("媒体缺少内嵌关系")?;
            removed_ids.insert(embed.value().to_owned());
            spans.push((embed.range_value(), rid.clone()));
            let legacy = shape
                .descendants()
                .find(|node| {
                    matches!(
                        node.tag_name().name(),
                        "videoFile" | "audioFile" | "wavAudioFile"
                    )
                })
                .and_then(|node| {
                    node.attribute_node((R, "link"))
                        .or_else(|| node.attribute_node((R, "embed")))
                });
            if let Some(legacy) = legacy {
                removed_ids.insert(legacy.value().to_owned());
                spans.push((legacy.range_value(), format!("{rid}-legacy")));
            }
            links.push_str(&native_links(format.kind(), &path, &rid, legacy.is_some()));
        }
        ensure!(objects.is_empty(), "找不到要替换的原生媒体对象");
        rewrite(&mut xml, spans);
        let doc = Document::parse(&xml)?;
        for attr in doc
            .descendants()
            .filter(Node::is_element)
            .flat_map(|node| node.attributes())
        {
            if attr.namespace() == Some(R) {
                removed_ids.remove(attr.value());
            }
        }
        let rel_path = insert::rel_path(&page)?;
        let mut rel_xml = part(&mut z, &rel_path)?;
        let rel_doc = Document::parse(&rel_xml)?;
        let mut spans = Vec::new();
        for rel in rel_doc.root_element().children().filter(Node::is_element) {
            if rel
                .attribute("Id")
                .is_some_and(|id| removed_ids.contains(id))
            {
                if let Some(path) = internal_target(&page, rel)?
                    && path.starts_with("ppt/media/")
                {
                    unlinked.insert(path);
                }
                spans.push((rel.range(), String::new()));
            }
        }
        rewrite(&mut rel_xml, spans);
        insert::insert_children(&mut rel_xml, "Relationships", &links)?;
        entries.insert(page, xml.into_bytes());
        entries.insert(rel_path, rel_xml.into_bytes());
    }
    let relationships: Vec<_> = z
        .file_names()
        .filter_map(|name| Some((name.to_owned(), remove::owner(name)?)))
        .collect();
    for (name, owner) in relationships {
        if unlinked.is_empty() {
            break;
        }
        let raw;
        let xml = if let Some(entry) = entries.get(&name) {
            std::str::from_utf8(entry)?
        } else {
            raw = part(&mut z, &name)?;
            &raw
        };
        let rels = Document::parse(xml)?;
        for rel in rels.root_element().children().filter(Node::is_element) {
            if let Some(target) = internal_target(&owner, rel)? {
                unlinked.remove(&target);
            }
        }
    }
    let mut types = part(&mut z, TYPES)?;
    if !unlinked.is_empty() {
        let doc = Document::parse(&types)?;
        let spans = doc
            .root_element()
            .children()
            .filter(|node| {
                node.has_tag_name("Override")
                    && node
                        .attribute("PartName")
                        .and_then(|name| name.strip_prefix('/'))
                        .is_some_and(|path| unlinked.contains(path))
            })
            .map(|node| (node.range(), String::new()))
            .collect();
        rewrite(&mut types, spans);
    }
    if !new_types.is_empty() {
        insert::insert_children(&mut types, "Types", &new_types)?;
    }
    entries.insert(TYPES.into(), types.into_bytes());
    Ok(Some(insert::write_parts_excluding(z, entries, &unlinked)?))
}

fn internal_target(owner: &str, relation: Node<'_, '_>) -> Result<Option<String>> {
    if relation.attribute("TargetMode") == Some("External") {
        return Ok(None);
    }
    relation
        .attribute("Target")
        .map(|path| remove::target(owner, path))
        .transpose()
}

fn rewrite(xml: &mut String, mut spans: Vec<Span>) {
    spans.sort_by_key(|(range, _)| range.start);
    for (range, text) in spans.into_iter().rev() {
        xml.replace_range(range, &text);
    }
}
