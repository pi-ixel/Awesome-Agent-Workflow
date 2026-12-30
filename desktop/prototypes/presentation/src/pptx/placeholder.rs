use super::*;

pub(super) const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P: &str = insert::P;

pub(super) struct Sources {
    pub layout: Option<String>,
    pub master: Option<String>,
    pub layout_part: Option<String>,
    pub master_part: Option<String>,
}

fn child<'a, 'i>(node: Node<'a, 'i>, namespace: &str, name: &str) -> Option<Node<'a, 'i>> {
    node.children()
        .find(|node| node.has_tag_name((namespace, name)))
}

pub(super) fn marker<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let nv = node.children().find(|node| {
        node.tag_name().namespace() == Some(P)
            && matches!(
                node.tag_name().name(),
                "nvSpPr" | "nvPicPr" | "nvGraphicFramePr" | "nvCxnSpPr"
            )
    })?;
    child(child(nv, P, "nvPr")?, P, "ph")
}

pub(super) fn occupied_index(node: Node<'_, '_>) -> Option<u32> {
    marker(node)?.attribute("idx").unwrap_or("0").parse().ok()
}

pub(super) fn seed_text(shape: Node<'_, '_>) -> bool {
    marker(shape).is_some_and(|ph| match ph.attribute("type").unwrap_or("obj") {
        "title" | "ctrTitle" | "subTitle" | "body" | "obj" | "ftr" | "dt" => {
            child(shape, P, "txBody").is_some()
        }
        _ => false,
    })
}

pub(crate) fn normalized_kind(kind: &str) -> &str {
    match kind {
        "ctrTitle" => "title",
        "subTitle" | "obj" | "pic" | "chart" | "tbl" | "clipArt" | "media" | "dgm" => "body",
        _ => kind,
    }
}

pub(super) fn empty_graphic_index(shape: Node<'_, '_>) -> Option<u32> {
    (shape.has_tag_name((P, "sp"))
        && matches!(
            marker(shape)?.attribute("type"),
            Some("pic" | "chart" | "tbl")
        )
        && !shape.descendants().any(|node| {
            node.has_tag_name((A, "t")) && node.text().is_some_and(|text| !text.is_empty())
        }))
    .then(|| occupied_index(shape))
    .flatten()
}

pub(super) fn graphic_source_index(shape: Node<'_, '_>) -> Option<u32> {
    if shape.has_tag_name((P, "sp")) && marker(shape)?.attribute("type").unwrap_or("obj") == "obj" {
        occupied_index(shape)
    } else {
        empty_graphic_index(shape)
    }
}

pub(super) fn graphic_placeholder(shape: Node<'_, '_>) -> Option<GraphicPlaceholder> {
    let kind = marker(shape)?.attribute("type").unwrap_or("obj").to_owned();
    Some(GraphicPlaceholder {
        index: occupied_index(shape)?,
        kind,
    })
}

pub(super) fn shapes<'a, 'i>(root: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    child(root, P, "cSld")
        .and_then(|common| child(common, P, "spTree"))
        .into_iter()
        .flat_map(|tree| tree.children())
}

fn placeholders<'a, 'i>(root: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    shapes(root).filter(|shape| marker(*shape).is_some())
}

pub(super) fn template_shapes<'a, 'i>(
    root: Node<'a, 'i>,
) -> impl Iterator<Item = (usize, u32, Node<'a, 'i>)> {
    template_shape_nodes(root)
        .filter_map(|(number, shape)| Some((number, occupied_index(shape)?, shape)))
}

pub(super) fn template_shape_nodes<'a, 'i>(
    root: Node<'a, 'i>,
) -> impl Iterator<Item = (usize, Node<'a, 'i>)> {
    shapes(root)
        .filter(|shape| shape.has_tag_name((P, "sp")))
        .enumerate()
        .map(|(i, shape)| (i + 1, shape))
}

pub(super) fn template_placeholders(
    root: Node<'_, '_>,
    master: Option<Node<'_, '_>>,
    theme: &super::table_theme::SlideTheme,
) -> Vec<TemplatePlaceholder> {
    template_shapes(root)
        .filter_map(|(number, index, shape)| {
            let ph = marker(shape)?;
            let kind = ph.attribute("type").unwrap_or("obj");
            let local = frame(shape).map(read_frame).transpose().ok()?;
            let parent =
                master.and_then(|master| master_placeholder(master, normalized_kind(kind)));
            let inherited = parent
                .and_then(frame)
                .and_then(|frame| read_frame(frame).ok())
                .unwrap_or_default();
            let mut resolved = local.unwrap_or(inherited);
            resolved.origin = resolved.origin.or(inherited.origin);
            resolved.extent = resolved.extent.or(inherited.extent);
            let bounds = resolved.bounds();
            Some(TemplatePlaceholder {
                index,
                native_id: native_id(shape)?,
                number,
                kind: kind.into(),
                name: child(shape, P, "nvSpPr")
                    .and_then(|nv| child(nv, P, "cNvPr"))
                    .and_then(|props| props.attribute("name"))
                    .unwrap_or(kind)
                    .into(),
                bounds,
                can_reset: local.is_some() && inherited.bounds().is_some(),
                paint: placeholder_fill(shape, [parent, None], theme),
                resolved,
            })
        })
        .collect()
}

pub(super) fn direct_fill<'a, 'i>(shape: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    super::geometry::paint_node(child(shape, P, "spPr")?)
}

pub(super) fn read_fill(
    node: Node<'_, '_>,
    theme: &super::table_theme::SlideTheme,
) -> Result<FillStyle> {
    if node.has_tag_name((A, "pattFill")) {
        return Ok(FillStyle::Pattern(super::pattern::read(node, theme, None)?));
    }
    Ok(super::geometry::read_paint(Some(node), theme, None, true)?.into())
}

pub(super) fn placeholder_fill<'a, 'i>(
    shape: Node<'a, 'i>,
    parents: [Option<Node<'a, 'i>>; 2],
    theme: &super::table_theme::SlideTheme,
) -> Option<Box<PlaceholderFill>> {
    if !seed_text(shape) || child(shape, P, "spPr").is_none() {
        return None;
    }
    let preset = std::iter::once(shape)
        .chain(parents.into_iter().flatten())
        .filter_map(|shape| child(shape, P, "spPr"))
        .find_map(|props| {
            props
                .children()
                .find(|node| matches!(node.tag_name().name(), "prstGeom" | "custGeom"))
        });
    // Placeholder text uses its own layout. Only paint when the native outline is rectangular.
    if preset.is_some_and(|node| node.attribute("prst") != Some("rect")) {
        return None;
    }
    let direct = direct_fill(shape);
    let local = direct.and_then(|node| read_fill(node, theme).ok());
    let inherited = parents
        .into_iter()
        .flatten()
        .find_map(direct_fill)
        .and_then(|node| read_fill(node, theme).ok());
    let effective = if direct.is_some() {
        local.clone()
    } else {
        inherited.clone()
    };
    let editable = direct.is_none() || local.is_some();
    Some(Box::new(PlaceholderFill {
        local,
        inherited,
        effective,
        editable,
        version: 0,
    }))
}

pub(super) fn patch_fill(
    shape: Node<'_, '_>,
    xml: &str,
    fill: Option<&FillStyle>,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    ensure!(seed_text(shape), "此对象不是可编辑的文字占位符");
    let props = child(shape, P, "spPr").context("缺少占位符图形属性")?;
    let current = super::geometry::paint_node(props);
    if let Some(current) = current {
        ensure!(
            matches!(
                current.tag_name().name(),
                "noFill" | "solidFill" | "gradFill" | "pattFill"
            ),
            "此占位符使用暂不支持的填充"
        );
    }
    let Some(fill) = fill else {
        if let Some(current) = current {
            spans.push((current.range(), String::new()));
        }
        return Ok(());
    };
    let namespace = format!(r#" xmlns:a="{A}""#);
    let markup = super::geometry::fill_xml(fill, &namespace);
    if let Some(current) = current {
        spans.push((current.range(), markup));
    } else if let Some(node) = props.children().find(|node| {
        matches!(
            node.tag_name().name(),
            "ln" | "effectLst" | "effectDag" | "scene3d" | "sp3d" | "extLst"
        )
    }) {
        let at = node.range().start;
        spans.push((at..at, markup));
    } else {
        let range = props.range();
        let raw = &xml[range.clone()];
        if raw.ends_with("/>")
            && let Some((_, replacement)) = spans.iter_mut().find(|(span, _)| *span == range)
        {
            let end = replacement
                .rfind("</")
                .context("缺少占位符图形属性结束标签")?;
            replacement.insert_str(end, &markup);
            return Ok(());
        }
        spans.push(text_span(props, xml, markup)?);
    }
    Ok(())
}

pub(super) fn native_id(shape: Node<'_, '_>) -> Option<u32> {
    child(child(shape, P, "nvSpPr")?, P, "cNvPr")?
        .attribute("id")?
        .parse()
        .ok()
}

fn master_placeholder<'a, 'i>(root: Node<'a, 'i>, base_kind: &str) -> Option<Node<'a, 'i>> {
    placeholders(root).find(|candidate| {
        marker(*candidate)
            .and_then(|ph| ph.attribute("type"))
            .map(normalized_kind)
            == Some(base_kind)
    })
}

pub(super) fn slots<'a, 'i>(
    root: Node<'a, 'i>,
    kind: Option<&'a str>,
) -> impl Iterator<Item = LayoutTextSlot> {
    placeholders(root)
        .filter(move |shape| {
            if let Some(kind) = kind {
                marker(*shape).is_some_and(|ph| ph.attribute("type").unwrap_or("obj") == kind)
            } else {
                seed_text(*shape)
                    || marker(*shape).is_some_and(|ph| ph.attribute("type") == Some("sldNum"))
            }
        })
        .filter_map(move |shape| {
            let ph = marker(shape)?;
            let kind = ph.attribute("type").unwrap_or("obj");
            if matches!(kind, "dt" | "ftr" | "sldNum")
                && child(root, P, "hf")
                    .is_some_and(|fields| matches!(fields.attribute(kind), Some("0" | "false")))
            {
                return None;
            }
            Some(LayoutTextSlot {
                index: occupied_index(shape)?,
                kind: kind.into(),
                orientation: ph.attribute("orient").map(str::to_owned),
                size: ph.attribute("sz").map(str::to_owned),
            })
        })
}

pub(crate) fn graphic_slot_bounds(
    source: &[u8],
    page: &str,
    layout_path: &str,
    index: u32,
    has_local_slot: bool,
) -> Result<[f64; 4]> {
    let mut archive = ZipArchive::new(Cursor::new(source))?;
    let xml = part(&mut archive, page)?;
    let slide = Document::parse(&xml)?;
    let (_, parents) = super::table_theme::SlideTheme::load_for_layout(
        &mut archive,
        page,
        slide.root_element(),
        Some(layout_path.to_owned()),
        String::new(),
    )?;
    let layout = Document::parse(parents.layout.as_deref().context("找不到占位符所用版式")?)?;
    let master = parents.master.as_deref().map(Document::parse).transpose()?;
    let slot = placeholders(layout.root_element())
        .find(|shape| occupied_index(*shape) == Some(index))
        .context("找不到版式图形占位符")?;
    let inherited = Inheritance::resolve(
        slot,
        Some(layout.root_element()),
        master.as_ref().map(Document::root_element),
    )
    .context("无法解析图形占位符继承")?;
    let local = if has_local_slot {
        let shape = placeholders(slide.root_element())
            .find(|shape| graphic_source_index(*shape) == Some(index))
            .context("找不到原生空图形占位符")?;
        frame(shape)
    } else {
        None
    };
    let frames = || local.into_iter().chain(inherited.frames());
    let off = frames()
        .find_map(|frame| child(frame, A, "off"))
        .context("图形占位符缺少坐标")?;
    let ext = frames()
        .find_map(|frame| child(frame, A, "ext"))
        .context("图形占位符缺少尺寸")?;
    Ok([
        attr(off, "x")?,
        attr(off, "y")?,
        attr(ext, "cx")?,
        attr(ext, "cy")?,
    ]
    .map(|value| value / EMU_PER_PIXEL))
}

pub(super) fn markup(spec: &InsertedObject, slot: &LayoutTextSlot) -> String {
    let name = insert::escape(&spec.name());
    let id = spec.number;
    let marker = slot_markup(slot);
    let date = spec
        .placeholder
        .as_ref()
        .and_then(|placeholder| placeholder.date.as_ref());
    let paragraphs = if slot.kind == "sldNum" || date.is_some() {
        let kind = date.map_or_else(|| "slidenum".into(), |date| date.field_type());
        field_paragraph(
            &spec.id(),
            &kind,
            date.map(|date| date.language.as_str()),
            &spec.text,
        )
    } else {
        spec.text
            .split('\n')
            .map(|line| {
                if line.is_empty() {
                    return "<a:p><a:endParaRPr/></a:p>".into();
                }
                format!(
                    r#"<a:p><a:r><a:t xml:space="preserve">{}</a:t></a:r></a:p>"#,
                    insert::escape(line).replace('>', "&gt;")
                )
            })
            .collect::<String>()
    };
    format!(
        r#"<p:sp xmlns:p="{P}" xmlns:a="{A}"><p:nvSpPr><p:cNvPr id="{id}" name="{name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr>{marker}</p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>{paragraphs}</p:txBody></p:sp>"#
    )
}

pub(super) fn field_paragraph(
    owner: &str,
    kind: &str,
    language: Option<&str>,
    text: &str,
) -> String {
    use sha2::{Digest, Sha256};
    let hash = Sha256::digest(owner);
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&hash[..16]);
    let field = uuid::Builder::from_custom_bytes(bytes).into_uuid();
    let language = language
        .filter(|language| !language.is_empty())
        .map(|language| format!(r#"<a:rPr lang="{}"/>"#, insert::escape(language)))
        .unwrap_or_default();
    let cache = insert::escape(text).replace('>', "&gt;");
    format!(
        r#"<a:p><a:fld id="{{{field:X}}}" type="{kind}">{language}<a:t>{cache}</a:t></a:fld></a:p>"#
    )
}

pub(super) fn slot_markup(slot: &LayoutTextSlot) -> String {
    let kind = insert::escape(&slot.kind);
    let index = slot.index;
    let mut attributes = String::new();
    for (key, value) in [("orient", &slot.orientation), ("sz", &slot.size)] {
        if let Some(value) = value {
            attributes.push_str(&format!(" {key}=\"{}\"", insert::escape(value)));
        }
    }
    format!(r#"<p:ph type="{kind}" idx="{index}"{attributes}/>"#)
}

pub(crate) fn picture_frame(
    source: &[u8],
    path: &str,
    index: u32,
) -> Result<Option<PlaceholderFrame>> {
    let mut archive = ZipArchive::new(Cursor::new(source))?;
    let xml = part(&mut archive, path)?;
    let slide = Document::parse(&xml)?;
    let shape = placeholders(slide.root_element())
        .find(|shape| graphic_source_index(*shape) == Some(index))
        .context("找不到原生空图片占位符")?;
    frame(shape).map(read_frame).transpose()
}

pub(crate) fn inserted_shape(
    source: &[u8],
    page: &str,
    spec: &InsertedObject,
    version: u64,
) -> Result<Shape> {
    let placeholder = spec.placeholder.as_ref().context("缺少新增占位符配置")?;
    let mut archive = ZipArchive::new(Cursor::new(source))?;
    let slide = part(&mut archive, page)?;
    let slide = Document::parse(&slide)?;
    let (theme, parents) = super::table_theme::SlideTheme::load_for_layout(
        &mut archive,
        page,
        slide.root_element(),
        Some(placeholder.layout.clone()),
        String::new(),
    )?;
    let layout = Document::parse(parents.layout.as_deref().context("找不到占位符所用版式")?)?;
    let master = parents.master.as_deref().map(Document::parse).transpose()?;
    ensure!(
        slots(
            layout.root_element(),
            placeholder
                .picture
                .is_some()
                .then_some(placeholder.slot.kind.as_str())
        )
        .any(|slot| slot == placeholder.slot),
        "找不到对应的占位符槽位"
    );
    let presentation = part(&mut archive, "ppt/presentation.xml")?;
    let presentation = Document::parse(&presentation)?;
    let markup = markup(spec, &placeholder.slot);
    let document = Document::parse(&markup)?;
    let root = document.root_element();
    let inherited = Inheritance::resolve(
        root,
        Some(layout.root_element()),
        master.as_ref().map(Document::root_element),
    )
    .context("无法解析占位符继承")?;
    let local = placeholder.picture.and_then(|picture| picture.frame);
    let frames = || inherited.frames();
    let offset = frames()
        .find_map(|frame| child(frame, A, "off"))
        .context("占位符缺少继承坐标")?;
    let extent = frames()
        .find_map(|frame| child(frame, A, "ext"))
        .context("占位符缺少继承尺寸")?;
    let mut shape = spec.model(version);
    shape.textbox = false;
    shape.can_color = false;
    shape.font = "Microsoft YaHei".into();
    shape.color = "#000000".into();
    shape.size = 24.;
    let transform = inherited.frames().next();
    let rotation = transform
        .and_then(|frame| frame.attribute("rot"))
        .unwrap_or("0")
        .parse::<i32>()?;
    shape.rotation = (f64::from(rotation) / 60000.).rem_euclid(360.);
    shape.text_flips = ["flipH", "flipV"].map(|key| {
        matches!(
            transform.and_then(|frame| frame.attribute(key)),
            Some("1" | "true")
        )
    });
    [shape.x, shape.y, shape.w, shape.h] = [
        attr(offset, "x")?,
        attr(offset, "y")?,
        attr(extent, "cx")?,
        attr(extent, "cy")?,
    ]
    .map(|value| value / 9525.);
    shape.placeholder = Some(Placeholder {
        paint: inherited.fill(root, &theme),
        ..inherited.model(root)?
    });
    if let Some(picture) = placeholder.picture {
        shape.set_placeholder_frame(local, version);
        shape.picture.as_mut().context("缺少占位符图片")?.crop = picture.crop.unwrap_or_default();
        shape.touch(version);
        return Ok(shape);
    }
    shape.paragraphs = super::rich_text::read(
        root,
        named(presentation.root(), "defaultTextStyle"),
        &theme,
        true,
        Some(&inherited),
        &[],
    );
    shape.plain_flow = (shape.paragraphs.len() == 1
        && shape.paragraphs[0].runs.len() == 1
        && shape.paragraphs[0].runs[0].editable)
        .then(|| shape.paragraphs.pop().unwrap());
    shape.editable = shape.plain_flow.is_some()
        || shape
            .paragraphs
            .iter()
            .flat_map(|p| &p.runs)
            .any(|run| run.editable);
    if !shape.paragraphs.is_empty() {
        shape.refresh_text();
    }
    shape.touch(version);
    Ok(shape)
}

pub(super) fn frame<'a, 'i>(shape: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    child(child(shape, P, "spPr")?, A, "xfrm")
}

pub(super) fn read_frame(node: Node<'_, '_>) -> Result<PlaceholderFrame> {
    let pair = |element, x, y| -> Result<Option<[i64; 2]>> {
        let Some(element) = child(node, A, element) else {
            return Ok(None);
        };
        Ok(Some([
            element.attribute(x).context("缺少占位符坐标")?.parse()?,
            element.attribute(y).context("缺少占位符坐标")?.parse()?,
        ]))
    };
    Ok(PlaceholderFrame {
        origin: pair("off", "x", "y")?,
        extent: pair("ext", "cx", "cy")?,
        rotation: node.attribute("rot").map(str::parse).transpose()?,
        flips: ["flipH", "flipV"].map(|attr| matches!(node.attribute(attr), Some("1" | "true"))),
    })
}

pub(super) fn patch_frame(
    shape: Node<'_, '_>,
    xml: &str,
    value: &str,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    ensure!(marker(shape).is_some(), "目标不是占位符");
    let next = PlaceholderFrame::decode(value)?;
    patch_transform(shape, xml, next, spans)
}

pub(super) fn patch_transform(
    shape: Node<'_, '_>,
    xml: &str,
    next: Option<PlaceholderFrame>,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let props = child(shape, P, "spPr").context("占位符缺少形状属性")?;
    let existing = frame(shape);
    let Some(next) = next else {
        if let Some(existing) = existing {
            spans.push((existing.range(), String::new()));
        }
        return Ok(());
    };
    let markup = frame_markup(next);
    let span = if let Some(existing) = existing {
        (existing.range(), markup)
    } else if let Some(first) = props.first_element_child() {
        let at = first.range().start;
        (at..at, markup)
    } else {
        text_span(props, xml, markup)?
    };
    spans.push(span);
    Ok(())
}

pub(super) fn frame_markup(next: PlaceholderFrame) -> String {
    let mut attrs = next
        .rotation
        .map_or_else(String::new, |rotation| format!(" rot=\"{rotation}\""));
    for (attribute, flipped) in ["flipH", "flipV"].into_iter().zip(next.flips) {
        if flipped {
            attrs.push_str(&format!(" {attribute}=\"1\""));
        }
    }
    let mut inner = String::new();
    if let Some([x, y]) = next.origin {
        inner.push_str(&format!(r#"<a:off x="{x}" y="{y}"/>"#));
    }
    if let Some([width, height]) = next.extent {
        inner.push_str(&format!(r#"<a:ext cx="{width}" cy="{height}"/>"#));
    }
    format!(r#"<a:xfrm xmlns:a="{A}"{attrs}>{inner}</a:xfrm>"#)
}

pub(super) struct Inheritance<'a, 'i> {
    pub kind: &'a str,
    pub index: u32,
    pub layout: Option<Node<'a, 'i>>,
    pub master: Option<Node<'a, 'i>>,
    text_styles: Option<Node<'a, 'i>>,
}

impl<'a, 'i> Inheritance<'a, 'i> {
    pub fn resolve(
        shape: Node<'a, 'i>,
        layout: Option<Node<'a, 'i>>,
        master: Option<Node<'a, 'i>>,
    ) -> Option<Self> {
        let ph = marker(shape)?;
        let index = occupied_index(shape)?;
        let matched = layout.and_then(|root| {
            placeholders(root).find(|candidate| occupied_index(*candidate) == Some(index))
        });
        let kind = ph
            .attribute("type")
            .or_else(|| matched.and_then(marker).and_then(|ph| ph.attribute("type")))
            .unwrap_or("obj");
        let base_kind = normalized_kind(kind);
        let base = matched
            .and(master)
            .and_then(|root| master_placeholder(root, base_kind));
        let style = match base_kind {
            "title" => "titleStyle",
            "body" => "bodyStyle",
            _ => "otherStyle",
        };
        let text_styles = master
            .and_then(|root| child(root, P, "txStyles"))
            .and_then(|root| child(root, P, style));
        Some(Self {
            kind,
            index,
            layout: matched,
            master: base,
            text_styles,
        })
    }

    pub fn frames(&self) -> impl Iterator<Item = Node<'a, 'i>> {
        [self.layout, self.master]
            .into_iter()
            .flatten()
            .filter_map(frame)
    }

    pub fn model(&self, shape: Node<'a, 'i>) -> Result<Placeholder> {
        let local = frame(shape).map(read_frame).transpose()?;
        let mut parents = self.frames().map(read_frame);
        let mut layout = parents.next().transpose()?.unwrap_or_default();
        for parent in parents {
            let parent = parent?;
            layout.origin = layout.origin.or(parent.origin);
            layout.extent = layout.extent.or(parent.extent);
        }
        let layout_frame = (layout.origin.is_some() && layout.extent.is_some()).then_some(layout);
        let local_body = Self::body_properties(shape);
        let local_anchor = local_body.and_then(|body| body.attribute("anchor"));
        let local_orientation = local_body.and_then(|body| body.attribute("vert"));
        let inherited = super::geometry::text_body_from(
            [self.layout, self.master]
                .into_iter()
                .flatten()
                .filter_map(Self::body_properties),
        );
        Ok(Placeholder {
            kind: self.kind.into(),
            index: self.index,
            text_body: self.text_body(shape),
            paint: None,
            can_edit_text_anchor: local_body.is_some()
                && local_anchor.is_none_or(|anchor| TextBodyAnchor::parse(anchor).is_ok()),
            local_text_anchor: local_anchor.and_then(|anchor| TextBodyAnchor::parse(anchor).ok()),
            inherited_text_anchor: inherited.anchor,
            can_edit_text_orientation: local_body.is_some()
                && local_orientation.is_none_or(|value| TextBodyOrientation::parse(value).is_ok()),
            local_text_orientation: local_orientation
                .and_then(|value| TextBodyOrientation::parse(value).ok()),
            inherited_text_orientation: inherited.orientation,
            inherited_text_insets: inherited.insets,
            inherited_text_wrap: inherited.wrap,
            inherited_frame: local
                .is_none_or(|frame| frame.origin.is_none() || frame.extent.is_none()),
            can_reset_frame: local.is_some() && layout_frame.is_some(),
            frame_version: 0,
            frame: local,
            layout_frame,
        })
    }

    pub fn fill(
        &self,
        shape: Node<'a, 'i>,
        theme: &super::table_theme::SlideTheme,
    ) -> Option<Box<PlaceholderFill>> {
        placeholder_fill(shape, [self.layout, self.master], theme)
    }

    pub fn paragraph_styles(&self, level: &str) -> [Option<Node<'a, 'i>>; 6] {
        let list = |shape| child(shape, P, "txBody").and_then(|text| child(text, A, "lstStyle"));
        let layout = self.layout.and_then(list);
        let master = self.master.and_then(list);
        let layers = [layout, master, self.text_styles];
        std::array::from_fn(|i| {
            layers[i / 2].and_then(|node| child(node, A, if i % 2 == 0 { level } else { "defPPr" }))
        })
    }

    fn body_properties(shape: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
        child(shape, P, "txBody").and_then(|text| child(text, A, "bodyPr"))
    }

    pub fn text_body(&self, shape: Node<'a, 'i>) -> ShapeTextBody {
        let inputs = [Some(shape), self.layout, self.master]
            .into_iter()
            .flatten()
            .filter_map(Self::body_properties);
        super::geometry::text_body_from(inputs)
    }
}

#[test]
fn layout_matches_native_placeholder_index_before_type() -> Result<()> {
    let source = format!(
        r#"<p:sp xmlns:p="{P}"><p:nvSpPr><p:nvPr><p:ph type="body" idx="7"/></p:nvPr></p:nvSpPr></p:sp>"#
    );
    let layout = format!(
        r#"<p:sldLayout xmlns:p="{P}" xmlns:a="{A}"><p:cSld><p:spTree>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="4"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="100" y="0"/><a:ext cx="50" cy="50"/></a:xfrm></p:spPr></p:sp>
      <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="7"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="900" y="0"/><a:ext cx="50" cy="50"/></a:xfrm></p:spPr></p:sp>
    </p:spTree></p:cSld></p:sldLayout>"#
    );
    let source = Document::parse(&source)?;
    let layout = Document::parse(&layout)?;
    let resolved =
        Inheritance::resolve(source.root_element(), Some(layout.root_element()), None).unwrap();
    let target = resolved.frames().next().unwrap();
    assert_eq!(child(target, A, "off").unwrap().attribute("x"), Some("900"));
    Ok(())
}

#[test]
fn picture_occupies_its_original_placeholder_slot() -> Result<()> {
    let xml = format!(
        r#"<p:pic xmlns:p="{P}"><p:nvPicPr><p:nvPr><p:ph idx="4"/></p:nvPr></p:nvPicPr></p:pic>"#
    );
    let shape = Document::parse(&xml)?;
    assert_eq!(occupied_index(shape.root_element()), Some(4));
    Ok(())
}

#[test]
fn placeholder_frame_rewrite_preserves_shape_properties() -> Result<()> {
    let xml = format!(
        r#"<p:sp xmlns:p="{P}" xmlns:a="{A}"><p:nvSpPr><p:nvPr><p:ph idx="4"/></p:nvPr></p:nvSpPr><p:spPr><a:solidFill><a:srgbClr val="123456"/></a:solidFill></p:spPr></p:sp>"#
    );
    let replaced = |source: &str, value: String| -> Result<String> {
        let tree = Document::parse(source)?;
        let mut edits = vec![];
        patch_frame(tree.root_element(), source, &value, &mut edits)?;
        let (range, markup) = edits.pop().context("缺少写入范围")?;
        let mut updated = source.to_owned();
        updated.replace_range(range, &markup);
        Ok(updated)
    };
    let override_frame = PlaceholderFrame {
        origin: Some([-200, 60]),
        extent: Some([90, 80]),
        rotation: Some(900_000),
        flips: [true, false],
    };
    let positioned = replaced(&xml, serde_json::to_string(&override_frame)?)?;
    let object = Document::parse(&positioned)?;
    let xfrm = frame(object.root_element()).unwrap();
    assert_eq!(read_frame(xfrm)?, override_frame);
    assert_eq!(
        xfrm.next_sibling_element().unwrap().tag_name().name(),
        "solidFill"
    );
    assert_eq!(replaced(&positioned, "null".into())?, xml);
    Ok(())
}
