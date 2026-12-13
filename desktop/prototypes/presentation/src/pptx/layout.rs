use super::{placeholder::A, *};
use std::collections::{BTreeMap, BTreeSet};

type Package<'a> = ZipArchive<Cursor<&'a [u8]>>;

fn rels_path(base: &str) -> Result<String> {
    let (dir, file) = base.rsplit_once('/').context("无效的部件名")?;
    Ok(format!("{dir}/_rels/{file}.rels"))
}

fn relationship<'a, 'i>(
    document: &'a Document<'i>,
    kind: &'a str,
) -> impl Iterator<Item = Node<'a, 'i>> + 'a {
    document.root_element().children().filter(move |node| {
        node.has_tag_name((insert::REL, "Relationship"))
            && node
                .attribute("Type")
                .and_then(|name| name.rsplit('/').next())
                == Some(kind)
            && node.attribute("TargetMode") != Some("External")
    })
}

fn resolve(base: &str, target: &str) -> Result<String> {
    let (dir, _) = base.rsplit_once('/').context("无效的部件名")?;
    let mut segments: Vec<_> = if target.starts_with('/') {
        vec![]
    } else {
        dir.split('/').collect()
    };
    for segment in target.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                segments.pop().context("关系越过包根目录")?;
            }
            _ => segments.push(segment),
        }
    }
    Ok(segments.join("/"))
}

pub(super) fn related(z: &mut Package<'_>, base: &str, kind: &str) -> Result<Option<String>> {
    let path = rels_path(base)?;
    if z.index_for_name(&path).is_none() {
        return Ok(None);
    }
    let xml = part(z, &path)?;
    let doc = Document::parse(&xml)?;
    relationship(&doc, kind)
        .next()
        .and_then(|node| node.attribute("Target"))
        .map(|target| resolve(base, target))
        .transpose()
}

fn ordered_parts(
    z: &mut Package<'_>,
    base: &str,
    doc: &Document<'_>,
    list: &str,
    element: &str,
    kind: &str,
) -> Result<Vec<String>> {
    let Some(list) = doc
        .root_element()
        .children()
        .find(|node| node.has_tag_name((insert::P, list)))
    else {
        return Ok(vec![]);
    };
    let path = rels_path(base)?;
    let relations = part(z, &path)?;
    let relations = Document::parse(&relations)?;
    let targets: BTreeMap<_, _> = relationship(&relations, kind)
        .filter_map(|node| Some((node.attribute("Id")?, node.attribute("Target")?)))
        .collect();
    list.children()
        .filter(|node| node.has_tag_name((insert::P, element)))
        .map(|node| {
            let id = node.attribute((R, "id")).context("母版或版式缺少关系 ID")?;
            resolve(base, targets.get(id).context("母版或版式关系不存在")?)
        })
        .collect()
}

fn common_slide<'a, 'i>(root: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    root.children()
        .find(|node| node.has_tag_name((insert::P, "cSld")))
}

fn ordinary_shapes<'a, 'i>(root: Node<'a, 'i>) -> impl Iterator<Item = (usize, u32, Node<'a, 'i>)> {
    let mut shape_number = 0;
    let mut picture_number = 0;
    let mut connector_number = 0;
    let mut table_number = 0;
    let mut chart_number = 0;
    let children = named(root, "spTree")
        .into_iter()
        .flat_map(super::group::template_groups)
        .flat_map(|(_, group)| group.children());
    // Keep the existing numbered paths for top-level objects.
    super::placeholder::shapes(root)
        .chain(children)
        .filter_map(move |shape| {
            let number = match shape.tag_name().name() {
                "sp" if shape.tag_name().namespace() == Some(insert::P) => &mut shape_number,
                "pic" if shape.tag_name().namespace() == Some(insert::P) => &mut picture_number,
                "cxnSp" if shape.tag_name().namespace() == Some(insert::P) => &mut connector_number,
                "graphicFrame" if is_table(shape) => &mut table_number,
                "graphicFrame" if super::chart::reference(shape).is_some() => &mut chart_number,
                _ => return None,
            };
            *number += 1;
            Some((*number, shape))
        })
        .filter(|(_, shape)| super::placeholder::marker(*shape).is_none())
        .filter_map(|(number, shape)| {
            let object = named(shape, "cNvPr")?.attribute("id")?.parse().ok()?;
            Some((number, object, shape))
        })
}

fn ordinary_frames(
    z: &mut Package<'_>,
    path: &str,
    root: Node<'_, '_>,
) -> Vec<TemplateObjectFrame> {
    let theme = root
        .descendants()
        .any(|node| {
            node.has_tag_name("gradFill")
                && node
                    .parent()
                    .and_then(|line| line.parent())
                    .is_some_and(|properties| properties.has_tag_name("rPr"))
        })
        .then(|| super::table_theme::SlideTheme::load_template(z, path, root, false).ok())
        .flatten()
        .map(|(theme, _)| theme);
    ordinary_shapes(root)
        .filter_map(|(number, object, shape)| ordinary_frame(number, object, shape, theme.as_ref()))
        .chain(
            named(root, "spTree")
                .into_iter()
                .flat_map(super::group::template_groups)
                .filter_map(|(object, group)| ordinary_frame(0, object, group, None)),
        )
        .collect()
}

fn ordinary_frame(
    number: usize,
    object: u32,
    shape: Node<'_, '_>,
    theme: Option<&super::table_theme::SlideTheme>,
) -> Option<TemplateObjectFrame> {
    let is_table = is_table(shape);
    let is_chart = super::chart::reference(shape).is_some();
    let is_group = shape.has_tag_name((insert::P, "grpSp"));
    let transform = if is_group {
        super::group::transform_element(shape)?
    } else if is_table || is_chart {
        named(shape, "xfrm")?
    } else {
        super::placeholder::frame(shape)?
    };
    let resolved = super::placeholder::read_frame(transform).ok()?;
    Some(TemplateObjectFrame {
        object,
        number,
        is_picture: shape.has_tag_name((insert::P, "pic")),
        is_connector: shape.has_tag_name((insert::P, "cxnSp")),
        is_group,
        is_table,
        is_chart,
        name: named(shape, "cNvPr")?
            .attribute("name")
            .unwrap_or_default()
            .into(),
        bounds: resolved.bounds()?,
        flips: resolved.flips,
        runs: if is_group {
            Vec::new()
        } else {
            super::rich_text::template_runs(shape, theme)
        },
        resolved,
    })
}

fn is_table(shape: Node<'_, '_>) -> bool {
    shape.has_tag_name((insert::P, "graphicFrame"))
        && named(shape, "graphic")
            .and_then(|graphic| named(graphic, "graphicData"))
            .is_some_and(|data| data.attribute("uri") == Some(super::table::TABLE_URI))
}

pub(crate) fn native_paint(mut paint: Paint) -> Paint {
    // 颜色方案保留绑定，模板草稿和已保存文件的比较不依赖当前主题的 RGB。
    if paint.binding.is_some() {
        paint.color = Some("#000000".into());
    }
    if let Some(gradient) = &mut paint.gradient {
        gradient.clear_resolved_colors();
    }
    paint
}

pub(crate) fn native_fill(fill: FillStyle) -> FillStyle {
    match fill {
        FillStyle::Paint(paint) => native_paint(paint).into(),
        FillStyle::Pattern(mut pattern) => {
            pattern.foreground = native_paint(pattern.foreground);
            pattern.background = native_paint(pattern.background);
            FillStyle::Pattern(pattern)
        }
    }
}

fn placeholder_fill_theme(
    z: &mut Package<'_>,
    path: &str,
    root: Node<'_, '_>,
    master: Option<Node<'_, '_>>,
) -> super::table_theme::SlideTheme {
    if [Some(root), master]
        .into_iter()
        .flatten()
        .flat_map(super::placeholder::template_shapes)
        .filter_map(|(_, _, shape)| super::placeholder::direct_fill(shape))
        .any(|fill| {
            fill.descendants()
                .any(|node| node.has_tag_name((A, "schemeClr")))
        })
    {
        return super::table_theme::SlideTheme::load_template(z, path, root, false)
            .map(|(theme, _)| theme)
            .unwrap_or_default();
    }
    super::table_theme::SlideTheme::default()
}

fn placeholder_fills(slots: &[TemplatePlaceholder]) -> BTreeMap<String, Option<FillStyle>> {
    slots
        .iter()
        .filter_map(|slot| {
            let paint = slot.paint.as_ref().filter(|paint| paint.editable)?;
            Some((
                slot.native_id.to_string(),
                paint.local.clone().map(native_fill),
            ))
        })
        .collect()
}

fn local_paints(
    root: Node<'_, '_>,
    scene: Option<&TemplateScene>,
) -> BTreeMap<String, TemplateObjectPaint> {
    let Some(scene) = scene else {
        return BTreeMap::new();
    };
    let geometry: BTreeMap<_, _> = scene
        .shapes
        .iter()
        .filter_map(|shape| Some((object_number(&shape.id)?, shape.geometry.as_ref()?)))
        .collect();
    ordinary_shapes(root)
        .filter_map(|(_, id, shape)| {
            let geometry = geometry.get(&id)?;
            Some((id.to_string(), local_paint(shape, geometry)?))
        })
        .collect()
}

fn local_paint(shape: Node<'_, '_>, geometry: &Geometry) -> Option<TemplateObjectPaint> {
    let props = shape
        .children()
        .find(|node| node.has_tag_name((insert::P, "spPr")))?;
    let fill = super::geometry::paint_node(props)
        .filter(|_| geometry.picture_fill.is_none())
        .map(|_| native_fill(geometry.fill_style()));
    let outline = props.children().find(|node| node.has_tag_name("ln"));
    let stroke = outline.map(|_| {
        let mut stroke = geometry.stroke_style();
        stroke.paint = native_paint(stroke.paint);
        stroke
    });
    let arrows = geometry.arrows.filter(|_| {
        outline.is_some_and(|node| {
            node.children()
                .any(|end| matches!(end.tag_name().name(), "headEnd" | "tailEnd"))
        })
    });
    let connections = geometry
        .kind
        .is_connector()
        .then(|| super::geometry::connections(shape).ok())
        .flatten()
        .filter(|ends| ends.iter().any(Option::is_some));
    (fill.is_some() || stroke.is_some() || connections.is_some()).then_some(TemplateObjectPaint {
        fill,
        stroke,
        arrows,
        connections,
    })
}

fn editable_preset(shape: Node<'_, '_>) -> Option<crate::document::PresetOutline> {
    let preset = named(named(shape, "spPr")?, "prstGeom")?;
    let name = preset.attribute("prst")?;
    let kind = if shape.has_tag_name((insert::P, "sp")) {
        crate::document::PresetOutline::editable_kind(name)
    } else if shape.has_tag_name((insert::P, "cxnSp")) {
        GeometryKind::connector_preset(name)
    } else {
        None
    }?;
    super::geometry::preset_outline(preset, kind).ok()
}

pub(crate) const TEMPLATE_COPY_OFFSET: i64 = 152400;

pub(crate) struct TemplateCopy {
    pub object: TemplateAddedObject,
    pub ids: BTreeMap<u32, u32>,
    pub name: String,
    pub origin: Option<[i64; 2]>,
}

pub(crate) fn copy_template_object(
    bytes: &[u8],
    part_name: &str,
    source: u32,
    parent: Option<u32>,
    mut last_id: u32,
) -> Result<TemplateCopy> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let xml = part(&mut archive, part_name)?;
    let doc = Document::parse(&xml)?;
    let tree = named(doc.root(), "spTree").context("缺少模板对象树")?;
    let object = tree
        .children()
        .chain(super::group::template_groups(tree).flat_map(|(_, group)| group.children()))
        .find(|&object| super::group::number(object) == Some(source))
        .context("找不到要复制的模板对象")?;
    ensure!(
        !object
            .descendants()
            .any(|node| node.has_tag_name((insert::P, "ph"))),
        "占位符请从插入菜单添加"
    );
    ensure!(
        !object
            .descendants()
            .any(|node| super::chart::reference(node).is_some()),
        "图表请从插入菜单添加"
    );
    let mut ids = BTreeMap::new();
    let mut spans = Vec::new();
    let range = object.range();
    for properties in object
        .descendants()
        .filter(|node| node.has_tag_name((insert::P, "cNvPr")))
    {
        let original = properties
            .attribute("id")
            .context("模板对象缺少原生编号")?
            .parse::<u32>()?;
        last_id = last_id.checked_add(1).context("模板对象编号用尽")?;
        ensure!(
            ids.insert(original, last_id).is_none(),
            "模板对象含重复的原生编号"
        );
        super::patch_attributes(
            properties,
            &xml,
            [("id", Some(last_id.to_string()))],
            &mut spans,
        )?;
    }
    let id = *ids.get(&source).context("找不到源对象编号")?;
    let properties = template_object_properties(object).context("找不到模板对象属性")?;
    let label = properties
        .attribute("name")
        .filter(|name| !name.is_empty())
        .unwrap_or("对象");
    let name = format!("{label} 副本");
    super::patch_attributes(
        properties,
        &xml,
        [(
            "name",
            Some(insert::escape(&name).replace(char::from(39), "&apos;")),
        )],
        &mut spans,
    )?;
    for node in object.descendants() {
        if node.tag_name().namespace() == Some(A)
            && matches!(node.tag_name().name(), "stCxn" | "endCxn")
            && let Some(target) = node.attribute("id").and_then(|value| value.parse().ok())
            && let Some(&copy) = ids.get(&target)
        {
            super::patch_attributes(node, &xml, [("id", Some(copy.to_string()))], &mut spans)?;
        }
        if node.tag_name().name() == "creationId"
            && node
                .attribute("id")
                .is_some_and(|value| uuid::Uuid::parse_str(value).is_ok())
        {
            super::patch_attributes(
                node,
                &xml,
                [("id", Some(format!("{{{}}}", uuid::Uuid::new_v4())))],
                &mut spans,
            )?;
        }
    }
    let transform = object
        .children()
        .find(|node| node.has_tag_name((insert::P, "xfrm")))
        .or_else(|| {
            object
                .children()
                .filter(|node| {
                    node.has_tag_name((insert::P, "spPr"))
                        || node.has_tag_name((insert::P, "grpSpPr"))
                })
                .flat_map(|node| node.children())
                .find(|node| node.has_tag_name((A, "xfrm")))
        });
    let mut origin = None;
    if let Some(offset) =
        transform.and_then(|node| node.children().find(|child| child.has_tag_name((A, "off"))))
    {
        let [x, y] = ["x", "y"].map(|axis| {
            offset
                .attribute(axis)
                .and_then(|value| value.parse::<i64>().ok())
        });
        if let (Some(x), Some(y)) = (x, y) {
            let next = [x, y].map(|value| value.saturating_add(TEMPLATE_COPY_OFFSET));
            super::patch_attributes(
                offset,
                &xml,
                [
                    ("x", Some(next[0].to_string())),
                    ("y", Some(next[1].to_string())),
                ],
                &mut spans,
            )?;
            origin = Some(next);
        }
    }
    let mut markup = xml[range.clone()].to_owned();
    spans.sort_by_key(|(span, _)| (span.start, span.end));
    for (span, value) in spans.into_iter().rev() {
        markup.replace_range(span.start - range.start..span.end - range.start, &value);
    }
    let links = super::picture::links(&mut archive, part_name)?;
    let images = object
        .descendants()
        .flat_map(|node| node.attributes())
        .filter(|attribute| attribute.namespace() == Some(R) && attribute.name() == "embed")
        .filter_map(|attribute| links.get(attribute.value()))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter_map(|path| InsertedImage::from_part(path))
        .collect();
    Ok(TemplateCopy {
        object: TemplateAddedObject {
            id,
            parent,
            text: String::new(),
            kind: None,
            gradient: None,
            fill: None,
            bounds: [0.; 4],
            arrows: None,
            image: None,
            placeholder: None,
            date_field: None,
            table: None,
            chart: None,
            copied: Some(crate::document::CopiedTemplateObject {
                markup,
                last_id,
                images,
            }),
        },
        ids,
        name,
        origin,
    })
}

fn object_markup(part: &str, object: &TemplateAddedObject, relationship: &str) -> Result<String> {
    if let Some(copy) = &object.copied {
        return Ok(copy.markup.clone());
    }
    let id = object.id;
    if let Some(chart) = &object.chart {
        let namespace = if chart.chart.model.kind.is_chart_ex() {
            super::chart::chart_ex::CX
        } else {
            super::chart::C
        };
        let name = insert::escape(
            &chart
                .chart
                .name
                .clone()
                .unwrap_or_else(|| format!("图表 {id}")),
        );
        return Ok(insert::chart_frame(
            object.bounds.map(|value| (value * 9525.).round() as i64),
            &format!(r#"<p:cNvPr id="{id}" name="{name}"/>"#),
            "",
            "",
            namespace,
            relationship,
        ));
    }
    if let Some(table) = &object.table {
        return super::table::table_frame(
            id,
            &super::table::plan_table(id, [0., 0.], table.clone())?,
            None,
        );
    }
    if let Some(kind) = object.placeholder {
        let [x, y, w, h] = object.bounds.map(|n| (n * 9525.).round() as i64);
        let role = kind.native();
        let label = kind.label();
        let content = kind == TemplatePlaceholderKind::Content;
        let text = if let Some(column) = kind.footer_column() {
            let owner = format!("{part}#{id}");
            let paragraphs = if let Some(date) = &object.date_field {
                super::placeholder::field_paragraph(
                    &owner,
                    &date.field_type(),
                    Some(&date.language),
                    &object.text,
                )
            } else if kind == TemplatePlaceholderKind::SlideNumber {
                super::placeholder::field_paragraph(&owner, "slidenum", None, "‹#›")
            } else if object.text.is_empty() {
                "<a:p><a:endParaRPr/></a:p>".into()
            } else {
                object
                    .text
                    .split('\n')
                    .map(|line| {
                        format!(
                            r#"<a:p><a:r><a:t xml:space="preserve">{}</a:t></a:r></a:p>"#,
                            insert::escape(line).replace('>', "&gt;")
                        )
                    })
                    .collect()
            };
            if part.starts_with("ppt/slideMasters/") {
                let align = ["l", "ctr", "r"][column];
                format!(
                    r#"<p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle><a:lvl1pPr algn="{align}"><a:defRPr sz="1200"><a:solidFill><a:schemeClr val="tx1"><a:tint val="75000"/></a:schemeClr></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle>{paragraphs}</p:txBody>"#
                )
            } else {
                format!("<p:txBody><a:bodyPr/><a:lstStyle/>{paragraphs}</p:txBody>")
            }
        } else if content && object.text.is_empty() {
            "<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody>".into()
        } else if content {
            insert::text_body(&object.text, "", "")
        } else if kind.is_graphic() {
            String::new()
        } else {
            insert::text_body(&object.text, r#"lIns="0" tIns="0" rIns="0" bIns="0""#, "")
        };
        let marker = if content {
            String::new()
        } else {
            format!(r#"type="{role}" "#)
        };
        let geometry = if content {
            ""
        } else {
            r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>"#
        };
        let size = match kind {
            TemplatePlaceholderKind::Date => r#" sz="half""#,
            TemplatePlaceholderKind::Footer | TemplatePlaceholderKind::SlideNumber => {
                r#" sz="quarter""#
            }
            _ => "",
        };
        return Ok(format!(
            r#"<p:sp xmlns:p="{p}" xmlns:a="{a}">
            <p:nvSpPr><p:cNvPr id="{id}" name="{label} {id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>
            <p:nvPr><p:ph {marker}idx="{id}"{size}/></p:nvPr></p:nvSpPr>
            <p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>
            {geometry}</p:spPr>{text}</p:sp>"#,
            p = insert::P,
            a = super::placeholder::A,
        ));
    }
    if let Some(kind) = object.kind.filter(|kind| kind.is_connector()) {
        let [x, y, w, h] = object.bounds.map(|n| (n * 9525.).round() as i64);
        let frame =
            format!(r#"<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>"#);
        return Ok(insert::connector_markup(
            id,
            &format!("{} {id}", kind.label()),
            kind,
            &frame,
            "",
            &super::geometry::encode_arrows(object.arrows)?,
            None,
        ));
    }
    if let Some(image) = &object.image {
        let [x, y, w, h] = object.bounds.map(|n| (n * 9525.).round() as i64);
        return Ok(insert::picture_markup(
            &format!(r#"<p:cNvPr id="{id}" name="图片 {id}"/>"#),
            "",
            "",
            &super::picture::blip_markup(relationship, image.format == ImageFormat::Svg, "", ""),
            "",
            &format!(
                r#"<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>"#
            ),
        ));
    }
    let label = object.kind.map_or("文本框", GeometryKind::label);
    Ok(insert::ordinary_shape(
        id,
        &format!("{label} {id}"),
        object.bounds,
        object.kind,
        object
            .fill
            .clone()
            .or_else(|| object.gradient.clone().map(FillStyle::gradient))
            .as_ref(),
        None,
        (&object.text, false),
    ))
}

pub(crate) fn seed_object(
    part: &str,
    object: &TemplateAddedObject,
    next: &mut TemplateAppearance,
) -> Result<()> {
    let id = object.id;
    let markup = object_markup(part, object, "")?;
    let parsed = Document::parse(&markup)?;
    let shape = parsed.root_element();
    if let Some(properties) = template_object_properties(shape) {
        next.object_names.get_or_insert_with(BTreeMap::new).insert(
            id.to_string(),
            properties.attribute("name").map(str::to_owned),
        );
    }
    if object.placeholder.is_some() {
        let transform = super::placeholder::frame(shape).context("新增占位符缺少变换")?;
        next.frames
            .get_or_insert_with(BTreeMap::new)
            .insert(id.to_string(), super::placeholder::read_frame(transform)?);
        if let Some(paint) =
            super::placeholder::placeholder_fill(shape, [None; 2], &Default::default())
        {
            next.placeholder_fills
                .get_or_insert_with(BTreeMap::new)
                .insert(id.to_string(), paint.local);
        }
        if let Some(body) = super::geometry::text_body_node(shape) {
            let key = format!("placeholder:{id}");
            next.paragraph_alignments
                .get_or_insert_with(BTreeMap::new)
                .insert(key.clone(), paragraph_alignments(body));
            next.paragraph_directions
                .get_or_insert_with(BTreeMap::new)
                .insert(key.clone(), paragraph_directions(body));
            next.paragraph_indents
                .get_or_insert_with(BTreeMap::new)
                .insert(key.clone(), paragraph_indents(body));
            next.paragraph_markers
                .get_or_insert_with(BTreeMap::new)
                .insert(key.clone(), paragraph_markers(body));
            next.paragraph_spacings
                .get_or_insert_with(BTreeMap::new)
                .insert(key.clone(), paragraph_spacings(body));
            next.text_orientations
                .get_or_insert_with(BTreeMap::new)
                .insert(key.clone(), None);
            next.text_anchors.get_or_insert_with(BTreeMap::new).insert(
                key.clone(),
                body.attribute("anchor")
                    .map(TextBodyAnchor::parse)
                    .transpose()?,
            );
            if let Some(layout) = super::geometry::text_layout(body) {
                next.text_layouts
                    .get_or_insert_with(BTreeMap::new)
                    .insert(key, layout);
            }
        }
        return Ok(());
    }
    let frame = ordinary_frame(0, id, shape, None).context("新增模板对象缺少位置")?;
    let key = id.to_string();
    if let Some(body) = super::geometry::text_body_node(shape) {
        next.paragraph_alignments
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), paragraph_alignments(body));
        next.paragraph_directions
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), paragraph_directions(body));
        next.paragraph_indents
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), paragraph_indents(body));
        next.paragraph_markers
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), paragraph_markers(body));
        next.paragraph_spacings
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), paragraph_spacings(body));
        next.text_orientations
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), None);
        next.text_anchors.get_or_insert_with(BTreeMap::new).insert(
            key.clone(),
            body.attribute("anchor")
                .map(TextBodyAnchor::parse)
                .transpose()?,
        );
        if let Some(layout) = super::geometry::text_layout(body) {
            next.text_layouts
                .get_or_insert_with(BTreeMap::new)
                .insert(key.clone(), layout);
        }
    }
    next.object_frames
        .get_or_insert_with(BTreeMap::new)
        .insert(key.clone(), frame.resolved);
    if let Some(preset) = editable_preset(shape) {
        next.object_presets
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), preset);
    }
    if frame.is_picture {
        if let Some(image) = object
            .image
            .as_ref()
            .filter(|image| image.format != ImageFormat::Svg)
        {
            next.object_picture_sources
                .get_or_insert_with(BTreeMap::new)
                .insert(key.clone(), image.part());
        }
        next.object_crops
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), [0; 4]);
        next.object_picture_appearances
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), PictureAppearance::default());
    }
    if !frame.runs.is_empty() {
        next.object_runs
            .get_or_insert_with(BTreeMap::new)
            .insert(key.clone(), frame.runs);
    }
    if object.kind.is_some() {
        let transform = super::placeholder::frame(shape).context("新增模板对象缺少变换")?;
        if let Some(geometry) = super::geometry::read(
            shape,
            transform,
            !object.text.is_empty(),
            &Default::default(),
            None,
            false,
            &BTreeMap::new(),
        )? && let Some(paint) = local_paint(shape, &geometry)
        {
            next.object_paints
                .get_or_insert_with(BTreeMap::new)
                .insert(key, paint);
        }
    }
    Ok(())
}

pub(crate) fn last_object_id(bytes: &[u8], template: &str, placeholder: bool) -> Result<u32> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let xml = part(&mut archive, template)?;
    let parsed = Document::parse(&xml)?;
    Ok(parsed
        .descendants()
        .filter_map(|node| {
            if node.has_tag_name((insert::P, "cNvPr")) {
                node.attribute("id")?.parse().ok()
            } else if placeholder && node.has_tag_name((insert::P, "ph")) {
                node.attribute("idx")?.parse().ok()
            } else {
                None
            }
        })
        .max()
        .unwrap_or(0))
}

fn remove_objects(xml: &mut String, removed: &std::collections::BTreeSet<u32>) -> Result<()> {
    if removed.is_empty() {
        return Ok(());
    }
    let parsed = Document::parse(xml)?;
    let tree = named(parsed.root_element(), "spTree").context("缺少模板对象树")?;
    let objects = tree
        .children()
        .chain(super::group::template_groups(tree).flat_map(|(_, group)| group.children()))
        .filter_map(|node| Some((super::group::number(node)?, node)));
    let mut found = 0;
    let mut roots = Vec::new();
    let mut descendants = std::collections::BTreeSet::new();
    for (id, node) in objects {
        let inside_removed = node
            .ancestors()
            .skip(1)
            .take_while(|ancestor| *ancestor != tree)
            .filter_map(super::group::number)
            .any(|ancestor| removed.contains(&ancestor));
        if removed.contains(&id) {
            found += 1;
            if !inside_removed {
                roots.push(node.range());
            }
        }
        if inside_removed || removed.contains(&id) {
            descendants.insert(id);
        }
    }
    ensure!(found == removed.len(), "找不到要删除的模板对象");
    ensure!(
        !parsed.descendants().any(|node| {
            let target = node.attribute("spid").or_else(|| {
                matches!(node.tag_name().name(), "stCxn" | "endCxn")
                    .then(|| node.attribute("id"))
                    .flatten()
            });
            target
                .and_then(|id| id.parse().ok())
                .is_some_and(|id| descendants.contains(&id))
                && !roots.iter().any(|root| root.contains(&node.range().start))
        }),
        "模板对象仍被连线或动画引用"
    );
    roots.sort_by_key(|span| span.start);
    for span in roots.into_iter().rev() {
        xml.replace_range(span, "");
    }
    Ok(())
}

#[test]
fn removing_template_group_members_preserves_other_nodes_and_checks_external_references()
-> Result<()> {
    let original = r#"<p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
      <p:cSld><p:spTree><p:grpSp><p:nvGrpSpPr><p:cNvPr id="5"/></p:nvGrpSpPr>
      <p:grpSp><p:nvGrpSpPr><p:cNvPr id="6"/></p:nvGrpSpPr>
      <p:sp><p:nvSpPr><p:cNvPr id="7"/></p:nvSpPr></p:sp>
      <p:sp><p:nvSpPr><p:cNvPr id="8"/></p:nvSpPr></p:sp>
      <p:cxnSp><p:nvCxnSpPr><p:cNvPr id="9"/><p:cNvCxnSpPr><p:stCxn id="7"/></p:cNvCxnSpPr></p:nvCxnSpPr></p:cxnSp>
      </p:grpSp><p:sp><p:nvSpPr><p:cNvPr id="10"/></p:nvSpPr></p:sp></p:grpSp>
      </p:spTree></p:cSld></p:sldLayout>"#;
    use std::collections::BTreeSet;
    let mut xml = original.to_owned();
    assert!(remove_objects(&mut xml, &BTreeSet::from([7])).is_err());
    assert_eq!(xml, original);
    remove_objects(&mut xml, &BTreeSet::from([8]))?;
    assert!(!xml.contains(r#"id="8""#));
    assert!(xml.contains(r#"id="6""#) && xml.contains(r#"id="7""#) && xml.contains(r#"id="10""#));
    let mut xml = original.to_owned();
    remove_objects(&mut xml, &BTreeSet::from([6, 8]))?;
    assert!(!xml.contains(r#"id="6""#) && !xml.contains(r#"id="7""#));
    assert!(xml.contains(r#"id="5""#) && xml.contains(r#"id="10""#));
    let protected = original.replace(
        "</p:sldLayout>",
        r#"<p:timing><p:spTgt spid="8"/></p:timing></p:sldLayout>"#,
    );
    assert!(remove_objects(&mut protected.clone(), &BTreeSet::from([5])).is_err());
    Ok(())
}

fn background_appearance(
    z: &mut Package<'_>,
    path: &str,
    root: Node<'_, '_>,
    theme: Option<&super::table_theme::SlideTheme>,
) -> TemplateBackground {
    use TemplateBackground::*;
    let Some(node) = super::table_theme::background(root) else {
        return Inherit;
    };
    let Some(properties) = node
        .children()
        .find(|node| node.has_tag_name((insert::P, "bgPr")))
    else {
        return Native;
    };
    let Some(fill) = super::geometry::paint_node(properties) else {
        return Native;
    };
    if fill.has_tag_name("blipFill") {
        return super::picture::background(z, path, fill, theme, None)
            .ok()
            .map_or(Native, |picture| Picture { picture });
    }
    if fill.has_tag_name("pattFill") {
        return theme
            .and_then(|theme| super::pattern::read(fill, theme, None).ok())
            .map_or(Native, |pattern| Pattern { pattern });
    }
    if fill.has_tag_name("gradFill") {
        return theme
            .and_then(|theme| {
                super::geometry::paint(Some(fill), theme, None)
                    .ok()?
                    .gradient
            })
            .map_or(Native, |gradient| Gradient { gradient });
    }
    fill.first_element_child()
        .filter(|node| node.has_tag_name("srgbClr") && !node.has_children())
        .and_then(|color| color.attribute("val"))
        .and_then(super::theme::color)
        .map_or(Native, |color| Solid { color })
}

fn background_xml(fill: Option<String>, next: &TemplateAppearance) -> String {
    fill.map(|fill| format!(
        r#"<p:bg xmlns:p="{}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:bgPr>{fill}{}</p:bgPr></p:bg>"#,
        insert::P,
        super::background_effect::list_xml(next.background_edges.unwrap_or_default(), next.background_shadow.as_ref(), next.background_overlay.as_ref(), next.background_glow.as_ref(), next.background_outer_shadow.as_ref(), next.background_reflection.as_ref(), ""),
    )).unwrap_or_default()
}

pub(super) fn page_appearance(
    z: &mut Package<'_>,
    path: &str,
    root: Node<'_, '_>,
    theme: Option<&super::table_theme::SlideTheme>,
) -> TemplateAppearance {
    use super::background_effect;
    let bg = super::table_theme::background(root);
    let background_edges = bg.and_then(background_effect::editable);
    let background_effect_nodes = bg
        .and_then(background_effect::effect_chain)
        .map(|(_, kinds)| kinds);
    let effects = bg.and_then(background_effect::preview);
    let shadow_node = effects.and_then(background_effect::shadow_node);
    let overlay_node = effects.and_then(background_effect::overlay_node);
    let background_shadow = background_edges.and_then(|_| {
        if background_effect_nodes.as_ref().is_some_and(|kinds| {
            !kinds.contains(&crate::document::BackgroundEffectNode::InnerShadow)
        }) {
            return None;
        }
        if shadow_node.is_none() {
            return Some(TemplateShadow::Disabled);
        }
        Some(TemplateShadow::Enabled {
            shadow: background_effect::inner_shadow(effects?, theme?)?,
        })
    });
    let background_overlay = background_edges.and_then(|_| {
        if background_effect_nodes
            .as_ref()
            .is_some_and(|kinds| !kinds.contains(&crate::document::BackgroundEffectNode::Overlay))
        {
            return None;
        }
        if overlay_node.is_none() {
            return Some(TemplateOverlay::Disabled);
        }
        Some(TemplateOverlay::Enabled {
            overlay: background_effect::read_overlay(effects?, theme?)?,
        })
    });
    let background_glow = background_edges.and_then(|_| {
        use crate::document::TemplateGlow;
        if background_effect_nodes
            .as_ref()
            .is_some_and(|kinds| !kinds.contains(&crate::document::BackgroundEffectNode::Glow))
        {
            return None;
        }
        if effects.and_then(background_effect::glow_node).is_none() {
            return Some(TemplateGlow::Disabled);
        }
        Some(TemplateGlow::Enabled {
            glow: background_effect::glow(effects?, theme?)?,
        })
    });
    let background_outer_shadow = background_edges.and_then(|_| {
        use crate::document::TemplateOuterShadow;
        if background_effect_nodes.as_ref().is_some_and(|kinds| {
            !kinds.contains(&crate::document::BackgroundEffectNode::OuterShadow)
        }) {
            return None;
        }
        if effects
            .and_then(background_effect::outer_shadow_node)
            .is_none()
        {
            return Some(TemplateOuterShadow::Disabled);
        }
        Some(TemplateOuterShadow::Enabled {
            shadow: background_effect::outer_shadow(effects?, theme?)?,
        })
    });
    let background_reflection = background_edges.and_then(|_| {
        use crate::document::{BackgroundEffectNode, TemplateReflection};
        if background_effect_nodes
            .as_ref()
            .is_some_and(|kinds| !kinds.contains(&BackgroundEffectNode::Reflection))
        {
            return None;
        }
        if effects
            .and_then(background_effect::reflection_node)
            .is_none()
        {
            return Some(TemplateReflection::Disabled);
        }
        Some(TemplateReflection::Enabled {
            reflection: background_effect::reflection(effects?)?,
        })
    });
    TemplateAppearance {
        background: background_appearance(z, path, root, theme),
        background_effect_nodes,
        background_edges,
        background_shadow,
        background_glow,
        background_outer_shadow,
        background_reflection,
        background_overlay,
        ..Default::default()
    }
}

fn appearance(
    z: &mut Package<'_>,
    path: &str,
    root: Node<'_, '_>,
    objects: &[TemplateObjectFrame],
) -> TemplateAppearance {
    if root.has_tag_name((insert::P, "sld")) {
        let theme = super::table_theme::SlideTheme::load(z, path, root, false).ok();
        return page_appearance(z, path, root, theme.as_ref());
    }
    let theme = (super::table_theme::background(root).is_some()
        || root
            .descendants()
            .any(|node| node.has_tag_name((A, "duotone"))))
    .then(|| super::table_theme::SlideTheme::load_template(z, path, root, false).ok())
    .flatten()
    .map(|(theme, _)| theme);
    let links = super::picture::links(z, path).unwrap_or_default();
    TemplateAppearance {
        name: common_slide(root)
            .and_then(|node| node.attribute("name"))
            .filter(|name| !name.is_empty())
            .map(str::to_owned),
        frames: Some(
            super::placeholder::template_shapes(root)
                .filter_map(|(_, index, shape)| {
                    let frame =
                        super::placeholder::read_frame(super::placeholder::frame(shape)?).ok()?;
                    Some((index.to_string(), frame))
                })
                .collect(),
        ),
        group_object_details: true,
        object_presets: Some(
            ordinary_shapes(root)
                .filter_map(|(_, id, shape)| Some((id.to_string(), editable_preset(shape)?)))
                .collect(),
        ),
        object_order: named(root, "spTree")
            .map(|tree| tree.children().filter_map(super::group::number).collect()),
        group_orders: named(root, "spTree").map(|tree| {
            super::group::template_groups(tree)
                .map(|(id, group)| {
                    (
                        id.to_string(),
                        group.children().filter_map(super::group::number).collect(),
                    )
                })
                .collect()
        }),
        object_names: Some(
            template_object_nodes(root)
                .map(|(id, properties)| {
                    (
                        id.to_string(),
                        properties.attribute("name").map(str::to_owned),
                    )
                })
                .collect(),
        ),
        object_frames: Some(
            objects
                .iter()
                .map(|item| (item.object.to_string(), item.resolved))
                .collect(),
        ),
        object_runs: Some(
            objects
                .iter()
                .filter(|item| !item.runs.is_empty())
                .map(|item| (item.object.to_string(), item.runs.clone()))
                .collect(),
        ),
        object_paints: None,
        text_orientations: Some(
            template_text_bodies(root)
                .filter_map(|(key, body)| {
                    let orientation = body
                        .attribute("vert")
                        .map(TextBodyOrientation::parse)
                        .transpose()
                        .ok()?;
                    Some((key, orientation))
                })
                .collect(),
        ),
        text_anchors: Some(
            template_text_bodies(root)
                .filter_map(|(key, body)| {
                    let anchor = body
                        .attribute("anchor")
                        .map(TextBodyAnchor::parse)
                        .transpose()
                        .ok()?;
                    Some((key, anchor))
                })
                .collect(),
        ),
        paragraph_alignments: Some(
            template_text_bodies(root)
                .map(|(key, body)| (key, paragraph_alignments(body)))
                .collect(),
        ),
        paragraph_directions: Some(
            template_text_bodies(root)
                .map(|(key, body)| (key, paragraph_directions(body)))
                .collect(),
        ),
        paragraph_indents: Some(
            template_text_bodies(root)
                .map(|(key, body)| (key, paragraph_indents(body)))
                .collect(),
        ),
        paragraph_markers: Some(
            template_text_bodies(root)
                .map(|(key, body)| (key, paragraph_markers(body)))
                .collect(),
        ),
        paragraph_spacings: Some(
            template_text_bodies(root)
                .map(|(key, body)| (key, paragraph_spacings(body)))
                .collect(),
        ),
        text_layouts: Some(
            template_text_bodies(root)
                .filter_map(|(key, body)| Some((key, super::geometry::text_layout(body)?)))
                .collect(),
        ),
        object_crops: Some(
            ordinary_shapes(root)
                .filter(|(_, _, shape)| shape.has_tag_name((insert::P, "pic")))
                .filter_map(|(_, object, shape)| {
                    let crop =
                        super::picture::relative_rect(named(named(shape, "blipFill")?, "srcRect"))
                            .ok()?;
                    Some((object.to_string(), crop))
                })
                .collect(),
        ),
        object_picture_sources: Some(
            ordinary_shapes(root)
                .filter_map(|(_, id, shape)| {
                    let embed = replaceable_picture_embed(shape)?;
                    let source = links.get(embed.value())?;
                    super::picture::mime(source)?;
                    Some((id.to_string(), source.clone()))
                })
                .collect(),
        ),
        object_picture_appearances: Some(
            ordinary_shapes(root)
                .filter(|(_, _, shape)| shape.has_tag_name((insert::P, "pic")))
                .filter_map(|(_, object, shape)| {
                    Some((
                        object.to_string(),
                        super::picture::shape_appearance(shape, theme.as_ref())?,
                    ))
                })
                .collect(),
        ),
        ..page_appearance(z, path, root, theme.as_ref())
    }
}

fn replaceable_picture_embed<'a, 'i>(shape: Node<'a, 'i>) -> Option<roxmltree::Attribute<'a, 'i>> {
    if !shape.has_tag_name((insert::P, "pic")) {
        return None;
    }
    let fill = shape
        .children()
        .find(|node| node.has_tag_name((insert::P, "blipFill")))?;
    let blip = fill
        .children()
        .find(|node| node.has_tag_name((A, "blip")))?;
    if blip.attribute((R, "link")).is_some()
        || blip.descendants().any(|node| node.has_tag_name("svgBlip"))
    {
        return None;
    }
    blip.attribute_node((R, "embed"))
}

pub(crate) fn read_template_appearance(bytes: &[u8], path: &str) -> Result<TemplateAppearance> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let xml = part(&mut archive, path)?;
    let doc = Document::parse(&xml)?;
    let root = doc.root_element();
    let objects = ordinary_frames(&mut archive, path, root);
    Ok(appearance(&mut archive, path, root, &objects))
}

pub(crate) fn check_template_ungroup(bytes: &[u8], path: &str, id: u32) -> Result<()> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    super::group::can_ungroup_template(&part(&mut archive, path)?, id)
}

fn template_text_bodies<'a, 'i>(
    root: Node<'a, 'i>,
) -> impl Iterator<Item = (String, Node<'a, 'i>)> {
    ordinary_shapes(root)
        .map(|(_, object, shape)| (object.to_string(), shape))
        .chain(
            super::placeholder::template_shapes(root)
                .map(|(_, index, shape)| (format!("placeholder:{index}"), shape)),
        )
        .filter_map(|(key, shape)| Some((key, super::geometry::text_body_node(shape)?)))
}

fn template_object_properties<'a, 'i>(object: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    object
        .children()
        .filter(|node| node.tag_name().namespace() == Some(insert::P))
        .find_map(|parent| {
            parent
                .children()
                .find(|node| node.has_tag_name((insert::P, "cNvPr")))
        })
}

fn template_object_nodes<'a, 'i>(root: Node<'a, 'i>) -> impl Iterator<Item = (u32, Node<'a, 'i>)> {
    named(root, "spTree")
        .into_iter()
        .flat_map(|tree| {
            tree.children()
                .chain(super::group::template_groups(tree).flat_map(|(_, group)| group.children()))
        })
        .filter_map(|object| {
            let properties = template_object_properties(object)?;
            Some((properties.attribute("id")?.parse().ok()?, properties))
        })
}

fn template_paragraphs<'a, 'i>(body: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    body.parent()
        .into_iter()
        .flat_map(|text| text.children())
        .filter(|node| node.has_tag_name((A, "p")))
}

fn paragraph_alignments(body: Node<'_, '_>) -> Vec<Option<String>> {
    template_paragraphs(body)
        .map(|paragraph| {
            paragraph
                .children()
                .find(|node| node.has_tag_name((A, "pPr")))?
                .attribute("algn")
                .map(str::to_owned)
        })
        .collect()
}

fn paragraph_directions(body: Node<'_, '_>) -> Vec<Option<bool>> {
    template_paragraphs(body)
        .map(|paragraph| {
            let properties = paragraph
                .children()
                .find(|node| node.has_tag_name((A, "pPr")))?;
            super::rich_text::read_paragraph_direction(properties)
        })
        .collect()
}

fn paragraph_indents(body: Node<'_, '_>) -> Vec<[Option<i32>; 2]> {
    template_paragraphs(body)
        .map(|paragraph| {
            let properties = paragraph
                .children()
                .find(|node| node.has_tag_name((A, "pPr")));
            super::rich_text::read_paragraph_indent(properties)
        })
        .collect()
}

fn paragraph_markers(body: Node<'_, '_>) -> Vec<Option<crate::document::TemplateParagraphMarker>> {
    template_paragraphs(body)
        .map(|paragraph| {
            super::rich_text::read_template_marker(
                paragraph
                    .children()
                    .find(|node| node.has_tag_name((A, "pPr"))),
            )
        })
        .collect()
}

fn paragraph_spacings(body: Node<'_, '_>) -> Vec<ParagraphSpacing> {
    template_paragraphs(body)
        .map(|paragraph| {
            super::rich_text::read_paragraph_spacing(
                paragraph
                    .children()
                    .find(|node| node.has_tag_name((A, "pPr"))),
            )
        })
        .collect()
}

pub(super) fn catalog(
    z: &mut Package<'_>,
    doc: &Document<'_>,
    bullet_assets: &mut BTreeMap<String, Picture>,
) -> Result<(
    Vec<SlideMaster>,
    Vec<SlideLayout>,
    BTreeMap<String, ThemePalette>,
)> {
    let mut masters = vec![];
    let mut layouts = vec![];
    let mut themes = BTreeMap::new();
    let defaults = named(doc.root(), "defaultTextStyle");
    for master in ordered_parts(
        z,
        "ppt/presentation.xml",
        doc,
        "sldMasterIdLst",
        "sldMasterId",
        "slideMaster",
    )? {
        let master_xml = part(z, &master)?;
        let master_xml = Document::parse(&master_xml)?;
        let master_root = master_xml.root_element();
        let theme = related(z, &master, "theme")?;
        if let Some(path) = &theme {
            let xml = part(z, path)?;
            if let Some(palette) = super::theme::palette(&Document::parse(&xml)?) {
                themes.insert(path.clone(), palette);
            }
        }
        let members = ordered_parts(
            z,
            &master,
            &master_xml,
            "sldLayoutIdLst",
            "sldLayoutId",
            "slideLayout",
        )?;
        for layout in &members {
            let xml = part(z, layout)?;
            let xml = Document::parse(&xml)?;
            let root = xml.root_element();
            let kind = root.attribute("type").unwrap_or("cust");
            let objects = ordinary_frames(z, layout, root);
            let mut appearance = appearance(z, layout, root, &objects);
            let scene = super::template_scene(z, layout, root, defaults, bullet_assets);
            appearance.object_paints = Some(local_paints(root, scene.as_ref()));
            let fill_theme = placeholder_fill_theme(z, layout, root, Some(master_root));
            let placeholders =
                super::placeholder::template_placeholders(root, Some(master_root), &fill_theme);
            appearance.placeholder_fills = Some(placeholder_fills(&placeholders));
            let name = appearance
                .name
                .as_deref()
                .or_else(|| root.attribute("matchingName"))
                .unwrap_or(kind);
            layouts.push(SlideLayout {
                id: layout.clone(),
                name: name.into(),
                kind: kind.into(),
                master: master.clone(),
                text_slots: super::placeholder::slots(root, None).collect(),
                picture_slots: super::placeholder::slots(root, Some("pic")).collect(),
                chart_slots: super::placeholder::slots(root, Some("chart")).collect(),
                table_slots: super::placeholder::slots(root, Some("tbl")).collect(),
                placeholders,
                objects,
                show_master_shapes: super::show_master_shapes(root),
                scene,
                appearance,
            });
        }
        let fallback = format!("母版 {}", masters.len() + 1);
        let objects = ordinary_frames(z, &master, master_root);
        let mut appearance = appearance(z, &master, master_root, &objects);
        let scene = super::template_scene(z, &master, master_root, defaults, bullet_assets);
        appearance.object_paints = Some(local_paints(master_root, scene.as_ref()));
        let fill_theme = placeholder_fill_theme(z, &master, master_root, None);
        let placeholders =
            super::placeholder::template_placeholders(master_root, None, &fill_theme);
        appearance.placeholder_fills = Some(placeholder_fills(&placeholders));
        let name = appearance
            .name
            .as_deref()
            .or_else(|| {
                theme
                    .as_ref()
                    .and_then(|path| themes.get(path))
                    .map(|palette| palette.name.as_str())
            })
            .unwrap_or(&fallback);
        masters.push(SlideMaster {
            id: master,
            name: name.into(),
            theme,
            layouts: members,
            placeholders,
            objects,
            scene,
            appearance,
        });
    }
    Ok((masters, layouts, themes))
}

pub(crate) fn apply_appearances<'a>(
    bytes: &[u8],
    updates: impl Iterator<Item = (&'a str, &'a TemplateAppearance)>,
    images: &BTreeMap<String, Vec<u8>>,
) -> Result<Option<Vec<u8>>> {
    let mut updates = updates.peekable();
    if updates.peek().is_none() {
        return Ok(None);
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let mut entries = BTreeMap::new();
    let mut types = String::new();
    let mut detached_charts = BTreeMap::new();
    for (part_name, next) in updates {
        let mut xml = part(&mut archive, part_name)?;
        let original_charts: BTreeSet<String> = if next.object_changes.removed.is_empty() {
            BTreeSet::new()
        } else {
            Document::parse(&xml)?
                .descendants()
                .filter(|node| node.has_tag_name((insert::P, "graphicFrame")))
                .filter_map(super::chart::reference)
                .map(str::to_owned)
                .collect()
        };
        if let Some(groups) = &next.authored_groups {
            let mut shells = String::new();
            for (id, &frame) in groups {
                shells.push_str(&super::group::template_group_shell(id.parse()?, frame));
            }
            if !shells.is_empty() {
                insert::insert_children(&mut xml, "spTree", &shells)?;
            }
        }
        let mut markup = BTreeMap::<Option<u32>, String>::new();
        for object in &next.object_changes.added {
            let mut relation = String::new();
            if let Some(chart) = &object.chart {
                let (rid, _, markup) = insert::append_chart_parts(
                    &chart.stamp,
                    &chart.chart.model,
                    &mut entries,
                    &mut types,
                )?;
                append_template_relationship(&mut archive, &mut entries, part_name, &markup)?;
                relation = rid;
            }
            for image in object.images() {
                let part = image.part();
                if let Some(asset) = images.get(&image.digest) {
                    insert::append_image(
                        bytes,
                        &mut archive,
                        &mut entries,
                        &mut types,
                        image,
                        asset,
                    )?;
                }
                ensure!(
                    archive.index_for_name(&part).is_some() || entries.contains_key(&part),
                    "找不到新增模板图片内容"
                );
                relation = image_relationship(&mut archive, &mut entries, part_name, &part)?;
            }
            markup
                .entry(object.parent)
                .or_default()
                .push_str(&object_markup(part_name, object, &relation)?);
        }
        for (parent, markup) in markup {
            if let Some(parent) = parent {
                let doc = Document::parse(&xml)?;
                let tree = named(doc.root(), "spTree").context("缺少模板对象树")?;
                let group = super::group::template_groups(tree)
                    .find_map(|(id, group)| (id == parent).then_some(group))
                    .context("找不到目标组合")?;
                let span = group.range();
                let tail = group
                    .children()
                    .find(|node| node.has_tag_name((insert::P, "extLst")))
                    .map(|node| node.range().start);
                insert::insert_at(&mut xml, span, tail, &markup)?;
            } else {
                insert::insert_children(&mut xml, "spTree", &markup)?;
            }
        }
        let doc = Document::parse(&xml)?;
        let root = doc.root_element();
        let objects = ordinary_frames(&mut archive, part_name, root);
        let original = appearance(&mut archive, part_name, root, &objects);
        let common = common_slide(root).context("母版或版式缺少内容")?;
        let mut spans = Vec::new();
        if let Some(fields) = root
            .children()
            .find(|node| node.has_tag_name((insert::P, "hf")))
        {
            for object in &next.object_changes.added {
                if let Some(kind) = object
                    .placeholder
                    .filter(|kind| kind.footer_column().is_some())
                    && let Some(attribute) = fields.attribute_node(kind.native())
                    && matches!(attribute.value(), "0" | "false")
                {
                    spans.push((attribute.range_value(), "1".into()));
                }
            }
        }
        if let Some(sources) = next
            .object_picture_sources
            .as_ref()
            .filter(|sources| !sources.is_empty())
        {
            for (_, id, shape) in ordinary_shapes(root) {
                let key = id.to_string();
                let Some(source) = sources.get(&key) else {
                    continue;
                };
                if original
                    .object_picture_sources
                    .as_ref()
                    .and_then(|sources| sources.get(&key))
                    == Some(source)
                {
                    continue;
                }
                let embed =
                    replaceable_picture_embed(shape).context("模板图片没有可替换的嵌入资源")?;
                if let Some(image) = InsertedImage::from_part(source)
                    && let Some(asset) = images.get(&image.digest)
                {
                    insert::append_image(
                        bytes,
                        &mut archive,
                        &mut entries,
                        &mut types,
                        &image,
                        asset,
                    )?;
                }
                ensure!(
                    archive.index_for_name(source).is_some() || entries.contains_key(source),
                    "找不到模板图片内容"
                );
                let relation = image_relationship(&mut archive, &mut entries, part_name, source)?;
                if embed.value() != relation {
                    spans.push((
                        embed.range_value(),
                        insert::escape(&relation).replace('\'', "&apos;"),
                    ));
                }
            }
        }
        if next.name != original.name {
            match (common.attribute_node("name"), &next.name) {
                (Some(attr), Some(name)) => spans.push((
                    attr.range_value(),
                    insert::escape(name).replace('\'', "&apos;"),
                )),
                (Some(attr), None) => spans.push((attr.range(), String::new())),
                (None, Some(name)) => {
                    let start = common.range().start + 1;
                    let end = start
                        + xml[start..]
                            .find(|ch: char| ch.is_ascii_whitespace() || ch == '>' || ch == '/')
                            .context("母版或版式标签损坏")?;
                    spans.push((end..end, format!(r#" name="{}""#, insert::escape(name))));
                }
                (None, None) => {}
            }
        }
        if let Some(names) = &next.object_names {
            for (id, properties) in template_object_nodes(root) {
                if let Some(name) = names.get(&id.to_string())
                    && properties.attribute("name") != name.as_deref()
                {
                    super::patch_attributes(
                        properties,
                        &xml,
                        [(
                            "name",
                            name.as_ref()
                                .map(|name| insert::escape(name).replace('\'', "&apos;")),
                        )],
                        &mut spans,
                    )?;
                }
            }
        }
        let bg = super::table_theme::background(root);
        let current_fill = bg
            .and_then(super::background_effect::properties)
            .and_then(super::geometry::paint_node);
        let changed_fill = next.background.stored() != original.background.stored();
        if changed_fill {
            let fill = match &next.background {
                TemplateBackground::Inherit => None,
                TemplateBackground::Solid { color } => {
                    let color = super::theme::color(color).context("母版或版式背景颜色无效")?;
                    Some(format!(
                        r#"<a:solidFill><a:srgbClr val="{}"/></a:solidFill>"#,
                        &color[1..]
                    ))
                }
                TemplateBackground::Gradient { gradient } => Some(super::geometry::paint_xml(
                    &Paint {
                        gradient: Some(gradient.clone()),
                        ..Paint::default()
                    },
                    "",
                )),
                TemplateBackground::Picture { picture } => {
                    if let Some(image) = InsertedImage::from_part(&picture.part)
                        && let Some(asset) = images.get(&image.digest)
                    {
                        insert::append_image(
                            bytes,
                            &mut archive,
                            &mut entries,
                            &mut types,
                            &image,
                            asset,
                        )?;
                    }
                    ensure!(
                        archive.index_for_name(&picture.part).is_some()
                            || entries.contains_key(&picture.part),
                        "找不到背景图片部件"
                    );
                    let relation =
                        image_relationship(&mut archive, &mut entries, part_name, &picture.part)?;
                    Some(super::picture::background_xml(picture, &relation))
                }
                TemplateBackground::Pattern { pattern } => Some(super::pattern::xml(pattern, "")),
                TemplateBackground::Native => bail!("无法还原原生背景"),
            };
            if let (Some(fill), Some(current)) = (fill.as_ref(), current_fill) {
                const DRAWING: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
                let mut fill = fill.clone();
                if current
                    .parent()
                    .and_then(|node| node.lookup_namespace_uri(Some("a")))
                    != Some(DRAWING)
                {
                    let end = fill.find([' ', '>']).context("背景填充缺少标签")?;
                    fill.insert_str(end, &format!(r#" xmlns:a="{DRAWING}""#));
                }
                spans.push((current.range(), fill));
            } else if let Some(bg) = bg {
                spans.push((bg.range(), background_xml(fill, next)));
            } else {
                let at = common
                    .first_element_child()
                    .context("母版或版式缺少形状树")?
                    .range()
                    .start;
                spans.push((at..at, background_xml(fill, next)));
            }
        }
        let edges = next
            .background_edges
            .filter(|edges| *edges != original.background_edges.unwrap_or_default());
        let before_shadow = original.background_shadow.as_ref();
        let shadow = next
            .background_shadow
            .as_ref()
            .filter(|next| {
                next.stored()
                    != before_shadow
                        .map(TemplateShadow::stored)
                        .unwrap_or_default()
            })
            .map(|next| (next, before_shadow));
        let before_overlay = original.background_overlay.as_ref();
        let overlay = next
            .background_overlay
            .as_ref()
            .filter(|next| {
                next.stored()
                    != before_overlay
                        .map(TemplateOverlay::stored)
                        .unwrap_or_default()
            })
            .map(|next| (next, before_overlay));
        let before_glow = original.background_glow.as_ref();
        let glow = next
            .background_glow
            .as_ref()
            .filter(|next| {
                next.stored()
                    != before_glow
                        .map(|before| before.stored())
                        .unwrap_or_default()
            })
            .map(|next| (next, before_glow));
        let before_outer = original.background_outer_shadow.as_ref();
        let outer = next
            .background_outer_shadow
            .as_ref()
            .filter(|next| {
                next.stored()
                    != before_outer
                        .map(|before| before.stored())
                        .unwrap_or_default()
            })
            .map(|next| (next, before_outer));
        let before_reflection = original.background_reflection.as_ref();
        let reflection = next
            .background_reflection
            .as_ref()
            .filter(|next| {
                *next != before_reflection.unwrap_or(&crate::document::TemplateReflection::Disabled)
            })
            .map(|next| (next, before_reflection));
        if (edges.is_some()
            || shadow.is_some()
            || overlay.is_some()
            || glow.is_some()
            || outer.is_some()
            || reflection.is_some())
            && !matches!(next.background, TemplateBackground::Inherit)
            && (current_fill.is_some() || !changed_fill)
        {
            super::background_effect::patch_effects(
                bg.context("请先选择该模板的背景填充")?,
                &xml,
                edges,
                shadow,
                overlay,
                glow,
                outer,
                reflection,
                &mut spans,
            )?;
        }
        if let (Some(before), Some(after)) = (&original.frames, &next.frames)
            && before != after
        {
            for (_, index, shape) in super::placeholder::template_shapes(root) {
                let index = index.to_string();
                let proposed = after.get(&index);
                if before.get(&index) != proposed {
                    super::placeholder::patch_frame(
                        shape,
                        &xml,
                        &serde_json::to_string(&proposed)?,
                        &mut spans,
                    )?;
                }
            }
        }
        if let Some(fills) = &next.placeholder_fills {
            let theme = placeholder_fill_theme(&mut archive, part_name, root, None);
            for (_, _, shape) in super::placeholder::template_shapes(root) {
                let proposed =
                    super::placeholder::native_id(shape).and_then(|id| fills.get(&id.to_string()));
                if let Some(proposed) = proposed {
                    let current = super::placeholder::direct_fill(shape)
                        .map(|node| super::placeholder::read_fill(node, &theme).map(native_fill))
                        .transpose()?;
                    if current != *proposed {
                        super::placeholder::patch_fill(shape, &xml, proposed.as_ref(), &mut spans)?;
                    }
                }
            }
        }
        if let (Some(before), Some(after)) = (&original.object_frames, &next.object_frames)
            && before != after
        {
            for (object, group) in named(root, "spTree")
                .into_iter()
                .flat_map(super::group::template_groups)
            {
                let key = object.to_string();
                if let Some(frame) = after
                    .get(&key)
                    .filter(|frame| before.get(&key) != Some(*frame))
                {
                    super::group::patch_template_frame(group, &xml, *frame, &mut spans)?;
                }
            }
            for (_, object, shape) in ordinary_shapes(root) {
                let key = object.to_string();
                let proposed = after.get(&key);
                if before.get(&key) != proposed {
                    if is_table(shape) {
                        let Some(proposed) = proposed else { continue };
                        super::table::patch_template_frame(
                            shape,
                            &xml,
                            *before.get(&key).context("缺少模板表格原始外框")?,
                            *proposed,
                            &mut spans,
                        )?;
                    } else if super::chart::reference(shape).is_some() {
                        let Some(proposed) = proposed else { continue };
                        let transform = named(shape, "xfrm").context("缺少图表变换")?;
                        let before = before.get(&key).context("缺少模板图表原始外框")?;
                        if before.rotation != proposed.rotation {
                            super::patch_attributes(
                                transform,
                                &xml,
                                [(
                                    "rot",
                                    proposed.rotation.map(|rotation| rotation.to_string()),
                                )],
                                &mut spans,
                            )?;
                        }
                        for (tag, axes, before, proposed) in [
                            ("off", ["x", "y"], before.origin, proposed.origin),
                            ("ext", ["cx", "cy"], before.extent, proposed.extent),
                        ] {
                            if before == proposed {
                                continue;
                            }
                            let element =
                                named(transform, tag).context("缺少模板图表位置或尺寸")?;
                            let values = proposed.context("缺少模板图表新位置或尺寸")?;
                            super::patch_attributes(
                                element,
                                &xml,
                                axes.into_iter()
                                    .zip(values.map(|value| Some(value.to_string()))),
                                &mut spans,
                            )?;
                        }
                    } else {
                        super::placeholder::patch_transform(
                            shape,
                            &xml,
                            proposed.copied(),
                            &mut spans,
                        )?;
                    }
                }
            }
        }
        if let (Some(before), Some(after)) = (&original.object_crops, &next.object_crops)
            && before != after
        {
            for (_, object, shape) in ordinary_shapes(root) {
                let key = object.to_string();
                if let Some(crop) = after.get(&key)
                    && before.get(&key) != Some(crop)
                {
                    spans.push(super::picture::crop(shape, &serde_json::to_string(crop)?)?);
                }
            }
        }
        if let (Some(before), Some(after)) = (
            &original.object_picture_appearances,
            &next.object_picture_appearances,
        ) && before != after
        {
            for (_, object, shape) in ordinary_shapes(root) {
                let key = object.to_string();
                if let Some(appearance) = after.get(&key)
                    && before.get(&key) != Some(appearance)
                {
                    let original = match before.get(&key) {
                        Some(appearance) => appearance.clone(),
                        None => super::picture::read_picture_appearance(shape, None)?,
                    };
                    super::picture::patch_appearance(
                        shape,
                        &xml,
                        original,
                        appearance.clone(),
                        &mut spans,
                    )?;
                }
            }
        }
        if let (Some(before), Some(after)) = (&original.object_runs, &next.object_runs)
            && before != after
        {
            for (_, object, shape) in ordinary_shapes(root) {
                let key = object.to_string();
                if let Some((old, next)) = before.get(&key).zip(after.get(&key))
                    && old != next
                {
                    ensure!(old.len() == next.len(), "母版文字区间数量不匹配");
                    super::rich_text::patch_template_runs(shape, &xml, old, next, &mut spans)?;
                }
            }
        }
        if !next.table_cells.is_empty() {
            let scene =
                super::template_scene(&mut archive, part_name, root, None, &mut BTreeMap::new())
                    .context("找不到模板表格画布")?;
            for (_, object, frame) in ordinary_shapes(root) {
                let Some(cells) = next.table_cells.get(&object.to_string()) else {
                    continue;
                };
                let tbl = named(frame, "tbl").context("找不到模板表格内容")?;
                let table = scene
                    .tables
                    .iter()
                    .find(|table| object_number(&table.id) == Some(object))
                    .context("找不到模板表格")?;
                let mut edits = Edits::new();
                for cell in table.rows.iter().flatten() {
                    if let Some(text) = cells.get(&cell.id) {
                        edits.insert(
                            Field::TextFlow.key(&cell.id),
                            super::table::replacement_flow(cell, text)?,
                        );
                    }
                    for field in [
                        Field::TextAnchor,
                        Field::TextOrientation,
                        Field::TextBodyLayout,
                    ] {
                        let key = field.key(&cell.id);
                        if let Some(value) = cells.get(&key) {
                            edits.insert(key, value.clone());
                        }
                    }
                    let key = crate::document::TemplateCellEdit::paragraph_alignment_key(&cell.id);
                    if let Some(value) = cells.get(&key) {
                        edits.insert(key, value.clone());
                    }
                }
                ensure!(edits.len() == cells.len(), "找不到待写入的模板单元格");
                super::table::patch(part_name, frame, tbl, &xml, &edits, &mut spans)?;
            }
        }
        for (key, body) in template_text_bodies(root) {
            let alignments = next
                .paragraph_alignments
                .as_ref()
                .and_then(|map| map.get(&key));
            let directions = next
                .paragraph_directions
                .as_ref()
                .and_then(|map| map.get(&key));
            let indents = next
                .paragraph_indents
                .as_ref()
                .and_then(|map| map.get(&key));
            let markers = next
                .paragraph_markers
                .as_ref()
                .and_then(|map| map.get(&key));
            let spacings = next
                .paragraph_spacings
                .as_ref()
                .and_then(|map| map.get(&key));
            if alignments.is_some()
                || directions.is_some()
                || indents.is_some()
                || markers.is_some()
                || spacings.is_some()
            {
                for (index, paragraph) in template_paragraphs(body).enumerate() {
                    super::rich_text::patch_template_paragraph(
                        paragraph,
                        &xml,
                        alignments.and_then(|items| items.get(index)),
                        directions.and_then(|items| items.get(index)).copied(),
                        indents.and_then(|items| items.get(index)).copied(),
                        markers.and_then(|items| items.get(index)),
                        spacings.and_then(|items| items.get(index)).copied(),
                        &mut spans,
                    )?;
                }
            }
            let direction = next
                .text_orientations
                .as_ref()
                .and_then(|values| values.get(&key));
            let alignment = next
                .text_anchors
                .as_ref()
                .and_then(|values| values.get(&key));
            let layout = next
                .text_layouts
                .as_ref()
                .and_then(|values| values.get(&key));
            let mut updates = [
                (
                    "vert",
                    direction.map(|value| value.map(TextBodyOrientation::native)),
                ),
                (
                    "anchor",
                    alignment.map(|value| value.map(TextBodyAnchor::native)),
                ),
            ]
            .into_iter()
            .filter_map(|(name, value)| {
                let value = value?;
                (value != body.attribute(name)).then(|| (name, value.map(str::to_owned)))
            })
            .collect::<Vec<_>>();
            if let Some(layout) = layout {
                updates.extend(
                    layout
                        .attributes()
                        .filter(|(name, value)| value.as_deref() != body.attribute(*name)),
                );
            }
            super::patch_attributes(body, &xml, updates, &mut spans)?;
        }
        if let Some(presets) = &next.object_presets {
            for (_, object, shape) in ordinary_shapes(root) {
                if let Some(preset) = presets.get(&object.to_string())
                    && editable_preset(shape).as_ref() != Some(preset)
                {
                    super::geometry::patch_preset(shape, preset.clone(), &mut spans)?;
                }
            }
        }
        if let Some(after) = &next.object_paints
            && !after.is_empty()
        {
            let scene =
                super::template_scene(&mut archive, part_name, root, None, &mut BTreeMap::new());
            let before = local_paints(root, scene.as_ref());
            for (_, object, shape) in ordinary_shapes(root) {
                let key = object.to_string();
                let old = before.get(&key);
                if let Some(next) = after.get(&key)
                    && old != Some(next)
                {
                    let edits = PaintEdits {
                        fill: next
                            .fill
                            .clone()
                            .filter(|fill| old.and_then(|value| value.fill.as_ref()) != Some(fill)),
                        stroke: next.stroke.clone().filter(|stroke| {
                            old.and_then(|value| value.stroke.as_ref()) != Some(stroke)
                        }),
                    };
                    let arrows = next
                        .arrows
                        .filter(|arrows| {
                            old.and_then(|value| value.arrows.as_ref()) != Some(arrows)
                        })
                        .map_or([None; 2], |arrows| arrows.map(Some));
                    super::geometry::patch_paint(shape, &xml, edits, arrows, &mut spans)?;
                    if let Some(ends) = next.connections
                        && old.and_then(|value| value.connections).unwrap_or_default() != ends
                    {
                        super::geometry::patch_connections(shape, &xml, ends, &mut spans)?;
                    }
                }
            }
        }
        spans.sort_by_key(|(span, _)| (span.start, span.end));
        for (span, value) in spans.into_iter().rev() {
            xml.replace_range(span, &value);
        }
        if next.authored_groups.is_some() {
            super::group::write_template_structure(
                &mut xml,
                next.object_order.as_deref().context("缺少模板对象顺序")?,
                next.group_orders.as_ref().context("缺少模板组合顺序")?,
            )?;
        } else {
            remove_objects(&mut xml, &next.object_changes.removed)?;
            if let Some(order) = &next.object_order {
                super::group::write_template_order(&mut xml, None, order)?;
            }
            if let Some(orders) = &next.group_orders {
                for (group, order) in orders {
                    if original
                        .group_orders
                        .as_ref()
                        .and_then(|groups| groups.get(group))
                        != Some(order)
                    {
                        super::group::write_template_order(&mut xml, Some(group.parse()?), order)?;
                    }
                }
            }
        }
        if !original_charts.is_empty() {
            let doc = Document::parse(&xml)?;
            let mut unused = original_charts;
            for id in doc
                .descendants()
                .flat_map(|node| node.attributes())
                .filter(|attribute| attribute.namespace() == Some(R))
            {
                unused.remove(id.value());
            }
            if !unused.is_empty() {
                detached_charts.insert(part_name.to_owned(), unused);
            }
        }
        entries.insert(part_name.to_owned(), xml.into_bytes());
    }
    insert::add_content_types(&mut archive, &mut entries, &types)?;
    let output = insert::write_parts(archive, entries)?;
    Ok(Some(super::remove::prune_relationships(
        output,
        detached_charts,
    )?))
}

fn image_relationship(
    archive: &mut Package<'_>,
    entries: &mut BTreeMap<String, Vec<u8>>,
    template: &str,
    image: &str,
) -> Result<String> {
    if let Some((id, _)) = super::picture::links(archive, template)?
        .into_iter()
        .find(|(_, path)| path == image)
    {
        return Ok(id);
    }
    let part_name = rels_path(template)?;
    let mut xml = if let Some(bytes) = entries.get(&part_name) {
        String::from_utf8(bytes.clone())?
    } else if archive.index_for_name(&part_name).is_some() {
        part(archive, &part_name)?
    } else {
        format!(r#"<Relationships xmlns="{}"/>"#, insert::REL)
    };
    let target = format!("/{image}");
    let image_type = format!("{R}/image");
    if let Some(id) = Document::parse(&xml)?
        .root_element()
        .children()
        .find(|node| {
            node.attribute("Target") == Some(&target) && node.attribute("Type") == Some(&image_type)
        })
        .and_then(|node| node.attribute("Id"))
    {
        return Ok(id.to_owned());
    }
    use sha2::Digest;
    // 同一草稿中的模板对象复制会复用图片关系，预览与保存须产生同一编号。
    let base = format!("rId-aaw-{:x}", sha2::Sha256::digest(image.as_bytes()));
    let doc = Document::parse(&xml)?;
    let id = std::iter::once(base.clone())
        .chain((1..).map(|suffix| format!("{base}-{suffix}")))
        .find(|id| {
            !doc.root_element()
                .children()
                .any(|node| node.attribute("Id") == Some(id.as_str()))
        })
        .context("图片关系编号用尽")?;
    insert::insert_children(
        &mut xml,
        "Relationships",
        &format!(
            r#"<Relationship xmlns="{}" Id="{id}" Type="{R}/image" Target="/{}"/>"#,
            insert::REL,
            insert::escape(image)
        ),
    )?;
    entries.insert(part_name, xml.into_bytes());
    Ok(id)
}

fn append_template_relationship(
    archive: &mut Package<'_>,
    entries: &mut BTreeMap<String, Vec<u8>>,
    template: &str,
    markup: &str,
) -> Result<()> {
    let path = rels_path(template)?;
    let mut xml = if let Some(bytes) = entries.get(&path) {
        String::from_utf8(bytes.clone())?
    } else {
        part(archive, &path)?
    };
    insert::insert_children(&mut xml, "Relationships", markup)?;
    entries.insert(path, xml.into_bytes());
    Ok(())
}

pub(crate) fn apply(
    bytes: &[u8],
    updates: impl Iterator<Item = (String, String)>,
) -> Result<Option<Vec<u8>>> {
    let mut updates = updates.peekable();
    if updates.peek().is_none() {
        return Ok(None);
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let mut entries = BTreeMap::new();
    for (slide, layout) in updates {
        ensure!(
            archive.index_for_name(&layout).is_some(),
            "目标版式不在此演示文稿中"
        );
        let path = rels_path(&slide)?;
        let mut xml = part(&mut archive, &path)?;
        let doc = Document::parse(&xml)?;
        let mut relations = relationship(&doc, "slideLayout");
        let target = relations
            .next()
            .and_then(|node| node.attribute_node("Target"))
            .context("幻灯片缺少版式关系")?;
        ensure!(relations.next().is_none(), "幻灯片有多个版式关系");
        let span = target.range_value();
        drop(relations);
        let (base, _) = slide.rsplit_once('/').context("幻灯片部件路径无效")?;
        let common = base
            .split('/')
            .zip(layout.split('/'))
            .take_while(|(left, right)| left == right)
            .count();
        let relative = "../".repeat(base.split('/').count() - common)
            + &layout.split('/').skip(common).collect::<Vec<_>>().join("/");
        xml.replace_range(span, &insert::escape(&relative).replace('\'', "&apos;"));
        entries.insert(path, xml.into_bytes());
    }
    Ok(Some(insert::write_parts(archive, entries)?))
}
