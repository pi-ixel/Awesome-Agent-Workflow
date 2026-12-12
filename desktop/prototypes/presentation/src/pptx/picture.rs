use super::*;

#[cfg(windows)]
mod metafile;
use std::{borrow::Cow, collections::BTreeMap, ops::Range};

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const A14: &str = "http://schemas.microsoft.com/office/drawing/2010/main";
const ASVG: &str = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";
const SVG: &str = "http://www.w3.org/2000/svg";
const SVG_MIME: &str = "image/svg+xml";
const EDGES: [&str; 4] = ["l", "t", "r", "b"];

pub(super) fn links(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    slide: &str,
) -> Result<BTreeMap<String, String>> {
    let (folder, filename) = slide.rsplit_once('/').context("无效的幻灯片部件名")?;
    let path = format!("{folder}/_rels/{filename}.rels");
    let mut links = BTreeMap::new();
    if z.index_for_name(&path).is_none() {
        return Ok(links);
    }
    let xml = part(z, &path)?;
    let doc = Document::parse(&xml)?;
    for node in doc.root_element().children().filter(Node::is_element) {
        if node.attribute("TargetMode") == Some("External")
            || node
                .attribute("Type")
                .and_then(|kind| kind.rsplit('/').next())
                != Some("image")
        {
            continue;
        }
        let id = node.attribute("Id").context("图片关系缺少 ID")?;
        let target = remove::target(slide, node.attribute("Target").context("图片关系缺少目标")?)?;
        ensure!(
            links.insert(id.into(), target).is_none(),
            "图片关系 ID 重复"
        );
    }
    Ok(links)
}
pub(super) type BulletPictures<'a, 'i> = [(Node<'a, 'i>, BTreeMap<String, String>)];

pub(super) fn bullet_references<'a, 'i: 'a>(root: Node<'a, 'i>) -> impl Iterator<Item = &'a str> {
    root.descendants()
        .filter(|node| node.has_tag_name((A, "buBlip")))
        .filter_map(|node| {
            node.children()
                .find(|child| child.has_tag_name((A, "blip")))
        })
        .filter_map(|blip| blip.attribute((R, "embed")))
}

pub(super) fn bullet_links(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    owner: &str,
    root: Node<'_, '_>,
    assets: &mut BTreeMap<String, Picture>,
) -> Result<BTreeMap<String, String>> {
    let bullets = root
        .descendants()
        .filter(|node| node.has_tag_name((A, "buBlip")))
        .filter_map(|node| {
            node.children()
                .find(|child| child.has_tag_name((A, "blip")))
        });
    let mut bullets = bullets.peekable();
    if bullets.peek().is_none() {
        return Ok(BTreeMap::new());
    }
    let links = links(z, owner)?;
    Ok(bullets
        .filter_map(|blip| {
            let id = blip.attribute((R, "embed"))?;
            let raster = reference_part(blip, &links).filter(|part| mime(part).is_some());
            let part = svg_part(blip, &links).or(raster)?;
            let mut picture = Picture::new(part.to_owned(), 0);
            picture.fallback_part = raster.filter(|path| *path != part).map(str::to_owned);
            let asset = picture.asset.clone();
            assets.entry(asset.clone()).or_insert(picture);
            Some((id.to_owned(), asset))
        })
        .collect())
}

pub(super) fn read(
    sp: Node<'_, '_>,
    transform: Option<Node<'_, '_>>,
    links: &BTreeMap<String, String>,
    theme: &super::table_theme::SlideTheme,
) -> Result<Picture> {
    let fill = named(sp, "blipFill").context("找不到图片填充")?;
    let blip = named(fill, "blip").context("找不到图片引用")?;
    let raster = reference_part(blip, links).filter(|part| mime(part).is_some());
    let vector = svg_part(blip, links);
    let part = vector.or(raster).context("图片编码或关系暂不支持预览")?;
    ensure!(named(sp, "custGeom").is_none(), "暂不支持此图片轮廓");
    let mask = named(sp, "prstGeom")
        .and_then(|preset| preset.attribute("prst").map(|name| (preset, name)))
        .filter(|(_, name)| *name != "rect")
        .map(|(preset, name)| {
            let kind = GeometryKind::closed_preset(name)
                .with_context(|| format!("暂未支持的图片轮廓：{name}"))?;
            super::geometry::preset_outline(preset, kind)
        })
        .transpose()?;
    let crop = relative_rect(named(fill, "srcRect"))?;
    let transform = transform.context("缺少图片变换")?;
    let outline = named(sp, "spPr")
        .and_then(|properties| properties.children().find(|node| node.has_tag_name((A, "ln"))))
        .and_then(|node| super::geometry::read_stroke(
            [Some(node), None], theme, None, GeometryKind::Rect, false,
        ).ok());
    Ok(Picture {
        mask,
        outline,
        fallback_part: raster
            .filter(|fallback| *fallback != part)
            .map(str::to_owned),
        crop,
        tile: named(fill, "tile").map(read_tile).transpose()?,
        appearance: read_appearance(fill, blip, Some(theme))?,
        flip_h: matches!(transform.attribute("flipH"), Some("1" | "true")),
        flip_v: matches!(transform.attribute("flipV"), Some("1" | "true")),
        ..Picture::new(part.to_owned(), 0)
    })
}

pub(super) fn shape_appearance(
    shape: Node<'_, '_>,
    theme: Option<&super::table_theme::SlideTheme>,
) -> Option<PictureAppearance> {
    let fill = named(shape, "blipFill")?;
    if named(fill, "tile").is_some() {
        return None;
    }
    read_picture_appearance(shape, theme).ok()
}

pub(super) fn read_picture_appearance(
    shape: Node<'_, '_>,
    theme: Option<&super::table_theme::SlideTheme>,
) -> Result<PictureAppearance> {
    let fill = named(shape, "blipFill").context("找不到图片填充")?;
    read_appearance(fill, named(fill, "blip").context("找不到图片引用")?, theme)
}

fn read_appearance(
    fill: Node<'_, '_>,
    blip: Node<'_, '_>,
    theme: Option<&super::table_theme::SlideTheme>,
) -> Result<PictureAppearance> {
    let luminance = luminance_effects(blip).last();
    Ok(PictureAppearance {
        stretch_inset: relative_rect(named(fill, "fillRect"))?,
        image_opacity: alpha_modulation(blip).map_or(Ok(100000), fixed_opacity)?,
        grayscale: grayscale_effects(blip).next().is_some(),
        bilevel_threshold: picture_bilevel_effects(blip)
            .last()
            .map(read_bilevel_threshold)
            .transpose()?,
        duotone: duotone_effects(blip).last().and_then(|effect| {
            let fallback = super::table_theme::SlideTheme::default();
            read_duotone(effect, theme.unwrap_or(&fallback), None).ok()
        }),
        brightness: luminance_value(luminance, "bright")?,
        contrast: luminance_value(luminance, "contrast")?,
    })
}

pub(super) fn luminance(blip: Node<'_, '_>) -> Result<[i32; 2]> {
    let effect = luminance_effects(blip).last();
    Ok([
        luminance_value(effect, "bright")?,
        luminance_value(effect, "contrast")?,
    ])
}

fn luminance_effects<'a, 'i>(blip: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    blip.children().filter(|node| node.has_tag_name((A, "lum")))
}

fn luminance_value(effect: Option<Node<'_, '_>>, key: &str) -> Result<i32> {
    let value = effect.and_then(|node| node.attribute(key)).unwrap_or("0");
    if let Some(magnitude) = value.strip_prefix('-') {
        Ok(-(fixed_percentage(magnitude)? as i32))
    } else {
        Ok(fixed_percentage(value)? as i32)
    }
}

fn duotone_effects<'a, 'i>(blip: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    blip.children()
        .filter(|node| node.has_tag_name((A, "duotone")))
}

fn read_duotone(
    effect: Node<'_, '_>,
    theme: &super::table_theme::SlideTheme,
    reference: Option<Node<'_, '_>>,
) -> Result<[Paint; 2]> {
    let mut colors = effect.children().filter(Node::is_element);
    let mut color = || -> Result<Paint> {
        let node = colors.next().context("双色效果缺少颜色")?;
        let inherited = if node.attribute("val") == Some("phClr") {
            Some(theme.paint(reference.context("缺少主题颜色引用")?, None)?)
        } else {
            None
        };
        theme.paint_color(node, inherited.as_ref())
    };
    let endpoints = [color()?, color()?];
    ensure!(colors.next().is_none(), "双色效果需要两个颜色");
    Ok(endpoints)
}

fn grayscale_effects<'a, 'i>(blip: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    blip.children()
        .filter(|node| node.has_tag_name((A, "grayscl")))
}

fn picture_bilevel_effects<'a, 'i>(blip: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    blip.children()
        .filter(|node| node.has_tag_name((A, "biLevel")))
}

fn read_bilevel_threshold(effect: Node<'_, '_>) -> Result<u32> {
    fixed_percentage(effect.attribute("thresh").context("缺少黑白阈值")?).context("无效的黑白阈值")
}

fn read_transparent_color(effect: Node<'_, '_>) -> Result<String> {
    ensure!(
        matches!(effect.attribute("useA"), None | Some("1" | "true")),
        "背景透明色需要匹配源透明度"
    );
    let color = |tag, expected_alpha| -> Result<String> {
        let rgb = named(effect, tag)
            .and_then(|endpoint| endpoint.first_element_child())
            .filter(|color| color.has_tag_name((A, "srgbClr")))
            .context("背景透明色须为六位 RGB")?;
        let mut children = rgb.children().filter(Node::is_element);
        let alpha = if let Some(alpha) = children.next() {
            ensure!(
                alpha.has_tag_name((A, "alpha")) && children.next().is_none(),
                "不支持透明色转换"
            );
            fixed_percentage(alpha.attribute("val").context("背景透明色缺少透明度")?)?
        } else {
            100000
        };
        ensure!(
            alpha == expected_alpha,
            "背景透明色仅支持去除不透明的源颜色"
        );
        super::theme::color(rgb.attribute("val").unwrap_or_default())
            .context("背景透明色须为六位 RGB")
    };
    let from = color("clrFrom", 100000)?;
    ensure!(from == color("clrTo", 0)?, "不支持用背景透明色替换 RGB");
    Ok(from)
}

#[test]
fn background_transparent_color_round_trips_the_powerpoint_key() -> Result<()> {
    let wrap = |inner: &str| format!(r#"<root xmlns:a="{A}" xmlns:r="{R}">{inner}</root>"#);
    let markup = r#"<a:blipFill><a:blip r:embed="image"><a:clrChange><a:clrFrom><a:srgbClr val="FF0000"/></a:clrFrom><a:clrTo><a:srgbClr val="FF0000"><a:alpha val="0"/></a:srgbClr></a:clrTo></a:clrChange><a:alphaModFix amt="80000"/></a:blip><a:stretch><a:fillRect/></a:stretch></a:blipFill>"#;
    let relationships = BTreeMap::from([("image".into(), "ppt/media/image.png".into())]);
    let parse = |markup: &str| {
        fill_picture(
            Document::parse(&wrap(markup))?
                .root_element()
                .first_element_child()
                .unwrap(),
            &relationships,
            None,
            None,
        )
    };
    let picture = parse(markup)?;
    assert_eq!(picture.transparent_color.as_deref(), Some("#FF0000"));
    assert_eq!(picture.opacity, 80000);
    assert_eq!(parse(&background_xml(&picture, "image"))?, picture);
    assert!(parse(&markup.replace("<a:clrChange>", r#"<a:clrChange useA="0">"#)).is_err());
    Ok(())
}

fn alpha_modulation<'a, 'i>(blip: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    blip.children()
        .rfind(|node| node.has_tag_name((A, "alphaModFix")))
}

fn reference_part<'a>(node: Node<'_, '_>, links: &'a BTreeMap<String, String>) -> Option<&'a str> {
    links.get(node.attribute((R, "embed"))?).map(String::as_str)
}

fn svg_part<'a>(node: Node<'_, '_>, links: &'a BTreeMap<String, String>) -> Option<&'a str> {
    node.descendants()
        .filter(|child| child.has_tag_name((ASVG, "svgBlip")))
        .filter_map(|child| reference_part(child, links))
        .find(|path| mime(path) == Some(SVG_MIME))
}

fn embedded<'a, 'b, 'c>(
    fill: Node<'a, 'b>,
    links: &'c BTreeMap<String, String>,
) -> Result<(&'c str, Node<'a, 'b>)> {
    let blip = named(fill, "blip").context("找不到图片引用")?;
    let part = reference_part(blip, links)
        .filter(|part| mime(part).is_some())
        .or_else(|| svg_part(blip, links))
        .context("图片编码或关系暂不支持预览")?;
    Ok((part, blip))
}

pub(super) fn relative_rect(rect: Option<Node<'_, '_>>) -> Result<[i32; 4]> {
    let mut crop = [0; 4];
    if let Some(rect) = rect {
        for (value, side) in crop.iter_mut().zip(EDGES) {
            let raw = rect.attribute(side).unwrap_or("0");
            *value = if let Some(decimal) = raw.strip_suffix('%') {
                let percentage = decimal.parse::<f64>()?;
                ensure!(
                    percentage.is_finite() && percentage.abs() < 100.,
                    "图片裁切超出范围"
                );
                (percentage * 1000.).round() as i32
            } else {
                raw.parse()?
            };
        }
    }
    Picture::validate_crop(crop)
}

pub(super) fn background(
    z: &mut ZipArchive<Cursor<&[u8]>>,
    owner: &str,
    fill: Node<'_, '_>,
    theme: Option<&super::table_theme::SlideTheme>,
    reference: Option<Node<'_, '_>>,
) -> Result<BackgroundPicture> {
    let relationships = links(z, owner)?;
    fill_picture(fill, &relationships, theme, reference)
}

pub(super) fn fill_picture(
    fill: Node<'_, '_>,
    relationships: &BTreeMap<String, String>,
    theme: Option<&super::table_theme::SlideTheme>,
    reference: Option<Node<'_, '_>>,
) -> Result<BackgroundPicture> {
    let (part, blip) = embedded(fill, relationships)?;
    let crop = relative_rect(named(fill, "srcRect"))?;
    let inset = relative_rect(named(fill, "fillRect"))?;
    let tile = named(fill, "tile").map(read_tile).transpose()?;
    let dpi = fill.attribute("dpi").map(str::parse).transpose()?;
    let rotate_with_shape = fill
        .attribute("rotWithShape")
        .map(|value| match value {
            "1" | "true" => Ok(true),
            "0" | "false" => Ok(false),
            _ => anyhow::bail!("图片填充的旋转方向无效"),
        })
        .transpose()?;
    let local_dpi = blip
        .descendants()
        .find(|node| node.has_tag_name((A14, "useLocalDpi")))
        .and_then(|node| match node.attribute("val") {
            Some("0" | "false") => Some(false),
            Some("1" | "true") => Some(true),
            _ => None,
        });
    let mut opacity = 100000;
    let mut alpha_replacement = None;
    let mut opacity_before_replacement = None;
    let mut transparent_color = None;
    let mut replacement_color = None;
    let mut grayscale = false;
    let mut duotone = None;
    let mut grayscale_after_duotone = false;
    let mut bilevel_threshold = None;
    let mut bilevel_before_duotone = false;
    let mut luminance = None;
    for effect in blip.children().filter(Node::is_element) {
        if replacement_color.is_some() {
            ensure!(
                matches!(effect.tag_name().name(), "alphaModFix" | "extLst"),
                "暂不支持替换颜色之后的图片色彩效果"
            );
        }
        match effect.tag_name().name() {
            "alphaModFix" => {
                opacity = fixed_opacity(effect)?;
            }
            "alphaRepl" if effect.has_tag_name((A, "alphaRepl")) => {
                ensure!(
                    alpha_replacement.is_none()
                        && !grayscale
                        && duotone.is_none()
                        && bilevel_threshold.is_none()
                        && luminance.is_none(),
                    "暂不支持图片颜色调整之后的透明度替换"
                );
                let amount = effect.attribute("a").context("缺少图片替换不透明度")?;
                alpha_replacement = Some(fixed_percentage(amount)?);
                opacity_before_replacement = (opacity != 100000).then_some(opacity);
                opacity = 100000;
            }
            "clrChange" if effect.has_tag_name((A, "clrChange")) => {
                ensure!(
                    transparent_color.is_none()
                        && opacity == 100000
                        && alpha_replacement.is_none()
                        && !grayscale
                        && duotone.is_none()
                        && bilevel_threshold.is_none()
                        && luminance.is_none(),
                    "背景透明色须在其他图片效果之前应用"
                );
                transparent_color = Some(read_transparent_color(effect)?);
            }
            "clrRepl" if effect.has_tag_name((A, "clrRepl")) => {
                let fallback = table_theme::SlideTheme::default();
                replacement_color = Some(geometry::solid_paint(
                    effect,
                    theme.unwrap_or(&fallback),
                    reference,
                )?);
            }
            "grayscl" if effect.has_tag_name((A, "grayscl")) => {
                grayscale = true;
                grayscale_after_duotone = duotone.is_some();
            }
            "duotone" if effect.has_tag_name((A, "duotone")) => {
                ensure!(duotone.is_none(), "暂不支持多个双色效果");
                let theme = theme.context("双色图片背景缺少颜色上下文")?;
                duotone = Some(read_duotone(effect, theme, reference)?);
                bilevel_before_duotone = bilevel_threshold.is_some();
            }
            "biLevel" if effect.has_tag_name((A, "biLevel")) => {
                ensure!(bilevel_threshold.is_none(), "暂不支持多个黑白阈值效果");
                bilevel_threshold = Some(read_bilevel_threshold(effect)?);
            }
            "lum" if effect.has_tag_name((A, "lum")) => {
                luminance = Some(effect);
            }
            "extLst" => {}
            _ => bail!("暂不支持图片背景中的此效果"),
        }
    }
    Ok(BackgroundPicture {
        part: part.to_owned(),
        crop,
        inset,
        opacity,
        rotate_with_shape,
        alpha_replacement,
        opacity_before_replacement,
        transparent_color,
        replacement_color,
        brightness: luminance_value(luminance, "bright")?,
        contrast: luminance_value(luminance, "contrast")?,
        grayscale,
        duotone,
        grayscale_after_duotone,
        bilevel_threshold,
        bilevel_before_duotone,
        tile,
        dpi,
        local_dpi,
    })
}

fn fixed_opacity(effect: Node<'_, '_>) -> Result<u32> {
    fixed_percentage(effect.attribute("amt").unwrap_or("100000")).context("图片不透明度无效")
}

#[test]
fn background_picture_alpha_replacement_preserves_modulation_order() -> Result<()> {
    let wrap = |effects| {
        format!(
            r#"<a:blipFill xmlns:a="{A}" xmlns:r="{R}"><a:blip r:embed="image">{effects}</a:blip><a:stretch><a:fillRect/></a:stretch></a:blipFill>"#,
        )
    };
    let effects =
        r#"<a:alphaModFix amt="60000"/><a:alphaRepl a="40%"/><a:alphaModFix amt="70000"/>"#;
    let markup = wrap(effects);
    let doc = Document::parse(&markup)?;
    let relationships = BTreeMap::from([("image".to_owned(), "ppt/media/image1.png".to_owned())]);
    let picture = fill_picture(doc.root_element(), &relationships, None, None)?;
    assert_eq!(picture.alpha_replacement, Some(40000));
    assert_eq!(picture.opacity_before_replacement, Some(60000));
    assert_eq!(picture.opacity, 70000);
    let written = background_xml(&picture, "image");
    assert!(written.contains(&effects.replace("40%", "40000")));
    let saved = format!(r#"<saved xmlns:a="{A}">{written}</saved>"#);
    let doc = Document::parse(&saved)?;
    let fill = doc
        .root_element()
        .first_element_child()
        .context("missing picture fill")?;
    assert_eq!(fill_picture(fill, &relationships, None, None)?, picture);
    Ok(())
}

#[test]
fn background_picture_replacement_color_keeps_native_paint_and_opacity() -> Result<()> {
    let markup = format!(
        r#"<a:blipFill xmlns:a="{A}" xmlns:r="{R}"><a:blip r:embed="image"><a:clrRepl><a:srgbClr val="AB6D39"><a:alpha val="50000"/></a:srgbClr></a:clrRepl><a:alphaModFix amt="70000"/></a:blip><a:stretch><a:fillRect/></a:stretch></a:blipFill>"#,
    );
    let relationships = BTreeMap::from([("image".to_owned(), "ppt/media/image1.png".to_owned())]);
    let theme = table_theme::SlideTheme::default();
    let source = Document::parse(&markup)?;
    let picture = fill_picture(source.root_element(), &relationships, Some(&theme), None)?;
    let paint = picture
        .replacement_color
        .as_ref()
        .context("missing replacement color")?;
    assert_eq!(paint.color.as_deref(), Some("#AB6D39"));
    assert_eq!(paint.opacity, 0.5);
    assert_eq!(picture.opacity, 70000);

    let xml = background_xml(&picture, "image");
    let saved = format!(r#"<saved xmlns:a="{A}">{xml}</saved>"#);
    let saved = Document::parse(&saved)?;
    let fill = saved
        .root_element()
        .first_element_child()
        .context("missing picture fill")?;
    assert_eq!(
        fill_picture(fill, &relationships, Some(&theme), None)?,
        picture
    );
    Ok(())
}

fn read_tile(node: Node<'_, '_>) -> Result<PictureTile> {
    let scale = |key| -> Result<u32> {
        let value = node.attribute(key).unwrap_or("100000");
        if let Some(percent) = value.strip_suffix('%') {
            let percent = percent.parse::<f64>()?;
            let native = (percent * 1000.).round();
            ensure!(
                (1. ..=f64::from(i32::MAX)).contains(&native),
                "无效的图片平铺缩放"
            );
            Ok(native as u32)
        } else {
            Ok(value.parse()?)
        }
    };
    let offset = |key| -> Result<i64> {
        let value = node.attribute(key).unwrap_or("0");
        if let Ok(emu) = value.parse() {
            return Ok(emu);
        }
        let emu = (length_px(value)? * 9525.).round();
        ensure!(emu.is_finite(), "无效的图片平铺偏移");
        Ok(emu as i64)
    };
    let tile = PictureTile {
        scale: [scale("sx")?, scale("sy")?],
        offset: [offset("tx")?, offset("ty")?],
        alignment: serde_json::from_value(serde_json::json!(
            node.attribute("algn").unwrap_or("tl")
        ))?,
        flip: serde_json::from_value(serde_json::json!(node.attribute("flip").unwrap_or("none")))?,
    };
    tile.validate()?;
    Ok(tile)
}

#[test]
fn native_picture_tile_reads_default_and_dimensioned_offsets() -> Result<()> {
    let defaults = Document::parse("<tile/>")?;
    assert_eq!(read_tile(defaults.root_element())?, PictureTile::default());
    let specified =
        Document::parse(r#"<tile tx="-9pt" ty="3mm" sx="125%" sy="63.25%" algn="br" flip="xy"/>"#)?;
    assert_eq!(
        read_tile(specified.root_element())?,
        PictureTile {
            scale: [125000, 63250],
            offset: [-114300, 108000],
            alignment: RectangleAlignment::Br,
            flip: TileFlip::Xy,
        }
    );
    let invalid = Document::parse(r#"<tile sx="0"/>"#)?;
    assert!(read_tile(invalid.root_element()).is_err());
    Ok(())
}

pub(super) fn background_xml(picture: &BackgroundPicture, relationship: &str) -> String {
    let [l, t, r, b] = picture.crop;
    let [left, top, right, bottom] = picture.inset;
    let alpha_mod = |opacity: u32| {
        if opacity == 100000 {
            String::new()
        } else {
            format!(r#"<a:alphaModFix amt="{opacity}"/>"#)
        }
    };
    let alpha_replacement = picture.alpha_replacement.map_or_else(String::new, |alpha| {
        let input = picture
            .opacity_before_replacement
            .map_or_else(String::new, alpha_mod);
        format!(r#"{input}<a:alphaRepl a="{alpha}"/>"#)
    });
    let alpha = alpha_mod(picture.opacity);
    let transparent_color = picture.transparent_color.as_deref().and_then(super::theme::color).map_or_else(String::new, |color| {
        let rgb = color.trim_start_matches('#');
        format!(r#"<a:clrChange><a:clrFrom><a:srgbClr val="{rgb}"/></a:clrFrom><a:clrTo><a:srgbClr val="{rgb}"><a:alpha val="0"/></a:srgbClr></a:clrTo></a:clrChange>"#)
    });
    let grayscale = if picture.grayscale {
        "<a:grayscl/>"
    } else {
        ""
    };
    let duotone = picture.duotone.as_ref().map_or_else(String::new, |colors| {
        let [dark, light] = colors.each_ref().map(|paint| {
            super::geometry::color_xml(
                paint.color.as_deref().unwrap_or("#000000"),
                paint.opacity,
                paint.binding.as_ref(),
            )
        });
        format!("<a:duotone>{dark}{light}</a:duotone>")
    });
    let bilevel = picture
        .bilevel_threshold
        .map_or_else(String::new, |threshold| {
            format!(r#"<a:biLevel thresh="{threshold}"/>"#)
        });
    let (before, after) = if picture.bilevel_before_duotone {
        (bilevel.as_str(), "")
    } else {
        ("", bilevel.as_str())
    };
    let color_effects = if picture.grayscale_after_duotone {
        format!("{before}{duotone}{grayscale}{after}")
    } else {
        format!("{grayscale}{before}{duotone}{after}")
    };
    let dpi = picture
        .dpi
        .map_or_else(String::new, |dpi| format!(r#" dpi="{dpi}""#));
    let rotation = picture
        .rotate_with_shape
        .map_or_else(String::new, |rotates| {
            format!(r#" rotWithShape="{}""#, u8::from(rotates))
        });
    let extension = picture.local_dpi.map_or_else(String::new, |local| format!(
        r#"<a:ext uri="{{28A0092B-C50C-407E-A947-70E740481C1C}}"><a14:useLocalDpi xmlns:a14="{A14}" val="{}"/></a:ext>"#,
        u8::from(local)
    ));
    let placement = match &picture.tile {
        Some(tile) => tile_markup(tile),
        None => format!(
            r#"<a:stretch><a:fillRect l="{left}" t="{top}" r="{right}" b="{bottom}"/></a:stretch>"#
        ),
    };
    let luminance = if picture.brightness == 0 && picture.contrast == 0 {
        String::new()
    } else {
        format!(
            r#"<a:lum bright="{}" contrast="{}"/>"#,
            picture.brightness, picture.contrast
        )
    };
    let replacement = picture
        .replacement_color
        .as_ref()
        .and_then(|paint| {
            let color = paint.color.as_deref()?;
            let color_xml =
                super::geometry::color_xml(color, paint.opacity, paint.binding.as_ref());
            Some(format!("<a:clrRepl>{color_xml}</a:clrRepl>"))
        })
        .unwrap_or_default();
    let blip = blip_markup(
        relationship,
        mime(&picture.part) == Some(SVG_MIME),
        &format!(
            "{transparent_color}{alpha_replacement}{alpha}{luminance}{color_effects}{replacement}"
        ),
        &extension,
    );
    format!(
        r#"<a:blipFill xmlns:r="{R}"{dpi}{rotation}>{blip}<a:srcRect l="{l}" t="{t}" r="{r}" b="{b}"/>{placement}</a:blipFill>"#
    )
}

pub(super) fn blip_markup(relationship: &str, svg: bool, effects: &str, ext: &str) -> String {
    let relationship = insert::escape(relationship);
    if svg {
        format!(
            r#"<a:blip>{effects}<a:extLst><a:ext uri="{{96DAC541-7B7A-43D3-8B79-37D633B846F1}}"><asvg:svgBlip xmlns:asvg="{ASVG}" r:embed="{relationship}"/></a:ext>{ext}</a:extLst></a:blip>"#
        )
    } else if effects.is_empty() && ext.is_empty() {
        format!(r#"<a:blip r:embed="{relationship}"/>"#)
    } else {
        let ext = if ext.is_empty() {
            String::new()
        } else {
            format!("<a:extLst>{ext}</a:extLst>")
        };
        format!(r#"<a:blip r:embed="{relationship}">{effects}{ext}</a:blip>"#)
    }
}

pub(crate) const MAX_INSERT_IMAGE: usize = 16 * 1024 * 1024;
pub(crate) fn inspect_upload(data: &[u8]) -> Result<(ImageFormat, [f64; 2])> {
    ensure!(data.len() <= MAX_INSERT_IMAGE, "图片不能超过 16 MiB");
    #[cfg(windows)]
    if let Some(format) = [ImageFormat::Emf, ImageFormat::Wmf]
        .into_iter()
        .find(|format| metafile::has_signature(format.mime(), data))
    {
        return Ok((format, metafile::dimensions(format.mime(), data)?));
    }
    let (format, w, h) = if data.starts_with(b"\x89PNG\r\n\x1a\n") {
        ensure!(
            data.get(8..16) == Some(b"\0\0\0\x0dIHDR") && data.ends_with(b"\0\0\0\0IEND\xaeB`\x82"),
            "PNG 头或结束块不完整"
        );
        let dimensions = data.get(16..24).context("PNG 缺少尺寸")?;
        (
            ImageFormat::Png,
            u32::from_be_bytes(dimensions[..4].try_into()?),
            u32::from_be_bytes(dimensions[4..].try_into()?),
        )
    } else if let Some(mut rest) = data.strip_prefix(&[0xff, 0xd8, 0xff]) {
        ensure!(data.ends_with(&[0xff, 0xd9]), "JPEG 缺少结束标记");
        let (w, h) = loop {
            let (&marker, tail) = rest.split_first().context("JPEG 缺少尺寸")?;
            rest = tail;
            if marker == 0xff {
                continue;
            }
            ensure!(marker != 0xda && marker != 0xd9, "JPEG 缺少尺寸");
            let length =
                u16::from_be_bytes(rest.get(..2).context("JPEG 标记不完整")?.try_into()?) as usize;
            let segment = rest.get(2..length).context("JPEG 标记不完整")?;
            if matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf) {
                let size = segment.get(1..5).context("JPEG 缺少尺寸")?;
                break (
                    u16::from_be_bytes([size[2], size[3]]),
                    u16::from_be_bytes([size[0], size[1]]),
                );
            }
            rest = rest
                .get(length..)
                .and_then(|v| v.strip_prefix(&[0xff]))
                .context("JPEG 标记不完整")?;
        };
        (ImageFormat::Jpeg, u32::from(w), u32::from(h))
    } else if gif_signature(data) {
        let [w, h] = gif_dimensions(data)?;
        (ImageFormat::Gif, w, h)
    } else if data.starts_with(b"BM") {
        let [w, h] = bmp_dimensions(data)?;
        (ImageFormat::Bmp, w, h)
    } else if let Ok(svg) = svg_document(data) {
        return Ok((ImageFormat::Svg, svg_dimensions(svg.root_element())?));
    } else {
        if cfg!(windows) {
            bail!("请选择 PNG、JPEG、GIF、BMP、SVG、EMF 或 WMF 图片");
        }
        bail!("请选择 PNG、JPEG、GIF、BMP 或 SVG 图片");
    };
    ensure!(
        w > 0 && h > 0 && u64::from(w) * u64::from(h) <= 100_000_000,
        "图片像素尺寸超出范围"
    );
    Ok((format, [f64::from(w), f64::from(h)]))
}

fn svg_document(bytes: &[u8]) -> Result<Document<'_>> {
    let doc = Document::parse(std::str::from_utf8(bytes)?)?;
    ensure!(
        doc.root_element().has_tag_name((SVG, "svg")),
        "不是 SVG 图片"
    );
    Ok(doc)
}

fn svg_dimensions(svg: Node<'_, '_>) -> Result<[f64; 2]> {
    let size = |key| {
        svg.attribute(key)
            .map(str::trim)
            .and_then(|value| value.parse::<f64>().or_else(|_| length_px(value)).ok())
            .filter(|value| value.is_finite() && *value > 0.)
            .map(|value| value.round().max(1.))
    };
    let viewbox = svg.attribute("viewBox").and_then(|raw| {
        let mut values = raw
            .split(|ch: char| ch == ',' || ch.is_ascii_whitespace())
            .filter(|part| !part.is_empty());
        let mut number = || values.next()?.parse::<f64>().ok().filter(|n| n.is_finite());
        let (_, _, w, h) = (number()?, number()?, number()?, number()?);
        (values.next().is_none() && w > 0. && h > 0.).then_some([w, h])
    });
    let dimensions = match (size("width"), size("height"), viewbox) {
        (Some(w), None, Some([vw, vh])) => [w, w / vw * vh],
        (None, Some(h), Some([vw, vh])) => [h / vh * vw, h],
        (None, None, Some(box_size)) => box_size,
        (w, h, _) => [w.unwrap_or(500.), h.unwrap_or(500.)],
    }
    .map(|value| value.round().max(1.));
    ensure!(
        dimensions[0] * dimensions[1] <= 100_000_000.,
        "图片像素尺寸超出范围"
    );
    Ok(dimensions)
}

#[test]
fn svg_upload_uses_physical_lengths_or_viewbox() -> Result<()> {
    for (attributes, expected) in [
        (r#"width="5cm" viewBox="-10, 5, 400, 200""#, [189., 95.]),
        (r#"height="72pt" width="3in""#, [288., 96.]),
        (
            r#"width="100%" height="80" viewBox="0 0 400 200""#,
            [160., 80.],
        ),
        (r#"viewBox="-20 -30 36.7 25.6""#, [37., 26.]),
        (r#"width="240""#, [240., 500.]),
        ("", [500., 500.]),
    ] {
        let svg = format!(r#"<svg xmlns="{SVG}" {attributes}><path d="M0 0 L10 10"/></svg>"#);
        let (format, size) = inspect_upload(svg.as_bytes())?;
        assert_eq!(format, ImageFormat::Svg);
        assert_eq!(size, expected, "{attributes}");
    }
    assert!(inspect_upload(b"<html/>").is_err());
    assert!(inspect_upload(b"<svg").is_err());
    Ok(())
}

fn gif_signature(bytes: &[u8]) -> bool {
    bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")
}

fn bmp_dimensions(data: &[u8]) -> Result<[u32; 2]> {
    let header = data.get(..26).context("BMP 文件头不完整")?;
    let file_size = usize::try_from(u32::from_le_bytes(header[2..6].try_into()?))?;
    let raster = usize::try_from(u32::from_le_bytes(header[10..14].try_into()?))?;
    let dib_size = usize::try_from(u32::from_le_bytes(header[14..18].try_into()?))?;
    let (w, h, planes, bits, compression, color_count, palette_stride) = match dib_size {
        12 => (
            u32::from(u16::from_le_bytes(header[18..20].try_into()?)),
            u32::from(u16::from_le_bytes(header[20..22].try_into()?)),
            u16::from_le_bytes(header[22..24].try_into()?),
            u16::from_le_bytes(header[24..26].try_into()?),
            0,
            0,
            3,
        ),
        40 | 52 | 56 | 108 | 124 => {
            let dib = data.get(14..14 + dib_size).context("BMP 位图头不完整")?;
            let width = i32::from_le_bytes(dib[4..8].try_into()?);
            let height = i32::from_le_bytes(dib[8..12].try_into()?);
            ensure!(width > 0, "BMP 的宽度必须为正数");
            (
                width as u32,
                height.unsigned_abs(),
                u16::from_le_bytes(dib[12..14].try_into()?),
                u16::from_le_bytes(dib[14..16].try_into()?),
                u32::from_le_bytes(dib[16..20].try_into()?),
                u32::from_le_bytes(dib[32..36].try_into()?),
                4,
            )
        }
        _ => bail!("暂未支持此 BMP 位图头"),
    };
    ensure!(planes == 1, "BMP 颜色平面无效");
    let supported = match compression {
        0 if dib_size == 12 => matches!(bits, 1 | 4 | 8 | 24),
        0 => matches!(bits, 1 | 4 | 8 | 16 | 24 | 32),
        1 => bits == 8,
        2 => bits == 4,
        3 => matches!(bits, 16 | 32),
        _ => false,
    };
    ensure!(supported, "暂未支持此 BMP 颜色深度或压缩方式");
    let palette = if bits <= 8 {
        let maximum = 1 << bits;
        ensure!(color_count <= maximum, "BMP 调色板过大");
        if color_count == 0 {
            maximum
        } else {
            color_count
        }
    } else {
        color_count
    };
    let masks = if dib_size == 40 && compression == 3 {
        12
    } else {
        0
    };
    let header_end = (14 + dib_size + masks) as u64 + u64::from(palette) * palette_stride;
    ensure!(raster as u64 >= header_end, "BMP 像素起始位置无效");
    if compression == 3 {
        let end = if dib_size >= 56 { 70 } else { 66 };
        let masks = data.get(54..end).context("BMP 颜色掩码不完整")?;
        let mut used = 0;
        for (index, mask) in masks.chunks_exact(4).enumerate() {
            let mask = u32::from_le_bytes(mask.try_into()?);
            if index == 3 && mask == 0 {
                continue;
            }
            let contiguous = mask
                .checked_shr(mask.trailing_zeros())
                .is_some_and(|value| value & value.wrapping_add(1) == 0);
            ensure!(
                contiguous && mask & used == 0 && mask.leading_zeros() >= u32::from(32 - bits),
                "BMP 颜色掩码无效"
            );
            used |= mask;
        }
    }
    let limit = if file_size == 0 {
        data.len()
    } else {
        file_size
    };
    let pixels = data.get(raster..limit).context("BMP 像素数据不完整")?;
    ensure!(w > 0 && h > 0, "BMP 像素尺寸无效");
    if matches!(compression, 1 | 2) {
        ensure!(
            i32::from_le_bytes(header[22..26].try_into()?) > 0,
            "RLE 压缩 BMP 必须自底向上存储"
        );
        let length = usize::try_from(u32::from_le_bytes(data[34..38].try_into()?))?;
        let pixels = if length == 0 {
            pixels
        } else {
            pixels.get(..length).context("BMP 压缩数据不完整")?
        };
        validate_bmp_rle(pixels, [w, h], bits == 4, palette)?;
    } else {
        let row = (u64::from(w) * u64::from(bits)).div_ceil(32) * 4;
        ensure!(
            row.checked_mul(u64::from(h))
                .is_some_and(|size| size <= pixels.len() as u64),
            "BMP 像素数据不完整"
        );
    }
    Ok([w, h])
}

fn validate_bmp_rle(mut pixels: &[u8], [w, h]: [u32; 2], packed: bool, palette: u32) -> Result<()> {
    let (mut x, mut y) = (0, 0);
    let index = |byte: u8, i: u8| -> u32 {
        u32::from(if !packed {
            byte
        } else if i % 2 == 0 {
            byte >> 4
        } else {
            byte & 15
        })
    };
    while let Some((&[count, value], rest)) = pixels.split_first_chunk::<2>() {
        pixels = rest;
        if [count, value] == [0, 1] {
            return Ok(());
        }
        ensure!(y < h, "BMP 压缩像素超出高度");
        match (count, value) {
            (0, 0) => {
                x = 0;
                y += 1;
            }
            (0, 2) => {
                let (&[dx, dy], rest) = pixels
                    .split_first_chunk::<2>()
                    .context("BMP 压缩位移不完整")?;
                pixels = rest;
                x += u32::from(dx);
                y += u32::from(dy);
                ensure!(x <= w && y < h, "BMP 压缩位移超出画布");
            }
            (0, count) => {
                let count_bytes = if packed {
                    usize::from(count).div_ceil(2)
                } else {
                    usize::from(count)
                };
                let literal = pixels
                    .get(..count_bytes)
                    .context("BMP 压缩字面数据不完整")?;
                pixels = pixels
                    .get(count_bytes.next_multiple_of(2)..)
                    .context("BMP 压缩行段缺少填充")?;
                ensure!(
                    (0..count).all(|i| {
                        let byte = literal[usize::from(if packed { i / 2 } else { i })];
                        index(byte, i) < palette
                    }),
                    "BMP 压缩调色板索引无效"
                );
                x += u32::from(count);
            }
            (count, value) => {
                ensure!(
                    index(value, 0) < palette
                        && (!packed || count == 1 || index(value, 1) < palette),
                    "BMP 压缩调色板索引无效"
                );
                x += u32::from(count);
            }
        }
        ensure!(x <= w, "BMP 压缩像素超出宽度");
    }
    bail!("BMP 压缩数据缺少结束标记")
}

fn gif_dimensions(data: &[u8]) -> Result<[u32; 2]> {
    fn dimensions(bytes: &[u8]) -> [u32; 2] {
        [
            u32::from(u16::from_le_bytes([bytes[0], bytes[1]])),
            u32::from(u16::from_le_bytes([bytes[2], bytes[3]])),
        ]
    }
    fn palette_size(flags: u8) -> usize {
        if flags & 0x80 == 0 {
            0
        } else {
            3 << (1 + (flags & 7))
        }
    }
    let screen = data.get(6..13).context("GIF 缺少逻辑画布")?;
    let [w, h] = dimensions(screen);
    let mut rest = data
        .get(13 + palette_size(screen[4])..)
        .context("GIF 调色板不完整")?;
    let mut has_frame = false;
    loop {
        let (&block, tail) = rest.split_first().context("GIF 缺少结束标记")?;
        rest = match block {
            0x21 => tail.get(1..).context("GIF 扩展块不完整")?,
            0x2c => {
                let frame = tail.get(..9).context("GIF 图像描述不完整")?;
                let [x, y] = dimensions(frame);
                let [width, height] = dimensions(&frame[4..8]);
                ensure!(
                    width > 0 && height > 0 && x + width <= w && y + height <= h,
                    "GIF 帧超出画布"
                );
                let image = tail
                    .get(9 + palette_size(frame[8])..)
                    .context("GIF 帧调色板不完整")?;
                let (&code_size, blocks) = image.split_first().context("GIF 缺少帧数据")?;
                ensure!(
                    (2..=8).contains(&code_size)
                        && blocks.first().is_some_and(|&length| length > 0),
                    "GIF 帧数据无效"
                );
                has_frame = true;
                blocks
            }
            0x3b => {
                ensure!(tail.is_empty() && has_frame, "GIF 缺少完整图像帧");
                return Ok([w, h]);
            }
            _ => bail!("无法识别 GIF 数据块"),
        };
        loop {
            let (&length, tail) = rest.split_first().context("GIF 数据子块不完整")?;
            rest = tail
                .get(usize::from(length)..)
                .context("GIF 数据子块不完整")?;
            if length == 0 {
                break;
            }
        }
    }
}

pub(crate) fn physical_size(format: ImageFormat, bytes: &[u8], pixels: [f64; 2]) -> [f64; 2] {
    let density = density(format.mime(), bytes);
    let Some(density) = density else {
        return pixels;
    };
    std::array::from_fn(|axis| {
        if density[axis] > 0. {
            pixels[axis] * 96. / density[axis]
        } else {
            pixels[axis]
        }
    })
}

pub(crate) fn density(mime: &str, bytes: &[u8]) -> Option<[f64; 2]> {
    match mime {
        "image/png" => png_density(bytes),
        "image/jpeg" => jpeg_density(bytes),
        "image/bmp"
            if bytes.len() >= 46 && u32::from_le_bytes(bytes[14..18].try_into().ok()?) >= 40 =>
        {
            Some(
                [
                    bytes[38..42].try_into().ok()?,
                    bytes[42..46].try_into().ok()?,
                ]
                .map(|value| f64::from(i32::from_le_bytes(value)) * 0.0254),
            )
        }
        _ => None,
    }
}

fn png_density(bytes: &[u8]) -> Option<[f64; 2]> {
    let mut rest = bytes.get(8..)?;
    while let Some(header) = rest.get(..8) {
        let len = u32::from_be_bytes(header[..4].try_into().ok()?) as usize;
        let end = len.checked_add(8)?;
        if &header[4..] == b"IDAT" {
            return None;
        }
        if &header[4..] == b"pHYs" && len == 9 && rest.get(16) == Some(&1) {
            let x = u32::from_be_bytes(rest[8..12].try_into().ok()?);
            let y = u32::from_be_bytes(rest[12..16].try_into().ok()?);
            return Some([x, y].map(|value| f64::from(value) * 0.0254));
        }
        rest = rest.get(end.checked_add(4)?..)?;
    }
    None
}

fn jpeg_density(bytes: &[u8]) -> Option<[f64; 2]> {
    let mut rest = bytes.strip_prefix(&[0xff, 0xd8])?;
    while let Some(marked) = rest.strip_prefix(&[0xff]) {
        let (&marker, segment) = marked.split_first()?;
        if marker == 0xff {
            rest = marked;
            continue;
        }
        if matches!(marker, 0xd9 | 0xda) {
            return None;
        }
        let length = u16::from_be_bytes(segment.get(..2)?.try_into().ok()?) as usize;
        let payload = segment.get(2..length)?;
        if marker == 0xe0 && payload.starts_with(b"JFIF\0") && payload.len() >= 12 {
            let multiplier = match payload[7] {
                1 => 1.,
                2 => 2.54,
                _ => return None,
            };
            let x = u16::from_be_bytes(payload[8..10].try_into().ok()?);
            let y = u16::from_be_bytes(payload[10..12].try_into().ok()?);
            return Some([x, y].map(|value| f64::from(value) * multiplier));
        }
        rest = &segment[length..];
    }
    None
}

#[test]
fn bitfield_bitmap_checks_color_masks() -> Result<()> {
    let mut bitmap = vec![0; 70];
    bitmap[..2].copy_from_slice(b"BM");
    bitmap[2..6].copy_from_slice(&70_u32.to_le_bytes());
    bitmap[10..14].copy_from_slice(&66_u32.to_le_bytes());
    bitmap[14..18].copy_from_slice(&40_u32.to_le_bytes());
    bitmap[18..22].copy_from_slice(&1_i32.to_le_bytes());
    bitmap[22..26].copy_from_slice(&1_i32.to_le_bytes());
    bitmap[26..28].copy_from_slice(&1_u16.to_le_bytes());
    bitmap[28..30].copy_from_slice(&16_u16.to_le_bytes());
    bitmap[30..34].copy_from_slice(&3_u32.to_le_bytes());
    bitmap[54..58].copy_from_slice(&0xf800_u32.to_le_bytes());
    bitmap[58..62].copy_from_slice(&0x07e0_u32.to_le_bytes());
    bitmap[62..66].copy_from_slice(&0x001f_u32.to_le_bytes());
    assert_eq!(bmp_dimensions(&bitmap)?, [1, 1]);
    for invalid in [0, 0x0015_u32, 0x0021, 0x10000] {
        bitmap[62..66].copy_from_slice(&invalid.to_le_bytes());
        assert!(bmp_dimensions(&bitmap).is_err(), "{invalid:#x}");
    }
    Ok(())
}

#[test]
fn compressed_bitmap_accepts_runs_literals_padding_and_delta() -> Result<()> {
    let rle8 = [0, 3, 1, 2, 3, 0, 2, 1, 0, 0, 0, 2, 2, 0, 3, 2, 0, 1];
    let rle4 = [0, 5, 0x12, 0x31, 0x2f, 0, 0, 0, 0, 2, 2, 0, 3, 0x32, 0, 1];
    for (bits, compression, pixels) in [(8_u16, 1_u32, rle8.as_slice()), (4, 2, &rle4)] {
        let mut bitmap = vec![0; 70];
        bitmap[..2].copy_from_slice(b"BM");
        bitmap[2..6].copy_from_slice(&(70 + pixels.len() as u32).to_le_bytes());
        bitmap[10..14].copy_from_slice(&70_u32.to_le_bytes());
        bitmap[14..18].copy_from_slice(&40_u32.to_le_bytes());
        bitmap[18..22].copy_from_slice(&5_i32.to_le_bytes());
        bitmap[22..26].copy_from_slice(&2_i32.to_le_bytes());
        bitmap[26..28].copy_from_slice(&1_u16.to_le_bytes());
        bitmap[28..30].copy_from_slice(&bits.to_le_bytes());
        bitmap[30..34].copy_from_slice(&compression.to_le_bytes());
        bitmap[34..38].copy_from_slice(&(pixels.len() as u32).to_le_bytes());
        bitmap[46..50].copy_from_slice(&4_u32.to_le_bytes());
        bitmap.extend_from_slice(pixels);
        let (format, size) = inspect_upload(&bitmap)?;
        assert_eq!(format, ImageFormat::Bmp);
        assert_eq!(size, [5., 2.]);
        bitmap[22..26].copy_from_slice(&(-2_i32).to_le_bytes());
        assert!(inspect_upload(&bitmap).is_err());
        bitmap[22..26].copy_from_slice(&2_i32.to_le_bytes());
        bitmap[34..38].copy_from_slice(&(pixels.len() as u32 - 1).to_le_bytes());
        assert!(inspect_upload(&bitmap).is_err());
    }
    assert!(validate_bmp_rle(&[6, 1, 0, 1], [5, 2], false, 4).is_err());
    assert!(validate_bmp_rle(&[3, 0x1f, 0, 1], [5, 2], true, 4).is_err());
    assert!(validate_bmp_rle(&[0, 2, 1, 2, 0, 1], [5, 2], true, 4).is_err());
    assert!(validate_bmp_rle(&[0, 5, 0x12, 0x31, 0x20], [5, 2], true, 4).is_err());
    Ok(())
}

#[test]
fn bmp_upload_checks_stride_orientation_and_density() -> Result<()> {
    let mut bitmap = vec![0u8; 78];
    bitmap[0..2].copy_from_slice(b"BM");
    for (offset, value) in [
        (2, 78i32),
        (10, 54),
        (14, 40),
        (18, 3),
        (22, 2),
        (38, 5669),
        (42, 3780),
    ] {
        bitmap[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
    }
    bitmap[26..28].copy_from_slice(&1u16.to_le_bytes());
    bitmap[28..30].copy_from_slice(&24u16.to_le_bytes());
    let (format, size) = inspect_upload(&bitmap)?;
    assert_eq!(format.mime(), "image/bmp");
    assert_eq!(size, [3., 2.]);
    let natural = physical_size(format, &bitmap, size);
    assert!((natural[0] - 2.).abs() < 0.001 && (natural[1] - 2.).abs() < 0.001);
    bitmap[22..26].copy_from_slice(&(-2i32).to_le_bytes());
    assert_eq!(inspect_upload(&bitmap)?.1, size);
    assert!(inspect_upload(&bitmap[..77]).is_err());
    bitmap[10..14].copy_from_slice(&53u32.to_le_bytes());
    assert!(inspect_upload(&bitmap).is_err());
    Ok(())
}

#[test]
fn gif_upload_checks_frame_bounds_and_sub_blocks() -> Result<()> {
    let gif = b"GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff\x2c\0\0\0\0\x01\0\x01\0\0\x02\x02\x44\x01\0;";
    let (format, size) = inspect_upload(gif)?;
    assert_eq!(format.mime(), "image/gif");
    assert_eq!(size, [1., 1.]);
    assert!(inspect_upload(&gif[..gif.len() - 1]).is_err());
    let mut truncated_frame = gif.to_vec();
    truncated_frame.remove(gif.len() - 3);
    assert!(inspect_upload(&truncated_frame).is_err());
    let mut no_frame = gif[..19].to_vec();
    no_frame.push(b';');
    assert!(inspect_upload(&no_frame).is_err());
    let mut outside = gif.to_vec();
    outside[20] = 1;
    assert!(inspect_upload(&outside).is_err());
    Ok(())
}

#[test]
fn absolute_jpeg_density_controls_natural_size() {
    let jpeg = b"\xff\xd8\xff\xe0\0\x10JFIF\0\x01\x01\x01\0\x90\0\x90\0\0";
    assert_eq!(
        physical_size(ImageFormat::Jpeg, jpeg, [300., 180.]),
        [200., 120.]
    );
    assert_eq!(
        physical_size(ImageFormat::Jpeg, &jpeg[..10], [300., 180.]),
        [300., 180.]
    );
}

pub(super) fn crop(sp: Node<'_, '_>, value: &str) -> Result<(Range<usize>, String)> {
    let [l, t, r, b] = Picture::parse_crop(value)?;
    let fill = named(sp, "blipFill").context("找不到图片填充")?;
    let range = if let Some(rect) = named(fill, "srcRect") {
        rect.range()
    } else {
        let at = named(fill, "blip").context("找不到图片引用")?.range().end;
        at..at
    };
    Ok((
        range,
        format!(r#"<a:srcRect xmlns:a="{A}" l="{l}" t="{t}" r="{r}" b="{b}"/>"#),
    ))
}

pub(super) fn patch_mask(
    sp: Node<'_, '_>,
    xml: &str,
    outline: Option<PresetOutline>,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let props = sp
        .children()
        .find(|node| node.has_tag_name("spPr"))
        .context("缺少图片属性")?;
    let preset = props
        .children()
        .find(|node| node.has_tag_name((A, "prstGeom")));
    let kind = outline
        .as_ref()
        .map_or(GeometryKind::Rect, |mask| mask.kind);
    let guides = super::geometry::encode_route(
        kind,
        outline
            .as_ref()
            .and_then(|mask| mask.route.as_deref())
            .unwrap_or_default(),
        outline.as_ref().and_then(|mask| mask.preset_scale),
    );
    let replacement = format!(
        r#"<a:prstGeom xmlns:a="{A}" prst="{}">{guides}</a:prstGeom>"#,
        kind.preset()
    );
    if let Some(preset) = preset {
        spans.push((preset.range(), replacement));
    } else if let Some(transform) = props.children().find(|node| node.has_tag_name((A, "xfrm"))) {
        let at = transform.range().end;
        spans.push((at..at, replacement));
    } else if let Some(first) = props.first_element_child() {
        let at = first.range().start;
        spans.push((at..at, replacement));
    } else {
        let (range, value) = text_span(props, xml, replacement.clone())?;
        if let Some((_, existing)) = spans.iter_mut().find(|(prior, _)| *prior == range) {
            let at = if range.is_empty() {
                existing.len()
            } else {
                existing.rfind("</").context("缺少图片属性结束标签")?
            };
            existing.insert_str(at, &replacement);
        } else {
            spans.push((range, value));
        }
    }
    Ok(())
}

#[test]
fn picture_mask_and_frame_compose_in_empty_placeholder_properties() -> Result<()> {
    let mut xml = format!(r#"<p:pic xmlns:p="{P}"><p:spPr/></p:pic>"#, P = insert::P);
    let doc = Document::parse(&xml)?;
    let shape = doc.root_element();
    let mut spans = Vec::new();
    super::placeholder::patch_transform(
        shape,
        &xml,
        Some(PlaceholderFrame {
            origin: Some([120, 240]),
            extent: Some([480, 960]),
            ..PlaceholderFrame::default()
        }),
        &mut spans,
    )?;
    let mask = PresetOutline::new(GeometryKind::RoundRect);
    patch_mask(shape, &xml, Some(mask.clone()), &mut spans)?;
    assert_eq!(spans.len(), 1);
    for (range, replacement) in spans {
        xml.replace_range(range, &replacement);
    }
    let doc = Document::parse(&xml)?;
    let properties = named(doc.root_element(), "spPr").unwrap();
    let tags: Vec<_> = properties
        .children()
        .filter(Node::is_element)
        .map(|node| node.tag_name().name())
        .collect();
    assert_eq!(tags, ["xfrm", "prstGeom"]);
    let shape = named(properties, "prstGeom").unwrap();
    assert_eq!(super::geometry::preset_outline(shape, mask.kind)?, mask);
    Ok(())
}

fn tile_attributes(tile: &PictureTile) -> [(&'static str, String); 6] {
    let [sx, sy] = tile.scale;
    let [tx, ty] = tile.offset;
    [
        ("sx", sx.to_string()),
        ("sy", sy.to_string()),
        ("tx", tx.to_string()),
        ("ty", ty.to_string()),
        ("algn", tile.alignment.name().to_owned()),
        ("flip", tile.flip.name().to_owned()),
    ]
}

fn tile_markup(tile: &PictureTile) -> String {
    let attrs = tile_attributes(tile)
        .map(|(key, value)| format!(r#"{key}="{value}""#))
        .join(" ");
    format!(r#"<a:tile xmlns:a="{A}" {attrs}/>"#)
}

pub(super) fn patch_luminance(
    blip: Node<'_, '_>,
    xml: &str,
    before: [i32; 2],
    after: [i32; 2],
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<String> {
    if before == after {
        return Ok(String::new());
    }
    if after == [0, 0] {
        spans.extend(luminance_effects(blip).map(|effect| (effect.range(), String::new())));
    } else if let Some(effect) = luminance_effects(blip).last() {
        let changes = ["bright", "contrast"]
            .into_iter()
            .zip(before.into_iter().zip(after));
        patch_attributes(
            effect,
            xml,
            changes
                .filter(|(_, (previous, value))| previous != value)
                .map(|(key, (_, value))| (key, Some(value.to_string()))),
            spans,
        )?;
    } else {
        let [bright, contrast] = after;
        return Ok(format!(
            r#"<a:lum xmlns:a="{A}" bright="{bright}" contrast="{contrast}"/>"#
        ));
    }
    Ok(String::new())
}

pub(super) fn patch_appearance(
    sp: Node<'_, '_>,
    xml: &str,
    before: PictureAppearance,
    appearance: PictureAppearance,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    patch_fill(sp, xml, before, Some(appearance), None, spans)
}

pub(super) fn patch_fill(
    sp: Node<'_, '_>,
    xml: &str,
    before: PictureAppearance,
    appearance: Option<PictureAppearance>,
    tile: Option<Option<PictureTile>>,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let fill = named(sp, "blipFill").context("找不到图片填充")?;
    let blip = named(fill, "blip").context("找不到图片引用")?;
    let after = appearance.unwrap_or_else(|| before.clone()).validate()?;
    let mut added_effects = String::new();
    if before.image_opacity != after.image_opacity {
        let amount = after.image_opacity;
        let effect = format!(r#"<a:alphaModFix xmlns:a="{A}" amt="{amount}"/>"#);
        if let Some(alpha) = alpha_modulation(blip) {
            if let Some(attr) = alpha.attribute_node("amt") {
                spans.push((attr.range_value(), amount.to_string()));
            } else {
                spans.push((alpha.range(), effect));
            }
        } else {
            added_effects.push_str(&effect);
        }
    }
    if before.grayscale != after.grayscale {
        if after.grayscale {
            added_effects.push_str(&format!(r#"<a:grayscl xmlns:a="{A}"/>"#));
        } else {
            spans.extend(grayscale_effects(blip).map(|effect| (effect.range(), String::new())));
        }
    }
    if before.bilevel_threshold != after.bilevel_threshold {
        if let Some(threshold) = after.bilevel_threshold {
            if let Some(effect) = picture_bilevel_effects(blip).last() {
                patch_attributes(
                    effect,
                    xml,
                    [("thresh", Some(threshold.to_string()))],
                    spans,
                )?;
            } else {
                added_effects.push_str(&format!(
                    r#"<a:biLevel xmlns:a="{A}" thresh="{threshold}"/>"#
                ));
            }
        } else {
            spans.extend(
                picture_bilevel_effects(blip).map(|effect| (effect.range(), String::new())),
            );
        }
    }
    if before.duotone != after.duotone {
        if let Some(colors) = &after.duotone {
            let markup = |paint: &Paint| {
                super::geometry::color_xml(
                    paint.color.as_deref().expect("已校验双色端点"),
                    paint.opacity,
                    paint.binding.as_ref(),
                )
            };
            if let Some(node) = duotone_effects(blip).last() {
                let endpoints = node.children().filter(Node::is_element).collect::<Vec<_>>();
                if endpoints.len() == 2 {
                    for (index, (endpoint, color)) in endpoints.into_iter().zip(colors).enumerate()
                    {
                        if before.duotone.as_ref().map(|colors| &colors[index]) != Some(color) {
                            let mut element = markup(color);
                            element.insert_str(
                                element.find(' ').context("缺少双色颜色属性")?,
                                &format!(r#" xmlns:a="{A}""#),
                            );
                            spans.push((endpoint.range(), element));
                        }
                    }
                } else {
                    let endpoints = colors.iter().map(markup).collect::<String>();
                    spans.push((
                        node.range(),
                        format!(r#"<a:duotone xmlns:a="{A}">{endpoints}</a:duotone>"#),
                    ));
                }
            } else {
                let endpoints = colors.iter().map(markup).collect::<String>();
                added_effects.push_str(&format!(
                    r#"<a:duotone xmlns:a="{A}">{endpoints}</a:duotone>"#
                ));
            }
        } else {
            spans.extend(duotone_effects(blip).map(|effect| (effect.range(), String::new())));
        }
    }
    added_effects.push_str(&patch_luminance(
        blip,
        xml,
        [before.brightness, before.contrast],
        [after.brightness, after.contrast],
        spans,
    )?);
    if !added_effects.is_empty() {
        let at = opening_end(blip, xml)?;
        if xml.as_bytes()[at - 1] == b'/' {
            let tag = xml[blip.range().start + 1..at - 1]
                .split_whitespace()
                .next()
                .context("找不到图片引用")?;
            spans.push((at - 1..at + 1, format!(">{added_effects}</{tag}>")));
        } else {
            let range = blip.range();
            let at = if let Some(ext) = blip
                .children()
                .find(|node| node.has_tag_name((A, "extLst")))
            {
                ext.range().start
            } else {
                range.start + xml[range.clone()].rfind("</").context("图片引用未闭合")?
            };
            spans.push((at..at, added_effects));
        }
    }
    let current_tile = named(fill, "tile");
    let current_stretch = named(fill, "stretch");
    let after_blip = named(fill, "srcRect").unwrap_or(blip).range().end;
    if let Some(Some(tile)) = tile {
        if let Some(current) = current_tile {
            patch_attributes(
                current,
                xml,
                tile_attributes(&tile).map(|(key, value)| (key, Some(value))),
                spans,
            )?;
        } else {
            spans.push((
                current_stretch.map_or(after_blip..after_blip, |node| node.range()),
                tile_markup(&tile),
            ));
        }
    } else if current_tile.is_some() && tile.is_some()
        || before.stretch_inset != after.stretch_inset
    {
        ensure!(
            current_tile.is_none() || tile.is_some(),
            "平铺图片不使用拉伸边距"
        );
        let [l, t, r, b] = after.stretch_inset;
        let rect = format!(r#"<a:fillRect xmlns:a="{A}" l="{l}" t="{t}" r="{r}" b="{b}"/>"#);
        if let Some(stretch) = current_stretch {
            if let Some(current) = named(stretch, "fillRect") {
                let updates = EDGES
                    .into_iter()
                    .zip(after.stretch_inset)
                    .map(|(name, value)| (name, Some(value.to_string())));
                patch_attributes(current, xml, updates, spans)?;
            } else {
                spans.push((
                    stretch.range(),
                    format!(r#"<a:stretch xmlns:a="{A}">{rect}</a:stretch>"#),
                ));
            }
        } else {
            spans.push((
                current_tile.map_or(after_blip..after_blip, |node| node.range()),
                format!(r#"<a:stretch xmlns:a="{A}">{rect}</a:stretch>"#),
            ));
        }
    }
    Ok(())
}

pub(super) fn mime(part: &str) -> Option<&'static str> {
    match part.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "webp" => Some("image/webp"),
        "svg" => Some(SVG_MIME),
        #[cfg(windows)]
        "emf" => Some("image/emf"),
        #[cfg(windows)]
        "wmf" => Some("image/wmf"),
        _ => None,
    }
}
#[test]
fn embedded_svg_prefers_vector_and_falls_back_to_raster() -> Result<()> {
    let xml = format!(
        r#"<pic xmlns:a="{A}" xmlns:asvg="{ASVG}" xmlns:r="{R}">
          <blipFill><a:blip r:embed="png"><a:extLst><a:ext>
            <asvg:svgBlip r:embed="svg"/>
          </a:ext></a:extLst></a:blip></blipFill><a:xfrm/>
        </pic>"#
    );
    let doc = Document::parse(&xml)?;
    let shape = doc.root_element();
    let raster = "ppt/media/image.png";
    let vector = "ppt/media/image.svg";
    let mut links = BTreeMap::from([("png".into(), raster.into()), ("svg".into(), vector.into())]);
    let theme = super::table_theme::SlideTheme::default();
    let picture = read(shape, named(shape, "xfrm"), &links, &theme)?;
    assert_eq!(picture.part, vector);
    assert_eq!(picture.fallback_part.as_deref(), Some(raster));
    links.remove("svg");
    assert_eq!(
        read(shape, named(shape, "xfrm"), &links, &theme)?.part,
        raster
    );

    let svg = format!(r#"<svg xmlns="{SVG}" width="10" height="10"/>"#);
    for (data, mime) in [
        (Some(svg.as_bytes()), SVG_MIME),
        (Some(b"<svg".as_slice()), "image/png"),
        (Some(b"<html/>".as_slice()), "image/png"),
        (None, "image/png"),
    ] {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = zip::write::SimpleFileOptions::default();
        use std::io::Write;
        zip.start_file(raster, options)?;
        zip.write_all(b"\x89PNG\r\n\x1a\n")?;
        if let Some(data) = data {
            zip.start_file(vector, options)?;
            zip.write_all(data)?;
        }
        let package = zip.finish()?.into_inner();
        assert_eq!(preview(&package, &picture)?.0, mime);
    }
    Ok(())
}

#[test]
fn bullet_media_resolves_owner_relationships_without_following_external_targets() -> Result<()> {
    use std::io::Write;
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let slide = "ppt/slides/slide1.xml";
    let layout = "ppt/slideLayouts/slideLayout1.xml";
    for (owner, image) in [(slide, "slide.png"), (layout, "layout.png")] {
        zip.start_file(
            super::insert::rel_path(owner)?,
            zip::write::SimpleFileOptions::default(),
        )?;
        write!(
            zip,
            r#"<Relationships>
            <Relationship Id="same" Type="image" Target="../media/{image}"/>
            <Relationship Id="external" Type="image" TargetMode="External" Target="https://example.invalid/image.png"/>
            <Relationship Id="non-image" Type="customXml" Target="../media/other.png"/>
        </Relationships>"#
        )?;
    }
    let bytes = zip.finish()?.into_inner();
    let mut archive = ZipArchive::new(Cursor::new(bytes.as_slice()))?;
    let markup = format!(
        r#"<a:p xmlns:a="{A}" xmlns:r="{R}">
        <a:pPr><a:buBlip><a:blip r:embed="same"/></a:buBlip></a:pPr>
        <a:pPr><a:buBlip><a:blip r:embed="external"/></a:buBlip></a:pPr>
        <a:pPr><a:buBlip><a:blip r:embed="non-image"/></a:buBlip></a:pPr>
        <a:pPr><a:buBlip><a:blip r:link="same"/></a:buBlip></a:pPr>
    </a:p>"#
    );
    let doc = Document::parse(&markup)?;
    let mut assets = BTreeMap::new();
    let from_slide = bullet_links(&mut archive, slide, doc.root(), &mut assets)?;
    let from_layout = bullet_links(&mut archive, layout, doc.root(), &mut assets)?;
    assert_eq!(from_slide.len(), 1);
    assert_eq!(from_layout.len(), 1);
    assert_eq!(assets.len(), 2);
    assert_eq!(assets[&from_slide["same"]].part, "ppt/media/slide.png");
    assert_eq!(assets[&from_layout["same"]].part, "ppt/media/layout.png");
    Ok(())
}

pub(crate) fn preview(source: &[u8], picture: &Picture) -> Result<(&'static str, Vec<u8>)> {
    let read = |part: &str| {
        let (mime, data) = bytes(source, part)?;
        render(mime, Cow::Owned(data))
    };
    read(&picture.part).or_else(|error| {
        let Some(part) = &picture.fallback_part else {
            return Err(error);
        };
        read(part)
    })
}

pub(crate) fn render(mime: &'static str, data: Cow<'_, [u8]>) -> Result<(&'static str, Vec<u8>)> {
    #[cfg(windows)]
    if matches!(mime, "image/emf" | "image/wmf") {
        return Ok(("image/png", metafile::preview(mime, &data)?));
    }
    Ok((mime, data.into_owned()))
}

pub(crate) fn bytes(source: &[u8], path: &str) -> Result<(&'static str, Vec<u8>)> {
    let mut z = ZipArchive::new(Cursor::new(source))?;
    let mut entry = z.by_name(path)?;
    ensure!(entry.size() <= 32 * 1024 * 1024, "嵌入图片过大");
    let content_type = mime(path).context("不支持的图片编码")?;
    let mut asset = Vec::new();
    entry.read_to_end(&mut asset)?;
    let signature = match content_type {
        "image/png" => asset.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg" => asset.starts_with(&[0xff, 0xd8, 0xff]),
        "image/gif" => gif_signature(&asset),
        "image/bmp" => asset.starts_with(b"BM"),
        "image/webp" => asset.starts_with(b"RIFF") && asset.get(8..12) == Some(b"WEBP"),
        #[cfg(windows)]
        "image/emf" | "image/wmf" => metafile::has_signature(content_type, &asset),
        SVG_MIME => svg_document(&asset).is_ok(),
        _ => false,
    };
    ensure!(signature, "图片编码与扩展名不一致");
    Ok((content_type, asset))
}
