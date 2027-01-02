use super::insert::{BLANK, P, REL};
use super::*;

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const TREE: &str = r#"<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree>"#;
const MASTER: &str = "slideMasters/slideMaster1.xml";
const LAYOUT: &str = "slideLayouts/slideLayout1.xml";
const SLIDE: &str = "slides/slide1.xml";
const THEME: &str = "theme/theme1.xml";

fn relationships(items: &[(&str, &str, &str)]) -> String {
    let mut xml = format!(r#"<Relationships xmlns="{REL}">"#);
    for (id, kind, path) in items {
        xml.push_str(&format!(
            r#"<Relationship Id="{id}" Type="{R}/{kind}" Target="{path}"/>"#
        ));
    }
    xml.push_str("</Relationships>");
    xml
}
pub(super) fn theme() -> String {
    let colors = [
        ("dk1", "202124"),
        ("lt1", "FFFFFF"),
        ("dk2", "31343B"),
        ("lt2", "F3F4F6"),
        ("accent1", "3459D4"),
        ("accent2", "008576"),
        ("accent3", "C75036"),
        ("accent4", "7C5BBA"),
        ("accent5", "9E680B"),
        ("accent6", "287377"),
        ("hlink", "1656B9"),
        ("folHlink", "67469A"),
    ]
    .into_iter()
    .map(|(key, color)| format!(r#"<a:{key}><a:srgbClr val="{color}"/></a:{key}>"#))
    .collect::<String>();
    let fonts = ["majorFont", "minorFont"].into_iter().map(|kind| format!(
        r#"<a:{kind}><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/></a:{kind}>"#
    )).collect::<String>();
    let fills = "<a:solidFill><a:schemeClr val=\"phClr\"/></a:solidFill>".repeat(3);
    let lines = [9525, 19050, 28575]
        .into_iter()
        .map(|width| {
            format!(
                r#"<a:ln w="{width}"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>"#
            )
        })
        .collect::<String>();
    let effects = "<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3);
    format!(
        r#"<a:theme xmlns:a="{A}" name="AAW"><a:themeElements>
      <a:clrScheme name="AAW">{colors}</a:clrScheme><a:fontScheme name="AAW">{fonts}</a:fontScheme>
      <a:fmtScheme name="AAW"><a:fillStyleLst>{fills}</a:fillStyleLst><a:lnStyleLst>{lines}</a:lnStyleLst>
      <a:effectStyleLst>{effects}</a:effectStyleLst><a:bgFillStyleLst>{fills}</a:bgFillStyleLst></a:fmtScheme>
    </a:themeElements></a:theme>"#
    )
}
pub(crate) fn blank_deck() -> Result<Vec<u8>> {
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut types = String::from(
        r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>"#,
    );
    for (path, kind, xml) in [
        (
            "presentation.xml",
            "presentation.main",
            format!(
                r#"<p:presentation xmlns:p="{P}" xmlns:r="{R}">
          <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
          <p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>
          <p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/>
        </p:presentation>"#
            ),
        ),
        (
            MASTER,
            "slideMaster",
            format!(
                r#"<p:sldMaster xmlns:p="{P}" xmlns:a="{A}" xmlns:r="{R}"><p:cSld name="AAW">{TREE}</p:cSld>
          <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
          <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
        </p:sldMaster>"#
            ),
        ),
        (
            LAYOUT,
            "slideLayout",
            format!(
                r#"<p:sldLayout xmlns:p="{P}" xmlns:a="{A}" type="blank" preserve="1"><p:cSld name="Blank">{TREE}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"#
            ),
        ),
        (SLIDE, "slide", BLANK.into()),
        (THEME, "", theme()),
    ] {
        let content_type = if kind.is_empty() {
            "application/vnd.openxmlformats-officedocument.theme+xml".to_owned()
        } else {
            format!("application/vnd.openxmlformats-officedocument.presentationml.{kind}+xml")
        };
        types.push_str(&format!(
            r#"<Override PartName="/ppt/{path}" ContentType="{content_type}"/>"#
        ));
        z.start_file(format!("ppt/{path}"), options)?;
        z.write_all(xml.as_bytes())?;
    }
    types.push_str("</Types>");
    let master = format!("../{MASTER}");
    let layout = format!("../{LAYOUT}");
    let theme = format!("../{THEME}");
    for (path, xml) in [
        ("[Content_Types].xml", types),
        (
            "_rels/.rels",
            relationships(&[("rId1", "officeDocument", "ppt/presentation.xml")]),
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            relationships(&[("rId1", "slideMaster", MASTER), ("rId2", "slide", SLIDE)]),
        ),
        (
            "ppt/slideMasters/_rels/slideMaster1.xml.rels",
            relationships(&[("rId1", "slideLayout", &layout), ("rId2", "theme", &theme)]),
        ),
        (
            "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
            relationships(&[("rId1", "slideMaster", &master)]),
        ),
        (
            "ppt/slides/_rels/slide1.xml.rels",
            relationships(&[("rId1", "slideLayout", &layout)]),
        ),
    ] {
        z.start_file(path, options)?;
        z.write_all(xml.as_bytes())?;
    }
    Ok(z.finish()?.into_inner())
}
