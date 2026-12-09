use super::*;
use crate::date_field::DateField;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, ops::Range};

const P: &str = insert::P;
const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PRESENTATION: &str = "ppt/presentation.xml";
const TYPES: &str = "[Content_Types].xml";

type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Target {
    Notes,
    Handout,
}

impl Target {
    pub const ALL: [Self; 2] = [Self::Notes, Self::Handout];

    pub fn kind(self) -> &'static str {
        match self {
            Self::Notes => "notesMaster",
            Self::Handout => "handoutMaster",
        }
    }

    pub fn key(self) -> String {
        format!("{}#print-fields", self.kind())
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Settings {
    pub header: String,
    pub footer: String,
    pub date: String,
    pub date_field: Option<DateField>,
    pub show_header: bool,
    pub show_footer: bool,
    pub show_date: bool,
    pub show_page_number: bool,
}

impl Settings {
    pub fn encode(&self) -> String {
        serde_json::to_string(self).expect("打印设置可序列化")
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            [&self.header, &self.footer, &self.date]
                .into_iter()
                .all(|text| {
                    text.len() <= 4096
                        && text.chars().all(|ch| {
                            ch == '\n' || (ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}'))
                        })
                }),
            "页眉、页脚或日期文字无效"
        );
        if let Some(field) = &self.date_field {
            ensure!(
                DateField::FORMATS.contains(&field.format),
                "日期格式应为 1 到 21"
            );
            ensure!(
                field.language.len() <= 85
                    && field
                        .language
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-'),
                "日期语言无效"
            );
        }
        Ok(())
    }

    fn visible(&self) -> [bool; 4] {
        [
            self.show_header,
            self.show_date,
            self.show_footer,
            self.show_page_number,
        ]
    }

    fn texts(&self) -> [&str; 4] {
        [&self.header, &self.date, &self.footer, ""]
    }

    fn changed_slots(&self, before: &Self) -> [bool; 4] {
        let visible = self.visible();
        let original = before.visible();
        let texts = self.texts();
        let original_texts = before.texts();
        std::array::from_fn(|index| {
            visible[index] != original[index]
                || texts[index] != original_texts[index]
                || (index == 1 && self.date_field != before.date_field)
        })
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub(crate) struct Master {
    pub settings: Settings,
    pub version: u64,
}

fn child<'a, 'i>(node: Node<'a, 'i>, ns: &str, tag: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|child| child.has_tag_name((ns, tag)))
}

fn shape_tree<'a, 'i>(root: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    child(child(root, P, "cSld")?, P, "spTree")
}

fn properties<'a, 'i>(shape: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    child(child(shape, P, "nvSpPr")?, P, "cNvPr")
}

fn last_id(tree: Node<'_, '_>) -> u32 {
    tree.descendants()
        .filter(|node| node.has_tag_name((P, "cNvPr")))
        .filter_map(|node| node.attribute("id")?.parse::<u32>().ok())
        .max()
        .unwrap_or(1)
}

const SLOTS: [&str; 4] = ["hdr", "dt", "ftr", "sldNum"];

fn slots<'a, 'i>(tree: Node<'a, 'i>) -> [Option<Node<'a, 'i>>; 4] {
    SLOTS.map(|kind| {
        tree.children().find(|shape| {
            placeholder::marker(*shape).and_then(|ph| ph.attribute("type")) == Some(kind)
        })
    })
}

fn text_paragraphs<'a, 'i>(shape: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    child(shape, P, "txBody")
        .into_iter()
        .flat_map(|body| body.children().filter(|n| n.has_tag_name((A, "p"))))
}

fn text(shape: Option<Node<'_, '_>>) -> String {
    shape
        .into_iter()
        .flat_map(text_paragraphs)
        .map(|paragraph| {
            paragraph
                .children()
                .filter_map(|run| {
                    if run.has_tag_name((A, "br")) {
                        Some("\n")
                    } else {
                        child(run, A, "t").and_then(|t| t.text())
                    }
                })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn settings(root: Node<'_, '_>) -> Result<Settings> {
    let tree = shape_tree(root).context("打印母版缺少对象树")?;
    let [header, date, footer, number] = slots(tree);
    let visible = |kind, shape: Option<Node<'_, '_>>| {
        shape.is_some_and(|shape| {
            !properties(shape)
                .is_some_and(|props| matches!(props.attribute("hidden"), Some("1" | "true")))
        }) && !child(root, P, "hf")
            .is_some_and(|hf| matches!(hf.attribute(kind), Some("0" | "false")))
    };
    let date_field = date
        .into_iter()
        .flat_map(text_paragraphs)
        .find_map(|p| child(p, A, "fld"))
        .and_then(|field| {
            DateField::parse(
                field.attribute("type")?,
                child(field, A, "rPr").and_then(|r| r.attribute("lang")),
            )
        });
    Ok(Settings {
        header: text(header),
        footer: text(footer),
        date: text(date),
        date_field,
        show_header: visible("hdr", header),
        show_date: visible("dt", date),
        show_footer: visible("ftr", footer),
        show_page_number: visible("sldNum", number),
    })
}

fn replace_paragraphs(
    xml: &str,
    shape: Node<'_, '_>,
    replacement: String,
) -> Result<(Range<usize>, String)> {
    let mut paragraphs = text_paragraphs(shape);
    if let Some(first) = paragraphs.next() {
        let last = paragraphs.last().unwrap_or(first);
        return Ok((first.range().start..last.range().end, replacement));
    }
    if let Some(body) = child(shape, P, "txBody") {
        return text_span(body, xml, replacement);
    }
    text_span(
        shape,
        xml,
        format!(
            r#"<p:txBody xmlns:p="{P}" xmlns:a="{A}"><a:bodyPr/><a:lstStyle/>{replacement}</p:txBody>"#
        ),
    )
}

fn set_hidden(
    xml: &str,
    shape: Node<'_, '_>,
    hidden: bool,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let props = properties(shape).context("打印占位符缺少对象属性")?;
    if let Some(attr) = props.attribute_node("hidden") {
        let value = if hidden { "1" } else { "0" };
        spans.push((attr.range_value(), value.into()));
    } else if hidden {
        let at = props.range().start
            + xml[props.range()]
                .find([' ', '\r', '\n', '\t', '/', '>'])
                .context("无效的打印占位符属性")?;
        spans.push((at..at, r#" hidden="1""#.into()));
    }
    Ok(())
}

pub(super) fn read(z: &mut Archive<'_>) -> Result<BTreeMap<Target, Master>> {
    Target::ALL
        .into_iter()
        .map(|target| {
            let current = if let Some(path) = notes::related(z, PRESENTATION, target.kind())? {
                let xml = part(z, &path)?;
                settings(Document::parse(&xml)?.root_element())?
            } else {
                Settings::default()
            };
            Ok((
                target,
                Master {
                    settings: current,
                    version: 0,
                },
            ))
        })
        .collect()
}

fn text_xml(
    xml: &str,
    original: Option<Node<'_, '_>>,
    text: &str,
    field: Option<&DateField>,
    numeric: bool,
    right: bool,
) -> String {
    let paragraph = original.and_then(|shape| text_paragraphs(shape).next());
    let original_run = paragraph.and_then(|p| {
        p.children()
            .find(|n| n.has_tag_name((A, "r")) || n.has_tag_name((A, "fld")))
    });
    let raw = |n: Node<'_, '_>| xml[n.range()].to_owned();
    let style = original_run
        .and_then(|run| child(run, A, "rPr"))
        .map_or_else(|| r#"<a:rPr sz="1200"/>"#.to_owned(), raw);
    let align = if right { "r" } else { "l" };
    let ppr = paragraph
        .and_then(|node| child(node, A, "pPr"))
        .map_or_else(|| format!(r#"<a:pPr algn="{align}"/>"#), raw);
    let ending = paragraph
        .and_then(|node| child(node, A, "endParaRPr"))
        .map(raw)
        .unwrap_or_default();
    if numeric || field.is_some() {
        let (kind, language) = if let Some(field) = field {
            (field.field_type(), field.language.as_str())
        } else {
            ("slidenum".into(), "")
        };
        let mut style = style;
        if !language.is_empty() {
            let original_style = original_run.and_then(|run| child(run, A, "rPr"));
            if let Some((node, lang)) =
                original_style.and_then(|node| node.attribute_node("lang").map(|lang| (node, lang)))
            {
                let span = lang.range_value();
                let start = node.range().start;
                style.replace_range(
                    span.start - start..span.end - start,
                    &insert::escape(language),
                );
            } else if let Some(at) = style.find([' ', '/', '>']) {
                style.insert_str(at, &format!(r#" lang="{}""#, insert::escape(language)));
            }
        }
        let id = original_run
            .and_then(|node| node.attribute("id"))
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{{{:X}}}", uuid::Uuid::new_v4()));
        let id = insert::escape(&id);
        let value = insert::escape(if numeric { "‹#›" } else { text }).replace('>', "&gt;");
        return format!(
            r#"<a:p xmlns:a="{A}">{ppr}<a:fld id="{id}" type="{kind}">{style}<a:t>{value}</a:t></a:fld>{ending}</a:p>"#
        );
    }
    text.split('\n').map(|line| {
        let value = insert::escape(line).replace('>', "&gt;");
        format!(r#"<a:p xmlns:a="{A}">{ppr}<a:r>{style}<a:t xml:space="preserve">{value}</a:t></a:r>{ending}</a:p>"#)
    }).collect()
}

fn visibility(
    root: Node<'_, '_>,
    values: [bool; 4],
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    if let Some(hf) = child(root, P, "hf") {
        let mut additions = String::new();
        for (kind, on) in SLOTS.into_iter().zip(values) {
            if let Some(attr) = hf.attribute_node(kind) {
                spans.push((attr.range_value(), if on { "1" } else { "0" }.into()));
            } else if !on {
                additions.push_str(&format!(r#" {kind}="0""#));
            }
        }
        let raw = &hf.document().input_text()[hf.range()];
        let at = hf.range().start
            + raw
                .find(|c: char| c.is_whitespace() || matches!(c, '/' | '>'))
                .context("无效的页眉页脚配置")?;
        spans.push((at..at, additions));
    } else {
        let clr = child(root, P, "clrMap").context("打印母版缺少配色映射")?;
        let at = clr.range().end;
        let attrs: String = SLOTS
            .into_iter()
            .zip(values)
            .filter(|(_, on)| !on)
            .map(|(kind, _)| format!(r#" {kind}="0""#))
            .collect();
        spans.push((at..at, format!(r#"<p:hf xmlns:p="{P}"{attrs}/>"#)));
    }
    Ok(())
}

fn patch(mut xml: String, next: &Settings, size: [i64; 2]) -> Result<String> {
    let doc = Document::parse(&xml)?;
    let root = doc.root_element();
    let before = settings(root)?;
    let tree = shape_tree(root).context("打印母版缺少对象树")?;
    let mut id = last_id(tree);
    let mut native_index = tree
        .children()
        .filter_map(placeholder::occupied_index)
        .max()
        .unwrap_or(0);
    let visible = next.visible();
    let texts = next.texts();
    let changed = [
        before.header != next.header,
        before.date != next.date || before.date_field != next.date_field,
        before.footer != next.footer,
        false,
    ];
    let mut spans = Vec::new();
    let mut additions = String::new();
    for (index, (kind, slot)) in SLOTS.into_iter().zip(slots(tree)).enumerate() {
        let is_date = kind == "dt";
        let numeric = kind == "sldNum";
        let right = matches!(index, 1 | 3);
        let lower = index >= 2;
        if let Some(shape) = slot {
            set_hidden(&xml, shape, !visible[index], &mut spans)?;
            if !changed[index] {
                continue;
            }
            let replacement = text_xml(
                &xml,
                Some(shape),
                texts[index],
                is_date.then_some(next.date_field.as_ref()).flatten(),
                numeric,
                right,
            );
            spans.push(replace_paragraphs(&xml, shape, replacement)?);
        } else if visible[index] || changed[index] {
            id = id.checked_add(1).context("打印母版的对象编号已用尽")?;
            native_index = native_index
                .checked_add(1)
                .context("打印母版的占位符编号已用尽")?;
            let [width, height] = size;
            let x = if right { width * 3884613 / 6858000 } else { 0 };
            let w = width * 13 / 30;
            let h = height * 458788 / 9144000;
            let y = if lower { height - h } else { 0 };
            let frame =
                format!(r#"<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>"#);
            let text = text_xml(
                &xml,
                None,
                texts[index],
                is_date.then_some(next.date_field.as_ref()).flatten(),
                numeric,
                right,
            );
            let mut new_slot = notes::placeholder(id, kind, native_index, &frame, Some(&text));
            if lower {
                new_slot = new_slot.replacen("<a:bodyPr/>", r#"<a:bodyPr anchor="b"/>"#, 1);
            }
            if visible[index] {
                additions.push_str(&new_slot);
            } else {
                additions.push_str(&new_slot.replacen(
                    "<p:cNvPr id=",
                    r#"<p:cNvPr hidden="1" id="#,
                    1,
                ));
            }
        }
    }
    if !additions.is_empty() {
        spans.push(text_span(tree, &xml, additions)?);
    }
    visibility(root, visible, &mut spans)?;
    spans.sort_by_key(|(span, _)| (span.start, span.end));
    for (range, value) in spans.into_iter().rev() {
        xml.replace_range(range, &value);
    }
    Ok(xml)
}

fn copy_paragraph(xml: &str, node: Node<'_, '_>) -> Result<String> {
    let raw = &xml[node.range()];
    let head = raw
        .find(|ch: char| ch.is_whitespace() || matches!(ch, '>' | '/'))
        .context("无效的母版日期或页眉段落")?;
    let mut copy = raw.to_owned();
    let namespaces: String = node
        .namespaces()
        .filter(|ns| ns.name() != Some("xml"))
        .filter_map(|ns| {
            let name = ns
                .name()
                .map_or_else(|| "xmlns".to_owned(), |prefix| format!("xmlns:{prefix}"));
            (!raw[..raw.find('>').unwrap_or(raw.len())].contains(&format!("{name}=")))
                .then(|| format!(r#" {name}="{}""#, insert::escape(ns.uri())))
        })
        .collect();
    copy.insert_str(head, &namespaces);
    Ok(copy)
}

pub(super) fn sync_notes(mut xml: String, master: &str, changed: [bool; 4]) -> Result<String> {
    let native = Document::parse(master)?;
    let root = native.root_element();
    let visible = settings(root)?.visible();
    let master_tree = shape_tree(root).context("备注母版缺少对象树")?;
    let doc = Document::parse(&xml)?;
    let tree = shape_tree(doc.root_element()).context("备注页缺少对象树")?;
    let mut id = last_id(tree);
    let mut spans = Vec::new();
    let mut additions = String::new();
    for (index, (slot, template)) in slots(tree).into_iter().zip(slots(master_tree)).enumerate() {
        if !changed[index] {
            continue;
        }
        if let Some(shape) = slot {
            set_hidden(&xml, shape, !visible[index], &mut spans)?;
        }
        if !visible[index] {
            continue;
        }
        let template = template.context("备注母版页眉页脚槽位缺失")?;
        let text = text_paragraphs(template)
            .map(|p| copy_paragraph(master, p))
            .collect::<Result<String>>()?;
        if let Some(shape) = slot {
            spans.push(replace_paragraphs(&xml, shape, text)?);
        } else {
            id = id.checked_add(1).context("备注页对象编号已用尽")?;
            let placeholder_index =
                placeholder::occupied_index(template).context("无效的母版槽位编号")?;
            additions.push_str(&notes::placeholder(
                id,
                SLOTS[index],
                placeholder_index,
                "",
                Some(&text),
            ));
        }
    }
    if !additions.is_empty() {
        spans.push(text_span(tree, &xml, additions)?);
    }
    spans.sort_by_key(|(span, _)| (span.start, span.end));
    for (range, value) in spans.into_iter().rev() {
        xml.replace_range(range, &value);
    }
    Ok(xml)
}

pub(crate) fn same_notes_body(left: Option<&str>, right: Option<&str>) -> bool {
    if left == right {
        return true;
    }
    let strip = |xml: &str| -> Result<String> {
        let doc = Document::parse(xml)?;
        let tree = shape_tree(doc.root_element()).context("备注页缺少对象树")?;
        let mut ranges: Vec<_> = slots(tree)
            .into_iter()
            .flatten()
            .map(|shape| shape.range())
            .collect();
        ranges.sort_by_key(|range| range.start);
        let mut out = xml.to_owned();
        for range in ranges.into_iter().rev() {
            out.replace_range(range, "");
        }
        Ok(out)
    };
    let body = |raw: Option<&str>| raw.map_or_else(|| Ok(notes::fresh_notes("")), strip);
    matches!((body(left), body(right)), (Ok(a), Ok(b)) if a == b)
}

pub(crate) fn apply(
    bytes: &[u8],
    edits: &mut Edits,
    new_pages: &[&str],
) -> Result<Option<Vec<u8>>> {
    let updates = Target::ALL
        .into_iter()
        .filter_map(|target| edits.remove(&target.key()).map(|raw| (target, raw)))
        .collect::<Vec<_>>();
    if updates.is_empty() && new_pages.is_empty() {
        return Ok(None);
    }
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let presentation = part(&mut z, PRESENTATION)?;
    let doc = Document::parse(&presentation)?;
    let size = child(doc.root_element(), P, "notesSz")
        .and_then(|node| {
            Some([
                node.attribute("cx")?.parse().ok()?,
                node.attribute("cy")?.parse().ok()?,
            ])
        })
        .unwrap_or([6858000, 9144000]);
    let mut types = part(&mut z, TYPES)?;
    let types_len = types.len();
    let mut entries = BTreeMap::new();
    let mut notes_updated = false;
    for (target, raw) in updates {
        let next: Settings = serde_json::from_str(&raw)?;
        next.validate()?;
        let path = if let Some(existing) = notes::related(&mut z, PRESENTATION, target.kind())? {
            existing
        } else {
            if next == Settings::default() {
                continue;
            }
            notes::new_master(&mut z, &mut entries, &mut types, target)?
        };
        let original = if let Some(bytes) = entries.remove(&path) {
            String::from_utf8(bytes)?
        } else {
            part(&mut z, &path)?
        };
        let before = settings(Document::parse(&original)?.root_element())?;
        let updated = patch(original, &next, size)?;
        if target == Target::Notes {
            notes_updated = true;
            let flags = next.changed_slots(&before);
            let (_, _, slides) = pages(&mut z, &doc)?;
            for SlidePart { path: slide, .. } in slides {
                if let Some(note) = notes::related(&mut z, &slide, "notesSlide")? {
                    if notes::related(&mut z, &note, target.kind())?
                        .as_deref()
                        .is_some_and(|id| id != path)
                    {
                        continue;
                    }
                    let xml = part(&mut z, &note)?;
                    let next_xml = sync_notes(xml.clone(), &updated, flags)?;
                    if next_xml != xml {
                        entries.insert(note, next_xml.into_bytes());
                    }
                } else {
                    let xml = sync_notes(notes::fresh_notes(""), &updated, [true; 4])?;
                    notes::add_page(&mut z, &mut entries, &mut types, &slide, &path, xml)?;
                }
            }
        }
        entries.insert(path, updated.into_bytes());
    }
    if !notes_updated
        && !new_pages.is_empty()
        && let Some(master) = notes::related(&mut z, PRESENTATION, Target::Notes.kind())?
    {
        let xml = part(&mut z, &master)?;
        let doc = Document::parse(&xml)?;
        if settings(doc.root_element())?
            .visible()
            .into_iter()
            .any(|on| on)
        {
            for slide in new_pages {
                if notes::related(&mut z, slide, "notesSlide")?.is_none() {
                    let body = sync_notes(notes::fresh_notes(""), &xml, [true; 4])?;
                    notes::add_page(&mut z, &mut entries, &mut types, slide, &master, body)?;
                }
            }
        }
    }
    if types.len() != types_len {
        entries.insert(TYPES.into(), types.into_bytes());
    }
    if entries.is_empty() {
        return Ok(None);
    }
    Ok(Some(insert::write_parts(z, entries)?))
}
