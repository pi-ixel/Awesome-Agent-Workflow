use super::{A, C, ChartXmlEdits, child, drawing, fill};
use crate::{
    document::ChartTextFont,
    pptx::{Node, insert, patch_attributes, table_theme::SlideTheme, text_rgb},
};
use anyhow::{Result, ensure};
use serde_json::{Value, json};

pub(crate) fn from_cli(value: &str) -> Result<Value> {
    let mut parts = value.splitn(3, ':');
    let mut patch = serde_json::Map::new();
    if let Some(size) = parts.next().filter(|value| !value.trim().is_empty()) {
        let size = size.trim();
        let size: f64 = size.strip_suffix("pt").unwrap_or(size).trim().parse()?;
        ensure!(
            (1. ..=4000.).contains(&size),
            "字体大小须在 1 到 4000 pt 之间"
        );
        patch.insert("size".into(), json!((size * 100.).round() as u32));
    }
    if let Some(color) = parts.next().filter(|value| !value.trim().is_empty()) {
        patch.insert("color".into(), json!(color.trim()));
    }
    if let Some(face) = parts.next().filter(|value| !value.trim().is_empty()) {
        patch.insert("face".into(), json!(face.trim()));
    }
    ensure!(!patch.is_empty(), "请填写字体大小、颜色或名称");
    Ok(Value::Object(patch))
}

pub(in crate::pptx::chart) fn merge(font: &mut ChartTextFont, change: &Value) -> Result<()> {
    let mut current = serde_json::to_value(&*font)?;
    current.as_object_mut().unwrap().extend(
        change
            .as_object()
            .ok_or_else(|| anyhow::anyhow!("字体设置无效"))?
            .clone(),
    );
    let mut next: ChartTextFont = serde_json::from_value(current)?;
    if let Some(size) = next.size {
        ensure!(
            (100..=400000).contains(&size),
            "字体大小须在 1 到 4000 pt 之间"
        );
    }
    if let Some(color) = &mut next.color {
        *color = text_rgb(color)?;
    }
    if let Some(face) = &mut next.face {
        *face = face.trim().to_owned();
        ensure!(
            !face.is_empty() && !face.chars().any(char::is_control),
            "字体名称无效"
        );
    }
    *font = next;
    Ok(())
}

pub(in crate::pptx::chart) fn read(
    owner: Option<Node<'_, '_>>,
    theme: &SlideTheme,
) -> ChartTextFont {
    let run = owner
        .and_then(|owner| child(owner, "txPr"))
        .and_then(|text| drawing(text, "p"))
        .and_then(|p| drawing(p, "pPr"))
        .and_then(|properties| drawing(properties, "defRPr"));
    read_run(run, theme)
}

pub(super) fn read_run(run: Option<Node<'_, '_>>, theme: &SlideTheme) -> ChartTextFont {
    ChartTextFont {
        size: run.and_then(|run| run.attribute("sz")?.parse().ok()),
        color: run
            .and_then(|run| drawing(run, "solidFill"))
            .and_then(|fill| theme.color(fill)),
        face: run
            .and_then(|run| drawing(run, "latin")?.attribute("typeface"))
            .map(str::to_owned),
        bold: run
            .and_then(|run| run.attribute("b"))
            .map(|value| matches!(value, "1" | "true")),
    }
}

fn color_markup(color: &str) -> String {
    let color = color.trim_start_matches('#');
    format!(r#"<a:solidFill xmlns:a="{A}"><a:srgbClr val="{color}"/></a:solidFill>"#)
}

fn face_markup(tag: &str, face: &str) -> String {
    let face = insert::escape(face).replace('\'', "&apos;");
    format!(r#"<a:{tag} xmlns:a="{A}" typeface="{face}"/>"#)
}

fn run_contents(font: &ChartTextFont, effects: &str) -> String {
    let color = font.color.as_deref().map_or_else(String::new, color_markup);
    let faces = font.face.as_deref().map_or_else(String::new, |face| {
        ["latin", "ea", "cs"]
            .map(|tag| face_markup(tag, face))
            .concat()
    });
    format!("{color}{effects}{faces}")
}

pub(super) fn run_markup_named(tag: &str, font: &ChartTextFont) -> String {
    run_markup_with_effects(tag, font, "")
}

pub(super) fn run_markup_with_effects(tag: &str, font: &ChartTextFont, effects: &str) -> String {
    let size = font
        .size
        .map_or_else(String::new, |size| format!(r#" sz="{size}""#));
    let bold = font
        .bold
        .map_or_else(String::new, |bold| format!(r#" b="{}""#, u8::from(bold)));
    format!(
        r#"<a:{tag} xmlns:a="{A}"{size}{bold}>{}</a:{tag}>"#,
        run_contents(font, effects)
    )
}

fn run_markup(font: &ChartTextFont) -> String {
    run_markup_named("defRPr", font)
}

pub(in crate::pptx::chart) fn markup(rotation: Option<f64>, font: &ChartTextFont) -> String {
    if rotation.is_none() && *font == ChartTextFont::default() {
        return String::new();
    }
    let rotation =
        rotation_xml(rotation).map_or_else(String::new, |value| format!(r#" rot="{value}""#));
    let paragraph = paragraph_markup(font);
    format!(
        r#"<c:txPr xmlns:c="{C}" xmlns:a="{A}"><a:bodyPr{rotation}/><a:lstStyle/>{paragraph}</c:txPr>"#
    )
}

fn paragraph_markup(font: &ChartTextFont) -> String {
    if *font == ChartTextFont::default() {
        format!(r#"<a:p xmlns:a="{A}"/>"#)
    } else {
        format!(
            r#"<a:p xmlns:a="{A}"><a:pPr>{}</a:pPr></a:p>"#,
            run_markup(font)
        )
    }
}

fn rotation_xml(rotation: Option<f64>) -> Option<String> {
    rotation.map(|angle| ((angle * 60000.).round() as i32).to_string())
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    owner: Node<'_, '_>,
    following: &[&str],
    (old_rotation, before): (Option<f64>, &ChartTextFont),
    (rotation, after): (Option<f64>, &ChartTextFont),
) -> Result<()> {
    let Some(text) = child(owner, "txPr") else {
        let value = markup(rotation, after);
        if !value.is_empty() {
            edits.insert(xml, owner, following, value)?;
        }
        return Ok(());
    };
    if old_rotation != rotation {
        if let Some(body) = drawing(text, "bodyPr") {
            patch_attributes(
                body,
                xml,
                [("rot", rotation_xml(rotation))],
                &mut edits.spans,
            )?;
        } else if let Some(rotation) = rotation_xml(rotation) {
            edits.insert(
                xml,
                text,
                &["lstStyle", "p"],
                format!(r#"<a:bodyPr xmlns:a="{A}" rot="{rotation}"/>"#),
            )?;
        }
    }
    if before == after {
        return Ok(());
    }
    let Some(paragraph) = drawing(text, "p") else {
        return edits.insert(xml, text, &[], paragraph_markup(after));
    };
    let Some(properties) = drawing(paragraph, "pPr") else {
        return edits.insert(
            xml,
            paragraph,
            &["r", "br", "fld", "endParaRPr"],
            format!(r#"<a:pPr xmlns:a="{A}">{}</a:pPr>"#, run_markup(after)),
        );
    };
    let Some(run) = drawing(properties, "defRPr") else {
        return edits.insert(xml, properties, &["extLst"], run_markup(after));
    };
    update_run(edits, xml, run, before, after)
}

fn font_attributes<'a>(
    before: &ChartTextFont,
    after: &ChartTextFont,
) -> Vec<(&'a str, Option<String>)> {
    let mut attributes = Vec::new();
    if before.size != after.size {
        attributes.push(("sz", after.size.map(|size| size.to_string())));
    }
    if before.bold != after.bold {
        attributes.push(("b", after.bold.map(|bold| u8::from(bold).to_string())));
    }
    attributes
}

pub(super) fn update_run(
    edits: &mut ChartXmlEdits,
    xml: &str,
    run: Node<'_, '_>,
    before: &ChartTextFont,
    after: &ChartTextFont,
) -> Result<()> {
    if (before.color != after.color || before.face != after.face)
        && let Some(open) = xml[run.range()].strip_suffix("/>")
    {
        let mut opening = open.to_owned();
        if before.size != after.size || before.bold != after.bold {
            let mut spans = Vec::new();
            patch_attributes(run, xml, font_attributes(before, after), &mut spans)?;
            let start = run.range().start;
            for (span, value) in spans.into_iter().rev() {
                opening.replace_range(span.start - start..span.end - start, &value);
            }
        }
        let tag = open[1..].split_whitespace().next().unwrap();
        edits.spans.push((
            run.range(),
            format!("{opening}>{}</{tag}>", run_contents(after, "")),
        ));
        return Ok(());
    }
    if before.size != after.size || before.bold != after.bold {
        patch_attributes(run, xml, font_attributes(before, after), &mut edits.spans)?;
    }
    if before.color != after.color {
        edits.node(
            xml,
            run,
            fill(run),
            &[
                "effectLst",
                "effectDag",
                "highlight",
                "uLnTx",
                "uLn",
                "uFillTx",
                "uFill",
                "latin",
                "ea",
                "cs",
                "sym",
                "hlinkClick",
                "hlinkMouseOver",
                "extLst",
            ],
            after.color.as_deref().map(color_markup),
        )?;
    }
    if before.face != after.face {
        let tags = [
            "latin",
            "ea",
            "cs",
            "sym",
            "hlinkClick",
            "hlinkMouseOver",
            "rtl",
            "extLst",
        ];
        for (index, tag) in tags[..3].iter().enumerate() {
            edits.node(
                xml,
                run,
                drawing(run, tag),
                &tags[index + 1..],
                after.face.as_deref().map(|face| face_markup(tag, face)),
            )?;
        }
    }
    Ok(())
}
