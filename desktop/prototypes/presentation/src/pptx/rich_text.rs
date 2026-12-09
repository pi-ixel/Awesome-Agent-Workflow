use super::*;
use crate::document::RunStyle;
use std::{collections::BTreeMap, fmt::Write as _, ops::Range};

const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const P: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
const EMPTY_TEXT_SHAPE: &str = r#"<p:sp xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:spPr><a:prstGeom prst="roundRect"/></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>"#;
fn text_body<'a, 'i>(sp: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    sp.children()
        .find(|n| n.has_tag_name((P, "txBody")) || n.has_tag_name((A, "txBody")))
}
fn paragraphs<'a, 'i>(sp: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    text_body(sp)
        .into_iter()
        .flat_map(|tx| tx.children().filter(|n| n.has_tag_name((A, "p"))))
}
fn runs<'a, 'i>(p: Node<'a, 'i>) -> impl Iterator<Item = Node<'a, 'i>> {
    p.children().filter(|n| {
        n.tag_name().namespace() == Some(A) && matches!(n.tag_name().name(), "r" | "br" | "fld")
    })
}
fn child<'a, 'i>(node: Node<'a, 'i>, tag: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|child| child.has_tag_name((A, tag)))
}

fn is_slide_number(node: Node<'_, '_>) -> bool {
    node.has_tag_name((A, "fld")) && node.attribute("type") == Some("slidenum")
}

fn automatic_field(node: Node<'_, '_>, cache: &str) -> Option<AutomaticField> {
    if !node.has_tag_name((A, "fld")) {
        return None;
    }
    if is_slide_number(node) {
        return Some(AutomaticField::SlideNumber(cache.into()));
    }
    let language = child(node, "rPr").and_then(|style| style.attribute("lang"));
    let date = crate::date_field::DateField::parse(node.attribute("type")?, language)?;
    Some(AutomaticField::Date(date, cache.into()))
}

pub(super) fn update_slide_numbers(xml: &mut String, number: &str) -> Result<bool> {
    if !xml.contains("slidenum") {
        return Ok(false);
    }
    let doc = Document::parse(xml)?;
    let spans = doc
        .descendants()
        .filter(|node| is_slide_number(*node))
        .filter_map(|field| match child(field, "t") {
            Some(text) if text.text() == Some(number) => None,
            Some(text) => Some(text_span(text, xml, number.to_owned())),
            None => Some(text_span(
                field,
                xml,
                format!(r#"<a:t xmlns:a="{A}">{number}</a:t>"#),
            )),
        })
        .collect::<Result<Vec<_>>>()?;
    let changed = !spans.is_empty();
    for (range, value) in spans.into_iter().rev() {
        xml.replace_range(range, &value);
    }
    Ok(changed)
}

type Styles<'a, 'i> = [Option<Node<'a, 'i>>; 5];

#[derive(Default)]
struct RunInheritance<'a, 'i> {
    outline: Option<Node<'a, 'i>>,
    highlight: bool,
    language: Option<&'a str>,
}

fn has_highlight(styles: Styles<'_, '_>) -> bool {
    styles
        .into_iter()
        .flatten()
        .any(|style| child(style, "highlight").is_some())
}

fn paragraph_depth(paragraph: Node<'_, '_>) -> u8 {
    let props = child(paragraph, "pPr");
    props
        .and_then(|node| node.attribute("lvl"))
        .and_then(|level| level.parse::<u8>().ok())
        .filter(|&level| level < 9)
        .unwrap_or(0)
}

fn paragraph_level(paragraph: Node<'_, '_>) -> String {
    format!("lvl{}pPr", paragraph_depth(paragraph) + 1)
}

fn paragraph_styles<'a, 'i>(paragraph: Node<'a, 'i>, deck: Option<Node<'a, 'i>>) -> Styles<'a, 'i> {
    let props = child(paragraph, "pPr");
    let level = paragraph_level(paragraph);
    let list = paragraph.parent().and_then(|text| child(text, "lstStyle"));
    [
        props,
        list.and_then(|list| child(list, &level)),
        list.and_then(|list| child(list, "defPPr")),
        deck.and_then(|deck| child(deck, &level)),
        deck.and_then(|deck| child(deck, "defPPr")),
    ]
}

fn default_run_styles<'a, 'i>(
    paragraph: Node<'a, 'i>,
    deck: Option<Node<'a, 'i>>,
) -> Styles<'a, 'i> {
    paragraph_styles(paragraph, deck).map(|node| node.and_then(|node| child(node, "defRPr")))
}
pub(super) fn read(
    sp: Node<'_, '_>,
    deck_default: Option<Node<'_, '_>>,
    theme: &table_theme::SlideTheme,
    seed_empty: bool,
    placeholder: Option<&super::placeholder::Inheritance<'_, '_>>,
    pictures: &super::picture::BulletPictures<'_, '_>,
) -> Vec<TextParagraph> {
    let role = sp
        .children()
        .find(|node| node.tag_name().name() == "style")
        .and_then(|node| child(node, "fontRef"))
        .and_then(|node| node.attribute("idx"));
    if seed_empty && paragraphs(sp).next().is_none() {
        let seed = Document::parse(EMPTY_TEXT_SHAPE).expect("固定的空白图形");
        return read_paragraphs(
            paragraphs(seed.root_element()),
            deck_default,
            theme,
            None,
            true,
            role,
            placeholder,
            pictures,
        );
    }
    read_paragraphs(
        paragraphs(sp),
        deck_default,
        theme,
        None,
        seed_empty,
        role,
        placeholder,
        pictures,
    )
}

pub(super) struct CellTextStyle<'a> {
    pub font: &'a str,
    pub size: f64,
    pub color: &'a str,
    pub bold: bool,
}

pub(super) fn read_paragraphs<'a, 'input>(
    paragraphs: impl IntoIterator<Item = Node<'a, 'input>>,
    deck_default: Option<Node<'a, 'input>>,
    theme: &table_theme::SlideTheme,
    cell: Option<CellTextStyle<'_>>,
    seed_empty: bool,
    role: Option<&str>,
    placeholder: Option<&super::placeholder::Inheritance<'a, 'input>>,
    pictures: &super::picture::BulletPictures<'_, '_>,
) -> Vec<TextParagraph> {
    paragraphs
        .into_iter()
        .enumerate()
        .map(|(paragraph, p)| {
            let native_styles = paragraph_styles(p, deck_default);
            let local_defaults =
                native_styles.map(|node| node.and_then(|node| child(node, "defRPr")));
            let inherited = placeholder.map_or([None; 6], |source| {
                source.paragraph_styles(&paragraph_level(p))
            });
            let paragraph_styles = || {
                native_styles[..3]
                    .iter()
                    .chain(&inherited)
                    .chain(&native_styles[3..])
                    .copied()
            };
            let defaults = || {
                paragraph_styles()
                    .flatten()
                    .filter_map(|node| child(node, "defRPr"))
            };
            let end = child(p, "endParaRPr");
            let seed = seed_empty && runs(p).next().is_none();
            let mut result = TextParagraph {
                source: paragraph,
                source_defaults: source_defaults([
                    local_defaults[0],
                    local_defaults[1],
                    local_defaults[3],
                ]),
                end_size: end
                    .into_iter()
                    .chain(defaults())
                    .find_map(|node| node.attribute("sz").and_then(|s| s.parse::<f64>().ok()))
                    .map(|size| size / 75.),
                layout: None,
                tabs: paragraph_tabs(paragraph_styles()),
                list_style: list_style(paragraph_depth(p), paragraph_styles(), theme, pictures),
                marker_size_override: None,
                marker_image_override: None,
                marker_choice_override: None,
                indent_override: None,
                spacing_override: None,
                align_override: None,
                rtl: paragraph_styles()
                    .flatten()
                    .find_map(read_paragraph_direction),
                rtl_override: None,
                align: paragraph_styles()
                    .flatten()
                    .find_map(|n| n.attribute("algn"))
                    .unwrap_or("l")
                    .into(),
                runs: runs(p)
                    .map(Some)
                    .chain(seed.then_some(None))
                    .enumerate()
                    .map(|(run, r)| {
                        let item = r.and_then(|r| child(r, "t"));
                        let local = r.map_or(end, |r| child(r, "rPr"));
                        let styles = || local.into_iter().chain(defaults());
                        let style_attr = |key| styles().find_map(|n| n.attribute(key));
                        let face = |node, tag| {
                            child(node, tag)
                                .and_then(|node| node.attribute("typeface"))
                                .filter(|name| !name.is_empty())
                        };
                        let local_face = |tag| {
                            local
                                .into_iter()
                                .chain(
                                    native_styles[..3]
                                        .iter()
                                        .chain(&inherited)
                                        .copied()
                                        .flatten()
                                        .filter_map(|node| child(node, "defRPr")),
                                )
                                .find_map(|node| face(node, tag))
                        };
                        let default_face = |tag| {
                            local_defaults[3..]
                                .iter()
                                .copied()
                                .flatten()
                                .find_map(|node| face(node, tag))
                        };
                        let latin = local_face("latin")
                            .or(match role {
                                Some("major") => Some("+mj-lt"),
                                Some("minor") => Some("+mn-lt"),
                                _ => None,
                            })
                            .or_else(|| default_face("latin"));
                        let script_fonts = [("ea", "+mj-ea", "+mn-ea"), ("cs", "+mj-cs", "+mn-cs")]
                            .map(|(script, major, minor)| {
                                local_face(script)
                                    .or(match latin {
                                        Some("+mj-lt") => Some(major),
                                        Some("+mn-lt") => Some(minor),
                                        _ => None,
                                    })
                                    .or_else(|| default_face(script))
                                    .and_then(|face| theme.latin_font(face))
                                    .map(str::to_owned)
                            });
                        let font = latin.and_then(|font| theme.latin_font(font));
                        let fill = styles().find_map(|style| {
                            style.children().find(|node| {
                                node.tag_name().namespace() == Some(A)
                                    && matches!(
                                        node.tag_name().name(),
                                        "solidFill"
                                            | "noFill"
                                            | "gradFill"
                                            | "pattFill"
                                            | "blipFill"
                                            | "grpFill"
                                    )
                            })
                        });
                        let run_color = fill
                            .and_then(|node| child(node, "srgbClr"))
                            .and_then(|c| c.attribute("val"))
                            .filter(|s| s.len() == 6 && s.bytes().all(|b| b.is_ascii_hexdigit()))
                            .map(|s| format!("#{s}"));
                        let (font, color) = if let Some(cell) = &cell {
                            (
                                font.or(Some(cell.font)).map(str::to_owned),
                                fill.and_then(|fill| theme.color(fill))
                                    .or_else(|| Some(cell.color.to_owned())),
                            )
                        } else {
                            (
                                font.map(str::to_owned),
                                if placeholder.is_some() {
                                    fill.and_then(|fill| theme.color(fill))
                                } else {
                                    run_color
                                },
                            )
                        };
                        TextRun {
                            source: [paragraph, run],
                            text: if r.is_some_and(|r| r.has_tag_name((A, "br"))) {
                                "\n".into()
                            } else {
                                item.and_then(|n| n.text()).unwrap_or_default().into()
                            },
                            version: 0,
                            editable: r.is_none_or(|r| r.has_tag_name((A, "r")) && item.is_some()),
                            automatic_field: r.and_then(|node| {
                                automatic_field(
                                    node,
                                    item.and_then(|node| node.text()).unwrap_or_default(),
                                )
                            }),
                            date_override: None,
                            font,
                            script_fonts,
                            size: style_attr("sz")
                                .and_then(|s| s.parse::<f64>().ok())
                                .map(|n| n / 75.)
                                .or_else(|| cell.as_ref().map(|style| style.size)),
                            color,
                            highlight: styles()
                                .find_map(|style| child(style, "highlight"))
                                .and_then(|node| theme.paint(node, None).ok())
                                .filter(|paint| paint.color.is_some() && paint.opacity > 0.),
                            bold: style_attr("b").map_or_else(
                                || cell.as_ref().is_some_and(|style| style.bold),
                                |value| matches!(value, "1" | "true" | "on"),
                            ),
                            italic: matches!(style_attr("i"), Some("1" | "true")),
                            underline: style_attr("u").is_some_and(|u| u != "none"),
                            underline_style: style_attr("u").map(str::to_owned),
                            strike: style_attr("strike").map(str::to_owned),
                            spacing: style_attr("spc")
                                .and_then(|raw| raw.parse::<i32>().ok())
                                .map(|value| f64::from(value) / 100.),
                            baseline: style_attr("baseline").and_then(|raw| {
                                if let Some(percent) = raw.strip_suffix('%') {
                                    percent
                                        .parse::<f64>()
                                        .ok()
                                        .filter(|value| value.is_finite())
                                } else {
                                    raw.parse::<i32>()
                                        .ok()
                                        .map(|value| f64::from(value) / 1000.)
                                }
                            }),
                            kern: style_attr("kern").and_then(|raw| raw.parse::<u32>().ok()),
                            outline: styles()
                                .find_map(|style| child(style, "ln"))
                                .map(|line| text_outline::read(line, theme, false)),
                            style_override: None,
                        }
                    })
                    .collect(),
            };
            result.layout = Some(paragraph_layout(
                &result,
                paragraph_styles(),
                cell.as_ref().map_or(24., |cell| cell.size),
            ));
            result
        })
        .collect()
}

fn paragraph_tabs<'a, 'i: 'a>(
    styles: impl Iterator<Item = Option<Node<'a, 'i>>> + Clone,
) -> Option<ParagraphTabs> {
    let spacing = styles
        .clone()
        .flatten()
        .find_map(|node| node.attribute("defTabSz")?.parse::<u32>().ok())
        .filter(|spacing| *spacing > 0 && *spacing != 914400);
    let mut stops: Vec<_> = styles
        .flatten()
        .find_map(|node| child(node, "tabLst"))
        .into_iter()
        .flat_map(|list| list.children())
        .filter(|node| node.has_tag_name((A, "tab")))
        .filter_map(|node| {
            let position = node.attribute("pos")?.parse().ok()?;
            let alignment = match node.attribute("algn") {
                Some("ctr") => TabAlignment::Center,
                Some("r") => TabAlignment::Right,
                Some("dec") => TabAlignment::Decimal,
                _ => TabAlignment::Left,
            };
            Some(ParagraphTab(position, alignment))
        })
        .collect();
    stops.sort_by_key(|stop| stop.0);
    (spacing.is_some() || !stops.is_empty()).then_some(ParagraphTabs { spacing, stops })
}

fn list_style<'a, 'i: 'a>(
    level: u8,
    styles: impl Iterator<Item = Option<Node<'a, 'i>>> + Clone,
    theme: &table_theme::SlideTheme,
    pictures: &super::picture::BulletPictures<'_, '_>,
) -> Option<ParagraphListStyle> {
    let length = |name| {
        styles
            .clone()
            .flatten()
            .find_map(|node| node.attribute(name)?.parse::<i32>().ok())
            .unwrap_or_default()
    };
    let marker_kind = styles
        .clone()
        .flatten()
        .find_map(|node| {
            node.children().find(|child| {
                child.tag_name().namespace() == Some(A)
                    && matches!(
                        child.tag_name().name(),
                        "buNone" | "buChar" | "buAutoNum" | "buBlip"
                    )
            })
        })
        .and_then(|node| match node.tag_name().name() {
            "buChar" => Some(ParagraphMarkerKind::Character {
                text: node.attribute("char")?.to_owned(),
            }),
            "buAutoNum" => Some(ParagraphMarkerKind::Numbered {
                scheme: node.attribute("type")?.to_owned(),
                start: node
                    .attribute("startAt")
                    .and_then(|raw| raw.parse::<u32>().ok())
                    .filter(|start| (1..=32767).contains(start)),
            }),
            "buBlip" => {
                let reference = child(node, "blip")?.attribute((super::R, "embed"))?;
                let (_, links) = pictures
                    .iter()
                    .find(|(root, _)| *root == node.document().root())?;
                Some(ParagraphMarkerKind::Picture {
                    asset: links.get(reference)?.clone(),
                })
            }
            _ => None,
        });
    let (scale, size) = styles
        .clone()
        .flatten()
        .find_map(|props| {
            props.children().find(|child| {
                child.tag_name().namespace() == Some(A)
                    && matches!(child.tag_name().name(), "buSzTx" | "buSzPts" | "buSzPct")
            })
        })
        .map_or((None, None), |node| {
            let value = node.attribute("val");
            match node.tag_name().name() {
                "buSzPct" => {
                    let scale = value
                        .and_then(|raw| {
                            if let Some(pct) = raw.strip_suffix('%') {
                                pct.parse::<f64>().ok().map(|pct| pct / 100.)
                            } else {
                                raw.parse::<u32>().ok().map(|val| f64::from(val) / 100000.)
                            }
                        })
                        .filter(|value| (0.25..=4.).contains(value));
                    (scale, None)
                }
                "buSzPts" => {
                    let size = value
                        .and_then(|raw| raw.parse::<u32>().ok())
                        .filter(|value| (100..=400000).contains(value))
                        .map(|value| f64::from(value) / 75.);
                    (None, size)
                }
                _ => (Some(1.), None),
            }
        });
    let marker = marker_kind.map(|kind| ParagraphMarker {
        kind,
        scale,
        size,
        font: styles
            .clone()
            .flatten()
            .find_map(|p| {
                p.children()
                    .find(|node| matches!(node.tag_name().name(), "buFont" | "buFontTx"))
            })
            .and_then(|node| node.attribute("typeface"))
            .and_then(|font| theme.latin_font(font))
            .map(str::to_owned),
        color: styles
            .clone()
            .flatten()
            .find_map(|p| {
                p.children()
                    .find(|node| matches!(node.tag_name().name(), "buClr" | "buClrTx"))
            })
            .and_then(|node| theme.color(node)),
    });
    let margin_left = length("marL");
    let margin_right = length("marR");
    let indent = length("indent");
    (marker.is_some() || margin_left != 0 || margin_right != 0 || indent != 0).then_some(
        ParagraphListStyle {
            level,
            marker,
            margin_left,
            margin_right,
            indent,
        },
    )
}

fn paragraph_layout<'a, 'i: 'a>(
    paragraph: &TextParagraph,
    styles: impl Iterator<Item = Option<Node<'a, 'i>>> + Clone,
    fallback: f64,
) -> ParagraphLayout {
    let font_size = paragraph
        .runs
        .iter()
        .filter_map(|run| run.size)
        .reduce(f64::max)
        .or(paragraph.end_size)
        .unwrap_or(fallback);
    let spacing = |tag| {
        let node = styles
            .clone()
            .flatten()
            .find_map(|props| props.children().find(|node| node.has_tag_name((A, tag))))?;
        let amount = node.first_element_child()?;
        let value = attr(amount, "val").ok()?;
        match amount.tag_name().name() {
            "spcPts" => Some((None, value / 75.)),
            "spcPct" => {
                let scale = 1.2 * value / 100_000.;
                Some((Some(scale), font_size * scale))
            }
            _ => None,
        }
    };
    let (line_scale, line_height) = spacing("lnSpc").unwrap_or((Some(1.2), font_size * 1.2));
    let (before_scale, space_before) = spacing("spcBef").unwrap_or_default();
    let (after_scale, space_after) = spacing("spcAft").unwrap_or_default();
    ParagraphLayout {
        font_size,
        line_height,
        space_before,
        space_after,
        relative_spacing: [line_scale, before_scale, after_scale],
    }
}
fn source_defaults(defaults: [Option<Node<'_, '_>>; 3]) -> Option<String> {
    use sha2::{Digest, Sha256};
    if defaults.iter().all(Option::is_none) {
        return None;
    }
    let mut digest = Sha256::new();
    for item in defaults {
        let raw = item.map_or("", |node| &node.document().input_text()[node.range()]);
        digest.update(raw.len().to_le_bytes());
        digest.update(raw.as_bytes());
    }
    Some(format!("{:x}", digest.finalize()))
}
pub(super) fn patch(
    sp: Node<'_, '_>,
    id: &str,
    xml: &str,
    defaults: Option<Node<'_, '_>>,
    edits: &Edits,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<usize> {
    if let Some(flow) = edits.get(&Field::TextFlow.key(id)) {
        let color = edits
            .get(&Field::Color.key(id))
            .map(|value| {
                Ok::<_, anyhow::Error>((shape_color_span(sp)?, value.trim_start_matches('#')))
            })
            .transpose()?;
        let applied = 1 + usize::from(color.is_some());
        patch_flow(sp, xml, defaults, serde_json::from_str(flow)?, color, spans)?;
        return Ok(applied);
    }
    if let Some(text) = edits.get(id) {
        if let Some(node) = named(sp, "t") {
            spans.push(text_span(node, xml, escape_text(text))?);
        } else {
            patch_flow(
                sp,
                xml,
                defaults,
                TextFlow {
                    paragraphs: vec![TextParagraph {
                        runs: vec![TextRun {
                            text: text.clone(),
                            ..TextRun::default()
                        }],
                        ..TextParagraph::default()
                    }],
                    active: false,
                    plain_text: None,
                },
                None,
                spans,
            )?;
        }
        return Ok(1);
    }
    let seed_empty = geometry::has_text_region(sp) || super::placeholder::seed_text(sp);
    patch_runs(paragraphs(sp), id, xml, edits, spans, seed_empty)
}

fn escape_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn template_run_nodes<'a, 'i>(
    shape: Node<'a, 'i>,
) -> impl Iterator<Item = ([usize; 2], Node<'a, 'i>, Node<'a, 'i>)> {
    paragraphs(shape).enumerate().flat_map(|(i, paragraph)| {
        runs(paragraph).enumerate().filter_map(move |(j, run)| {
            if !run.has_tag_name((A, "r")) {
                return None;
            }
            Some(([i, j], run, child(run, "t")?))
        })
    })
}

fn template_color(node: Node<'_, '_>) -> Option<String> {
    if node.has_tag_name((A, "noFill")) {
        return Some("none".into());
    }
    let color = node.first_element_child()?;
    if child(color, "alpha").is_some_and(|alpha| alpha.attribute("val") == Some("0")) {
        return Some("none".into());
    }
    if color
        .children()
        .filter(Node::is_element)
        .any(|child| !child.has_tag_name((A, "alpha")) || child.attribute("val") != Some("100000"))
    {
        return None;
    }
    match color.tag_name().name() {
        "srgbClr" => color.attribute("val").and_then(super::theme::color),
        "schemeClr" => color.attribute("val").map(str::to_owned),
        _ => None,
    }
}

pub(super) fn template_runs(
    shape: Node<'_, '_>,
    theme: Option<&table_theme::SlideTheme>,
) -> Vec<TemplateRun> {
    template_run_nodes(shape)
        .map(|(source, run, text)| {
            let properties = child(run, "rPr");
            let attribute = |name| properties.and_then(|node| node.attribute(name));
            let flag = |name| attribute(name).map(|value| matches!(value, "1" | "true"));
            let color = properties
                .and_then(|node| child(node, "solidFill"))
                .and_then(|node| child(node, "srgbClr"))
                .filter(|node| !node.has_children())
                .and_then(|node| node.attribute("val"))
                .and_then(super::theme::color);
            let line = properties.and_then(|node| child(node, "ln"));
            let outline_gradient =
                line.and_then(|line| child(line, "gradFill"))
                    .and_then(|gradient| {
                        let mut gradient =
                            super::geometry::read_paint(Some(gradient), theme?, None, true)
                                .ok()?
                                .gradient?;
                        gradient.clear_resolved_colors();
                        Some(gradient)
                    });
            TemplateRun {
                source,
                text: text.text().unwrap_or_default().into(),
                style: RunStyle {
                    font: properties
                        .and_then(|node| child(node, "latin"))
                        .and_then(|node| node.attribute("typeface"))
                        .map(str::to_owned),
                    size: attribute("sz")
                        .and_then(|value| value.parse::<u32>().ok())
                        .map(|value| f64::from(value) / 100.),
                    color,
                    highlight: properties
                        .and_then(|node| child(node, "highlight"))
                        .and_then(template_color),
                    bold: flag("b"),
                    italic: flag("i"),
                    underline_style: attribute("u").map(str::to_owned),
                    strike: attribute("strike").map(str::to_owned),
                    spacing: attribute("spc")
                        .and_then(|value| value.parse::<i32>().ok())
                        .map(|value| f64::from(value) / 100.),
                    baseline: attribute("baseline")
                        .and_then(|value| value.parse::<i32>().ok())
                        .map(|value| f64::from(value) / 1000.),
                    kern: attribute("kern").and_then(|value| value.parse().ok()),
                    outline_color: line
                        .and_then(super::geometry::paint_node)
                        .and_then(template_color),
                    outline_width: line.and_then(|node| node.attribute("w")?.parse().ok()),
                    outline_gradient,
                    outline_pattern: line
                        .and_then(|line| child(line, "pattFill"))
                        .and_then(|node| super::pattern::read(node, theme?, None).ok()),
                    outline_dash: line
                        .and_then(|node| child(node, "prstDash")?.attribute("val"))
                        .and_then(|value| crate::document::LineDash::parse(value).ok()),
                    outline_compound: line
                        .and_then(|node| node.attribute("cmpd"))
                        .and_then(|value| crate::document::LineCompound::parse(value).ok()),
                    ..RunStyle::default()
                },
            }
        })
        .collect()
}

pub(super) fn patch_template_runs(
    shape: Node<'_, '_>,
    xml: &str,
    before: &[TemplateRun],
    after: &[TemplateRun],
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    for ((source, run, text), (old, next)) in
        template_run_nodes(shape).zip(before.iter().zip(after))
    {
        ensure!(
            source == old.source && source == next.source,
            "母版文字区间不匹配"
        );
        if old.text != next.text {
            spans.push(text_span(text, xml, escape_text(&next.text))?);
        }
        if old.style == next.style {
            continue;
        }
        let old = &old.style;
        let next = &next.style;
        let style = RunStyle {
            font: next
                .font
                .clone()
                .filter(|value| old.font.as_ref() != Some(value)),
            size: next.size.filter(|value| old.size != Some(*value)),
            color: next
                .color
                .clone()
                .filter(|value| old.color.as_ref() != Some(value)),
            bold: next.bold.filter(|value| old.bold != Some(*value)),
            italic: next.italic.filter(|value| old.italic != Some(*value)),
            underline_style: next
                .underline_style
                .clone()
                .filter(|value| old.underline_style.as_ref() != Some(value)),
            strike: next
                .strike
                .clone()
                .filter(|value| old.strike.as_ref() != Some(value)),
            spacing: next.spacing.filter(|value| old.spacing != Some(*value)),
            baseline: next.baseline.filter(|value| old.baseline != Some(*value)),
            kern: next.kern.filter(|value| old.kern != Some(*value)),
            highlight: next
                .highlight
                .clone()
                .filter(|value| old.highlight.as_ref() != Some(value)),
            outline_color: next
                .outline_color
                .clone()
                .filter(|value| old.outline_color.as_ref() != Some(value)),
            outline_gradient: next
                .outline_gradient
                .clone()
                .filter(|value| old.outline_gradient.as_ref() != Some(value)),
            outline_pattern: next
                .outline_pattern
                .clone()
                .filter(|value| old.outline_pattern.as_ref() != Some(value)),
            outline_width: next
                .outline_width
                .filter(|value| old.outline_width != Some(*value)),
            outline_dash: next
                .outline_dash
                .filter(|value| old.outline_dash != Some(*value)),
            outline_compound: next
                .outline_compound
                .filter(|value| old.outline_compound != Some(*value)),
            ..RunStyle::default()
        };
        let local = child(run, "rPr");
        let outline = style
            .edits_outline()
            .then(|| {
                run.parent()
                    .into_iter()
                    .flat_map(|paragraph| default_run_styles(paragraph, None))
                    .flatten()
                    .find_map(|rpr| child(rpr, "ln"))
            })
            .flatten();
        let markup = materialize_props(
            "rPr",
            local,
            [None; 5],
            [None; 5],
            Some(&style),
            // An explicit clear must also mask highlight inherited through the template.
            RunInheritance {
                outline,
                highlight: true,
                ..Default::default()
            },
            &|node| xml[node.range()].to_owned(),
        )?;
        let at = text.range().start;
        spans.push((local.map_or(at..at, |node| node.range()), markup));
    }
    Ok(())
}

fn new_run(text: &str, style: &str) -> String {
    let text = escape_text(text);
    format!(r#"<a:r xmlns:a="{A}">{style}<a:t xml:space="preserve">{text}</a:t></a:r>"#)
}

pub(super) fn patch_runs<'a, 'input: 'a>(
    paragraphs: impl Iterator<Item = Node<'a, 'input>>,
    id: &str,
    xml: &str,
    edits: &Edits,
    spans: &mut Vec<(Range<usize>, String)>,
    seed_empty: bool,
) -> Result<usize> {
    let mut applied = 0;
    for (paragraph, p) in paragraphs.enumerate() {
        let mut native_runs = runs(p).peekable();
        if seed_empty
            && native_runs.peek().is_none()
            && let Some(text) = edits.get(&Field::RunText { paragraph, run: 0 }.key(id))
        {
            let end = child(p, "endParaRPr");
            let style = materialize_props(
                "rPr",
                end,
                [None; 5],
                [None; 5],
                None,
                RunInheritance::default(),
                &|node| xml[node.range()].to_owned(),
            )?;
            let run = new_run(text, &style);
            spans.push(if let Some(end) = end {
                let at = end.range().start;
                (at..at, run)
            } else {
                text_span(p, xml, run)?
            });
            applied += 1;
        }
        for (run, r) in native_runs.enumerate() {
            if let Some(text) = edits.get(&Field::RunText { paragraph, run }.key(id)) {
                ensure!(r.has_tag_name((A, "r")), "此文字区间不能修改");
                let node = r
                    .children()
                    .find(|n| n.has_tag_name((A, "t")))
                    .context("找不到区间文本")?;
                spans.push(text_span(node, xml, escape_text(text))?);
                applied += 1;
            }
        }
    }
    Ok(applied)
}

fn marker_size_xml(size: MarkerSize) -> String {
    match size {
        MarkerSize::FollowText => format!(r#"<a:buSzTx xmlns:a="{A}"/>"#),
        MarkerSize::Percentage(value) => format!(r#"<a:buSzPct xmlns:a="{A}" val="{value}"/>"#),
        MarkerSize::Points(value) => format!(r#"<a:buSzPts xmlns:a="{A}" val="{value}"/>"#),
    }
}

fn marker_image_xml(image: &MarkerImage) -> String {
    let id = image.relation_id();
    format!(r#"<a:buBlip xmlns:a="{A}" xmlns:r="{R}"><a:blip r:embed="{id}"/></a:buBlip>"#)
}

fn marker_choice_xml(choice: &MarkerChoice) -> String {
    match choice {
        MarkerChoice::Clear => format!(r#"<a:buNone xmlns:a="{A}"/>"#),
        MarkerChoice::Character(text) => format!(
            r#"<a:buChar xmlns:a="{A}" char="{}"/>"#,
            super::insert::escape(text)
        ),
        MarkerChoice::Number { scheme, start } => {
            let start = start.map_or(String::new(), |start| format!(r#" startAt="{start}""#));
            format!(
                r#"<a:buAutoNum xmlns:a="{A}" type="{}"{start}/>"#,
                super::insert::escape(scheme)
            )
        }
    }
}

const SPACING_TAGS: [&str; 3] = ["lnSpc", "spcBef", "spcAft"];

fn spacing_xml(tag: &str, amount: SpacingAmount) -> String {
    let (unit, value) = match amount {
        SpacingAmount::Percent(value) => ("spcPct", value),
        SpacingAmount::Points(value) => ("spcPts", value),
    };
    format!(r#"<a:{tag} xmlns:a="{A}"><a:{unit} val="{value}"/></a:{tag}>"#)
}

fn spacing_markup(spacing: Option<ParagraphSpacing>) -> String {
    SPACING_TAGS
        .into_iter()
        .zip(spacing.map_or([None; 3], |spacing| spacing.0))
        .filter_map(|(tag, amount)| amount.map(|amount| spacing_xml(tag, amount)))
        .collect()
}

pub(super) fn read_paragraph_spacing(properties: Option<Node<'_, '_>>) -> ParagraphSpacing {
    ParagraphSpacing(SPACING_TAGS.map(|tag| {
        let amount = child(properties?, tag)?.first_element_child()?;
        let value = amount.attribute("val")?.parse().ok()?;
        if amount.has_tag_name((A, "spcPts")) {
            Some(SpacingAmount::Points(value))
        } else if amount.has_tag_name((A, "spcPct")) {
            Some(SpacingAmount::Percent(value))
        } else {
            None
        }
    }))
}

fn spacing_changes(
    properties: Node<'_, '_>,
    xml: &str,
    spacing: ParagraphSpacing,
    changes: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let end = || {
        xml[properties.range()]
            .rfind("</")
            .map(|at| properties.range().start + at)
            .context("段落属性没有结束标签")
    };
    for (index, amount) in spacing.0.into_iter().enumerate() {
        let Some(amount) = amount else {
            continue;
        };
        let tag = SPACING_TAGS[index];
        let value = spacing_xml(tag, amount);
        if let Some(old) = child(properties, tag) {
            changes.push((old.range(), value));
        } else {
            let at = properties
                .children()
                .find(|node| {
                    node.tag_name().namespace() == Some(A)
                        && !SPACING_TAGS[..index].contains(&node.tag_name().name())
                })
                .map(|node| node.range().start)
                .map_or_else(end, Ok)?;
            changes.push((at..at, value));
        }
    }
    Ok(())
}

pub(super) fn read_paragraph_direction(properties: Node<'_, '_>) -> Option<bool> {
    match properties.attribute("rtl") {
        Some("1" | "true") => Some(true),
        Some("0" | "false") => Some(false),
        _ => None,
    }
}

const INDENT_ATTRIBUTES: [&str; 2] = ["marL", "indent"];

pub(super) fn read_paragraph_indent(properties: Option<Node<'_, '_>>) -> [Option<i32>; 2] {
    INDENT_ATTRIBUTES.map(|attribute| properties?.attribute(attribute)?.parse().ok())
}

fn template_marker_node<'a, 'i>(properties: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    properties.children().find(|node| {
        node.tag_name().namespace() == Some(A)
            && matches!(
                node.tag_name().name(),
                "buNone" | "buChar" | "buAutoNum" | "buBlip"
            )
    })
}

pub(super) fn read_template_marker(
    properties: Option<Node<'_, '_>>,
) -> Option<TemplateParagraphMarker> {
    let marker = template_marker_node(properties?)?;
    let choice = match marker.tag_name().name() {
        "buNone" => MarkerChoice::Clear,
        "buChar" => MarkerChoice::Character(marker.attribute("char")?.into()),
        "buAutoNum" => MarkerChoice::Number {
            scheme: marker.attribute("type")?.into(),
            start: marker
                .attribute("startAt")
                .and_then(|value| value.parse().ok()),
        },
        "buBlip" => return Some(TemplateParagraphMarker::Picture),
        _ => return None,
    };
    Some(TemplateParagraphMarker::Choice(choice))
}

fn marker_change(
    properties: Node<'_, '_>,
    xml: &str,
    marker: String,
    changes: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    if let Some(old) = template_marker_node(properties) {
        changes.push((old.range(), marker));
    } else if !marker.is_empty() {
        let at = properties
            .children()
            .find(|node| {
                node.tag_name().namespace() == Some(A)
                    && matches!(node.tag_name().name(), "tabLst" | "defRPr" | "extLst")
            })
            .map(|node| node.range().start)
            .or_else(|| {
                xml[properties.range()]
                    .rfind("</")
                    .map(|at| properties.range().start + at)
            })
            .context("段落属性没有结束标签")?;
        changes.push((at..at, marker));
    }
    Ok(())
}

pub(super) fn patch_template_paragraph(
    paragraph: Node<'_, '_>,
    xml: &str,
    alignment: Option<&Option<String>>,
    direction: Option<Option<bool>>,
    indent: Option<[Option<i32>; 2]>,
    marker: Option<&Option<TemplateParagraphMarker>>,
    spacing: Option<ParagraphSpacing>,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let properties = child(paragraph, "pPr");
    let alignment = alignment
        .filter(|value| value.as_deref() != properties.and_then(|node| node.attribute("algn")));
    let old = read_paragraph_spacing(properties);
    let spacing = spacing
        .map(|value| {
            ParagraphSpacing(std::array::from_fn(|index| {
                (value.0[index] != old.0[index])
                    .then_some(value.0[index])
                    .flatten()
            }))
        })
        .filter(|value| *value != ParagraphSpacing::default());
    let direction =
        direction.filter(|value| *value != properties.and_then(read_paragraph_direction));
    let attributes = [
        ("algn", alignment.cloned()),
        (
            "rtl",
            direction.map(|value| value.map(|rtl| u8::from(rtl).to_string())),
        ),
    ]
    .into_iter()
    .filter_map(|(name, value)| Some((name, value?)))
    .chain(indent.into_iter().flat_map(|indent| {
        INDENT_ATTRIBUTES
            .into_iter()
            .zip(indent)
            .zip(read_paragraph_indent(properties))
            .filter_map(|((name, value), original)| {
                (value != original).then(|| (name, value.map(|value| value.to_string())))
            })
    }))
    .collect::<Vec<_>>();
    let previous_marker = read_template_marker(properties);
    let marker = marker
        .filter(|value| *value != &previous_marker)
        .map(|value| match value {
            None => Ok(String::new()),
            Some(TemplateParagraphMarker::Choice(choice)) => Ok(marker_choice_xml(choice)),
            Some(TemplateParagraphMarker::Picture) => anyhow::bail!("无法写入模板图片项目符号"),
        })
        .transpose()?;
    if attributes.is_empty() && spacing.is_none() && marker.is_none() {
        return Ok(());
    }
    if let Some(properties) = properties {
        let mut changes = Vec::new();
        super::patch_attributes(properties, xml, attributes, &mut changes)?;
        if xml[properties.range()].ends_with("/>") && (spacing.is_some() || marker.is_some()) {
            let inner = spacing_markup(spacing) + marker.as_deref().unwrap_or_default();
            let (range, mut value) = text_span(properties, xml, inner)?;
            changes.sort_by_key(|(span, _)| (span.start, span.end));
            for (span, patch) in changes.into_iter().rev() {
                value.replace_range(span.start - range.start..span.end - range.start, &patch);
            }
            spans.push((range, value));
            return Ok(());
        }
        if let Some(spacing) = spacing {
            spacing_changes(properties, xml, spacing, &mut changes)?;
        }
        if let Some(marker) = marker {
            marker_change(properties, xml, marker, &mut changes)?;
        }
        spans.extend(changes);
    } else {
        let attributes = attributes
            .into_iter()
            .filter_map(|(name, value)| Some(format!(r#" {name}="{}""#, value?)))
            .collect::<String>();
        let markup = format!(
            r#"<a:pPr xmlns:a="{A}"{attributes}>{}{}</a:pPr>"#,
            spacing_markup(spacing),
            marker.as_deref().unwrap_or_default()
        );
        if xml[paragraph.range()].ends_with("/>") {
            spans.push(text_span(paragraph, xml, markup)?);
        } else {
            let at = super::opening_end(paragraph, xml)? + 1;
            spans.push((at..at, markup));
        }
    }
    Ok(())
}

fn paragraph_properties(
    properties: Node<'_, '_>,
    xml: &str,
    raw: String,
    color: Option<&(Range<usize>, &str)>,
    size: Option<MarkerSize>,
    marker: Option<String>,
    indent: Option<ParagraphIndent>,
    spacing: Option<ParagraphSpacing>,
    align: Option<ParagraphAlign>,
    rtl: Option<bool>,
    mixed: bool,
) -> Result<String> {
    if size.is_none()
        && marker.is_none()
        && indent.is_none()
        && spacing.is_none()
        && align.is_none()
        && rtl.is_none()
    {
        if mixed && let Some(defaults) = child(properties, "defRPr") {
            let mut text = xml[properties.range()].to_owned();
            text.replace_range(
                defaults.range().start - properties.range().start
                    ..defaults.range().end - properties.range().start,
                "",
            );
            return Ok(text);
        }
        return Ok(raw);
    }
    let mut changes = Vec::new();
    if let Some(rtl) = rtl {
        super::patch_attributes(
            properties,
            xml,
            [("rtl", Some(u8::from(rtl).to_string()))],
            &mut changes,
        )?;
    }
    if let Some(align) = align {
        super::patch_attributes(
            properties,
            xml,
            [("algn", Some(align.native().into()))],
            &mut changes,
        )?;
    }
    if let Some(indent) = indent {
        super::patch_attributes(
            properties,
            xml,
            [
                ("marL", Some(indent.left.to_string())),
                ("indent", Some(indent.first.to_string())),
            ],
            &mut changes,
        )?;
    }
    if xml[properties.range()].ends_with("/>") {
        let content = spacing_markup(spacing)
            + &size.map(marker_size_xml).unwrap_or_default()
            + &marker.unwrap_or_default();
        let (range, mut result) = text_span(properties, xml, content)?;
        changes.sort_by_key(|(span, _)| span.start);
        for (span, value) in changes.into_iter().rev() {
            result.replace_range(span.start - range.start..span.end - range.start, &value);
        }
        return Ok(result);
    }
    let end = || {
        xml[properties.range()]
            .rfind("</")
            .map(|at| properties.range().start + at)
            .context("段落属性没有结束标签")
    };
    if let Some(spacing) = spacing {
        spacing_changes(properties, xml, spacing, &mut changes)?;
    }
    if let Some(size) = size {
        let value = marker_size_xml(size);
        let old_size = properties.children().find(|node| {
            node.tag_name().namespace() == Some(A)
                && matches!(node.tag_name().name(), "buSzTx" | "buSzPct" | "buSzPts")
        });
        if let Some(old_size) = old_size {
            changes.push((old_size.range(), value));
        } else {
            let at = properties
                .children()
                .find(|node| {
                    node.is_element()
                        && !matches!(
                            node.tag_name().name(),
                            "lnSpc" | "spcBef" | "spcAft" | "buClrTx" | "buClr"
                        )
                })
                .map(|node| node.range().start)
                .map_or_else(end, Ok)?;
            changes.push((at..at, value));
        }
    }
    if let Some(value) = marker {
        marker_change(properties, xml, value, &mut changes)?;
    }
    if mixed && let Some(defaults) = child(properties, "defRPr") {
        changes.push((defaults.range(), String::new()));
    }
    // Use original coordinates and preserve the optional color edit outside the replaced spans.
    let range = properties.range();
    if let Some((span, value)) = color
        && span.start >= range.start
        && span.end <= range.end
        && !changes
            .iter()
            .any(|(edit, _)| edit.start < span.end && span.start < edit.end)
    {
        changes.push((span.clone(), (*value).to_owned()));
    }
    let mut content = xml[range.clone()].to_owned();
    changes.sort_by_key(|(span, _)| span.start);
    for (span, value) in changes.into_iter().rev() {
        content.replace_range(span.start - range.start..span.end - range.start, &value);
    }
    Ok(content)
}

pub(super) fn patch_flow(
    sp: Node<'_, '_>,
    xml: &str,
    defaults: Option<Node<'_, '_>>,
    flow: TextFlow,
    color: Option<(Range<usize>, &str)>,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let paragraphs: Vec<_> = paragraphs(sp).collect();
    let seed_shape = geometry::has_text_region(sp) || super::placeholder::seed_text(sp);
    if seed_shape && paragraphs.is_empty() {
        let template = Document::parse(EMPTY_TEXT_SHAPE).expect("固定的空白图形");
        let mut inner = Vec::new();
        patch_flow(
            template.root_element(),
            EMPTY_TEXT_SHAPE,
            defaults,
            flow,
            None,
            &mut inner,
        )?;
        let [(_, content)] = inner.as_mut_slice() else {
            bail!("空白图形应只生成一个文字区");
        };
        let content = std::mem::take(content);
        spans.push(if let Some(body) = text_body(sp) {
            text_span(body, xml, content)?
        } else {
            let body = format!(r#"<p:txBody xmlns:p="{P}" xmlns:a="{A}"><a:bodyPr/><a:lstStyle/>{content}</p:txBody>"#);
            if let Some(extension) = sp.children().find(|node| node.has_tag_name((P, "extLst"))) {
                let at = extension.range().start;
                (at..at, body)
            } else {
                text_span(sp, xml, body)?
            }
        });
        return Ok(());
    }
    let native_runs: Vec<Vec<_>> = paragraphs.iter().map(|&p| runs(p).collect()).collect();
    let at = paragraphs.first().context("缺少源段落")?.range().start
        ..paragraphs.last().context("缺少源段落")?.range().end;
    let mut body = String::new();
    let apply_color = |range: Range<usize>, mut item: String| {
        if let Some((span, value)) = &color
            && span.start >= range.start
            && span.end <= range.end
        {
            item.replace_range(span.start - range.start..span.end - range.start, value);
        }
        item
    };
    let copy = |node: Node<'_, '_>| {
        let raw = &node.document().input_text()[node.range()];
        if std::ptr::eq(node.document().input_text(), xml) {
            apply_color(node.range(), raw.to_owned())
        } else {
            raw.to_owned()
        }
    };
    let original_defaults: Vec<_> = paragraphs
        .iter()
        .map(|&p| default_run_styles(p, defaults))
        .collect();
    for paragraph in flow.paragraphs {
        let &template = paragraphs.get(paragraph.source).context("找不到源段落")?;
        let destination = original_defaults[paragraph.source];
        let mut ambient = destination;
        ambient[0] = None;
        let mixed = paragraph.runs.iter().any(|run| {
            original_defaults
                .get(run.source[0])
                .is_some_and(|source| *source != destination)
        });
        let raw = &xml[template.range()];
        let opening = raw.find('>').context("段落缺少开始标签")?;
        let tag = raw[1..opening]
            .split([' ', '\t', '\r', '\n', '/'])
            .next()
            .context("段落缺少标签名称")?;
        body.push_str(raw[..opening].trim_end_matches('/'));
        body.push('>');
        let image = paragraph.marker_image_override.as_ref();
        let choice = paragraph.marker_choice_override.as_ref();
        let marker = image
            .map(marker_image_xml)
            .or_else(|| choice.map(|edit| marker_choice_xml(&edit.choice)));
        let set_indent = image.is_some_and(|image| image.set_indent)
            || choice.is_some_and(|edit| edit.set_indent);
        let indent = paragraph
            .indent_override
            .or(set_indent.then_some(ParagraphIndent::HANGING));
        if let Some(properties) = child(template, "pPr") {
            body.push_str(&paragraph_properties(
                properties,
                xml,
                copy(properties),
                color.as_ref(),
                paragraph.marker_size_override,
                marker,
                indent,
                paragraph.spacing_override,
                paragraph.align_override,
                paragraph.rtl_override,
                mixed,
            )?);
        } else if paragraph.marker_size_override.is_some()
            || marker.is_some()
            || indent.is_some()
            || paragraph.spacing_override.is_some()
            || paragraph.align_override.is_some()
            || paragraph.rtl_override.is_some()
        {
            let size = paragraph
                .marker_size_override
                .map(marker_size_xml)
                .unwrap_or_default();
            let marker = marker.unwrap_or_default();
            let indent = indent.map_or(String::new(), |indent| {
                format!(r#" marL="{}" indent="{}""#, indent.left, indent.first)
            });
            let spacing = spacing_markup(paragraph.spacing_override);
            let align = paragraph.align_override.map_or(String::new(), |align| {
                format!(r#" algn="{}""#, align.native())
            });
            let rtl = paragraph
                .rtl_override
                .map_or(String::new(), |rtl| format!(r#" rtl="{}""#, u8::from(rtl)));
            body.push_str(&format!(
                r#"<a:pPr xmlns:a="{A}"{indent}{align}{rtl}>{spacing}{size}{marker}</a:pPr>"#
            ));
        }
        let end = child(template, "endParaRPr");
        let mut end_style = None;
        for run in paragraph.runs {
            let [source, index] = run.source;
            let node = native_runs.get(source).and_then(|p| p.get(index)).copied();
            let single_cell_run = sp.has_tag_name((A, "tc"))
                && source == paragraph.source
                && native_runs.get(source).is_some_and(|runs| runs.len() <= 1)
                && index == 0;
            if let Some(edit) = run.date_override.as_ref() {
                let local = node.and_then(|node| child(node, "rPr")).or_else(|| {
                    node.is_none()
                        .then(|| child(template, "endParaRPr"))
                        .flatten()
                });
                let language = match edit {
                    DateOverride::Fixed => None,
                    DateOverride::Automatic { field, .. } => Some(field.language.as_str()),
                };
                let props = materialize_props(
                    "rPr",
                    local,
                    [None; 5],
                    [None; 5],
                    run.style_override.as_ref(),
                    RunInheritance {
                        language,
                        ..RunInheritance::default()
                    },
                    &copy,
                )?;
                match edit {
                    DateOverride::Fixed => body.push_str(&new_run(&run.text, &props)),
                    DateOverride::Automatic { field, id, .. } => {
                        let native = node.filter(|node| node.has_tag_name((A, "fld")));
                        let generated = format!("{{{:X}}}", uuid::Uuid::from_bytes(*id));
                        let field_id = native
                            .and_then(|node| node.attribute("id"))
                            .unwrap_or(&generated);
                        let field_id = insert::escape(field_id);
                        let kind = field.field_type();
                        let paragraph_props = native
                            .and_then(|node| child(node, "pPr"))
                            .map(&copy)
                            .unwrap_or_default();
                        let cache = escape_text(&run.text);
                        write!(
                            body,
                            r#"<a:fld xmlns:a="{A}" id="{field_id}" type="{kind}">{props}{paragraph_props}<a:t>{cache}</a:t></a:fld>"#
                        )?;
                    }
                }
                continue;
            }
            let existing_blank = node.filter(|node| {
                node.has_tag_name((A, "r"))
                    && child(*node, "t")
                        .is_some_and(|text| text.text().unwrap_or_default().is_empty())
            });
            let empty_shape_run =
                seed_shape && index == 0 && native_runs.get(source).is_some_and(Vec::is_empty);
            if empty_shape_run
                || (single_cell_run
                    && (node.is_none() || (run.text.is_empty() && existing_blank.is_some())))
            {
                let tag = if run.text.is_empty() {
                    "endParaRPr"
                } else {
                    "rPr"
                };
                let style = materialize_props(
                    tag,
                    existing_blank.map_or_else(
                        || child(paragraphs[source], "endParaRPr"),
                        |run| child(run, "rPr"),
                    ),
                    [None; 5],
                    [None; 5],
                    run.style_override.as_ref(),
                    RunInheritance {
                        outline: destination
                            .into_iter()
                            .flatten()
                            .find_map(|style| child(style, "ln")),
                        highlight: has_highlight(destination),
                        language: None,
                    },
                    &copy,
                )?;
                if run.text.is_empty() {
                    end_style = Some(style);
                } else {
                    body.push_str(&new_run(&run.text, &style));
                }
                continue;
            }
            let node = node.context("找不到源文字区间")?;
            let mut changes = Vec::new();
            if node.has_tag_name((A, "r")) {
                let t = node
                    .children()
                    .find(|n| n.has_tag_name((A, "t")))
                    .context("缺少区间文字")?;
                let value = run
                    .text
                    .replace('&', "&amp;")
                    .replace('<', "&lt;")
                    .replace('>', "&gt;");
                let (range, value) = text_span(t, xml, value)?;
                changes.push((range, value));
            }
            let local = child(node, "rPr");
            if mixed || run.style_override.is_some() {
                let inherited_outline = run
                    .style_override
                    .as_ref()
                    .filter(|style| style.edits_outline())
                    .and_then(|_| {
                        original_defaults[source]
                            .into_iter()
                            .flatten()
                            .find_map(|style| child(style, "ln"))
                    });
                let (source, ambient) = if mixed {
                    (original_defaults[source], ambient)
                } else {
                    ([None; 5], [None; 5])
                };
                {
                    let style = materialize_props(
                        "rPr",
                        local,
                        source,
                        ambient,
                        run.style_override.as_ref(),
                        RunInheritance {
                            outline: inherited_outline,
                            highlight: has_highlight(if mixed { ambient } else { destination }),
                            language: None,
                        },
                        &copy,
                    )?;
                    if let Some(local) = local {
                        changes.push((local.range(), style));
                    } else {
                        let raw = &xml[node.range()];
                        if let Some(open) = raw.strip_suffix("/>") {
                            let tag = open[1..]
                                .split_ascii_whitespace()
                                .next()
                                .context("缺少文字区间标签")?;
                            body.push_str(&format!("{open}>{style}</{tag}>"));
                            continue;
                        }
                        let at =
                            node.range().start + raw.find('>').context("缺少文字区间开始标签")? + 1;
                        changes.push((at..at, style));
                    }
                }
            } else if let Some((range, value)) = &color
                && node.range().start <= range.start
                && range.end <= node.range().end
            {
                changes.push((range.clone(), (*value).to_owned()));
            }
            let mut item = xml[node.range()].to_owned();
            changes.sort_by_key(|(range, _)| (range.start, range.end));
            for (range, value) in changes.into_iter().rev() {
                let start = node.range().start;
                item.replace_range(range.start - start..range.end - start, &value);
            }
            body.push_str(&item);
        }
        if let Some(style) = end_style {
            body.push_str(&style);
        } else if mixed && (end.is_some() || destination[0].is_some()) {
            body.push_str(&materialize_props(
                "endParaRPr",
                end,
                destination,
                ambient,
                None,
                RunInheritance::default(),
                &copy,
            )?);
        } else if let Some(end) = end {
            body.push_str(&copy(end));
        }
        body.push_str(&format!("</{tag}>"));
    }
    if let Some((span, value)) = color
        && (span.start < at.start || span.end > at.end)
    {
        spans.push((span, value.to_owned()));
    }
    spans.push((at, body));
    Ok(())
}

fn materialize_props(
    tag: &str,
    local: Option<Node<'_, '_>>,
    defaults: Styles<'_, '_>,
    ambient: Styles<'_, '_>,
    edits: Option<&RunStyle>,
    inherited: RunInheritance<'_, '_>,
    copy: &impl Fn(Node<'_, '_>) -> String,
) -> Result<String> {
    let mut attributes = BTreeMap::new();
    let mut elements = BTreeMap::new();
    let mut namespaces = BTreeMap::from([("a", A)]);
    for style in local.into_iter().chain(defaults.into_iter().flatten()) {
        for attribute in style.attributes() {
            if let Some(uri) = attribute.namespace() {
                let prefix = style
                    .lookup_prefix(uri)
                    .context("文字属性缺少命名空间前缀")?;
                namespaces.entry(prefix).or_insert(uri);
                attributes
                    .entry(format!("{prefix}:{}", attribute.name()))
                    .or_insert_with(|| attribute.value().to_owned());
            } else {
                attributes
                    .entry(attribute.name().to_owned())
                    .or_insert_with(|| attribute.value().to_owned());
            }
        }
        for element in style.children().filter(Node::is_element) {
            let name = element.tag_name().name();
            let group = match name {
                "ln" => 0,
                "noFill" | "solidFill" | "gradFill" | "blipFill" | "pattFill" | "grpFill" => 1,
                "effectLst" | "effectDag" => 2,
                "highlight" => 3,
                "uLnTx" | "uLn" => 4,
                "uFillTx" | "uFill" => 5,
                "latin" => 6,
                "ea" => 7,
                "cs" => 8,
                "sym" => 9,
                "hlinkClick" => 10,
                "hlinkMouseOver" => 11,
                "rtl" => 12,
                "extLst" => 13,
                _ => 14,
            };
            elements
                .entry((group, if group == 14 { name } else { "" }))
                .or_insert(element);
        }
    }
    let outline = elements.get(&(0, "")).copied().or(inherited.outline);
    if let Some(language) = inherited.language.filter(|language| !language.is_empty()) {
        attributes.insert("lang".into(), language.into());
    }
    for element in elements.values().copied().chain(inherited.outline) {
        for ns in element.namespaces().filter(|ns| ns.name() != Some("xml")) {
            namespaces
                .entry(ns.name().unwrap_or(""))
                .or_insert(ns.uri());
        }
    }
    // An unspecified flag in the source must not inherit an enabled flag from
    // the destination list level after the run moves.
    for (key, normal) in [
        ("b", "0"),
        ("i", "0"),
        ("u", "none"),
        ("strike", "noStrike"),
        ("cap", "none"),
        ("baseline", "0"),
        ("spc", "0"),
        ("kern", "1"),
        ("normalizeH", "0"),
    ] {
        if ambient
            .iter()
            .flatten()
            .any(|style| style.attribute(key).is_some())
        {
            attributes
                .entry(key.to_owned())
                .or_insert_with(|| normal.to_owned());
        }
    }
    let escape = |value: &str| {
        value
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('"', "&quot;")
    };
    let mut children: BTreeMap<_, _> = elements
        .into_iter()
        .map(|(key, node)| (key, copy(node)))
        .collect();
    let highlight = (3, "");
    if let Some(value) = edits.and_then(|style| style.highlight.as_deref()) {
        if value == "none" && !inherited.highlight {
            children.remove(&highlight);
        } else {
            children.insert(highlight, text_outline::highlight_xml(value)?);
        }
    } else if !children.contains_key(&highlight) && has_highlight(ambient) {
        children.insert(highlight, text_outline::highlight_xml("none")?);
    }
    if outline.is_none()
        && ambient
            .iter()
            .flatten()
            .any(|node| child(*node, "ln").is_some())
    {
        children.insert((0, ""), "<a:ln><a:noFill/></a:ln>".into());
    }
    if let Some(edits) = edits {
        if edits.edits_outline() {
            children.insert((0, ""), text_outline::write(outline, edits, copy, &escape)?);
        }
        if let Some(size) = edits.size {
            attributes.insert("sz".into(), format!("{:.0}", size * 100.));
        }
        for (name, value) in [("b", edits.bold), ("i", edits.italic)] {
            if let Some(value) = value {
                attributes.insert(name.into(), u8::from(value).to_string());
            }
        }
        if let Some(underline) = edits.underline {
            attributes.insert("u".into(), if underline { "sng" } else { "none" }.into());
        }
        for (name, value) in [
            ("u", edits.underline_style.as_ref()),
            ("strike", edits.strike.as_ref()),
        ] {
            if let Some(value) = value {
                attributes.insert(name.into(), value.clone());
            }
        }
        for (name, input, scale) in [
            ("spc", edits.spacing, 100.),
            ("baseline", edits.baseline, 1000.),
        ] {
            if let Some(value) = input {
                attributes.insert(name.into(), format!("{:.0}", value * scale));
            }
        }
        if let Some(kern) = edits.kern {
            attributes.insert("kern".into(), kern.to_string());
        }
        if let Some(color) = &edits.color {
            children.insert(
                (1, ""),
                format!(
                    "<a:solidFill><a:srgbClr val=\"{}\"/></a:solidFill>",
                    escape(color.trim_start_matches('#'))
                ),
            );
        }
        if let Some(font) = &edits.font {
            let font = escape(font);
            for (group, tag) in [(6, "latin"), (7, "ea"), (8, "cs")] {
                children.insert((group, ""), format!("<a:{tag} typeface=\"{font}\"/>"));
            }
        }
    }
    let mut xml = format!("<a:{tag}");
    for (prefix, namespace) in namespaces {
        if prefix == "xml" {
            continue;
        }
        let suffix = if prefix.is_empty() {
            String::new()
        } else {
            format!(":{prefix}")
        };
        write!(xml, " xmlns{suffix}=\"{}\"", escape(namespace))?;
    }
    for (name, value) in attributes {
        write!(xml, " {name}=\"{}\"", escape(&value))?;
    }
    xml.push('>');
    for element in children.into_values() {
        xml.push_str(&element);
    }
    write!(xml, "</a:{tag}>")?;
    Ok(xml)
}

#[cfg(test)]
#[test]
fn changing_template_outline_width_preserves_gradient_and_custom_dashes() -> Result<()> {
    let fill = r#"<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="192C40"/></a:gs><a:gs pos="100000"><a:srgbClr val="3F6E91"/></a:gs></a:gsLst><a:lin ang="1200000" scaled="1"/></a:gradFill>"#;
    let dash = r#"<a:custDash><a:ds d="250000" sp="100000"/></a:custDash>"#;
    let source = format!(
        r#"<p:sp xmlns:p="{P}" xmlns:a="{A}"><p:txBody><a:p><a:r><a:rPr><a:ln w="12700" cap="rnd">{fill}{dash}</a:ln></a:rPr><a:t>First</a:t></a:r><a:r><a:t>Second</a:t></a:r></a:p></p:txBody></p:sp>"#
    );
    let doc = Document::parse(&source)?;
    let shape = doc.root_element();
    let theme = table_theme::SlideTheme::default();
    let before = template_runs(shape, Some(&theme));
    assert_eq!(
        before[0].style.outline_gradient.as_ref().unwrap().angle,
        20.
    );
    let mut after = before.clone();
    after[0].style.outline_width = Some(25400);
    let mut edits = Vec::new();
    patch_template_runs(shape, &source, &before, &after, &mut edits)?;
    let mut updated = source;
    for (range, value) in edits {
        updated.replace_range(range, &value);
    }
    assert!(updated.contains(fill) && updated.contains(dash) && updated.contains(r#"cap="rnd""#));
    let doc = Document::parse(&updated)?;
    assert_eq!(template_runs(doc.root_element(), Some(&theme)), after);
    Ok(())
}

#[cfg(test)]
#[test]
fn clearing_template_highlight_masks_inheritance_without_changing_adjacent_runs() -> Result<()> {
    let source = format!(
        r#"<p:sp xmlns:p="{P}" xmlns:a="{A}"><p:txBody><a:p><a:pPr><a:defRPr><a:highlight><a:schemeClr val="accent1"/></a:highlight></a:defRPr></a:pPr><a:r><a:rPr i="1"/><a:t>First</a:t></a:r><a:r><a:t>Second</a:t></a:r></a:p></p:txBody></p:sp>"#
    );
    let doc = Document::parse(&source)?;
    let shape = doc.root_element();
    let before = template_runs(shape, None);
    let mut after = before.clone();
    after[0].style.highlight = Some("none".into());
    let mut edits = Vec::new();
    patch_template_runs(shape, &source, &before, &after, &mut edits)?;
    assert_eq!(edits.len(), 1);
    let mut updated = source.clone();
    for (range, value) in edits {
        updated.replace_range(range, &value);
    }
    let doc = Document::parse(&updated)?;
    assert_eq!(template_runs(doc.root_element(), None), after);
    assert!(updated.contains(
        r#"<a:defRPr><a:highlight><a:schemeClr val="accent1"/></a:highlight></a:defRPr>"#
    ));
    assert!(updated.contains(r#"<a:alpha val="0"/>"#));
    Ok(())
}

#[cfg(test)]
#[test]
fn table_typing_style_replaces_a_native_run_with_no_text() -> Result<()> {
    let xml = format!(
        r#"<a:tc xmlns:a="{A}"><a:txBody><a:p><a:r><a:rPr lang="zh-CN" b="1"/><a:t/></a:r><a:endParaRPr/></a:p></a:txBody></a:tc>"#
    );
    let doc = Document::parse(&xml)?;
    let mut model = read(
        doc.root_element(),
        None,
        &Default::default(),
        false,
        None,
        &[],
    );
    model[0].runs[0].style_override = Some(RunStyle {
        size: Some(28.),
        ..Default::default()
    });
    let flow = TextFlow {
        active: true,
        plain_text: None,
        paragraphs: model,
    };
    let mut spans = Vec::new();
    patch_flow(doc.root_element(), &xml, None, flow, None, &mut spans)?;
    let mut updated = xml.clone();
    for (range, value) in spans.into_iter().rev() {
        updated.replace_range(range, &value);
    }
    let doc = Document::parse(&updated)?;
    let p = paragraphs(doc.root_element())
        .next()
        .context("缺少单元格段落")?;
    assert!(runs(p).next().is_none());
    let end = child(p, "endParaRPr").context("应保留输入样式")?;
    assert_eq!(end.attribute("sz"), Some("2800"));
    assert_eq!(end.attribute("b"), Some("1"));
    assert_eq!(end.attribute("lang"), Some("zh-CN"));
    Ok(())
}
#[test]
fn bullet_size_follows_the_first_style_declaration() -> Result<()> {
    let markup = format!(
        r#"<styles xmlns:a="{A}">
        <a:pPr><a:buSzTx/><a:buAutoNum type="arabicPeriod"/></a:pPr>
        <a:pPr><a:buSzPct val="150000"/><a:buChar char="•"/></a:pPr>
        <a:pPr><a:buSzPct val="125%"/><a:buChar char="•"/></a:pPr>
        <a:pPr><a:buSzPts val="1200"/><a:buChar char="•"/></a:pPr>
    </styles>"#
    );
    let doc = Document::parse(&markup)?;
    let styles: Vec<_> = doc
        .root_element()
        .children()
        .filter(Node::is_element)
        .collect();
    let theme = Default::default();
    let marker_size = |indices: &[usize]| {
        let marker = list_style(0, indices.iter().map(|&i| Some(styles[i])), &theme, &[])
            .unwrap()
            .marker
            .unwrap();
        (marker.scale, marker.size)
    };
    assert_eq!(marker_size(&[0, 3]), (Some(1.), None));
    assert_eq!(marker_size(&[1, 3]), (Some(1.5), None));
    assert_eq!(marker_size(&[2]), (Some(1.25), None));
    assert_eq!(marker_size(&[3]), (None, Some(16.)));
    Ok(())
}

#[test]
fn legacy_picture_marker_scale_still_deserializes() -> Result<()> {
    let marker: ParagraphMarker = serde_json::from_str(
        r#"{"kind":"picture","asset":"embedded","scale":1.5,"font":null,"color":null}"#,
    )?;
    assert!(matches!(marker.kind, ParagraphMarkerKind::Picture { asset } if asset == "embedded"));
    assert_eq!(marker.scale, Some(1.5));
    assert_eq!(marker.size, None);
    Ok(())
}
#[test]
fn writing_bullet_size_keeps_the_native_marker_and_property_order() -> Result<()> {
    let xml = format!(
        r#"<a:pPr xmlns:a="{A}" indent="-100"><a:lnSpc/><a:buClrTx/><a:buFontTx/><a:buBlip/><a:defRPr sz="2400"/></a:pPr>"#
    );
    let doc = Document::parse(&xml)?;
    let native = doc.root_element();
    let patched = paragraph_properties(
        native,
        &xml,
        xml.clone(),
        None,
        Some(MarkerSize::parse("12.5pt")?),
        None,
        None,
        None,
        None,
        None,
        false,
    )?;
    let doc = Document::parse(&patched)?;
    let root = doc.root_element();
    assert_eq!(root.attribute("indent"), Some("-100"));
    assert_eq!(
        child(root, "buSzPts").unwrap().attribute("val"),
        Some("1250")
    );
    assert_eq!(child(root, "defRPr").unwrap().attribute("sz"), Some("2400"));
    let children: Vec<_> = root
        .children()
        .filter(Node::is_element)
        .map(|node| node.tag_name().name())
        .collect();
    assert_eq!(
        children,
        [
            "lnSpc", "buClrTx", "buSzPts", "buFontTx", "buBlip", "defRPr"
        ]
    );
    for invalid in ["0pt", "401%", "NaNpt", "150"] {
        assert!(MarkerSize::parse(invalid).is_err());
    }
    Ok(())
}
#[test]
fn template_picture_marker_survives_paragraph_format_changes() -> Result<()> {
    let xml = format!(
        r#"<d:p xmlns:d="{A}" xmlns:r="{R}"><d:pPr><d:buFont typeface="Arial"/><d:buBlip><d:blip r:embed="rId8"/></d:buBlip><d:defRPr sz="1800"/></d:pPr><d:r><d:t>原项目符号</d:t></d:r></d:p>"#,
    );
    let doc = Document::parse(&xml)?;
    let paragraph = doc.root_element();
    let marker = read_template_marker(child(paragraph, "pPr"));
    assert_eq!(marker, Some(TemplateParagraphMarker::Picture));
    let recovered =
        serde_json::from_str::<Option<TemplateParagraphMarker>>(&serde_json::to_string(&marker)?)?;
    assert_eq!(recovered, marker);
    let mut changes = vec![];
    patch_template_paragraph(
        paragraph,
        &xml,
        Some(&Some("ctr".to_owned())),
        None,
        None,
        Some(&recovered),
        Some(ParagraphSpacing::parse("125%,,3pt")?),
        &mut changes,
    )?;
    changes.sort_by_key(|(range, _)| (range.start, range.end));
    let mut updated = xml.clone();
    for (range, value) in changes.into_iter().rev() {
        updated.replace_range(range, &value);
    }
    let saved = Document::parse(&updated)?;
    let properties = child(saved.root_element(), "pPr").unwrap();
    assert_eq!(properties.attribute("algn"), Some("ctr"));
    assert_eq!(
        read_template_marker(Some(properties)),
        Some(TemplateParagraphMarker::Picture)
    );
    let marker = template_marker_node(properties).unwrap();
    assert_eq!(
        &updated[marker.range()],
        r#"<d:buBlip><d:blip r:embed="rId8"/></d:buBlip>"#
    );
    assert_eq!(
        child(properties, "buFont").unwrap().attribute("typeface"),
        Some("Arial")
    );
    assert_eq!(
        child(properties, "defRPr").unwrap().attribute("sz"),
        Some("1800")
    );
    Ok(())
}

#[test]
fn paragraph_spacing_preserves_units_and_partial_fields() -> Result<()> {
    let xml = format!(
        r#"<a:pPr xmlns:a="{A}"><a:spcBef><a:spcPts val="400"/></a:spcBef><a:buChar char="•"/></a:pPr>"#
    );
    let doc = Document::parse(&xml)?;
    let spacing = ParagraphSpacing::parse("135%,,6.5pt")?;
    let patched = paragraph_properties(
        doc.root_element(),
        &xml,
        xml.clone(),
        None,
        None,
        None,
        None,
        Some(spacing),
        None,
        None,
        false,
    )?;
    let doc = Document::parse(&patched)?;
    let root = doc.root_element();
    let nodes: Vec<_> = root
        .children()
        .filter(Node::is_element)
        .map(|node| node.tag_name().name())
        .collect();
    assert_eq!(nodes, ["lnSpc", "spcBef", "spcAft", "buChar"]);
    let mut layout = paragraph_layout(
        &TextParagraph {
            end_size: Some(32.),
            ..Default::default()
        },
        [Some(root)].into_iter(),
        24.,
    );
    assert_eq!(layout.space_before, 400. / 75.);
    assert_eq!(layout.space_after, 650. / 75.);
    assert_eq!(layout.relative_spacing, [Some(1.62), None, None]);
    ParagraphSpacing::parse(",0pt,")?.apply(&mut layout);
    assert_eq!(layout.space_before, 0.);
    assert_eq!(layout.space_after, 650. / 75.);
    for invalid in [",,", "0pt,,", "25,,", "10pt,-3pt,", "inf%,,", "1001%,,"] {
        assert!(ParagraphSpacing::parse(invalid).is_err());
    }
    Ok(())
}
#[test]
fn paragraph_alignment_keeps_other_text_properties() -> Result<()> {
    let xml = format!(
        r#"<a:pPr xmlns:a="{A}" algn="r" marL="4200"><a:buChar char="•"/><a:extLst/></a:pPr>"#
    );
    let doc = Document::parse(&xml)?;
    let patched = paragraph_properties(
        doc.root_element(),
        &xml,
        xml.clone(),
        None,
        None,
        None,
        None,
        None,
        Some(ParagraphAlign::parse("center")?),
        Some(true),
        false,
    )?;
    assert_eq!(
        patched,
        xml.replace(r#"algn="r""#, r#"algn="ctr""#)
            .replace(r#"marL="4200">"#, r#"marL="4200" rtl="1">"#)
    );
    assert!(ParagraphAlign::parse("start").is_err());
    Ok(())
}
