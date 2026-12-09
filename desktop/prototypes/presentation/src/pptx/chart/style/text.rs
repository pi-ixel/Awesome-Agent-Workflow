use super::{A, C, ChartXmlEdits, child, drawing, insert, text_effects, text_span, typography};
use crate::{
    document::{ChartTextFont, ChartTitleEffects, ChartTitleRun},
    pptx::{Document, Node, table_theme::SlideTheme},
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

fn escape(text: &str) -> String {
    insert::escape(text).replace('>', "&gt;")
}

pub(crate) fn title_font_property(
    patch: &mut Map<String, Value>,
    key: &str,
    value: &str,
) -> Result<bool> {
    let (field, value) = match key.to_ascii_lowercase().as_str() {
        "title.font" | "titlefont" => ("face", json!(value)),
        "title.size" | "titlesize" => ("size", typography::from_cli(value)?["size"].clone()),
        "title.color" | "titlecolor" => ("color", json!(value)),
        "title.bold" | "titlebold" => ("bold", json!(value.parse::<bool>()?)),
        _ => return Ok(false),
    };
    let font = patch
        .entry("titleFont")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .unwrap();
    ensure!(
        font.insert(field.into(), value).is_none(),
        "图表标题字体属性重复"
    );
    Ok(true)
}

pub(in crate::pptx::chart) fn default_title_font() -> ChartTextFont {
    ChartTextFont {
        size: Some(1400),
        bold: Some(true),
        ..Default::default()
    }
}

pub(super) fn cli_run_property(
    patch: &mut Map<String, Value>,
    key: &str,
    value: &str,
) -> Result<bool> {
    let Some((address, property)) = key
        .strip_prefix("title.run")
        .and_then(|key| key.rsplit_once('.'))
    else {
        return Ok(false);
    };
    let (group, field, value) = match property {
        "text" => {
            let changes = patch.entry("titleRunText").or_insert_with(|| json!({}));
            ensure!(
                changes
                    .as_object_mut()
                    .unwrap()
                    .insert(address.into(), json!(value))
                    .is_none(),
                "标题区间文字重复"
            );
            return Ok(true);
        }
        "size" => (
            "titleRunFont",
            "size",
            typography::from_cli(value)?["size"].clone(),
        ),
        "color" => ("titleRunFont", "color", json!(value)),
        "font" => ("titleRunFont", "face", json!(value)),
        "bold" => ("titleRunFont", "bold", json!(value.parse::<bool>()?)),
        "glow" | "shadow" => ("titleRunEffect", property, json!(value)),
        _ => return Ok(false),
    };
    let changes = patch.entry(group).or_insert_with(|| json!({}));
    let changes = changes.as_object_mut().expect("标题区间更改是对象");
    let change = changes.entry(address).or_insert_with(|| json!({}));
    ensure!(
        change
            .as_object_mut()
            .unwrap()
            .insert(field.into(), value)
            .is_none(),
        "标题区间属性重复"
    );
    Ok(true)
}

pub(super) fn edit_runs(style: &mut crate::document::ChartStyle, changes: Value) -> Result<()> {
    let changes: BTreeMap<String, String> = serde_json::from_value(changes)?;
    for (address, value) in changes {
        let (line, run) =
            run_address(&address).with_context(|| format!("找不到标题区间 {address}"))?;
        let run = style
            .title_runs
            .get_mut(line)
            .and_then(|line| line.get_mut(run))
            .with_context(|| format!("找不到标题区间 {address}"))?;
        ensure!(!run.is_field, "标题字段由 PowerPoint 自动更新");
        ensure!(
            !value.contains(['\r', '\n']) && super::super::plain_text(&value),
            "标题区间文字不能包含换行或无效字符"
        );
        run.text = value;
    }
    style.title = title_run_text(&style.title_runs);
    ensure!(!style.title.trim().is_empty(), "图表标题不能留空");
    Ok(())
}

pub(super) fn run_address(address: &str) -> Option<(usize, usize)> {
    let (line, run) = address.split_once('.')?;
    let index = |part: &str| {
        let value = part.parse::<usize>().ok()?;
        (part == value.to_string()).then_some(value)?.checked_sub(1)
    };
    Some((index(line)?, index(run)?))
}

pub(super) fn editable_run(lines: &[Vec<ChartTitleRun>], address: &str) -> Result<()> {
    let (line, run) = run_address(address).with_context(|| format!("找不到标题区间 {address}"))?;
    let run = lines
        .get(line)
        .and_then(|line| line.get(run))
        .with_context(|| format!("找不到标题区间 {address}"))?;
    ensure!(!run.is_field, "标题字段由 PowerPoint 自动更新");
    Ok(())
}

pub(super) fn edit_scoped_fonts(
    style: &mut crate::document::ChartStyle,
    changes: Value,
) -> Result<()> {
    let changes = changes.as_object().context("标题区间字体设置无效")?;
    for (address, value) in changes {
        editable_run(&style.title_runs, address)?;
        typography::merge(
            style.title_scoped_fonts.entry(address.clone()).or_default(),
            value,
        )?;
    }
    style
        .title_scoped_fonts
        .retain(|_, font| *font != ChartTextFont::default());
    Ok(())
}

pub(in crate::pptx::chart) fn write_scoped_fonts(
    xml: String,
    fonts: &BTreeMap<String, ChartTextFont>,
    theme: &SlideTheme,
) -> Result<String> {
    if fonts.is_empty() {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let rich = child(doc.root_element(), "chart")
        .and_then(|chart| child(chart, "title"))
        .and_then(|title| child(title, "tx"))
        .and_then(|tx| child(tx, "rich"))
        .context("标题没有可编辑的文字区间")?;
    let lines = native_run_lines(rich.children().filter(|p| p.has_tag_name((A, "p"))));
    let mut edits = ChartXmlEdits::default();
    for (address, font) in fonts {
        let run = native_editable_run(&lines, address)?;
        if let Some(properties) = drawing(run, "rPr") {
            let old = typography::read_run(Some(properties), theme);
            let next = ChartTextFont {
                size: font.size.or(old.size),
                color: font.color.clone().or_else(|| old.color.clone()),
                face: font.face.clone().or_else(|| old.face.clone()),
                bold: font.bold.or(old.bold),
            };
            typography::update_run(&mut edits, &xml, properties, &old, &next)?;
        } else {
            edits.insert(&xml, run, &["t"], typography::run_markup_named("rPr", font))?;
        }
    }
    Ok(edits.write(xml))
}

pub(super) fn native_editable_run<'a, 'i>(
    lines: &[Vec<Node<'a, 'i>>],
    address: &str,
) -> Result<Node<'a, 'i>> {
    let (line, run) = run_address(address).with_context(|| format!("找不到标题区间 {address}"))?;
    let run = lines
        .get(line)
        .and_then(|line| line.get(run))
        .and_then(|node| node.parent())
        .with_context(|| format!("找不到标题区间 {address}"))?;
    ensure!(run.has_tag_name((A, "r")), "标题字段由 PowerPoint 自动更新");
    Ok(run)
}

fn title_run_text(lines: &[Vec<ChartTitleRun>]) -> String {
    lines
        .iter()
        .map(|line| line.iter().map(|run| run.text.as_str()).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n")
}

pub(super) fn replace_title_run_text(
    runs: &mut Vec<Vec<ChartTitleRun>>,
    title: &str,
) -> Result<()> {
    let lines: Vec<_> = title.split('\n').collect();
    if title.is_empty() {
        runs.clear();
        return Ok(());
    }
    if runs.is_empty() {
        return Ok(());
    }
    if runs.len() == lines.len() && runs.iter().all(|line| !line.is_empty()) {
        for (runs, line) in runs.iter_mut().zip(lines) {
            replace_axis_title_line(runs, line);
        }
        return Ok(());
    }
    let mut flat: Vec<_> = std::mem::take(runs).into_iter().flatten().collect();
    replace_axis_title_line(&mut flat, &lines.concat());
    let mut remaining = std::collections::VecDeque::from(flat);
    for line in lines {
        let mut bytes = line.len();
        let mut row = vec![];
        while bytes > 0 {
            let mut run = remaining
                .pop_front()
                .context("坐标轴标题区间与文字不匹配")?;
            if run.text.len() > bytes {
                ensure!(!run.is_field, "不能在坐标轴标题字段中插入换行");
                let suffix = run.text.split_off(bytes);
                remaining.push_front(ChartTitleRun {
                    text: suffix,
                    ..run.clone()
                });
            }
            bytes -= run.text.len();
            row.push(run);
        }
        runs.push(row);
    }
    if let Some(last) = runs.last_mut() {
        last.extend(remaining);
    }
    Ok(())
}

fn replace_axis_title_line(runs: &mut [ChartTitleRun], mut remaining: &str) {
    let last = runs.len().saturating_sub(1);
    for (index, run) in runs.iter_mut().enumerate() {
        let end = if index == last {
            remaining.len()
        } else {
            remaining
                .char_indices()
                .nth(run.text.chars().count())
                .map_or(remaining.len(), |(byte, _)| byte)
        };
        let (replacement, rest) = remaining.split_at(end);
        run.text = replacement.to_owned();
        remaining = rest;
    }
}

pub(in crate::pptx::chart) fn read_title_font(
    title: Option<Node<'_, '_>>,
    theme: &SlideTheme,
) -> ChartTextFont {
    let fallback = typography::read(title, theme);
    let paragraph = title
        .and_then(|title| child(title, "tx"))
        .and_then(|tx| child(tx, "rich"))
        .and_then(|rich| drawing(rich, "p"));
    let defaults = typography::read_run(
        paragraph
            .and_then(|p| drawing(p, "pPr").and_then(|properties| drawing(properties, "defRPr"))),
        theme,
    );
    let list = typography::read_run(paragraph.and_then(list_run_defaults), theme);
    let run = typography::read_run(
        paragraph
            .and_then(|p| p.children().find_map(|run| drawing(run, "t").map(|_| run)))
            .and_then(|run| drawing(run, "rPr")),
        theme,
    );
    ChartTextFont {
        size: run.size.or(defaults.size).or(list.size).or(fallback.size),
        bold: run.bold.or(defaults.bold).or(list.bold).or(fallback.bold),
        face: run.face.or(defaults.face).or(list.face).or(fallback.face),
        color: run
            .color
            .or(defaults.color)
            .or(list.color)
            .or(fallback.color),
    }
}

pub(in crate::pptx::chart) fn read_title_runs(
    title: Option<Node<'_, '_>>,
    title_font: &ChartTextFont,
    theme: &SlideTheme,
) -> Vec<Vec<ChartTitleRun>> {
    let Some(title) = title else {
        return Vec::new();
    };
    let Some(rich) = child(title, "tx").and_then(|tx| child(tx, "rich")) else {
        return Vec::new();
    };
    let mut lines = Vec::new();
    for paragraph in rich.children().filter(|node| node.has_tag_name((A, "p"))) {
        lines.push(Vec::new());
        for run in paragraph.children() {
            if run.has_tag_name((A, "br")) {
                lines.push(Vec::new());
            }
            let Some(text) = drawing(run, "t") else {
                continue;
            };
            let scopes = format_scopes(title, Some(paragraph), Some(run));
            let attr = |key| scopes.iter().flatten().find_map(|r| r.attribute(key));
            let face = |key| {
                scopes
                    .iter()
                    .flatten()
                    .find_map(|r| drawing(*r, key))
                    .and_then(|font| font.attribute("typeface"))
                    .and_then(|value| theme.latin_font(value))
                    .map(str::to_owned)
            };
            let flag = |key| attr(key).map(|value| matches!(value, "1" | "true"));
            let font = ChartTextFont {
                size: attr("sz").and_then(|value| value.parse().ok()),
                color: scopes
                    .iter()
                    .flatten()
                    .find_map(|r| super::fill(*r))
                    .filter(|fill| fill.has_tag_name((A, "solidFill")))
                    .and_then(|fill| theme.color(fill)),
                face: face("latin"),
                bold: flag("b"),
            };
            let item = ChartTitleRun {
                text: text.text().unwrap_or_default().to_owned(),
                is_field: !run.has_tag_name((A, "r")),
                font,
                effects: text_effects::read_scopes(&scopes, theme),
                east_asian_font: face("ea"),
                italic: flag("i") == Some(true),
                underline: attr("u").is_some_and(|value| value != "none"),
                strike: attr("strike").is_some_and(|value| value != "noStrike"),
            };
            lines.last_mut().expect("有当前标题行").push(item);
        }
    }
    let effects = text_effects::read(Some(title), theme);
    if lines.iter().all(|line| line.len() <= 1)
        && lines.iter().flatten().all(|run| {
            run.font == *title_font
                && run.effects == effects
                && !run.italic
                && !run.underline
                && !run.strike
                && (run.east_asian_font.is_none() || run.east_asian_font == run.font.face)
        })
    {
        return Vec::new();
    }
    lines
}

fn list_run_defaults<'a, 'i>(paragraph: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let level = drawing(paragraph, "pPr")
        .and_then(|p| p.attribute("lvl"))
        .and_then(|value| value.parse::<u8>().ok())
        .filter(|level| *level <= 8)
        .unwrap_or_default();
    let list = drawing(paragraph.parent()?, "lstStyle")?;
    drawing(drawing(list, &format!("lvl{}pPr", level + 1))?, "defRPr")
}

pub(super) fn format_scopes<'a, 'i>(
    title: Node<'a, 'i>,
    paragraph: Option<Node<'a, 'i>>,
    run: Option<Node<'a, 'i>>,
) -> [Option<Node<'a, 'i>>; 4] {
    let style = |paragraph| drawing(paragraph, "pPr").and_then(|p| drawing(p, "defRPr"));
    [
        run.and_then(|run| drawing(run, "rPr")),
        paragraph.and_then(style),
        paragraph.and_then(list_run_defaults),
        child(title, "txPr")
            .and_then(|tx| drawing(tx, "p"))
            .and_then(style),
    ]
}

pub(in crate::pptx::chart) fn title_markup(
    text: &str,
    font: &ChartTextFont,
    effects: &ChartTitleEffects,
) -> String {
    let effects = text_effects::markup(effects);
    let run = typography::run_markup_with_effects("rPr", font, &effects);
    let defaults = typography::run_markup_with_effects("defRPr", font, &effects);
    let paragraphs: String = text.split('\n').map(|line| format!(
        r#"<a:p><a:pPr>{defaults}</a:pPr><a:r>{run}<a:t xml:space="preserve">{}</a:t></a:r></a:p>"#,
        escape(line),
    )).collect();
    format!(
        r#"<c:tx xmlns:c="{C}"><c:rich xmlns:a="{A}"><a:bodyPr/><a:lstStyle/>{paragraphs}</c:rich></c:tx>"#
    )
}

pub(super) fn native_run_lines<'a, 'i>(
    paragraphs: impl IntoIterator<Item = Node<'a, 'i>>,
) -> Vec<Vec<Node<'a, 'i>>> {
    let mut lines = Vec::new();
    for paragraph in paragraphs {
        let mut line = Vec::new();
        for run in paragraph.children() {
            if run.has_tag_name((A, "br")) {
                lines.push(std::mem::take(&mut line));
            }
            if let Some(text) = drawing(run, "t") {
                line.push(text);
            }
        }
        lines.push(line);
    }
    lines
}

pub(super) fn update_title(
    edits: &mut ChartXmlEdits,
    xml: &str,
    title: Node<'_, '_>,
    before: &crate::document::ChartStyle,
    after: &crate::document::ChartStyle,
) -> Result<()> {
    let tx = child(title, "tx");
    let paragraphs: Vec<_> = tx
        .and_then(|tx| child(tx, "rich"))
        .into_iter()
        .flat_map(|rich| rich.children().filter(|node| node.has_tag_name((A, "p"))))
        .collect();
    let lines: Vec<_> = after.title.split('\n').collect();
    let native = native_run_lines(paragraphs.iter().copied());
    let exact = !after.title_runs.is_empty()
        && title_run_text(&after.title_runs) == after.title
        && native
            .iter()
            .map(Vec::len)
            .eq(after.title_runs.iter().map(Vec::len));
    let same_structure = native.len() == lines.len()
        && native
            .iter()
            .zip(&lines)
            .all(|(nodes, text)| !nodes.is_empty() || text.is_empty());
    if (before.title != after.title && !same_structure && !exact)
        || paragraphs.is_empty() && tx.is_none()
    {
        let inherited_font = ChartTextFont::default();
        let inherited_effects = ChartTitleEffects::default();
        let font = if tx.is_none() && before.title_font == after.title_font {
            &inherited_font
        } else {
            &after.title_font
        };
        let effects = if tx.is_none() && before.title_effects == after.title_effects {
            &inherited_effects
        } else {
            &after.title_effects
        };
        return edits.node(
            xml,
            title,
            tx,
            &["layout", "overlay", "spPr", "txPr", "extLst"],
            Some(title_markup(&after.title, font, effects)),
        );
    }
    if exact && before.title_runs != after.title_runs {
        for (nodes, runs) in native.into_iter().zip(&after.title_runs) {
            for (node, run) in nodes.into_iter().zip(runs) {
                if node.text().unwrap_or_default() != run.text {
                    edits.spans.push(text_span(node, xml, escape(&run.text))?);
                }
            }
        }
    } else if before.title != after.title {
        for (runs, line) in native.iter().zip(lines) {
            let mut remaining = line;
            for (index, &run) in runs.iter().enumerate() {
                let end = if index + 1 == runs.len() {
                    remaining.len()
                } else {
                    remaining
                        .char_indices()
                        .nth(run.text().unwrap_or_default().chars().count())
                        .map_or(remaining.len(), |(byte, _)| byte)
                };
                let (text, rest) = remaining.split_at(end);
                edits.spans.push(text_span(run, xml, escape(text))?);
                remaining = rest;
            }
        }
    }
    if before.title_font != after.title_font {
        typography::update(
            edits,
            xml,
            title,
            &["extLst"],
            (None, &before.title_font),
            (None, &after.title_font),
        )?;
        let old = &before.title_font;
        let next = &after.title_font;
        let changed = ChartTextFont {
            size: next.size.filter(|_| old.size != next.size),
            color: next.color.clone().filter(|_| old.color != next.color),
            face: next.face.clone().filter(|_| old.face != next.face),
            bold: next.bold.filter(|_| old.bold != next.bold),
        };
        for paragraph in paragraphs {
            if let Some(defaults) = drawing(paragraph, "pPr").and_then(|p| drawing(p, "defRPr")) {
                typography::update_run(edits, xml, defaults, old, next)?;
            }
            for run in paragraph
                .children()
                .filter(|node| drawing(*node, "t").is_some())
            {
                if let Some(properties) = drawing(run, "rPr") {
                    typography::update_run(edits, xml, properties, old, next)?;
                } else if changed != ChartTextFont::default() {
                    edits.insert(
                        xml,
                        run,
                        &["t"],
                        typography::run_markup_named("rPr", &changed),
                    )?;
                }
            }
        }
    }
    Ok(())
}

pub(in crate::pptx::chart) fn markup(text: &str, title: bool) -> String {
    let (paragraph_style, run_style) = if title {
        (
            r#"<a:pPr><a:defRPr sz="1400" b="1"/></a:pPr>"#,
            r#"<a:rPr sz="1400" b="1"/>"#,
        )
    } else {
        ("", "")
    };
    let body: String = text.split('\n').map(|part| format!(
        r#"<a:p>{paragraph_style}<a:r>{run_style}<a:t xml:space="preserve">{}</a:t></a:r></a:p>"#,
        escape(part)
    )).collect();
    format!(
        r#"<c:tx xmlns:c="{C}"><c:rich xmlns:a="{A}"><a:bodyPr/><a:lstStyle/>{body}</c:rich></c:tx>"#
    )
}

pub(in crate::pptx::chart) fn read(parent: Node<'_, '_>) -> Option<String> {
    let tx = child(parent, "tx")?;
    if let Some(rich) = child(tx, "rich") {
        return Some(
            rich.children()
                .filter(|node| node.has_tag_name((A, "p")))
                .map(|paragraph| {
                    paragraph
                        .children()
                        .filter_map(|node| {
                            if node.has_tag_name((A, "br")) {
                                Some("\n")
                            } else {
                                drawing(node, "t").and_then(|text| text.text())
                            }
                        })
                        .collect::<String>()
                })
                .collect::<Vec<_>>()
                .join("\n"),
        );
    }
    child(tx, "strRef")
        .and_then(|reference| child(reference, "strCache"))
        .and_then(|cache| child(cache, "pt"))
        .and_then(|point| child(point, "v"))
        .and_then(|text| text.text())
        .map(str::to_owned)
}

pub(super) struct AxisTitleFormatting<'a> {
    pub font: &'a ChartTextFont,
    pub runs: &'a [Vec<ChartTitleRun>],
    pub previous: &'a [Vec<ChartTitleRun>],
}

pub(super) fn update_axis_title_font(
    edits: &mut ChartXmlEdits,
    xml: &str,
    title: Node<'_, '_>,
    before: &ChartTextFont,
    after: &ChartTextFont,
    theme: &SlideTheme,
) -> Result<()> {
    let select_changed = |mut font: ChartTextFont| {
        if before.size != after.size {
            font.size = after.size;
        }
        if before.color != after.color {
            font.color.clone_from(&after.color);
        }
        if before.face != after.face {
            font.face.clone_from(&after.face);
        }
        if before.bold != after.bold {
            font.bold = after.bold;
        }
        font
    };
    for node in title.descendants().filter(|node| {
        node.tag_name().namespace() == Some(A)
            && matches!(node.tag_name().name(), "rPr" | "defRPr" | "endParaRPr")
    }) {
        let old = typography::read_run(Some(node), theme);
        let next = select_changed(old.clone());
        typography::update_run(edits, xml, node, &old, &next)?;
    }
    if let Some(rich) = child(title, "tx").and_then(|tx| child(tx, "rich")) {
        let added = select_changed(Default::default());
        if added != Default::default() {
            for run in rich
                .descendants()
                .filter(|n| n.has_tag_name((A, "r")) || n.has_tag_name((A, "fld")))
            {
                if drawing(run, "rPr").is_none() {
                    edits.insert(
                        xml,
                        run,
                        &["pPr", "t"],
                        typography::run_markup_named("rPr", &added),
                    )?;
                }
            }
        }
    } else if child(title, "txPr").is_none() {
        typography::update(
            edits,
            xml,
            title,
            &["extLst"],
            (None, before),
            (None, after),
        )?;
    }
    Ok(())
}

fn same_run_format(a: &ChartTitleRun, b: &ChartTitleRun) -> bool {
    a.font == b.font
        && a.effects == b.effects
        && a.east_asian_font == b.east_asian_font
        && a.is_field == b.is_field
        && a.italic == b.italic
        && a.underline == b.underline
        && a.strike == b.strike
}

fn merge_run_defaults<'a, 'i>(
    xml: &str,
    run: Node<'a, 'i>,
    defaults: [Option<Node<'a, 'i>>; 2],
) -> String {
    let direct = drawing(run, "rPr");
    let mut attrs = BTreeMap::new();
    let mut children = BTreeMap::new();
    let mut namespaces = BTreeMap::new();
    for props in defaults.into_iter().chain([direct]).flatten() {
        for namespace in props.namespaces() {
            if let Some(name) = namespace
                .name()
                .filter(|name| !matches!(*name, "a" | "xml"))
            {
                namespaces.insert(name, namespace.uri());
            }
        }
        for attr in props.attributes() {
            attrs.insert((attr.namespace(), attr.name()), &xml[attr.range()]);
        }
        for child in props.children().filter(Node::is_element) {
            let name = child.tag_name().name();
            // DrawingML places mutually exclusive paint and effect elements in a single slot.
            let rank = match name {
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
            let key = if rank < 14 { "" } else { name };
            children.insert((rank, key), &xml[child.range()]);
        }
    }
    let attrs = attrs
        .values()
        .map(|attr| format!(" {attr}"))
        .collect::<String>();
    let children = children.values().copied().collect::<String>();
    let ns = namespaces
        .into_iter()
        .map(|(name, uri)| format!(r#" xmlns:{name}="{}""#, escape(uri).replace('"', "&quot;")))
        .collect::<String>();
    format!(r#"<a:rPr xmlns:a="{A}"{ns}{attrs}>{children}</a:rPr>"#)
}

fn reflow_axis_title(
    edits: &mut ChartXmlEdits,
    xml: &str,
    rich: Node<'_, '_>,
    native: Vec<Vec<Node<'_, '_>>>,
    formatting: &AxisTitleFormatting<'_>,
) -> Result<()> {
    let paragraphs: Vec<_> = rich
        .children()
        .filter(|p| p.has_tag_name((A, "p")))
        .collect();
    let first = paragraphs.first().context("缺少坐标轴标题段落")?;
    let last = paragraphs.last().expect("已检查段落");
    ensure!(
        native
            .iter()
            .map(Vec::len)
            .eq(formatting.previous.iter().map(Vec::len)),
        "坐标轴标题原生区间已改变"
    );
    let templates: Vec<_> = native
        .into_iter()
        .flatten()
        .zip(formatting.previous.iter().flatten())
        .collect();
    let mut replacement = String::new();
    fn defaults<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
        node.parent()
            .and_then(|run| run.parent())
            .and_then(|paragraph| drawing(paragraph, "pPr"))
            .and_then(|props| drawing(props, "defRPr"))
    }
    let sources = formatting
        .runs
        .iter()
        .map(|line| {
            line.iter()
                .map(|run| {
                    templates
                        .iter()
                        .find(|(_, before)| {
                            same_run_format(before, run)
                                && (!run.is_field || before.text == run.text)
                        })
                        .map(|(node, _)| *node)
                        .context("找不到坐标轴标题区间格式")
                })
                .collect::<Result<Vec<_>>>()
        })
        .collect::<Result<Vec<_>>>()?;
    let defaults_xml = |node: Option<Node<'_, '_>>| node.map(|node| &xml[node.range()]);
    let needs_list_defaults = sources.iter().any(|row| {
        let mut scopes = row
            .iter()
            .map(|node| defaults_xml(node.parent()?.parent().and_then(list_run_defaults)));
        let first = scopes.next().flatten();
        scopes.any(|scope| scope != first)
    });
    let mut moved_list_defaults = std::collections::BTreeSet::new();
    for (line, sources) in formatting.runs.iter().zip(sources) {
        let first_defaults = sources.first().and_then(|node| defaults(*node));
        let mixed_defaults = needs_list_defaults
            || sources
                .iter()
                .any(|node| defaults_xml(defaults(*node)) != defaults_xml(first_defaults));
        let mut children = String::new();
        for (run, node) in line.iter().zip(&sources) {
            let parent = node.parent().context("缺少坐标轴标题区间")?;
            let range = parent.range();
            let (content, new) = text_span(*node, xml, escape(&run.text))?;
            let mut native_run = xml[range.clone()].to_owned();
            native_run.replace_range(content.start - range.start..content.end - range.start, &new);
            let list = if needs_list_defaults {
                parent.parent().and_then(list_run_defaults)
            } else {
                None
            };
            let inherited = [list, defaults(*node)];
            if mixed_defaults && inherited.iter().any(Option::is_some) {
                let props = drawing(parent, "rPr")
                    .map_or(node.range().start..node.range().start, |node| node.range());
                native_run.replace_range(
                    props.start - range.start..props.end - range.start,
                    &merge_run_defaults(xml, parent, inherited),
                );
            }
            children.push_str(&native_run);
        }
        let properties = match sources.first().and_then(|node| node.parent()?.parent()) {
            Some(paragraph) => {
                if needs_list_defaults && let Some(list) = list_run_defaults(paragraph) {
                    let range = list.range();
                    moved_list_defaults.insert((range.start, range.end));
                }
                drawing(paragraph, "pPr")
                    .map(|node| {
                        let range = node.range();
                        let mut props = xml[range.clone()].to_owned();
                        if mixed_defaults && let Some(defaults) = first_defaults {
                            let child = defaults.range();
                            props.replace_range(
                                child.start - range.start..child.end - range.start,
                                "",
                            );
                        }
                        props
                    })
                    .unwrap_or_default()
            }
            None => format!(
                "<a:pPr>{}</a:pPr>",
                typography::run_markup_named("defRPr", formatting.font)
            ),
        };
        replacement.push_str(&format!(
            r#"<a:p xmlns:a="{A}">{properties}{children}</a:p>"#
        ));
    }
    edits.spans.extend(
        moved_list_defaults
            .into_iter()
            .map(|(start, end)| (start..end, String::new())),
    );
    edits
        .spans
        .push((first.range().start..last.range().end, replacement));
    Ok(())
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    owner: Node<'_, '_>,
    after: Option<&str>,
    tail: &[&str],
    title: Option<AxisTitleFormatting<'_>>,
) -> Result<()> {
    let tx = child(owner, "tx");
    if let Some(formatting) = &title
        && !formatting.runs.is_empty()
        && let Some(rich) = tx.and_then(|tx| child(tx, "rich"))
    {
        let native = native_run_lines(rich.children().filter(|p| p.has_tag_name((A, "p"))));
        if native
            .iter()
            .map(Vec::len)
            .eq(formatting.runs.iter().map(Vec::len))
            && formatting
                .previous
                .iter()
                .map(Vec::len)
                .eq(formatting.runs.iter().map(Vec::len))
            && formatting
                .previous
                .iter()
                .flatten()
                .zip(formatting.runs.iter().flatten())
                .all(|(before, after)| same_run_format(before, after))
        {
            for (nodes, runs) in native.into_iter().zip(formatting.runs) {
                for (node, run) in nodes.into_iter().zip(runs) {
                    if node.text().unwrap_or_default() != run.text {
                        edits.spans.push(text_span(node, xml, escape(&run.text))?);
                    }
                }
            }
            return Ok(());
        }
        return reflow_axis_title(edits, xml, rich, native, formatting);
    }
    if let Some(after) = after
        && !title
            .as_ref()
            .is_some_and(|formatting| !formatting.previous.is_empty())
        && let Some(rich) = tx.and_then(|tx| child(tx, "rich"))
        && !rich.descendants().any(|node| node.has_tag_name((A, "br")))
    {
        let paragraphs: Vec<_> = after.split('\n').collect();
        let runs: Vec<Vec<_>> = rich
            .children()
            .filter(|p| p.has_tag_name((A, "p")))
            .map(|p| p.children().filter_map(|run| drawing(run, "t")).collect())
            .collect();
        if paragraphs.len() == runs.len() && runs.iter().all(|runs| !runs.is_empty()) {
            for (paragraph, runs) in paragraphs.into_iter().zip(runs) {
                for (index, node) in runs.into_iter().enumerate() {
                    let value = if index == 0 {
                        escape(paragraph)
                    } else {
                        String::new()
                    };
                    edits.spans.push(text_span(node, xml, value)?);
                }
            }
            return Ok(());
        }
    }
    edits.node(
        xml,
        owner,
        tx,
        tail,
        after.map(|after| match title {
            Some(formatting) => title_markup(after, formatting.font, &Default::default()),
            None => markup(after, false),
        }),
    )
}
