use super::layout::related;
use super::*;
use std::collections::BTreeMap;

type Package<'a> = ZipArchive<Cursor<&'a [u8]>>;

pub(super) fn background<'a, 'i>(root: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    root.children()
        .find(|node| node.has_tag_name((insert::P, "cSld")))?
        .children()
        .find(|node| node.has_tag_name((insert::P, "bg")))
}
#[derive(Debug)]
pub(super) enum ResolvedBackground {
    Paint(Paint),
    Picture(BackgroundPicture),
    Pattern(PatternFill),
}

#[derive(Debug, Default)]
pub(super) struct SlideTheme {
    pub palette: Option<(String, ThemePalette)>,
    pub layout: Option<String>,
    pub background: Option<ResolvedBackground>,
    pub background_overlay: Option<BackgroundOverlay>,
    pub background_inner_shadow: Option<BackgroundShadow>,
    pub background_glow: Option<crate::document::BackgroundGlow>,
    pub background_outer_shadow: Option<crate::document::BackgroundOuterShadow>,
    pub background_reflection: Option<crate::document::BackgroundReflection>,
    pub background_edges: BackgroundEdges,
    styles: String,
    matrix: String,
    pub(super) style_images: BTreeMap<String, String>,
    pub(super) matrix_images: BTreeMap<String, String>,
    colors: BTreeMap<String, String>,
    fonts: BTreeMap<&'static str, String>,
    mapping: BTreeMap<String, String>,
}
impl SlideTheme {
    pub fn load(
        z: &mut Package<'_>,
        slide: &str,
        root: Node<'_, '_>,
        with_tables: bool,
    ) -> Result<Self> {
        Self::load_with_sources(z, slide, root, with_tables).map(|(theme, _)| theme)
    }

    pub(super) fn load_with_sources(
        z: &mut Package<'_>,
        slide: &str,
        root: Node<'_, '_>,
        with_tables: bool,
    ) -> Result<(Self, super::placeholder::Sources)> {
        let (styles, style_images) = Self::table_styles(z, with_tables)?;
        let layout = related(z, slide, "slideLayout")?;
        let (mut theme, sources) = Self::load_for_layout(z, slide, root, layout, styles)?;
        theme.style_images = style_images;
        Ok((theme, sources))
    }

    pub(super) fn load_template(
        z: &mut Package<'_>,
        path: &str,
        root: Node<'_, '_>,
        with_tables: bool,
    ) -> Result<(Self, super::placeholder::Sources)> {
        let (styles, style_images) = Self::table_styles(z, with_tables)?;
        let (mut theme, sources) = if root.has_tag_name((insert::P, "sldMaster")) {
            Self::load_parts(z, Some(path), root, None, Some(path.to_owned()), styles)
        } else {
            Self::load_for_layout(z, path, root, Some(path.to_owned()), styles)
        }?;
        theme.style_images = style_images;
        Ok((theme, sources))
    }

    fn table_styles(
        z: &mut Package<'_>,
        with_tables: bool,
    ) -> Result<(String, BTreeMap<String, String>)> {
        let path = if with_tables {
            related(z, "ppt/presentation.xml", "tableStyles")?
        } else {
            None
        };
        let Some(path) = path else {
            return Ok(Default::default());
        };
        let styles = part(z, &path)?;
        let images = if styles.contains("blipFill") {
            super::picture::links(z, &path)?
        } else {
            BTreeMap::new()
        };
        Ok((styles, images))
    }

    pub(super) fn load_for_layout(
        z: &mut Package<'_>,
        page: &str,
        root: Node<'_, '_>,
        layout: Option<String>,
        styles: String,
    ) -> Result<(Self, super::placeholder::Sources)> {
        let master = layout
            .as_deref()
            .map(|path| related(z, path, "slideMaster"))
            .transpose()?
            .flatten();
        Self::load_parts(z, Some(page), root, layout, master, styles)
    }

    pub(super) fn load_for_notes(
        z: &mut Package<'_>,
        root: Node<'_, '_>,
        master: Option<String>,
    ) -> Result<Self> {
        Self::load_parts(z, None, root, None, master, String::new()).map(|(theme, _)| theme)
    }

    fn load_parts(
        z: &mut Package<'_>,
        owner: Option<&str>,
        root: Node<'_, '_>,
        layout: Option<String>,
        master: Option<String>,
        styles: String,
    ) -> Result<(Self, super::placeholder::Sources)> {
        let path = master
            .as_deref()
            .map(|path| related(z, path, "theme"))
            .transpose()?
            .flatten();
        let layout_xml = layout.as_deref().map(|path| part(z, path)).transpose()?;
        let master_xml = master.as_deref().map(|path| part(z, path)).transpose()?;
        let layout_doc = layout_xml.as_deref().map(Document::parse).transpose()?;
        let master_doc = master_xml.as_deref().map(Document::parse).transpose()?;
        let master_map = master_doc
            .as_ref()
            .and_then(|doc| named(doc.root(), "clrMap"));
        let layout_map = layout_doc
            .as_ref()
            .and_then(|doc| named(doc.root(), "overrideClrMapping"));
        let override_map = named(root, "overrideClrMapping");
        let use_master = named(root, "masterClrMapping").is_some();
        let mapping = override_map
            .or(if use_master {
                master_map
            } else {
                layout_map.or(master_map)
            })
            .map(|node| {
                node.attributes()
                    .map(|attr| (attr.name().to_owned(), attr.value().to_owned()))
                    .collect()
            })
            .unwrap_or_default();
        let mut colors = BTreeMap::new();
        let mut fonts = BTreeMap::new();
        let matrix = path
            .as_deref()
            .map(|path| part(z, path))
            .transpose()?
            .unwrap_or_default();
        let mut palette = None;
        if !matrix.is_empty() {
            let doc = Document::parse(&matrix)?;
            palette = path.clone().zip(super::theme::palette(&doc));
            if let Some(scheme) = named(doc.root(), "clrScheme") {
                for n in scheme.children().filter(Node::is_element) {
                    if let Some(val) = n
                        .first_element_child()
                        .and_then(|c| c.attribute("lastClr").or(c.attribute("val")))
                    {
                        colors.insert(n.tag_name().name().to_string(), val.to_string());
                    }
                }
            }
            if let Some((_, palette)) = &palette {
                for (key, _, _, role) in super::theme::FONT_SLOTS {
                    if let Some(font) = palette.fonts.get(key).filter(|font| !font.is_empty()) {
                        fonts.insert(role, font.clone());
                    }
                }
            }
        }
        let matrix_images = match &path {
            Some(path) if matrix.contains("blipFill") => super::picture::links(z, path)?,
            _ => BTreeMap::new(),
        };
        let mut theme = Self {
            palette,
            layout: layout.clone(),
            background: None,
            background_overlay: None,
            background_inner_shadow: None,
            background_glow: None,
            background_outer_shadow: None,
            background_reflection: None,
            background_edges: BackgroundEdges::default(),
            styles,
            matrix,
            style_images: BTreeMap::new(),
            matrix_images,
            colors,
            fonts,
            mapping,
        };
        let selected_background = background(root)
            .map(|node| (owner, node))
            .or_else(|| {
                layout_doc
                    .as_ref()
                    .and_then(|doc| background(doc.root_element()))
                    .map(|node| (theme.layout.as_deref(), node))
            })
            .or_else(|| {
                master_doc
                    .as_ref()
                    .and_then(|doc| background(doc.root_element()))
                    .map(|node| (master.as_deref(), node))
            });
        if let Some((owner, node)) = selected_background {
            theme.background = theme.background_fill(z, owner, path.as_deref(), node);
            if let Some(list) = super::background_effect::preview(node) {
                theme.background_overlay = super::background_effect::read_overlay(list, &theme);
                theme.background_inner_shadow =
                    super::background_effect::inner_shadow(list, &theme);
                theme.background_glow = super::background_effect::glow(list, &theme);
                theme.background_outer_shadow =
                    super::background_effect::outer_shadow(list, &theme)
                        .map(|shadow| shadow.rendered());
                theme.background_reflection = super::background_effect::reflection(list);
                theme.background_edges = super::background_effect::edges(list);
            }
        }
        Ok((
            theme,
            super::placeholder::Sources {
                layout: layout_xml,
                master: master_xml,
                layout_part: layout,
                master_part: master,
            },
        ))
    }

    fn background_fill(
        &self,
        z: &mut Package<'_>,
        owner: Option<&str>,
        theme_part: Option<&str>,
        node: Node<'_, '_>,
    ) -> Option<ResolvedBackground> {
        if let Some(properties) = node
            .children()
            .find(|child| child.has_tag_name((insert::P, "bgPr")))
        {
            return self.read_background_fill(
                z,
                owner,
                super::geometry::paint_node(properties)?,
                None,
            );
        }
        let reference = node
            .children()
            .find(|child| child.has_tag_name((insert::P, "bgRef")))?;
        let index = reference.attribute("idx")?.parse::<usize>().ok()?;
        let (list, offset) = match index {
            0 | 1000 => return None,
            1..=999 => ("fillStyleLst", index - 1),
            _ => ("bgFillStyleLst", index - 1001),
        };
        let matrix = self.format().ok()??;
        let style = named(matrix.root(), list)?
            .children()
            .filter(Node::is_element)
            .nth(offset)?;
        self.read_background_fill(z, theme_part, style, Some(reference))
    }
    fn read_background_fill(
        &self,
        z: &mut Package<'_>,
        owner: Option<&str>,
        fill: Node<'_, '_>,
        reference: Option<Node<'_, '_>>,
    ) -> Option<ResolvedBackground> {
        if fill.has_tag_name("blipFill") {
            return super::picture::background(z, owner?, fill, Some(self), reference)
                .ok()
                .map(ResolvedBackground::Picture);
        }
        if fill.has_tag_name("pattFill") {
            return super::pattern::read(fill, self, reference)
                .ok()
                .map(ResolvedBackground::Pattern);
        }
        super::geometry::paint(Some(fill), self, reference)
            .ok()
            .map(ResolvedBackground::Paint)
    }
    pub fn styles(&self) -> Result<Option<Document<'_>>> {
        if self.styles.is_empty() {
            Ok(None)
        } else {
            Ok(Some(Document::parse(&self.styles)?))
        }
    }
    pub fn format(&self) -> Result<Option<Document<'_>>> {
        if self.matrix.is_empty() {
            Ok(None)
        } else {
            Ok(Some(Document::parse(&self.matrix)?))
        }
    }
    pub fn color(&self, parent: Node<'_, '_>) -> Option<String> {
        self.paint(parent, None).ok()?.color
    }
    pub fn latin_font<'a>(&'a self, face: &'a str) -> Option<&'a str> {
        if face.is_empty() {
            None
        } else if face.starts_with('+') {
            self.fonts.get(face).map(String::as_str)
        } else {
            Some(face)
        }
    }
    pub fn paint(&self, parent: Node<'_, '_>, placeholder: Option<&Paint>) -> Result<Paint> {
        let node = parent
            .children()
            .filter(Node::is_element)
            .find(|n| matches!(n.tag_name().name(), "srgbClr" | "schemeClr" | "sysClr"))
            .context("缺少支持的颜色")?;
        self.paint_color(node, placeholder)
    }

    pub(super) fn paint_color(
        &self,
        node: Node<'_, '_>,
        placeholder: Option<&Paint>,
    ) -> Result<Paint> {
        let name = node.attribute("val").context("缺少颜色标识")?;
        let mut paint = match node.tag_name().name() {
            "schemeClr" if name == "phClr" => placeholder.context("找不到主题占位颜色")?.clone(),
            "schemeClr" => Paint {
                binding: Some(PaintBinding::Scheme {
                    name: name.into(),
                    tones: Vec::new(),
                }),
                ..Paint::default()
            },
            "sysClr" => Paint {
                color: node.attribute("lastClr").map(|color| format!("#{color}")),
                ..Paint::default()
            },
            "srgbClr" => Paint {
                color: Some(format!("#{name}")),
                ..Paint::default()
            },
            _ => bail!("不支持此颜色模型"),
        };
        let mut tones = Vec::new();
        for op in node.children().filter(Node::is_element) {
            let value: u32 = op.attribute("val").context("缺少颜色调整值")?.parse()?;
            ensure!(value <= 100000, "无效的颜色调整值");
            match op.tag_name().name() {
                "alpha" => paint.opacity = f64::from(value) / 100000.,
                "tint" => tones.push(Tone::Tint(value)),
                "shade" => tones.push(Tone::Shade(value)),
                _ => bail!("暂未支持此主题颜色变换"),
            }
        }
        let raw = if let Some(PaintBinding::Scheme {
            name,
            tones: inherited,
        }) = &mut paint.binding
        {
            inherited.append(&mut tones);
            tones = inherited.clone();
            paint.color = Some(self.scheme_color(name, &tones)?);
            return Ok(paint);
        } else {
            paint
                .color
                .as_deref()
                .and_then(|color| color.strip_prefix('#'))
                .context("缺少颜色值")?
        };
        paint.color = Some(shade_color(raw, &tones)?);
        Ok(paint)
    }
    pub(super) fn scheme_color(&self, name: &str, tones: &[Tone]) -> Result<String> {
        let alias = self
            .mapping
            .get(name)
            .map(String::as_str)
            .unwrap_or(match name {
                "bg1" => "lt1",
                "bg2" => "lt2",
                "tx1" => "dk1",
                "tx2" => "dk2",
                _ => name,
            });
        shade_color(self.colors.get(alias).context("主题颜色不存在")?, tones)
    }
}
fn shade_color(raw: &str, tones: &[Tone]) -> Result<String> {
    if raw.len() != 6 || !raw.bytes().all(|c| c.is_ascii_hexdigit()) {
        bail!("无效颜色");
    }
    if tones.is_empty() {
        return Ok(format!("#{}", raw.to_ascii_uppercase()));
    }
    let mut channels = [0.; 3];
    for (i, ch) in channels.iter_mut().enumerate() {
        let s = u8::from_str_radix(&raw[i * 2..i * 2 + 2], 16)? as f64 / 255.;
        *ch = if s <= 0.04045 {
            s / 12.92
        } else {
            ((s + 0.055) / 1.055).powf(2.4)
        };
    }
    for op in tones {
        for ch in &mut channels {
            match op {
                Tone::Tint(percent) => *ch = 1. - (1. - *ch) * (f64::from(*percent) / 100000.),
                Tone::Shade(percent) => *ch *= f64::from(*percent) / 100000.,
            }
        }
    }
    let [r, g, b] = channels.map(|v| {
        ((if v <= 0.0031308 {
            12.92 * v
        } else {
            1.055 * v.powf(1. / 2.4) - 0.055
        }) * 255.)
            .round() as u8
    });
    Ok(format!("#{r:02X}{g:02X}{b:02X}"))
}
pub(super) fn regions<'a, 'b>(
    style: Option<Node<'a, 'b>>,
    props: Option<Node<'_, '_>>,
    r: usize,
    c: usize,
    rows: usize,
    cols: usize,
) -> Vec<Node<'a, 'b>> {
    let enabled = |k: &str| props.is_some_and(|p| matches!(p.attribute(k), Some("true" | "1")));
    let first_r = enabled("firstRow");
    let first_c = enabled("firstCol");
    let last_r = enabled("lastRow") && r + 1 == rows;
    let last_c = enabled("lastCol") && c + 1 == cols;
    let mut keys = vec!["wholeTbl"];
    if enabled("bandRow") && !(first_r && r == 0) && !last_r {
        keys.push(if (r - usize::from(first_r)) % 2 == 0 {
            "band1H"
        } else {
            "band2H"
        });
    }
    if enabled("bandCol") && !(first_c && c == 0) && !last_c {
        keys.push(if (c - usize::from(first_c)) % 2 == 0 {
            "band1V"
        } else {
            "band2V"
        });
    }
    if first_c && c == 0 {
        keys.push("firstCol")
    }
    if last_c {
        keys.push("lastCol")
    }
    if first_r && r == 0 {
        keys.push("firstRow")
    }
    if last_r {
        keys.push("lastRow")
    }
    match (first_r && r == 0, last_r, first_c && c == 0, last_c) {
        (true, _, true, _) => keys.push("nwCell"),
        (true, _, _, true) => keys.push("neCell"),
        (_, true, true, _) => keys.push("swCell"),
        (_, true, _, true) => keys.push("seCell"),
        _ => {}
    }
    keys.into_iter()
        .rev()
        .filter_map(|k| {
            style?
                .children()
                .find(|n| n.is_element() && n.tag_name().name() == k)
        })
        .collect()
}
