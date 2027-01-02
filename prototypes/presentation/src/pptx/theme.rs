use super::*;
use std::collections::BTreeMap;

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";

pub(crate) const COLOR_SLOTS: [&str; 12] = [
    "dk1", "lt1", "dk2", "lt2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6",
    "hlink", "folHlink",
];

pub(super) const FONT_SLOTS: [(&str, &str, &str, &str); 6] = [
    ("headingFont", "majorFont", "latin", "+mj-lt"),
    ("headingFont.ea", "majorFont", "ea", "+mj-ea"),
    ("headingFont.cs", "majorFont", "cs", "+mj-cs"),
    ("bodyFont", "minorFont", "latin", "+mn-lt"),
    ("bodyFont.ea", "minorFont", "ea", "+mn-ea"),
    ("bodyFont.cs", "minorFont", "cs", "+mn-cs"),
];

pub(crate) fn font(value: &str) -> Option<&str> {
    let value = value.trim();
    (value.chars().count() <= 255
        && !value.starts_with('+')
        && value
            .chars()
            .all(|ch| !ch.is_control() && !matches!(ch, '\u{fffe}' | '\u{ffff}')))
    .then_some(value)
}

pub(crate) fn color(value: &str) -> Option<String> {
    let rgb = value.strip_prefix('#').unwrap_or(value);
    (rgb.len() == 6 && rgb.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then(|| format!("#{}", rgb.to_ascii_uppercase()))
}

fn scheme<'a, 'i>(document: &'a Document<'i>, kind: &str) -> Option<Node<'a, 'i>> {
    document
        .root_element()
        .children()
        .find(|node| node.has_tag_name((A, "themeElements")))?
        .children()
        .find(|node| node.has_tag_name((A, kind)))
}

fn scheme_font<'a, 'i>(document: &'a Document<'i>, group: &str) -> Option<Node<'a, 'i>> {
    scheme(document, "fontScheme")?.children().find(|node| node.has_tag_name((A, group)))
}

fn typeface<'a, 'i>(
    document: &'a Document<'i>,
    group: &str,
    kind: &str,
) -> Option<roxmltree::Attribute<'a, 'i>> {
    scheme_font(document, group)?
        .children()
        .find(|node| node.has_tag_name((A, kind)))?
        .attribute_node("typeface")
}

pub(super) fn palette(document: &Document<'_>) -> Option<ThemePalette> {
    let root = document.root_element();
    let scheme = scheme(document, "clrScheme")?;
    let colors = scheme
        .children()
        .filter(Node::is_element)
        .filter_map(|slot| {
            let key = slot.tag_name().name();
            if slot.tag_name().namespace() != Some(A) || !COLOR_SLOTS.contains(&key) {
                return None;
            }
            let value = slot.first_element_child()?;
            let binding = super::drawing_color::direct(value, super::drawing_color::read_tones(value).ok()?);
            Some((key.to_owned(), super::drawing_color::resolve_direct(&binding).ok()?.0))
        })
        .collect();
    Some(ThemePalette {
        name: root
            .attribute("name")
            .or_else(|| scheme.attribute("name"))
            .unwrap_or("主题")
            .to_owned(),
        colors,
        fonts: FONT_SLOTS
            .into_iter()
            .filter_map(|(key, group, kind, _)| {
                let face = typeface(document, group, kind)?;
                let value = if kind == "ea" && face.value().is_empty() {
                    scheme_font(document, group)?.children()
                        .find(|node| node.has_tag_name((A, "font")) && node.attribute("script") == Some("Hans"))
                        .and_then(|node| node.attribute("typeface")).unwrap_or("")
                } else { face.value() };
                Some((key.into(), value.into()))
            })
            .collect(),
        version: 0,
    })
}

pub(crate) fn apply(
    bytes: &[u8],
    updates: &BTreeMap<String, BTreeMap<String, String>>,
) -> Result<Option<Vec<u8>>> {
    if updates.is_empty() {
        return Ok(None);
    }
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    let mut entries = BTreeMap::new();
    for (path, values) in updates {
        let mut xml = part(&mut archive, path)?;
        let doc = Document::parse(&xml)?;
        let mut changes = Vec::new();
        let colors = scheme(&doc, "clrScheme").context("主题缺少配色")?;
        for (name, value) in values {
            if let Some((_, group, kind, _)) = FONT_SLOTS.iter().find(|(key, ..)| key == name) {
                let attr = typeface(&doc, group, kind).context("主题缺少对应字体")?;
                let face = font(value).context("字体名称无效")?;
                // 替换值保留原有引号形式。
                changes.push((
                    attr.range_value(),
                    insert::escape(face).replace('\'', "&apos;"),
                ));
                continue;
            }
            ensure!(
                COLOR_SLOTS.contains(&name.as_str()),
                "未知的主题颜色 {name}"
            );
            let slot = colors
                .children()
                .find(|node| node.has_tag_name((A, name.as_str())))
                .context("主题缺少对应颜色")?;
            let original = slot.first_element_child().context("主题颜色节点为空")?;
            let rgb = color(value).context("主题颜色需要 RGB 十六进制值")?;
            changes.push((
                original.range(),
                format!(r#"<a:srgbClr xmlns:a="{A}" val="{}"/>"#, &rgb[1..]),
            ));
        }
        changes.sort_by_key(|(range, _)| range.start);
        for (range, value) in changes.into_iter().rev() {
            xml.replace_range(range, &value);
        }
        let written = palette(&Document::parse(&xml)?).context("无法读取更新后的主题")?;
        ensure!(
            values.iter().all(|(key, value)| written
                .colors
                .get(key)
                .or_else(|| written.fonts.get(key))
                == Some(value)),
            "主题写入结果不匹配"
        );
        entries.insert(path.clone(), xml.into_bytes());
    }
    Ok(Some(insert::write_parts(archive, entries)?))
}
