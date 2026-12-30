use super::*;
use std::{
    collections::{BTreeMap, BTreeSet},
    ops::Range,
};

fn child<'a, 'b>(node: Node<'a, 'b>, local_name: &str) -> Option<Node<'a, 'b>> {
    node.children().find(|child| child.has_tag_name(local_name))
}

fn properties<'a, 'b>(node: Node<'a, 'b>) -> Option<Node<'a, 'b>> {
    if matches!(node.tag_name().name(), "nvGrpSpPr" | "grpSpPr" | "extLst") {
        return None;
    }
    let first = super::chart::chart_ex::choice_frame(node)
        .unwrap_or(node)
        .first_element_child()?;
    if first.has_tag_name("cNvPr") {
        return Some(first);
    }
    child(first, "cNvPr")
}
pub(super) fn number(node: Node<'_, '_>) -> Option<u32> {
    properties(node)?.attribute("id")?.parse().ok()
}

pub(super) fn transform_element<'a, 'b>(group: Node<'a, 'b>) -> Option<Node<'a, 'b>> {
    child(group, "grpSpPr").and_then(|props| child(props, "xfrm"))
}

pub(super) fn patch_template_frame(
    group: Node<'_, '_>,
    xml: &str,
    frame: crate::document::PlaceholderFrame,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let node = transform_element(group).context("缺少模板组合变换")?;
    let [x, y] = frame.origin.context("缺少模板组合位置")?;
    let [w, h] = frame.extent.context("缺少模板组合尺寸")?;
    let off = child(node, "off").context("缺少模板组合位置")?;
    let ext = child(node, "ext").context("缺少模板组合尺寸")?;
    patch_attributes(
        off,
        xml,
        [("x", Some(x.to_string())), ("y", Some(y.to_string()))],
        spans,
    )?;
    patch_attributes(
        ext,
        xml,
        [("cx", Some(w.to_string())), ("cy", Some(h.to_string()))],
        spans,
    )?;
    let flip = |key, value| match (value, node.attribute(key)) {
        (false, None) => None,
        (false, Some(_)) => Some("0".into()),
        (true, _) => Some("1".into()),
    };
    patch_attributes(
        node,
        xml,
        [
            ("rot", frame.rotation.map(|value| value.to_string())),
            ("flipH", flip("flipH", frame.flips[0])),
            ("flipV", flip("flipV", frame.flips[1])),
        ],
        spans,
    )
}

fn transform(group: Node<'_, '_>) -> Result<Option<GroupTransform>> {
    let Some(element) = transform_element(group) else {
        return Ok(None);
    };
    let read = |offset: &str, extent: &str| -> Result<[i64; 4]> {
        let off = child(element, offset).context("缺少 PPTX 组合坐标")?;
        let ext = child(element, extent).context("缺少 PPTX 组合尺寸")?;
        let number = |n: Node<'_, '_>, k| -> Result<i64> {
            Ok(n.attribute(k).context("缺少 PPTX 组合坐标")?.parse()?)
        };
        Ok([
            number(off, "x")?,
            number(off, "y")?,
            number(ext, "cx")?,
            number(ext, "cy")?,
        ])
    };
    let value = GroupTransform {
        bounds: read("off", "ext")?,
        child_bounds: read("chOff", "chExt")?,
        rotation: element.attribute("rot").unwrap_or("0").parse()?,
        flip_h: matches!(element.attribute("flipH"), Some("1" | "true")),
        flip_v: matches!(element.attribute("flipV"), Some("1" | "true")),
    };
    ensure!(
        value.matrix().iter().all(|value| value.is_finite()),
        "无效的 PPTX 组合缩放"
    );
    Ok(Some(value))
}

fn transform_xml(value: GroupTransform) -> String {
    let [x, y, w, h] = value.bounds;
    let [child_x, child_y, child_w, child_h] = value.child_bounds;
    let (rotation, flip_h, flip_v) = (
        value.rotation,
        u8::from(value.flip_h),
        u8::from(value.flip_v),
    );
    format!(
        r#"<a:xfrm xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" rot="{rotation}" flipH="{flip_h}" flipV="{flip_v}"><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/><a:chOff x="{child_x}" y="{child_y}"/><a:chExt cx="{child_w}" cy="{child_h}"/></a:xfrm>"#
    )
}

pub(super) fn scene<'a, 'b>(tree: Node<'a, 'b>) -> Result<(Vec<Node<'a, 'b>>, Grouping)> {
    let mut objects = vec![];
    let mut groups = vec![];
    let mut ids = BTreeSet::new();
    let mut pending = vec![(tree, None)];
    while let Some((node, parent)) = pending.pop() {
        let mut owner = parent;
        match node.tag_name().name() {
            "grpSp" => {
                let id = number(node).context("PPTX 组合缺少 ID")?;
                ensure!(ids.insert(id), "PPTX 组合 ID 重复");
                groups.push(ObjectGroup {
                    effects: super::object_effects::read(node,&Default::default()),
                    id,
                    name: properties(node)
                        .and_then(|props| props.attribute("name"))
                        .unwrap_or_default()
                        .into(),
                    parent,
                    children: node.children().filter_map(number).collect(),
                    transform: transform(node)?,
                });
                owner = Some(id);
            }
            "spTree" => {}
            _ => {
                if !matches!(node.tag_name().name(), "nvGrpSpPr" | "grpSpPr" | "extLst") {
                    if let Some(id) = number(node) {
                        ensure!(ids.insert(id), "PPTX 对象 ID 重复");
                    }
                    objects.push(super::chart::chart_ex::choice_frame(node).unwrap_or(node));
                }
                continue;
            }
        }
        pending.extend(
            node.children()
                .rev()
                .filter(Node::is_element)
                .map(|child| (child, owner)),
        );
    }
    Ok((
        objects,
        Grouping {
            groups,
            roots: tree.children().filter_map(number).collect(),
        },
    ))
}

fn rewrite_children(node: Node<'_, '_>, xml: &str, objects: &str) -> Result<String> {
    let range = node.range();
    let mut fragment = xml[range.clone()].to_owned();
    let mut children = node.children().filter(|child| number(*child).is_some());
    if let Some(first) = children.next() {
        let local = |span: Range<usize>| span.start - range.start..span.end - range.start;
        for removed in children.rev() {
            fragment.replace_range(local(removed.range()), "");
        }
        fragment.replace_range(local(first.range()), objects);
    } else if !objects.is_empty() {
        let at = child(node, "extLst")
            .map(|ext| ext.range().start - range.start)
            .or_else(|| fragment.rfind("</"))
            .context("缺少 PPTX 对象树的结束标签")?;
        fragment.insert_str(at, objects);
    }
    Ok(fragment)
}

pub(super) fn template_groups<'a, 'b>(
    tree: Node<'a, 'b>,
) -> impl Iterator<Item = (u32, Node<'a, 'b>)> {
    tree.descendants()
        .filter(move |&node| {
            node.has_tag_name("grpSp")
                && node
                    .ancestors()
                    .skip(1)
                    .take_while(|parent| *parent != tree)
                    .all(|parent| parent.has_tag_name("grpSp"))
        })
        .filter_map(|node| Some((number(node)?, node)))
}

pub(super) fn write_template_order(
    xml: &mut String,
    group: Option<u32>,
    order: &[u32],
) -> Result<()> {
    let doc = Document::parse(xml)?;
    let tree = named(doc.root(), "spTree").context("缺少 PPTX 对象树")?;
    let tree = match group {
        Some(id) => template_groups(tree)
            .find_map(|(group, node)| (id == group).then_some(node))
            .context("找不到模板组合")?,
        None => tree,
    };
    let nodes: Vec<_> = tree
        .children()
        .filter_map(|node| Some((number(node)?, node.range())))
        .collect();
    if nodes.iter().map(|(id, _)| *id).eq(order.iter().copied()) {
        return Ok(());
    }
    let original: BTreeMap<_, _> = nodes.iter().cloned().collect();
    ensure!(
        original.len() == order.len() && order.iter().collect::<BTreeSet<_>>().len() == order.len(),
        "模板对象层级不匹配"
    );
    let replacements = order
        .iter()
        .map(|id| {
            let span = original.get(id).context("找不到要调整层级的模板对象")?;
            Ok(xml[span.clone()].to_owned())
        })
        .collect::<Result<Vec<_>>>()?;
    for ((_, span), replacement) in nodes.into_iter().zip(replacements).rev() {
        xml.replace_range(span, &replacement);
    }
    Ok(())
}

pub(super) fn write(xml: &mut String, layout: Grouping) -> Result<()> {
    write_scene(xml, layout, false)
}

pub(super) fn write_template_structure(
    xml: &mut String,
    roots: &[u32],
    orders: &BTreeMap<String, Vec<u32>>,
) -> Result<()> {
    let doc = Document::parse(xml)?;
    let tree = named(doc.root(), "spTree").context("缺少 PPTX 对象树")?;
    let (_, mut layout) = scene(tree)?;
    let parents: BTreeMap<_, _> = orders
        .iter()
        .map(|(key, children)| Ok::<_, anyhow::Error>((key.parse::<u32>()?, children)))
        .collect::<Result<BTreeMap<_, _>>>()?
        .into_iter()
        .flat_map(|(parent, children)| children.iter().map(move |&child| (child, parent)))
        .collect();
    layout.groups.retain_mut(|group| {
        let Some(children) = orders.get(&group.id.to_string()) else {
            return false;
        };
        group.children.clone_from(children);
        group.parent = parents.get(&group.id).copied();
        true
    });
    ensure!(layout.groups.len() == orders.len(), "模板缺少组合对象");
    layout.roots = roots.to_vec();
    write_scene(xml, layout, true)
}

pub(super) fn template_group_shell(id: u32, frame: GroupTransform) -> String {
    new_group_xml(id, &format!("组合 {id}"), frame, "")
}

pub(super) fn can_ungroup_template(xml: &str, id: u32) -> Result<()> {
    let doc = Document::parse(xml)?;
    let tree = named(doc.root_element(), "spTree").context("缺少 PPTX 对象树")?;
    let group = template_groups(tree)
        .find_map(|(number, group)| (id == number).then_some(group))
        .context("找不到要取消的组合")?;
    ensure!(
        child(group, "grpSpPr").is_some_and(|props| props
            .children()
            .filter(Node::is_element)
            .all(|node| node.has_tag_name("xfrm"))),
        "请先清除组合的整体填充和特效"
    );
    Ok(())
}

fn new_group_xml(id: u32, name: &str, frame: GroupTransform, fragments: &str) -> String {
    let transform = transform_xml(frame);
    let name = insert::escape(name);
    let p = insert::P;
    format!(
        r#"<p:grpSp xmlns:p="{p}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:nvGrpSpPr><p:cNvPr id="{id}" name="{name}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>{transform}</p:grpSpPr>{fragments}</p:grpSp>"#
    )
}

fn write_scene(xml: &mut String, layout: Grouping, template: bool) -> Result<()> {
    let doc = Document::parse(xml)?;
    let tree = named(doc.root(), "spTree").context("缺少 PPTX 对象树")?;
    let (leaf_nodes, _) = scene(tree)?;
    let original: BTreeMap<_, _> = leaf_nodes
        .into_iter()
        .chain(tree.descendants().filter(|node| {
            node.has_tag_name("grpSp")
                && node
                    .parent()
                    .is_some_and(|parent| parent == tree || parent.has_tag_name("grpSp"))
        }))
        .filter_map(|node| Some((number(node)?, node)))
        .collect();
    let groups: BTreeMap<_, _> = layout
        .groups
        .iter()
        .map(|group| (group.id, group))
        .collect();
    struct Scene<'doc, 'xml> {
        xml: &'xml str,
        original: BTreeMap<u32, Node<'doc, 'xml>>,
        groups: BTreeMap<u32, &'doc ObjectGroup>,
        seen: BTreeSet<u32>,
    }
    impl Scene<'_, '_> {
        fn emit(&mut self, id: u32, parent: Option<u32>) -> Result<String> {
            ensure!(self.seen.insert(id), "组合对象重复出现");
            let original = self.original.get(&id).copied();
            let Some(group) = self.groups.get(&id).copied() else {
                let node = original.context("找不到要组合的对象")?;
                ensure!(!node.has_tag_name("grpSp"), "组合层级不一致");
                return Ok(self.xml[node.range()].to_owned());
            };
            ensure!(group.parent == parent, "组合归属不一致");
            let mut fragments = String::new();
            for &child in &group.children {
                fragments.push_str(&self.emit(child, Some(id))?);
            }
            if let Some(node) = original {
                ensure!(node.has_tag_name("grpSp"), "组合 ID 与对象冲突");
                let mut markup = rewrite_children(node, self.xml, &fragments)?;
                if group.transform != transform(node)? {
                    let new = transform_xml(group.transform.context("缺少组合变换")?);
                    let props = child(node, "grpSpPr").context("缺少组合属性")?;
                    let origin = node.range().start;
                    if let Some(previous) = transform_element(node) {
                        let span = previous.range();
                        markup.replace_range(span.start - origin..span.end - origin, &new);
                    } else {
                        let span = props.range();
                        let raw = &self.xml[span.clone()];
                        let replacement = if let Some(open) = raw.strip_suffix("/>") {
                            let name = open[1..]
                                .split_whitespace()
                                .next()
                                .context("无效的组合属性")?;
                            format!("{open}>{new}</{name}>")
                        } else {
                            let close = raw.rfind("</").context("无效的组合属性")?;
                            format!("{}{new}{}", &raw[..close], &raw[close..])
                        };
                        markup.replace_range(span.start - origin..span.end - origin, &replacement);
                    }
                }
                let props = properties(node).context("缺少组合的非可视属性")?;
                if props.attribute("name").unwrap_or_default() != group.name {
                    let mut spans = vec![];
                    patch_attributes(
                        props,
                        self.xml,
                        [(
                            "name",
                            Some(insert::escape(&group.name).replace('\'', "&apos;")),
                        )],
                        &mut spans,
                    )?;
                    let start = node.range().start;
                    for (span, value) in spans {
                        markup.replace_range(span.start - start..span.end - start, &value);
                    }
                }
                return Ok(markup);
            }
            Ok(new_group_xml(
                id,
                &group.name,
                group.transform.context("缺少新增组合的变换")?,
                &fragments,
            ))
        }
    }
    let mut scene = Scene {
        xml,
        original,
        groups,
        seen: BTreeSet::new(),
    };
    let mut roots = layout.roots;
    let represented: BTreeSet<_> = roots.iter().copied().collect();
    let mut next = None;
    for child in tree.children().rev() {
        let Some(id) = number(child) else { continue };
        if represented.contains(&id) {
            next = Some(id);
        } else if !template && super::placeholder::empty_graphic_index(child).is_some() {
            // 未填充的图片槽位不在可见分组里，写回时保留在原来的相邻对象前。
            let at = next
                .and_then(|next| roots.iter().position(|value| *value == next))
                .unwrap_or(roots.len());
            roots.insert(at, id);
            next = Some(id);
        }
    }
    let mut fragments = String::new();
    for id in roots {
        fragments.push_str(&scene.emit(id, None)?);
    }
    ensure!(
        scene.groups.keys().all(|id| scene.seen.contains(id))
            && scene.original.iter().all(|(id, node)| template
                || node.has_tag_name("grpSp")
                || scene.seen.contains(id)),
        "组合变更遗漏了页面对象"
    );
    if template {
        ensure!(
            !doc.descendants().any(|node| {
                let target = node.attribute("spid").or_else(|| {
                    matches!(node.tag_name().name(), "stCxn" | "endCxn")
                        .then(|| node.attribute("id"))
                        .flatten()
                });
                target.and_then(|id| id.parse().ok()).is_some_and(|id| {
                    scene.original.contains_key(&id)
                        && !scene.seen.contains(&id)
                        && node
                            .ancestors()
                            .skip(1)
                            .find_map(number)
                            .is_none_or(|owner| scene.seen.contains(&owner))
                })
            }),
            "模板对象仍被连线或动画引用"
        );
    }
    let replacement = rewrite_children(tree, xml, &fragments)?;
    let span = tree.range();
    xml.replace_range(span, &replacement);
    Ok(())
}
