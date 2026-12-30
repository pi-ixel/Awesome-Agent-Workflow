use super::*;
use std::{
    collections::{BTreeMap, VecDeque},
    fmt::Write as _,
};

pub(super) const P: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
pub(super) const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const PPT: &str = "ppt/presentation.xml";
const LINKS: &str = "ppt/_rels/presentation.xml.rels";
const TYPES: &str = "[Content_Types].xml";
const TYPES_NS: &str = "http://schemas.openxmlformats.org/package/2006/content-types";

pub(super) fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
}
pub(super) fn text_body(text: &str, body_attrs: &str, paragraph_props: &str) -> String {
    let mut xml = format!(r#"<p:txBody><a:bodyPr {body_attrs}/><a:lstStyle/>"#);
    for paragraph in text.split('\n') {
        let text = escape(paragraph).replace('>', "&gt;");
        write!(xml, r#"<a:p>{paragraph_props}<a:r><a:rPr sz="2400"><a:solidFill><a:srgbClr val="202124"/></a:solidFill><a:latin typeface="Microsoft YaHei"/></a:rPr><a:t xml:space="preserve">{text}</a:t></a:r></a:p>"#).unwrap();
    }
    xml.push_str("</p:txBody>");
    xml
}

pub(crate) fn inserted_textbox(
    source: &[u8],
    page: &str,
    spec: &InsertedObject,
    version: u64,
) -> Result<Shape> {
    let mut archive = ZipArchive::new(Cursor::new(source))?;
    let slide = part(&mut archive, page)?;
    let slide = Document::parse(&slide)?;
    let theme = table_theme::SlideTheme::load(&mut archive, page, slide.root_element(), false)?;
    let presentation = part(&mut archive, PPT)?;
    let presentation = Document::parse(&presentation)?;
    let markup = ordinary_shape(
        spec.number,
        &escape(&spec.name()),
        spec.bounds,
        None,
        None,
        None,
        (&spec.text, spec.vertical_text),
    );
    let document = Document::parse(&markup)?;
    let mut shape = spec.model(version);
    shape.textbox_body = Some(geometry::read_text_body(document.root_element()));
    shape.text_body_layout =
        geometry::text_body_node(document.root_element()).and_then(geometry::text_layout);
    shape.paragraphs = rich_text::read(
        document.root_element(),
        named(presentation.root(), "defaultTextStyle"),
        &theme,
        false,
        None,
        &[],
    );
    shape.plain_flow = (shape.paragraphs.len() == 1).then(|| shape.paragraphs.pop().unwrap());
    shape.can_color = shape.plain_flow.is_some();
    if shape.plain_flow.is_none() {
        shape.refresh_text();
    }
    shape.touch(version);
    Ok(shape)
}

pub(super) fn append_chart_parts(
    stamp: &str,
    chart: &crate::document::Chart,
    entries: &mut BTreeMap<String, Vec<u8>>,
    new_types: &mut String,
) -> Result<(String, &'static str, String)> {
    let rid = format!("rId-aaw-{stamp}");
    let path = format!("ppt/charts/chart-{stamp}.xml");
    let workbook_path = format!("ppt/embeddings/workbook-{stamp}.xlsx");
    let (chart_xml, workbook) = super::chart::new_parts(chart)?;
    let chart_ex = chart.kind.is_chart_ex();
    let (namespace, content_type, relationship) = if chart_ex {
        (
            super::chart::chart_ex::CX,
            "application/vnd.ms-office.chartex+xml",
            "http://schemas.microsoft.com/office/2014/relationships/chartEx".to_string(),
        )
    } else {
        (
            super::chart::C,
            "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
            format!("{R}/chart"),
        )
    };
    let mut chart_relations = format!(
        r#"<Relationships xmlns="{REL}"><Relationship Id="rId1" Type="{R}/package" Target="/{workbook_path}"/>"#
    );
    if chart_ex {
        use super::chart::chart_ex::{chart_style, color_style};
        for (rid, kind, name, xml) in [
            (
                "rId2",
                "chartStyle",
                format!("style-{stamp}.xml"),
                chart_style(chart.kind),
            ),
            (
                "rId3",
                "chartColorStyle",
                format!("colors-{stamp}.xml"),
                color_style(&chart.style),
            ),
        ] {
            chart_relations += &format!(
                r#"<Relationship Id="{rid}" Type="http://schemas.microsoft.com/office/2011/relationships/{kind}" Target="{name}"/>"#
            );
            let path = format!("ppt/charts/{name}");
            let content = kind.to_ascii_lowercase();
            *new_types += &format!(
                r#"<Override xmlns="http://schemas.openxmlformats.org/package/2006/content-types" PartName="/{path}" ContentType="application/vnd.ms-office.{content}+xml"/>"#
            );
            entries.insert(path, xml.into_bytes());
        }
    }
    chart_relations += "</Relationships>";
    entries.insert(rel_path(&path)?, chart_relations.into_bytes());
    *new_types += &format!(
        r#"<Override xmlns="http://schemas.openxmlformats.org/package/2006/content-types" PartName="/{path}" ContentType="{content_type}"/>
        <Override xmlns="http://schemas.openxmlformats.org/package/2006/content-types" PartName="/{workbook_path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>"#
    );
    entries.insert(workbook_path, workbook);
    entries.insert(path.clone(), chart_xml.into_bytes());
    let relation = format!(
        r#"<Relationship xmlns="{REL}" Id="{rid}" Type="{relationship}" Target="/{path}"/>"#
    );
    Ok((rid, namespace, relation))
}

pub(super) fn chart_frame(
    bounds: [i64; 4],
    properties: &str,
    marker: &str,
    locks: &str,
    namespace: &str,
    relationship: &str,
) -> String {
    let [x, y, w, h] = bounds;
    format!(
        r#"<p:graphicFrame xmlns:p="{P}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="{namespace}" xmlns:r="{R}">
<p:nvGraphicFramePr>{properties}<p:cNvGraphicFramePr>{locks}</p:cNvGraphicFramePr><p:nvPr>{marker}</p:nvPr></p:nvGraphicFramePr>
<p:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></p:xfrm>
<a:graphic><a:graphicData uri="{namespace}"><c:chart r:id="{relationship}"/></a:graphicData></a:graphic>
</p:graphicFrame>"#
    )
}

pub(crate) fn append_objects(
    bytes: &[u8],
    objects: &[&InsertedObject],
    assets: &BTreeMap<String, Vec<u8>>,
    clips: &BTreeMap<String, std::sync::Arc<Vec<u8>>>,
) -> Result<Vec<u8>> {
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let mut grouped = BTreeMap::<&str, Vec<&InsertedObject>>::new();
    let mut entries = BTreeMap::new();
    let mut new_types = String::new();
    for spec in objects {
        grouped.entry(&spec.slide).or_default().push(spec);
        if let Some(clip) = &spec.media {
            append_media_part(
                &mut z,
                &mut entries,
                &mut new_types,
                &clip.part(),
                clip.format,
                clips.get(&clip.digest).context("找不到新增媒体")?,
            )?;
        }
        if let Some(image) = &spec.image {
            let data = assets.get(&image.digest).context("找不到新增图片内容")?;
            append_image(bytes, &mut z, &mut entries, &mut new_types, image, data)?;
        }
    }
    for (slide, specs) in grouped {
        let mut xml = part(&mut z, slide)?;
        let mut additions = String::new();
        let mut relations = String::new();
        let mut timing = Vec::new();
        for spec in specs {
            let [x, y, w, h] = spec.bounds.map(|n| (n * 9525.).round() as i64);
            let id = spec.number;
            let name = spec.name();
            if let Some(placeholder) = &spec.placeholder
                && placeholder.picture.is_none()
                && spec.chart.is_none()
            {
                additions += &super::placeholder::markup(spec, &placeholder.slot);
            } else if let Some(chart) = &spec.chart {
                let stamp = uuid::Uuid::new_v4().simple().to_string();
                let (rid, namespace, relation) =
                    append_chart_parts(&stamp, &chart.model, &mut entries, &mut new_types)?;
                relations += &relation;
                let name = escape(&name);
                let slot = spec.placeholder.as_ref().map(|slot| &slot.slot);
                let marker = slot
                    .map(super::placeholder::slot_markup)
                    .unwrap_or_default();
                let locks = if slot.is_some() {
                    r#"<a:graphicFrameLocks noGrp="1"/>"#
                } else {
                    ""
                };
                append_graphic(
                    &mut xml,
                    &mut additions,
                    slot,
                    id,
                    &name,
                    "",
                    |properties| {
                        chart_frame([x, y, w, h], properties, &marker, locks, namespace, &rid)
                    },
                )?;
            } else if let Some(image) = &spec.image {
                let rid = format!("rId-aaw-{}", uuid::Uuid::new_v4().simple());
                let path = image.part();
                relations += &format!(
                    r#"<Relationship xmlns="{REL}" Id="{rid}" Type="{R}/image" Target="/{path}"/>"#
                );
                let picture_slot = spec
                    .placeholder
                    .as_ref()
                    .and_then(|slot| Some((slot, slot.picture?)));
                let (properties, hyperlink) = if let Some(clip) = &spec.media {
                    let (properties, links) = media::markup(clip, &format!("{rid}-media"));
                    relations += &links;
                    timing.push((id, clip));
                    (
                        properties,
                        r#"<a:hlinkClick r:id="" action="ppaction://media"/>"#,
                    )
                } else if let Some((slot, _)) = picture_slot {
                    (super::placeholder::slot_markup(&slot.slot), "")
                } else {
                    (String::new(), "")
                };
                let name = escape(&name);
                let (frame, crop, locks) = if let Some((_, slot)) = picture_slot {
                    let [l, t, r, b] = slot.crop.unwrap_or_default();
                    (
                        slot.frame
                            .map(super::placeholder::frame_markup)
                            .unwrap_or_default(),
                        format!(r#"<a:srcRect l="{l}" t="{t}" r="{r}" b="{b}"/>"#),
                        r#"<a:picLocks noGrp="1"/>"#,
                    )
                } else {
                    (
                        format!(
                            r#"<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>"#
                        ),
                        String::new(),
                        "",
                    )
                };
                append_graphic(
                    &mut xml,
                    &mut additions,
                    picture_slot.map(|(slot, _)| &slot.slot),
                    id,
                    &name,
                    hyperlink,
                    |properties_markup| {
                        let blip =
                            picture::blip_markup(&rid, image.format == ImageFormat::Svg, "", "");
                        picture_markup(properties_markup, &locks, &properties, &blip, &crop, &frame)
                    },
                )?;
            } else if let Some(kind) = spec.geometry.filter(|kind| kind.is_connector()) {
                let connections = super::geometry::encode_connections(spec.connections);
                let [x1, y1, x2, y2] = spec.endpoints.context("缺少新增连线端点")?;
                let (flip_h, flip_v) = (u8::from(x1 > x2), u8::from(y1 > y2));
                let ends = super::geometry::encode_arrows(spec.arrows)?;
                let frame = format!(
                    r#"<a:xfrm flipH="{flip_h}" flipV="{flip_v}"><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>"#
                );
                additions += &connector_markup(id, &name, kind, &frame, &connections, &ends, spec.connector_route.as_deref());
            } else {
                additions += &ordinary_shape(
                    id,
                    &name,
                    spec.bounds,
                    spec.geometry,
                    spec.fill
                        .clone()
                        .or_else(|| spec.gradient.clone().map(FillStyle::gradient))
                        .as_ref(),
                    spec.freeform.as_ref(),
                    (&spec.text, spec.vertical_text),
                );
            }
        }
        insert_children(&mut xml, "spTree", &additions)?;
        media::append_timing(&mut xml, &timing)?;
        entries.insert(slide.to_owned(), xml.into_bytes());
        if !relations.is_empty() {
            let path = rel_path(slide)?;
            let mut rels = if z.index_for_name(&path).is_some() {
                part(&mut z, &path)?
            } else {
                format!(r#"<Relationships xmlns="{REL}"/>"#)
            };
            insert_children(&mut rels, "Relationships", &relations)?;
            entries.insert(path, rels.into_bytes());
        }
    }
    add_content_types(&mut z, &mut entries, &new_types)?;
    write_parts(z, entries)
}

pub(super) fn connector_markup(
    id: u32,
    name: &str,
    kind: GeometryKind,
    frame: &str,
    connections: &str,
    ends: &str,
    route: Option<&[f64]>,
) -> String {
    let style = Geometry::new(kind);
    let line = &style.line.as_deref().unwrap()[1..];
    let width = (style.line_width * 9525.) as u32;
    let preset = kind.native_connector_preset();
    let guides =
        super::geometry::encode_route(kind, route.or(style.route.as_deref()).unwrap_or_default(), None);
    format!(
        r#"<p:cxnSp xmlns:p="{P}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:nvCxnSpPr><p:cNvPr id="{id}" name="{name}"/><p:cNvCxnSpPr>{connections}</p:cNvCxnSpPr><p:nvPr/></p:nvCxnSpPr>
        <p:spPr>{frame}<a:prstGeom prst="{preset}">{guides}</a:prstGeom>
        <a:ln w="{width}"><a:solidFill><a:srgbClr val="{line}"/></a:solidFill>{ends}</a:ln>
        </p:spPr></p:cxnSp>"#
    )
}

pub(super) fn picture_markup(
    properties_markup: &str,
    locks: &str,
    properties: &str,
    blip: &str,
    crop: &str,
    frame: &str,
) -> String {
    format!(
        r#"<p:pic xmlns:p="{P}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="{R}">
        <p:nvPicPr>{properties_markup}<p:cNvPicPr>{locks}</p:cNvPicPr><p:nvPr>{properties}</p:nvPr></p:nvPicPr>
        <p:blipFill>{blip}{crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill>
        <p:spPr>{frame}</p:spPr>
        </p:pic>"#
    )
}

fn append_media_part(
    archive: &mut ZipArchive<Cursor<&[u8]>>,
    entries: &mut BTreeMap<String, Vec<u8>>,
    new_types: &mut String,
    name: &str,
    format: MediaFormat,
    data: &[u8],
) -> Result<()> {
    if archive.index_for_name(name).is_some() {
        let mut existing = Vec::new();
        archive
            .by_name(name)?
            .take(data.len() as u64 + 1)
            .read_to_end(&mut existing)?;
        ensure!(existing == data, "同名媒体内容不一致");
    } else if !entries.contains_key(name) {
        *new_types += &format!(
            r#"<Override xmlns="{TYPES_NS}" PartName="/{name}" ContentType="{}"/>"#,
            format.mime()
        );
        entries.insert(name.to_owned(), data.to_vec());
    }
    Ok(())
}

pub(crate) fn append_transition_audio(
    source: &[u8],
    slides: &[Slide],
    clips: &BTreeMap<String, std::sync::Arc<Vec<u8>>>,
) -> Result<Option<Vec<u8>>> {
    let mut sources = slides
        .iter()
        .filter_map(|slide| Some((slide.id.as_str(), slide.transition.sound_part.as_deref()?)))
        .peekable();
    if sources.peek().is_none() {
        return Ok(None);
    }
    let mut archive = ZipArchive::new(Cursor::new(source))?;
    let mut entries = BTreeMap::new();
    let mut new_types = String::new();
    for (slide, name) in sources {
        let id = super::transition_sound_id(name).context("无效的转场声音部件")?;
        let (format, digest) = MediaFormat::from_part(name).context("无效的转场声音部件")?;
        let data = clips.get(digest).context("找不到新增转场声音")?;
        append_media_part(
            &mut archive,
            &mut entries,
            &mut new_types,
            name,
            format,
            data,
        )?;
        let relationships = rel_path(slide)?;
        let mut rels = if archive.index_for_name(&relationships).is_some() {
            part(&mut archive, &relationships)?
        } else {
            format!(r#"<Relationships xmlns="{REL}"/>"#)
        };
        let document = Document::parse(&rels)?;
        let target = format!("/{name}");
        let kind = format!("{R}/audio");
        if let Some(existing) = document
            .root_element()
            .children()
            .find(|node| node.attribute("Id") == Some(&id))
        {
            ensure!(
                existing.attribute("TargetMode") != Some("External")
                    && existing.attribute("Target") == Some(target.as_str())
                    && existing.attribute("Type") == Some(kind.as_str()),
                "转场声音关系冲突"
            );
        } else {
            insert_children(
                &mut rels,
                "Relationships",
                &format!(
                    r#"<Relationship xmlns="{REL}" Id="{id}" Type="{kind}" Target="{target}"/>"#
                ),
            )?;
            entries.insert(relationships, rels.into_bytes());
        }
    }
    add_content_types(&mut archive, &mut entries, &new_types)?;
    if entries.is_empty() {
        Ok(None)
    } else {
        write_parts(archive, entries).map(Some)
    }
}

pub(crate) fn append_edit_images(
    bytes: &[u8],
    edits: &Edits,
    assets: &BTreeMap<String, Vec<u8>>,
    bullets: &BTreeMap<String, MarkerImage>,
    cell_pictures: &BTreeMap<String, InsertedImage>,
) -> Result<Option<Vec<u8>>> {
    enum EditImage {
        Added(InsertedImage),
        Existing(String),
    }
    let mut grouped = BTreeMap::<&str, BTreeMap<String, EditImage>>::new();
    for (key, value) in edits {
        if let Some((slide, _)) = key.strip_suffix(":flow").and_then(|id| id.rsplit_once('#')) {
            let flow: TextFlow = serde_json::from_str(value)?;
            for marker in flow
                .paragraphs
                .into_iter()
                .filter_map(|p| p.marker_image_override)
            {
                grouped
                    .entry(slide)
                    .or_default()
                    .insert(marker.relation_id(), EditImage::Added(marker.image));
            }
        }
    }
    for (key, xml) in edits {
        if let Some((slide, _)) = key
            .strip_suffix(":table-layout")
            .and_then(|id| id.rsplit_once('#'))
            && (xml.contains("rId-aaw-bullet-") || xml.contains("rId-aaw-cell-"))
        {
            let doc = Document::parse(xml)?;
            for id in super::picture::bullet_references(doc.root()) {
                if let Some(marker) = bullets.get(id) {
                    grouped
                        .entry(slide)
                        .or_default()
                        .insert(id.to_owned(), EditImage::Added(marker.image.clone()));
                }
            }
            for id in super::table::cell_picture_references(doc.root()) {
                let image = cell_pictures
                    .get(id)
                    .cloned()
                    .map(EditImage::Added)
                    .or_else(|| {
                        super::table::cell_picture_source_part(id).map(EditImage::Existing)
                    });
                if let Some(image) = image {
                    grouped
                        .entry(slide)
                        .or_default()
                        .insert(id.to_owned(), image);
                }
            }
        }
    }
    if grouped.is_empty() {
        return Ok(None);
    }
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let mut entries = BTreeMap::new();
    let mut new_types = String::new();
    for (slide, images) in grouped {
        let relationships = rel_path(slide)?;
        let mut rels = if z.index_for_name(&relationships).is_some() {
            part(&mut z, &relationships)?
        } else {
            format!(r#"<Relationships xmlns="{REL}"/>"#)
        };
        let doc = Document::parse(&rels)?;
        let mut additions = String::new();
        for (id, image) in images {
            let path = match image {
                EditImage::Added(image) => {
                    let data = assets.get(&image.digest).context("找不到草稿图片")?;
                    append_image(bytes, &mut z, &mut entries, &mut new_types, &image, data)?;
                    image.part()
                }
                EditImage::Existing(part) => {
                    ensure!(z.index_for_name(&part).is_some(), "找不到继承的填充图片");
                    part
                }
            };
            if let Some(existing) = doc
                .root_element()
                .children()
                .find(|node| node.attribute("Id") == Some(id.as_str()))
            {
                ensure!(
                    existing.attribute("TargetMode") != Some("External")
                        && existing
                            .attribute("Target")
                            .and_then(|target| super::remove::target(slide, target).ok())
                            .is_some_and(|target| target == path)
                        && existing
                            .attribute("Type")
                            .is_some_and(|kind| kind.ends_with("/image")),
                    "草稿图片关系冲突"
                );
            } else {
                let target = escape(&format!("/{path}"));
                additions.push_str(&format!(
                    r#"<Relationship xmlns="{REL}" Id="{id}" Type="{R}/image" Target="{target}"/>"#
                ));
            }
        }
        if !additions.is_empty() {
            insert_children(&mut rels, "Relationships", &additions)?;
            entries.insert(relationships, rels.into_bytes());
        }
    }
    add_content_types(&mut z, &mut entries, &new_types)?;
    if entries.is_empty() {
        Ok(None)
    } else {
        write_parts(z, entries).map(Some)
    }
}

pub(super) fn append_image(
    bytes: &[u8],
    z: &mut ZipArchive<Cursor<&[u8]>>,
    entries: &mut BTreeMap<String, Vec<u8>>,
    new_types: &mut String,
    image: &InsertedImage,
    data: &[u8],
) -> Result<()> {
    let name = image.part();
    if z.index_for_name(&name).is_some() {
        ensure!(picture_bytes(bytes, &name)?.1 == data, "同名图片内容不一致");
    } else if !entries.contains_key(&name) {
        let types = part(z, TYPES)?;
        let doc = Document::parse(&types)?;
        if !doc.root_element().children().any(|node| {
            node.has_tag_name((TYPES_NS, "Default"))
                && node.attribute("Extension").is_some_and(|extension| {
                    extension.eq_ignore_ascii_case(image.format.extension())
                })
                && node.attribute("ContentType") == Some(image.format.mime())
        }) {
            new_types.push_str(&format!(
                r#"<Override xmlns="{TYPES_NS}" PartName="/{name}" ContentType="{}"/>"#,
                image.format.mime()
            ));
        }
        entries.insert(name, data.to_vec());
    }
    Ok(())
}

pub(super) fn add_content_types(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    entries: &mut BTreeMap<String, Vec<u8>>,
    new_types: &str,
) -> Result<()> {
    if !new_types.is_empty() {
        let mut types = part(z, TYPES)?;
        insert_children(&mut types, "Types", new_types)?;
        entries.insert(TYPES.into(), types.into_bytes());
    }
    Ok(())
}

pub(super) fn ordinary_shape(
    id: u32,
    name: &str,
    bounds: [f64; 4],
    kind: Option<GeometryKind>,
    fill: Option<&FillStyle>,
    freeform: Option<&super::FreeformPath>,
    (text, vertical): (&str, bool),
) -> String {
    let [x, y, w, h] = bounds.map(|n| (n * 9525.).round() as i64);
    let (preset, tx_box, paint, body) = if let Some(kind) = kind {
        let style = Geometry::new(kind);
        let fill = geometry::fill_xml(
            &fill.cloned().unwrap_or_else(|| {
                if freeform.is_some_and(|path| !path.closed) {
                    Paint::default().into()
                } else {
                    style.fill_style()
                }
            }),
            "",
        );
        let line = &style.line.as_deref().unwrap()[1..];
        let width = (style.line_width * 9525.) as u32;
        let paint = format!(
            r#"{fill}<a:ln w="{width}"><a:solidFill><a:srgbClr val="{line}"/></a:solidFill></a:ln>"#
        );
        let body = if freeform.is_none() && kind.has_text_region() {
            text_body(text, r#"anchor="ctr""#, r#"<a:pPr algn="ctr"/>"#)
        } else {
            String::new()
        };
        (kind.preset(), "", paint, body)
    } else {
        (
            "rect",
            r#" txBox="1""#,
            "<a:noFill/>".into(),
            text_body(
                text,
                if vertical { r#"lIns="0" tIns="0" rIns="0" bIns="0" vert="eaVert""# }
                else { r#"lIns="0" tIns="0" rIns="0" bIns="0""# },
                "",
            ),
        )
    };
    let action = kind
        .and_then(crate::document::ShowAction::new_button)
        .map_or_else(String::new, |action| super::show_action::markup(&action));
    let outline = freeform.map_or_else(
        || format!(r#"<a:prstGeom prst="{preset}"><a:avLst/></a:prstGeom>"#),
        |path| path.markup(bounds),
    );
    format!(
        r#"<p:sp xmlns:p="{P}" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:nvSpPr><p:cNvPr id="{id}" name="{name}">{action}</p:cNvPr><p:cNvSpPr{tx_box}/><p:nvPr/></p:nvSpPr>
        <p:spPr><a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>
        {outline}{paint}</p:spPr>{body}</p:sp>"#
    )
}

fn append_graphic(
    xml: &mut String,
    additions: &mut String,
    slot: Option<&LayoutTextSlot>,
    id: u32,
    name: &str,
    hyperlink: &str,
    markup: impl FnOnce(&str) -> String,
) -> Result<()> {
    let mut properties = format!(r#"<p:cNvPr id="{id}" name="{name}">{hyperlink}</p:cNvPr>"#);
    let replacement = if let Some(slot) = slot {
        empty_graphic_range(xml, slot.index, id, name, &mut properties)?
    } else {
        None
    };
    let graphic = markup(&properties);
    if let Some(mut spans) = replacement {
        spans[0].1 = graphic;
        spans.sort_by_key(|(span, _)| std::cmp::Reverse(span.start));
        for (span, value) in spans {
            xml.replace_range(span, &value);
        }
    } else {
        additions.push_str(&graphic);
    }
    Ok(())
}

pub(super) fn replace_graphic_frame(
    xml: &str,
    markup: &str,
    index: u32,
    number: u32,
) -> Result<Option<Vec<(std::ops::Range<usize>, String)>>> {
    let doc = Document::parse(markup)?;
    let properties = named(doc.root_element(), "cNvPr").context("图形缺少对象属性")?;
    let name = escape(properties.attribute("name").context("图形缺少名称")?);
    let mut original = String::new();
    let Some(mut spans) = empty_graphic_range(xml, index, number, &name, &mut original)? else {
        return Ok(None);
    };
    let mut replacement = markup.to_owned();
    replacement.replace_range(properties.range(), &original);
    spans[0].1 = replacement;
    Ok(Some(spans))
}

fn empty_graphic_range(
    xml: &str,
    index: u32,
    number: u32,
    name: &str,
    properties: &mut String,
) -> Result<Option<Vec<(std::ops::Range<usize>, String)>>> {
    let doc = Document::parse(xml)?;
    let tree = named(doc.root(), "spTree").context("找不到幻灯片对象树")?;
    let Some(blank) = tree
        .children()
        .find(|node| super::placeholder::graphic_source_index(*node) == Some(index))
    else {
        return Ok(None);
    };
    let native = named(blank, "cNvPr").context("图形占位符缺少对象属性")?;
    let id = native
        .attribute_node("id")
        .context("图形占位符缺少对象 ID")?;
    let native_name = native
        .attribute_node("name")
        .context("图形占位符缺少名称")?;
    let number = number.to_string();
    *properties = xml[native.range()].to_owned();
    let mut attrs = [
        (id.range_value(), number.as_str()),
        (native_name.range_value(), name),
    ];
    attrs.sort_by_key(|(span, _)| std::cmp::Reverse(span.start));
    let start = native.range().start;
    for (span, value) in attrs {
        properties.replace_range(span.start - start..span.end - start, value);
    }
    let mut spans = vec![(blank.range(), String::new())];
    for node in doc
        .descendants()
        .filter(|node| !blank.range().contains(&node.range().start))
    {
        // 连线由草稿统一写入，动画目标跟随原有占位符。
        if let Some(reference) = node
            .attribute_node("spid")
            .filter(|attr| attr.value() == id.value())
        {
            spans.push((reference.range_value(), number.clone()));
        }
    }
    Ok(Some(spans))
}

#[test]
fn image_slot_replacement_keeps_shape_metadata_and_targets() -> Result<()> {
    let xml = format!(
        r#"<p:sld xmlns:p="{P}"><p:cSld><p:spTree>
        <p:sp><p:nvSpPr><p:cNvPr id="7" name="原空槽位" descr="项目图片"/><p:nvPr><p:ph type="pic" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>
        <p:sp><p:nvSpPr><p:cNvPr id="8" name="旁边的文字"/></p:nvSpPr></p:sp>
        </p:spTree></p:cSld><p:timing><p:spTgt spid="7"/><p:spTgt spid="8"/></p:timing></p:sld>"#,
    );
    let mut properties = String::new();
    let edits = empty_graphic_range(&xml, 1, 12, "交付图片", &mut properties)?.unwrap();
    assert_eq!(
        properties,
        r#"<p:cNvPr id="12" name="交付图片" descr="项目图片"/>"#
    );
    assert!(xml[edits[0].0.clone()].contains("原空槽位"));
    assert_eq!(edits.len(), 2);
    assert_eq!(&xml[edits[1].0.clone()], "7");
    assert_eq!(edits[1].1, "12");
    Ok(())
}
pub(super) fn rel_path(path: &str) -> Result<String> {
    let (dir, name) = path.rsplit_once('/').context("部件缺少目录")?;
    Ok(format!("{dir}/_rels/{name}.rels"))
}
pub(super) fn insert_children(xml: &mut String, parent: &str, children: &str) -> Result<()> {
    let doc = Document::parse(xml)?;
    let node = named(doc.root(), parent).context("缺少包结构节点")?;
    let span = node.range();
    let before = node
        .children()
        .find(|n| n.has_tag_name((P, "extLst")))
        .map(|ext| ext.range().start);
    insert_at(xml, span, before, children)
}

pub(super) fn link(xml: &mut String, kind: &str, target: &str) -> Result<String> {
    let doc = Document::parse(xml)?;
    let id = (1..)
        .map(|number| format!("rId{number}"))
        .find(|id| {
            !doc.root_element()
                .children()
                .any(|n| n.attribute("Id") == Some(id))
        })
        .expect("关系编号可用");
    let target = escape(target);
    insert_children(
        xml,
        "Relationships",
        &format!(r#"<Relationship xmlns="{REL}" Id="{id}" Type="{R}/{kind}" Target="/{target}"/>"#),
    )?;
    Ok(id)
}

pub(super) fn insert_at(
    xml: &mut String,
    span: std::ops::Range<usize>,
    before: Option<usize>,
    children: &str,
) -> Result<()> {
    if let Some(before) = before {
        xml.insert_str(before, children);
    } else if xml[span.clone()].ends_with("/>") {
        let tag = xml[span.clone()][1..]
            .split([' ', '\t', '\r', '\n', '/'])
            .next()
            .context("无效包节点")?;
        let inner = format!(">{children}</{tag}>");
        xml.replace_range(span.end - 2..span.end, &inner);
    } else {
        let at = span.start + xml[span.clone()].rfind("</").context("无效包节点")?;
        xml.insert_str(at, children);
    }
    Ok(())
}
pub(super) const BLANK: &str = r#"<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" showMasterSp="0"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"#;

fn copy_page(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    spec: &SlideTemplate,
    stamp: &str,
    entries: &mut BTreeMap<String, Vec<u8>>,
) -> Result<BTreeMap<String, String>> {
    let mut mapped = BTreeMap::from([(spec.template.clone(), spec.id.clone())]);
    let mut queue = VecDeque::from([spec.template.clone()]);
    while let Some(src) = queue.pop_front() {
        let dest = mapped[&src].clone();
        ensure!(
            z.index_for_name(&dest).is_none() && !entries.contains_key(&dest),
            "新增部件名重复"
        );
        let blank = spec.blank && src == spec.template;
        let data = if blank {
            BLANK.as_bytes().to_vec()
        } else {
            let mut bytes = Vec::new();
            z.by_name(&src)?.read_to_end(&mut bytes)?;
            bytes
        };
        entries.insert(dest.clone(), data);
        let links = rel_path(&src)?;
        if z.index_for_name(&links).is_none() {
            continue;
        }
        let mut xml = part(z, &links)?;
        let doc = Document::parse(&xml)?;
        let mut spans = Vec::new();
        for n in doc.root_element().children().filter(Node::is_element) {
            let kind = n
                .attribute("Type")
                .and_then(|s| s.rsplit('/').next())
                .context("无效关系类型")?;
            if blank && kind != "slideLayout" {
                spans.push((n.range(), String::new()));
                continue;
            }
            if n.attribute("TargetMode") == Some("External") {
                continue;
            }
            let attr = n.attribute_node("Target").context("缺少内部关系目标")?;
            let target = remove::target(&src, attr.value())?;
            if !mapped.contains_key(&target) {
                if matches!(
                    kind,
                    "slide"
                        | "slideLayout"
                        | "slideMaster"
                        | "notesMaster"
                        | "handoutMaster"
                        | "theme"
                        | "image"
                        | "audio"
                        | "video"
                        | "media"
                        | "hyperlink"
                ) {
                    continue;
                }
                let (dir, file) = target.rsplit_once('/').context("无效的内部部件路径")?;
                mapped.insert(target.clone(), format!("{dir}/{stamp}-{file}"));
                queue.push_back(target.clone());
            }
            spans.push((attr.range_value(), format!("/{}", escape(&mapped[&target]))));
        }
        for (range, body) in spans.into_iter().rev() {
            xml.replace_range(range, &body);
        }
        entries.insert(rel_path(&dest)?, xml.into_bytes());
    }
    Ok(mapped)
}

pub(crate) fn append_slides(bytes: &[u8], specs: &[SlideTemplate]) -> Result<Vec<u8>> {
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let mut presentation = part(&mut z, PPT)?;
    let mut rels = part(&mut z, LINKS)?;
    let mut types = part(&mut z, TYPES)?;
    let ids = Document::parse(&presentation)?;
    let mut next = named(ids.root(), "sldIdLst")
        .context("缺少页序")?
        .children()
        .filter_map(|n| n.attribute("id"))
        .map(str::parse::<u32>)
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .max()
        .unwrap_or(255);
    let overrides = Document::parse(&types)?;
    let overrides: BTreeMap<_, _> = overrides
        .root_element()
        .children()
        .filter_map(|n| {
            Some((
                n.attribute("PartName")?.trim_start_matches('/').to_owned(),
                n.attribute("ContentType")?.to_owned(),
            ))
        })
        .collect();
    let mut new_ids = String::new();
    let mut new_rels = String::new();
    let mut new_types = String::new();
    let mut entries = BTreeMap::new();
    for spec in specs {
        let stamp = spec
            .id
            .rsplit('/')
            .next()
            .and_then(|n| n.strip_suffix(".xml"))
            .context("无效的新增页标识")?;
        let rid = format!("rId-{stamp}");
        next = next
            .checked_add(1)
            .filter(|id| *id < 0x80000000)
            .context("幻灯片 ID 已用尽")?;
        new_ids += &format!(r#"<p:sldId xmlns:p="{P}" xmlns:r="{R}" id="{next}" r:id="{rid}"/>"#);
        new_rels += &format!(
            r#"<Relationship xmlns="{REL}" Id="{rid}" Type="{R}/slide" Target="/{}"/>"#,
            escape(&spec.id)
        );
        for (src, dst) in copy_page(&mut z, spec, stamp, &mut entries)? {
            if let Some(t) = overrides.get(&src) {
                new_types += &format!(
                    r#"<Override xmlns="http://schemas.openxmlformats.org/package/2006/content-types" PartName="/{}" ContentType="{}"/>"#,
                    escape(&dst),
                    escape(t)
                );
            }
        }
    }
    insert_children(&mut presentation, "sldIdLst", &new_ids)?;
    insert_children(&mut rels, "Relationships", &new_rels)?;
    insert_children(&mut types, "Types", &new_types)?;
    for (name, xml) in [(PPT, presentation), (LINKS, rels), (TYPES, types)] {
        entries.insert(name.into(), xml.into_bytes());
    }
    write_parts(z, entries)
}

pub(super) fn write_parts(
    z: ZipArchive<Cursor<&[u8]>>,
    entries: BTreeMap<String, Vec<u8>>,
) -> Result<Vec<u8>> {
    write_parts_excluding(z, entries, &Default::default())
}

pub(super) fn write_parts_excluding(
    mut z: ZipArchive<Cursor<&[u8]>>,
    entries: BTreeMap<String, Vec<u8>>,
    excluded: &std::collections::BTreeSet<String>,
) -> Result<Vec<u8>> {
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    out.set_raw_comment(z.comment().into());
    for i in 0..z.len() {
        let entry = z.by_index(i)?;
        if !entries.contains_key(entry.name()) && !excluded.contains(entry.name()) {
            out.raw_copy_file(entry)?;
        }
    }
    for (name, data) in entries {
        out.start_file(
            name,
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
        )?;
        out.write_all(&data)?;
    }
    Ok(out.finish()?.into_inner())
}
