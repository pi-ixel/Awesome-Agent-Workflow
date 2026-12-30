use super::{
    Document, Node, R, insert, insert::link, part, remove, rich_text, table_theme::SlideTheme,
};
use crate::document::{Edits, NoteValue, SpeakerNotes, TextFlow, TextParagraph};
use anyhow::{Context, Result};
use std::{collections::BTreeMap, io::Cursor};
use zip::ZipArchive;

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PRESENTATION: &str = "ppt/presentation.xml";
const TYPES: &str = "[Content_Types].xml";
const TREE_PROPERTIES: &str =
    r#"<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>"#;
const CLR_MAP: &str = r#"<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>"#;
const CLR_OVERRIDE: &str = "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>";

type Archive<'a> = ZipArchive<Cursor<&'a [u8]>>;

fn children<'a, 'b>(node: Node<'a, 'b>, name: &str) -> Option<Node<'a, 'b>> {
    node.children().find(|n| n.tag_name().name() == name)
}

fn body<'a, 'b>(tree: Node<'a, 'b>) -> Option<Node<'a, 'b>> {
    tree.children()
        .filter(|n| n.tag_name().name() == "sp")
        .find(|shape| {
            children(*shape, "nvSpPr")
                .and_then(|n| children(n, "nvPr"))
                .and_then(|n| children(n, "ph"))
                .and_then(|n| n.attribute("type"))
                == Some("body")
        })
}

pub(super) fn related(z: &mut Archive<'_>, owner: &str, kind: &str) -> Result<Option<String>> {
    let path = insert::rel_path(owner)?;
    if z.index_for_name(&path).is_none() {
        return Ok(None);
    }
    let xml = part(z, &path)?;
    Document::parse(&xml)?
        .root_element()
        .children()
        .find(|node| {
            node.attribute("TargetMode") != Some("External")
                && node.attribute("Type").and_then(|v| v.rsplit('/').next()) == Some(kind)
        })
        .map(|node| remove::target(owner, node.attribute("Target").context("缺少备注关系目标")?))
        .transpose()
}

fn paragraph_text(paragraph: Node<'_, '_>) -> String {
    paragraph
        .children()
        .filter_map(|node| match node.tag_name().name() {
            "r" | "fld" => children(node, "t").and_then(|t| t.text()),
            "br" => Some("\n"),
            _ => None,
        })
        .collect()
}

pub(super) fn read(z: &mut Archive<'_>, slide: &str) -> Result<SpeakerNotes> {
    let path = related(z, slide, "notesSlide")?;
    let xml = path.as_deref().map(|path| part(z, path)).transpose()?;
    model(z, slide, xml)
}

fn master_path(z: &mut Archive<'_>, slide: &str) -> Result<Option<String>> {
    if let Some(path) = related(z, slide, "notesSlide")?
        && let Some(master) = related(z, &path, "notesMaster")?
    {
        return Ok(Some(master));
    }
    related(z, PRESENTATION, "notesMaster")
}

fn model(z: &mut Archive<'_>, slide: &str, xml: Option<String>) -> Result<SpeakerNotes> {
    let Some(xml) = xml else {
        return Ok(SpeakerNotes::default());
    };
    let doc = Document::parse(&xml)?;
    let master = master_path(z, slide)?;
    let master_xml = master.as_deref().map(|p| part(z, p)).transpose()?;
    let master_doc = master_xml.as_deref().map(Document::parse).transpose()?;
    let defaults = master_doc
        .as_ref()
        .and_then(|doc| children(doc.root_element(), "notesStyle"));
    let theme = match master {
        Some(_) => SlideTheme::load_for_notes(z, doc.root(), master)?,
        None => SlideTheme::load(z, slide, doc.root(), false)?,
    };
    let paragraphs = tree(&doc)
        .and_then(body)
        .map(|shape| rich_text::read(shape, defaults, &theme, false, None, &[]))
        .unwrap_or_default();
    let text = paragraphs
        .iter()
        .map(|paragraph| {
            paragraph
                .runs
                .iter()
                .map(|run| run.text.as_str())
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n");
    Ok(SpeakerNotes {
        text,
        version: 0,
        paragraphs,
        xml: Some(xml),
    })
}

pub(crate) fn restore(
    source: &[u8],
    slide: &str,
    previous: &SpeakerNotes,
    value: NoteValue,
    version: u64,
) -> Result<SpeakerNotes> {
    let xml = match value {
        NoteValue::Native { xml } => xml,
        NoteValue::Plain(text) if previous.text == text => previous.xml.clone(),
        NoteValue::Plain(text) => match &previous.xml {
            Some(xml) => Some(update_notes(xml.clone(), &text)?),
            None => Some(fresh_notes(&text)),
        },
    };
    let mut notes = model(&mut ZipArchive::new(Cursor::new(source))?, slide, xml)?;
    notes.version = version;
    Ok(notes)
}

pub(crate) fn patch(
    source: &[u8],
    slide: &str,
    current: &SpeakerNotes,
    paragraphs: Vec<TextParagraph>,
) -> Result<NoteValue> {
    let mut z = ZipArchive::new(Cursor::new(source))?;
    let master = master_path(&mut z, slide)?
        .map(|p| part(&mut z, &p))
        .transpose()?;
    let master = master.as_deref().map(Document::parse).transpose()?;
    let defaults = master
        .as_ref()
        .and_then(|doc| children(doc.root_element(), "notesStyle"));
    let mut xml = current.xml.clone().context("缺少源备注")?;
    let doc = Document::parse(&xml)?;
    let shape = tree(&doc).and_then(body).context("缺少备注正文")?;
    let mut spans = Vec::new();
    rich_text::patch_flow(
        shape,
        &xml,
        defaults,
        TextFlow {
            active: true,
            plain_text: None,
            paragraphs,
        },
        None,
        &mut spans,
    )?;
    for (range, content) in spans.into_iter().rev() {
        xml.replace_range(range, &content);
    }
    Ok(NoteValue::Native { xml: Some(xml) })
}

pub(crate) fn edit_color(
    source: &[u8],
    slide: &str,
    value: &str,
) -> Result<(String, crate::document::Paint)> {
    let mut z = ZipArchive::new(Cursor::new(source))?;
    let path = related(&mut z, slide, "notesSlide")?;
    let xml = path.as_deref().map(|path| part(&mut z, path)).transpose()?;
    let doc = xml.as_deref().map(Document::parse).transpose()?;
    let Some(master) = master_path(&mut z, slide)? else {
        return super::text_outline::edit_color(source, slide, value);
    };
    let master_xml = part(&mut z, &master)?;
    let master_doc = Document::parse(&master_xml)?;
    let root = doc.as_ref().unwrap_or(&master_doc).root();
    let theme = SlideTheme::load_for_notes(&mut z, root, Some(master))?;
    super::text_outline::resolve_color(value, &theme)
}

fn tree<'a, 'b>(doc: &'a Document<'b>) -> Option<Node<'a, 'b>> {
    children(doc.root_element(), "cSld").and_then(|data| children(data, "spTree"))
}

fn paragraphs(text: &str, original: &[Node<'_, '_>], xml: &str) -> String {
    text.split('\n')
        .enumerate()
        .map(|(i, line)| {
            let previous = original.get(i).copied();
            if let Some(p) = previous
                && paragraph_text(p) == line
            {
                return xml[p.range()].to_owned();
            }
            let properties = previous
                .and_then(|p| children(p, "pPr"))
                .map_or("", |n| &xml[n.range()]);
            let ending = previous
                .and_then(|p| children(p, "endParaRPr"))
                .map_or("", |n| &xml[n.range()]);
            let style = previous
                .and_then(|p| children(p, "r"))
                .and_then(|r| children(r, "rPr"))
                .map_or("", |n| &xml[n.range()]);
            let run = if line.is_empty() {
                String::new()
            } else {
                let text = insert::escape(line).replace('>', "&gt;");
                format!(r#"<a:r>{style}<a:t xml:space="preserve">{text}</a:t></a:r>"#)
            };
            format!(r#"<a:p xmlns:a="{A}">{properties}{run}{ending}</a:p>"#)
        })
        .collect()
}

pub(super) fn placeholder(
    id: u32,
    kind: &str,
    index: u32,
    frame: &str,
    text: Option<&str>,
) -> String {
    let ns = insert::P;
    let locks = if kind == "sldImg" {
        r#"<p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr>"#
    } else {
        "<p:cNvSpPr/>"
    };
    let index = if index == 0 {
        String::new()
    } else {
        format!(r#" idx="{index}""#)
    };
    let tx = text.map_or_else(String::new, |p| {
        format!("<p:txBody><a:bodyPr/><a:lstStyle/>{p}</p:txBody>")
    });
    format!(
        r#"<p:sp xmlns:p="{ns}" xmlns:a="{A}"><p:nvSpPr><p:cNvPr id="{id}" name="{kind}"/>{locks}<p:nvPr><p:ph type="{kind}"{index}/></p:nvPr></p:nvSpPr><p:spPr>{frame}</p:spPr>{tx}</p:sp>"#
    )
}

pub(super) fn fresh_notes(text: &str) -> String {
    let ns = insert::P;
    let image = placeholder(2, "sldImg", 0, "", None);
    let note = placeholder(3, "body", 1, "", Some(&paragraphs(text, &[], "")));
    format!(
        r#"<p:notes xmlns:p="{ns}" xmlns:a="{A}"><p:cSld><p:spTree>{TREE_PROPERTIES}{image}{note}</p:spTree></p:cSld>{CLR_OVERRIDE}</p:notes>"#
    )
}

fn update_notes(mut xml: String, text: &str) -> Result<String> {
    let doc = Document::parse(&xml)?;
    let tree = tree(&doc).context("备注缺少对象树")?;
    if let Some(body) = body(tree) {
        if let Some(tx) = children(body, "txBody") {
            let original: Vec<_> = tx
                .children()
                .filter(|p| p.tag_name().name() == "p")
                .collect();
            if let (Some(first), Some(last)) = (original.first(), original.last()) {
                let range = first.range().start..last.range().end;
                let value = paragraphs(text, &original, &xml);
                xml.replace_range(range, &value);
                return Ok(xml);
            }
        }
        let ns = insert::P;
        let tx = format!(
            r#"<p:txBody xmlns:p="{ns}" xmlns:a="{A}"><a:bodyPr/><a:lstStyle/>{}</p:txBody>"#,
            paragraphs(text, &[], "")
        );
        if let Some(previous) = children(body, "txBody") {
            let span = previous.range();
            xml.replace_range(span, &tx);
        } else {
            let at = children(body, "spPr")
                .context("备注缺少形状属性")?
                .range()
                .end;
            xml.insert_str(at, &tx);
        }
    } else {
        let id = tree
            .descendants()
            .filter(|n| n.tag_name().name() == "cNvPr")
            .filter_map(|n| n.attribute("id")?.parse::<u32>().ok())
            .max()
            .unwrap_or(1)
            + 1;
        insert::insert_children(
            &mut xml,
            "spTree",
            &placeholder(id, "body", 1, "", Some(&paragraphs(text, &[], ""))),
        )?;
    }
    Ok(xml)
}

fn rels() -> String {
    format!(r#"<Relationships xmlns="{}"/>"#, insert::REL)
}

fn new_path(z: &Archive<'_>, entries: &BTreeMap<String, Vec<u8>>, stem: &str) -> String {
    (1..)
        .map(|i| format!("{stem}{i}.xml"))
        .find(|path| z.index_for_name(path).is_none() && !entries.contains_key(path))
        .unwrap()
}

fn add_type(types: &mut String, path: &str, kind: &str) -> Result<()> {
    let path = insert::escape(path);
    insert::insert_children(
        types,
        "Types",
        &format!(
            r#"<Override xmlns="http://schemas.openxmlformats.org/package/2006/content-types" PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.{kind}+xml"/>"#
        ),
    )
}

pub(super) fn new_master(
    z: &mut Archive<'_>,
    entries: &mut BTreeMap<String, Vec<u8>>,
    types: &mut String,
    target: super::print_fields::Target,
) -> Result<String> {
    use super::print_fields::Target;
    let kind = target.kind();
    let master = new_path(z, entries, &format!("ppt/{kind}s/{kind}"));
    // PowerPoint 要求每个打印母版有自己的主题部件。
    let theme = new_path(z, entries, "ppt/theme/theme");
    let original_theme = z
        .file_names()
        .find(|path| {
            path.strip_prefix("ppt/theme/theme").is_some_and(|suffix| {
                suffix
                    .strip_suffix(".xml")
                    .is_some_and(|n| n.parse::<u32>().is_ok())
            })
        })
        .map(str::to_owned);
    let theme_xml = if let Some(path) = original_theme {
        let rels = insert::rel_path(&path)?;
        if z.index_for_name(&rels).is_some() {
            entries.insert(insert::rel_path(&theme)?, part(z, &rels)?.into_bytes());
        }
        part(z, &path)?
    } else {
        super::create::theme()
    };
    insert::insert_children(
        types,
        "Types",
        &format!(
            r#"<Override xmlns="http://schemas.openxmlformats.org/package/2006/content-types" PartName="/{theme}" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>"#
        ),
    )?;
    entries.insert(theme.clone(), theme_xml.into_bytes());
    let mut master_links = rels();
    link(&mut master_links, "theme", &theme)?;
    entries.insert(insert::rel_path(&master)?, master_links.into_bytes());
    let mut presentation = pending_part(z, entries, PRESENTATION)?;
    let doc = Document::parse(&presentation)?;
    let ns = insert::P;
    let frame = |x, y, w, h| {
        format!(r#"<a:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{w}" cy="{h}"/></a:xfrm>"#)
    };
    let image = placeholder(
        2,
        "sldImg",
        2,
        &format!(
            "{}{}",
            frame(685800, 1143000, 5486400, 3086100),
            r#"<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="12700"><a:solidFill><a:prstClr val="black"/></a:solidFill></a:ln>"#
        ),
        Some("<a:p/>"),
    );
    let note = placeholder(
        3,
        "body",
        3,
        &frame(685800, 4400550, 5486400, 3600450),
        Some("<a:p/>"),
    );
    let (shapes, style) = match target {
        Target::Notes => (
            format!("{image}{note}"),
            "<p:notesStyle><a:lvl1pPr><a:defRPr sz=\"1200\"/></a:lvl1pPr></p:notesStyle>",
        ),
        Target::Handout => (String::new(), ""),
    };
    let xml = format!(
        r#"<p:{kind} xmlns:p="{ns}" xmlns:a="{A}"><p:cSld><p:spTree>{TREE_PROPERTIES}{shapes}</p:spTree></p:cSld>{CLR_MAP}{style}</p:{kind}>"#
    );
    entries.insert(master.clone(), xml.into_bytes());
    add_type(types, &master, kind)?;
    let path = insert::rel_path(PRESENTATION)?;
    let mut links = pending_part(z, entries, &path)?;
    let id = link(&mut links, kind, &master)?;
    entries.insert(path, links.into_bytes());
    let root = doc.root_element();
    let list = format!("{kind}IdLst");
    let reference = format!(r#"<p:{kind}Id xmlns:p="{ns}" xmlns:r="{R}" r:id="{id}"/>"#);
    if children(root, &list).is_some() {
        insert::insert_children(&mut presentation, &list, &reference)?;
    } else {
        let at = root
            .children()
            .find(|n| {
                n.is_element()
                    && n.tag_name().name() != "sldMasterIdLst"
                    && (target == Target::Notes || n.tag_name().name() != "notesMasterIdLst")
            })
            .context("缺少演示文稿布局")?
            .range()
            .start;
        presentation.insert_str(
            at,
            &format!(r#"<p:{list} xmlns:p="{ns}">{reference}</p:{list}>"#),
        );
    }
    entries.insert(PRESENTATION.to_owned(), presentation.into_bytes());
    Ok(master)
}

fn pending_part(
    z: &mut Archive<'_>,
    entries: &BTreeMap<String, Vec<u8>>,
    path: &str,
) -> Result<String> {
    if let Some(bytes) = entries.get(path) {
        return Ok(std::str::from_utf8(bytes)?.to_owned());
    }
    part(z, path)
}

pub(super) fn add_page(
    z: &mut Archive<'_>,
    entries: &mut BTreeMap<String, Vec<u8>>,
    types: &mut String,
    slide: &str,
    master: &str,
    xml: String,
) -> Result<()> {
    let path = new_path(z, entries, "ppt/notesSlides/notesSlide");
    let slide_link = insert::rel_path(slide)?;
    let mut links = if entries.contains_key(&slide_link) || z.index_for_name(&slide_link).is_some()
    {
        pending_part(z, entries, &slide_link)?
    } else {
        rels()
    };
    link(&mut links, "notesSlide", &path)?;
    entries.insert(slide_link, links.into_bytes());
    let mut links = rels();
    link(&mut links, "notesMaster", master)?;
    link(&mut links, "slide", slide)?;
    entries.insert(insert::rel_path(&path)?, links.into_bytes());
    add_type(types, &path, "notesSlide")?;
    entries.insert(path, xml.into_bytes());
    Ok(())
}

pub(crate) fn apply(bytes: &[u8], edits: &mut Edits) -> Result<Option<Vec<u8>>> {
    if !edits.keys().any(|key| key.ends_with("#notes")) {
        return Ok(None);
    }
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    let mut entries = BTreeMap::new();
    let mut master = related(&mut z, PRESENTATION, "notesMaster")?;
    let mut types = part(&mut z, TYPES)?;
    let original_types = types.len();
    let keys: Vec<_> = edits
        .keys()
        .filter(|key| key.ends_with("#notes"))
        .cloned()
        .collect();
    for key in keys {
        let slide = key.strip_suffix("#notes").unwrap();
        let value: NoteValue = serde_json::from_str(&edits.remove(&key).unwrap())?;
        let NoteValue::Native { xml: Some(xml) } = value else {
            continue;
        };
        if let Some(path) = related(&mut z, slide, "notesSlide")? {
            entries.insert(path, xml.into_bytes());
        } else {
            if master.is_none() {
                master = Some(new_master(
                    &mut z,
                    &mut entries,
                    &mut types,
                    super::print_fields::Target::Notes,
                )?);
            }
            let master = master.as_deref().unwrap();
            let native_master = pending_part(&mut z, &entries, master)?;
            let xml = super::print_fields::sync_notes(xml, &native_master, [true; 4])?;
            add_page(&mut z, &mut entries, &mut types, slide, master, xml)?;
        }
    }
    if original_types != types.len() {
        entries.insert(TYPES.into(), types.into_bytes());
    }
    Ok(Some(insert::write_parts(z, entries)?))
}
