use super::*;
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range;

#[derive(Default)]
pub(super) struct RemovedParts {
    pub parts: BTreeSet<String>,
    // Each rewritten XML part carries the ranges in its original UTF-8 text.
    pub spans: BTreeMap<String, Vec<(Range<usize>, String)>>,
}
pub(super) fn owner(rels: &str) -> Option<String> {
    if rels == "_rels/.rels" {
        return Some(String::new());
    }
    let (dir, file) = rels.rsplit_once("/_rels/")?;
    Some(format!("{dir}/{}", file.strip_suffix(".rels")?))
}
pub(super) fn target(from: &str, to: &str) -> Result<String> {
    let mut path = Vec::new();
    if !to.starts_with('/') {
        if let Some((dir, _)) = from.rsplit_once('/') {
            path.extend(dir.split('/'));
        }
    }
    for seg in to.split('#').next().unwrap_or(to).split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                path.pop().context("包关系超出根目录")?;
            }
            x => path.push(x),
        }
    }
    Ok(path.join("/"))
}
struct Link {
    id: String,
    dest: String,
    range: Range<usize>,
}

fn reachable(
    roots: impl IntoIterator<Item = String>,
    graph: &BTreeMap<String, Vec<Link>>,
    excluded: &BTreeSet<String>,
) -> BTreeSet<String> {
    let mut pending: Vec<_> = roots.into_iter().collect();
    let mut seen = BTreeSet::new();
    while let Some(path) = pending.pop() {
        if !excluded.contains(&path) && seen.insert(path.clone()) {
            if let Some(links) = graph.get(&path) {
                pending.extend(links.iter().map(|l| l.dest.clone()));
            }
        }
    }
    seen
}
pub(crate) fn check_object(bytes: &[u8], page: &str, local_id: &str) -> Result<()> {
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let xml = part(&mut z, page)?;
    let doc = Document::parse(&xml)?;
    ensure!(
        !doc.descendants()
            .any(|node| node.attribute("spid") == Some(local_id)),
        "此对象是动画目标，暂不支持删除"
    );
    Ok(())
}

pub(crate) fn check_delete(bytes: &[u8], page: &str, local_id: &str) -> Result<()> {
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let xml = part(&mut z, page)?;
    let doc = Document::parse(&xml)?;
    if !doc
        .descendants()
        .any(|node| node.attribute("spid") == Some(local_id))
    {
        return Ok(());
    }
    let tree = named(doc.root(), "spTree").context("缺少形状树")?;
    let native = group::scene(tree)?
        .0
        .into_iter()
        .find(|node| {
            named(*node, "cNvPr").and_then(|properties| properties.attribute("id"))
                == Some(local_id)
        })
        .context("找不到要删除的原生对象")?;
    timing_for_delete(&doc, native, local_id)?;
    Ok(())
}

fn timing_for_delete(
    doc: &Document<'_>,
    native: Node<'_, '_>,
    local_id: &str,
) -> Result<Vec<Range<usize>>> {
    let spans = if media::kind(native).is_some() {
        media::removal_timing_spans(doc, local_id)?
    } else {
        Vec::new()
    };
    ensure!(
        !doc.descendants().any(|node| {
            node.attribute("spid") == Some(local_id)
                && !spans
                    .iter()
                    .any(|range| range.contains(&node.range().start))
        }),
        "此对象仍被其他动画引用，暂不支持删除"
    );
    Ok(spans)
}

fn detach_objects(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    objects: &BTreeSet<String>,
    removed: &BTreeSet<String>,
    result: &mut RemovedParts,
) -> Result<BTreeMap<String, BTreeSet<String>>> {
    let mut by_slide = BTreeMap::<_, BTreeSet<_>>::new();
    for object in objects {
        let (slide, _) = object.split_once('#').context("无效的对象标识")?;
        if !removed.contains(slide) {
            by_slide.entry(slide).or_default().insert(object);
        }
    }
    let mut detached = BTreeMap::new();
    for (slide, objects) in by_slide {
        let xml = part(z, slide)?;
        let doc = Document::parse(&xml)?;
        let tree = named(doc.root(), "spTree").context("缺少形状树")?;
        let mut spans = Vec::new();
        let mut dropped = 0;
        for node in group::scene(tree)?
            .0
            .into_iter()
            .filter(|n| matches!(n.tag_name().name(), "sp" | "pic" | "cxnSp")
                || (n.tag_name().name() == "graphicFrame" && named(*n, "tbl").is_some()))
        {
            let object = id(slide, node)?;
            if objects.contains(&object) {
                dropped += 1;
                spans.push(node.range());
                let local_id = object.rsplit_once('#').context("对象缺少编号")?.1;
                spans.extend(timing_for_delete(&doc, node, local_id)?);
            }
        }
        ensure!(dropped == objects.len(), "找不到要删除的原生对象");
        media::collapse_empty_timing(&doc, &mut spans);
        let (mut ids, mut retained) = (BTreeSet::new(), BTreeSet::new());
        for node in doc.descendants().filter(|node| node.is_element()) {
            let target = if spans
                .iter()
                .any(|range| range.contains(&node.range().start))
            {
                &mut ids
            } else {
                &mut retained
            };
            target.extend(
                node.attributes()
                    .filter(|attr| attr.namespace() == Some(R))
                    .map(|attr| attr.value()),
            );
        }
        let ids: BTreeSet<_> = ids
            .difference(&retained)
            .map(|id| (*id).to_owned())
            .collect();
        result
            .spans
            .entry(slide.to_owned())
            .or_default()
            .extend(spans.into_iter().map(|range| (range, String::new())));
        if !ids.is_empty() {
            detached.insert(slide.to_owned(), ids);
        }
    }
    Ok(detached)
}

pub(super) fn collect(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    order: Option<&[usize]>,
    objects: &BTreeSet<String>,
) -> Result<RemovedParts> {
    let mut result = RemovedParts::default();
    let mut removed = BTreeSet::new();
    if let Some(order) = order {
        let presentation = part(z, "ppt/presentation.xml")?;
        let (_, _, slides) = pages(z, &Document::parse(&presentation)?)?;
        let kept: BTreeSet<_> = order
            .iter()
            .map(|&i| {
                slides
                    .get(i)
                    .map(|slide| slide.path.as_str())
                    .context("页号越界")
            })
            .collect::<Result<_>>()?;
        ensure!(kept.len() == order.len(), "页序重复");
        removed.extend(
            slides
                .iter()
                .filter(|slide| !kept.contains(slide.path.as_str()))
                .map(|slide| slide.path.clone()),
        );
    }
    if removed.is_empty() && objects.is_empty() {
        return Ok(result);
    }
    let detached = detach_objects(z, objects, &removed, &mut result)?;
    collect_relationship_changes(z, removed, detached, &mut result)?;
    Ok(result)
}

pub(super) fn prune_relationships(
    bytes: Vec<u8>,
    detached: BTreeMap<String, BTreeSet<String>>,
) -> Result<Vec<u8>> {
    if detached.is_empty() {
        return Ok(bytes);
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes.as_slice()))?;
    let mut result = RemovedParts::default();
    collect_relationship_changes(&mut archive, BTreeSet::new(), detached, &mut result)?;
    let mut updates = BTreeMap::new();
    for (path, mut spans) in result.spans {
        let mut xml = part(&mut archive, &path)?;
        spans.sort_by_key(|(range, _)| (range.start, range.end));
        for (range, value) in spans.into_iter().rev() {
            xml.replace_range(range, &value);
        }
        updates.insert(path, xml.into_bytes());
    }
    insert::write_parts_excluding(archive, updates, &result.parts)
}

fn collect_relationship_changes(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    removed: BTreeSet<String>,
    detached: BTreeMap<String, BTreeSet<String>>,
    result: &mut RemovedParts,
) -> Result<()> {
    if removed.is_empty() && detached.is_empty() {
        return Ok(());
    }
    let mut graph = BTreeMap::new();
    let mut detached_targets = Vec::new();
    let rel_files: BTreeMap<_, _> = z
        .file_names()
        .filter_map(|s| Some((owner(s)?, s.to_owned())))
        .collect();
    for (from, rels) in &rel_files {
        let xml = part(z, rels)?;
        let doc = Document::parse(&xml)?;
        let mut links = vec![];
        for n in doc.root_element().children().filter(Node::is_element) {
            let id = n.attribute("Id").context("缺少关系 ID")?;
            if detached.get(from).is_some_and(|ids| ids.contains(id)) {
                result
                    .spans
                    .entry(rels.clone())
                    .or_default()
                    .push((n.range(), String::new()));
                if n.attribute("TargetMode") != Some("External") {
                    detached_targets.push(target(
                        from,
                        n.attribute("Target").context("缺少关系目标")?,
                    )?);
                }
                continue;
            }
            if n.attribute("TargetMode") == Some("External") {
                continue;
            }
            links.push(Link {
                id: id.into(),
                dest: target(from, n.attribute("Target").context("缺少关系目标")?)?,
                range: n.range(),
            });
        }
        graph.insert(from.clone(), links);
    }
    // Notes may link back to their slide; retain dependencies also reached by surviving pages.
    let candidates = reachable(
        removed.iter().cloned().chain(detached_targets),
        &graph,
        &BTreeSet::new(),
    );
    let keep = reachable(
        [String::new(), "ppt/presentation.xml".into()],
        &graph,
        &removed,
    );
    result.parts = candidates.difference(&keep).cloned().collect();
    for (from, rels) in rel_files {
        if result.parts.contains(&from) {
            result.parts.insert(rels);
            continue;
        }
        let dead: Vec<_> = graph[&from]
            .iter()
            .filter(|l| result.parts.contains(&l.dest))
            .collect();
        if dead.is_empty() {
            continue;
        }
        result
            .spans
            .entry(rels)
            .or_default()
            .extend(dead.iter().map(|l| (l.range.clone(), String::new())));
        let xml = part(z, &from)?;
        let doc = Document::parse(&xml)?;
        for n in doc.descendants().filter(Node::is_element) {
            if let Some(id) = n.attribute((R, "id")) {
                if dead.iter().any(|l| l.id == id) {
                    if result.spans.get(&from).is_some_and(|spans| {
                        spans
                            .iter()
                            .any(|(range, _)| range.contains(&n.range().start))
                    }) {
                        continue;
                    }
                    // The main slide list is separately rewritten in its final order.
                    if from == "ppt/presentation.xml" && n.tag_name().name() == "sldId" {
                        continue;
                    }
                    ensure!(
                        matches!(n.tag_name().name(), "hlinkClick" | "hlinkHover" | "sld"),
                        "暂不支持删除包含此引用的页面：{}",
                        n.tag_name().name()
                    );
                    result
                        .spans
                        .entry(from.clone())
                        .or_default()
                        .push((n.range(), String::new()));
                }
            }
        }
    }
    if z.index_for_name("[Content_Types].xml").is_some() {
        let xml = part(z, "[Content_Types].xml")?;
        let doc = Document::parse(&xml)?;
        for n in doc.root_element().children().filter(Node::is_element) {
            if n.attribute("PartName")
                .is_some_and(|name| result.parts.contains(name.trim_start_matches('/')))
            {
                result
                    .spans
                    .entry("[Content_Types].xml".into())
                    .or_default()
                    .push((n.range(), String::new()));
            }
        }
    }
    Ok(())
}
