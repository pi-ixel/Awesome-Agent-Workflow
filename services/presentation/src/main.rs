#[cfg(test)]
mod architecture_tests;
mod date_field;
mod document;
mod draft;
mod fonts;
mod playback;
mod pptx;
mod preset_shapes;
mod query;
#[cfg(test)]
mod tests;
use anyhow::{Context, Result, anyhow, bail, ensure};
use document::{LineCap, LineCompound, LineDash, Paint, length_px};
use draft::{
    Change, Draft, FindEdit, FindScope, GroupGeometry, InsertGeometry, ParagraphEdit, StackOrder, TextAnchor,
};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    env, fs,
    io::{Read, Write},
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    sync::Arc,
};
use tiny_http::{Header, Method, Response, Server};
use uuid::Uuid;

fn state(d: &Draft) -> Value {
    let deck = d
        .with_display_deck(|deck| json!(deck))
        .unwrap_or_else(|error| {
            let mut deck = json!(d.deck);
            if let Some(warnings) = deck["warnings"].as_array_mut() {
                warnings.push(json!(format!("主题或版式预览失败：{error}")));
            }
            deck
        });
    let mut value = state_metadata(d);
    value["deck"] = deck;
    value
}

fn state_metadata(d: &Draft) -> Value {
    state_with_history(d, d.human_undo_history().map(draft::Batch::response).collect())
}

fn editor_metadata(d: &Draft) -> Value {
    state_with_history(d, d.human_undo_history()
        .map(|b| json!({"id":b.id, "undone":b.undone})).collect())
}

fn state_with_history(d: &Draft, history: Vec<Value>) -> Value {
    json!({"file":d.path.file_name().unwrap_or_default().to_string_lossy(),"rev":d.rev,"orderVersion":d.order_version,"referenceOrder":d.reference_order,"dirty":d.dirty(),"redoTarget":d.redo_target(),"history":history})
}
fn indexed(part: &str, kind: &str) -> Result<usize> {
    part.strip_prefix(kind)
        .and_then(|p| p.strip_prefix('['))
        .and_then(|p| p.strip_suffix(']'))
        .and_then(|p| p.parse::<usize>().ok())
        .and_then(|i| i.checked_sub(1))
        .context("路径需要从 1 开始的对象序号")
}

fn is_template_path(path: &str) -> bool {
    let path = path.to_ascii_lowercase();
    path.starts_with("/slidemaster[") || path.starts_with("/slidelayout[")
}

fn slide_background_index(path: &str) -> Option<usize> {
    indexed(
        path.strip_prefix('/')?.strip_suffix("/background")?,
        "slide",
    )
    .ok()
}

fn slide_background_part<'a>(
    draft: &'a Draft,
    index: usize,
    expected: Option<&str>,
    order_version: Option<u64>,
) -> Result<&'a str> {
    let slide = draft.deck.slides.get(index).context("页号越界")?;
    if let Some(expected) = expected {
        ensure!(slide.id == expected, "路径对应的页面已改变");
    } else {
        ensure!(
            draft.order_version == order_version.unwrap_or_default(),
            "页面已移动，请重新读取并提供稳定页面 ID 或页序版本"
        );
    }
    Ok(&slide.id)
}

fn template_path(path: &str) -> (&str, Option<&str>) {
    let selector_end = path.find("[@name=").unwrap_or(path.len());
    if let Some(at) = path[..selector_end].rfind('/')
        && let (base, selector) = (&path[..at], &path[at + 1..])
        && is_template_path(base)
        && selector
            .get(..selector.find('[').unwrap_or(0))
            .is_some_and(|kind| {
                [
                    "shape",
                    "picture",
                    "connector",
                    "table",
                    "chart",
                    "placeholder",
                    "object",
                ]
                .iter()
                .any(|name| kind.eq_ignore_ascii_case(name))
            })
    {
        return (base, Some(selector));
    }
    (path, None)
}

fn template_chart_path(path: &str) -> bool {
    template_path(path).1.is_some_and(|selector| {
        selector
            .split_once('[')
            .is_some_and(|(kind, _)| kind.eq_ignore_ascii_case("chart"))
    })
}

fn template_run_path(path: &str) -> Result<(&str, Option<[usize; 2]>)> {
    let Some((object, suffix)) = path.split_once("/paragraph[") else {
        return Ok((path, None));
    };
    let (paragraph, run) = suffix
        .split_once('/')
        .context("模板文字路径需要段落和区间编号")?;
    Ok((
        object,
        Some([
            indexed(&format!("paragraph[{paragraph}"), "paragraph")?,
            indexed(run, "run")?,
        ]),
    ))
}

fn template_paragraph_path(path: &str) -> Result<(&str, Option<usize>)> {
    if let Some((object, suffix)) = path.rsplit_once('/')
        && suffix.starts_with("paragraph[")
    {
        return Ok((object, Some(indexed(suffix, "paragraph")?)));
    }
    Ok((path, None))
}

fn template_text_key(deck: &document::Deck, part: &str, selector: &str) -> Result<String> {
    Ok(
        if let Some(object) = template_ordinary_object(deck, part, selector)? {
            object.object.to_string()
        } else {
            format!(
                "placeholder:{}",
                template_placeholder(deck, part, selector)?.index
            )
        },
    )
}

fn template_cell_path(path: &str) -> Result<(&str, Option<[usize; 2]>)> {
    let Some((base, coords)) = path.rsplit_once("/cell[") else {
        return Ok((path, None));
    };
    let (row, col) = coords
        .strip_suffix(']')
        .and_then(|coords| coords.split_once(','))
        .context("需要 cell[行,列]")?;
    Ok((base, Some([row.trim().parse()?, col.trim().parse()?])))
}

fn template_part<'a>(deck: &'a document::Deck, path: &str) -> Result<&'a str> {
    let path = path.trim_start_matches('/').to_ascii_lowercase();
    if let Some((master, layout)) = path.split_once('/') {
        let master = deck
            .masters
            .get(indexed(master, "slidemaster")?)
            .context("母版序号越界")?;
        return master
            .layouts
            .get(indexed(layout, "slidelayout")?)
            .map(String::as_str)
            .context("母版下的版式序号越界");
    }
    if path.starts_with("slidemaster[") {
        return deck
            .masters
            .get(indexed(&path, "slidemaster")?)
            .map(|master| master.id.as_str())
            .context("母版序号越界");
    }
    deck.layouts
        .get(indexed(&path, "slidelayout")?)
        .map(|layout| layout.id.as_str())
        .context("版式序号越界")
}

fn template_placeholder<'a>(
    deck: &'a document::Deck,
    part: &str,
    selector: &str,
) -> Result<&'a document::TemplatePlaceholder> {
    let slots = deck
        .template_placeholders(part)
        .context("找不到母版或版式")?;
    if let Some(name) = template_selector_name(selector)
        && selector.starts_with("placeholder[")
    {
        let mut matches = slots.iter().filter(|slot| slot.name == name);
        let slot = matches.next().context("找不到同名模板占位符")?;
        ensure!(
            matches.next().is_none(),
            "存在同名模板占位符，请使用原生编号"
        );
        return Ok(slot);
    }
    let selector = selector.to_ascii_lowercase();
    if selector.starts_with("shape[") {
        let number = indexed(&selector, "shape")? + 1;
        return slots
            .iter()
            .find(|slot| slot.number == number)
            .context("此形状不是可编辑的模板占位符");
    }
    let key = selector
        .strip_prefix("placeholder[")
        .and_then(|key| key.strip_suffix(']'))
        .context("占位符路径需要类型或原生编号")?;
    let mut found = slots.iter().filter(|slot| {
        key.parse::<u32>().map_or_else(
            |_| {
                slot.kind.eq_ignore_ascii_case(key)
                    || matches!(
                        (key, slot.kind.as_str()),
                        ("title", "ctrTitle")
                            | ("body", "obj")
                            | ("object", "obj")
                            | ("date", "dt")
                            | ("footer", "ftr")
                            | ("slidenumber", "sldNum")
                            | ("picture", "pic")
                            | ("table", "tbl")
                    )
            },
            |index| slot.index == index,
        )
    });
    let target = found.next().context("找不到母版或版式占位符")?;
    ensure!(
        found.next().is_none(),
        "存在同类占位符，请使用占位符原生编号"
    );
    Ok(target)
}

fn template_selector_name(selector: &str) -> Option<&str> {
    selector.split_once("[@name=")?.1.strip_suffix(']')
}

fn template_native_object(selector: &str) -> Result<Option<u32>> {
    let Some((kind, id)) = selector.split_once('[') else {
        return Ok(None);
    };
    if !kind.eq_ignore_ascii_case("object") {
        return Ok(None);
    }
    Ok(Some(
        id.strip_suffix(']')
            .context("请选择整个模板对象")?
            .parse()
            .context("模板对象需要原生编号")?,
    ))
}

fn template_insert_target(path: &str) -> Result<(&str, Option<u32>)> {
    let (base, selector) = template_path(path);
    let parent = selector
        .map(|selector| template_native_object(selector)?.context("请指定模板或目标组合的原生编号"))
        .transpose()?;
    Ok((base, parent))
}

fn template_ordinary_object<'a>(
    deck: &'a document::Deck,
    part: &str,
    selector: &str,
) -> Result<Option<&'a document::TemplateObjectFrame>> {
    if let Some(id) = template_native_object(selector)? {
        return Ok(deck
            .template_objects(part)
            .and_then(|objects| objects.iter().find(|object| object.object == id)));
    }
    let name = template_selector_name(selector);
    let selector = selector.to_ascii_lowercase();
    let kind = match selector.split_once('[').map(|(kind, _)| kind) {
        Some(kind @ ("shape" | "picture" | "connector" | "table" | "chart")) => kind,
        _ => return Ok(None),
    };
    let objects = deck.template_objects(part).unwrap_or_default();
    let mut objects = objects.iter().filter(|object| {
        !object.is_group
            && object.is_picture == (kind == "picture")
            && object.is_connector == (kind == "connector")
            && object.is_table == (kind == "table")
            && object.is_chart == (kind == "chart")
    });
    if let Some(name) = name {
        let mut matches = objects.filter(|object| object.name == name);
        let target = matches.next().context("找不到同名模板对象")?;
        ensure!(matches.next().is_none(), "存在同名模板对象，请使用原生编号");
        return Ok(Some(target));
    }
    let number = indexed(&selector, kind)? + 1;
    Ok(objects.find(|object| object.number == number))
}

fn stacked_value(slide: &document::Slide, id: &str, mut value: Value) -> Value {
    if let Some(number) = document::object_number(id)
        && let Some(position) = slide.visible_grouping().zorder(number)
    {
        value["zorder"] = json!(position);
    }
    value
}
fn theme_page(path: &str) -> Option<&str> {
    if path == "/theme" {
        return Some("slide[1]");
    }
    path.strip_prefix('/')?.strip_suffix("/theme")
}

fn slide_theme_part<'a>(deck: &'a document::Deck, page: &str) -> Result<&'a str> {
    deck.slides
        .get(indexed(page, "slide")?)
        .context("页号越界")?
        .theme
        .as_deref()
        .context("当前幻灯片没有可编辑的主题配色")
}

fn get_path(d: &Draft, path: &str) -> Result<Value> {
    get_deck_path(d, &d.deck, path)
}

fn get_deck_path(d: &Draft, deck: &document::Deck, path: &str) -> Result<Value> {
    if path == "/show" {
        let mut settings = serde_json::to_value(&deck.show_properties)?;
        settings["showType"] = json!(deck.show_properties.settings.show_type);
        return Ok(settings);
    }
    if path == "/" {
        return Ok(state(d));
    }
    if let Some(target) = print_master_target(path) {
        return Ok(serde_json::to_value(&deck.print_masters[&target])?);
    }
    if let Some(page) = theme_page(path) {
        let part = slide_theme_part(deck, page)?;
        let mut palette = serde_json::to_value(deck.themes.get(part).context("找不到主题")?)?;
        palette["part"] = json!(part);
        palette["orderVersion"] = json!(d.order_version);
        return Ok(palette);
    }
    if is_template_path(path) {
        let (path, cell) = template_cell_path(path)?;
        let (path, paragraph) = template_paragraph_path(path)?;
        let (path, run) = template_run_path(path)?;
        let (base, selector) = template_path(path);
        let part = template_part(deck, base)?;
        if let Some(paragraph) = paragraph {
            let key = template_text_key(deck, part, selector.context("模板段落路径缺少对象")?)?;
            let (_, template) = deck
                .part_appearances()
                .find(|(id, _)| *id == part)
                .context("找不到母版或版式")?;
            let alignment = template
                .paragraph_alignments
                .as_ref()
                .and_then(|objects| objects.get(&key))
                .and_then(|paragraphs| paragraphs.get(paragraph))
                .context("找不到可编辑的模板段落")?;
            let spacing = template
                .paragraph_spacings
                .as_ref()
                .and_then(|objects| objects.get(&key))
                .and_then(|paragraphs| paragraphs.get(paragraph));
            let direction = template
                .paragraph_directions
                .as_ref()
                .and_then(|objects| objects.get(&key))
                .and_then(|paragraphs| paragraphs.get(paragraph))
                .copied()
                .flatten()
                .map_or("inherit", |rtl| if rtl { "rtl" } else { "ltr" });
            let indent = template
                .paragraph_indents
                .as_ref()
                .and_then(|objects| objects.get(&key))
                .and_then(|paragraphs| paragraphs.get(paragraph))
                .copied()
                .unwrap_or_default()
                .map(|value| value.map(|emu| f64::from(emu) / 12700.));
            let marker = template
                .paragraph_markers
                .as_ref()
                .and_then(|objects| objects.get(&key))
                .and_then(|paragraphs| paragraphs.get(paragraph))
                .and_then(Option::as_ref);
            return Ok(
                json!({"part":part, "version":template.version, "paragraphIndex":paragraph + 1,
                "paragraphAlign":alignment.as_deref().unwrap_or("inherit"),
                "paragraphDirection":direction, "paragraphIndent":indent, "paragraphSpacing":spacing,
                "paragraphMarker":marker}),
            );
        }
        if let Some(selector) = selector {
            if let Some(id) = template_native_object(selector)?
                && template_ordinary_object(deck, part, selector)?.is_none()
            {
                ensure!(cell.is_none() && run.is_none(), "请选择整个模板对象");
                let (_, template) = deck
                    .part_appearances()
                    .find(|(id, _)| *id == part)
                    .context("找不到母版或版式")?;
                let (parent, index) = template.object_position(id).context("找不到模板对象")?;
                let name = template
                    .object_names
                    .as_ref()
                    .and_then(|names| names.get(&id.to_string()));
                return Ok(
                    json!({"object":id, "id":format!("{part}#{id}"), "name":name,
                    "parent":parent, "zorder":index+1, "version":template.version, "part":part}),
                );
            }
            let (mut value, bounds) = if let Some(object) =
                template_ordinary_object(deck, part, selector)?
            {
                if let Some([row, col]) = cell {
                    (
                        serde_json::to_value(deck.template_cell(part, object.object, row, col)?)?,
                        None,
                    )
                } else if let Some(source) = run {
                    let run = object
                        .runs
                        .iter()
                        .find(|run| run.source == source)
                        .context("找不到可编辑的模板文字区间")?;
                    (serde_json::to_value(run)?, None)
                } else {
                    let mut value = serde_json::to_value(object)?;
                    if let Some(table) = deck.template_scene(part).and_then(|scene| {
                        scene
                            .tables
                            .iter()
                            .find(|table| document::object_number(&table.id) == Some(object.object))
                    }) {
                        value["id"] = json!(table.id);
                        value["table"] = json!(table);
                    }
                    if let Some(shape) = deck.template_scene(part).and_then(|scene| {
                        scene
                            .shapes
                            .iter()
                            .find(|shape| document::object_number(&shape.id) == Some(object.object))
                    }) {
                        if let Some(geometry) = &shape.geometry {
                            value["geometry"] = json!(geometry);
                        }
                        if let Some(endpoints) = shape.endpoints {
                            value["endpoints"] = json!(endpoints);
                            value["connections"] = json!(shape.connections);
                        }
                        if let Some(picture) = &shape.picture {
                            value["picture"] = json!(picture);
                        }
                        if let Some(chart) = &shape.chart {
                            value["id"] = json!(shape.id);
                            value["chart"] = json!(chart);
                        }
                    }
                    (value, Some(object.bounds))
                }
            } else {
                ensure!(run.is_none(), "只有普通对象支持模板文字编辑");
                let slot = template_placeholder(deck, part, selector)?;
                let mut value = serde_json::to_value(slot)?;
                value["id"] = json!(format!("{part}#{}", slot.native_id));
                (value, slot.bounds)
            };
            let (_, template) = deck
                .part_appearances()
                .find(|(id, _)| *id == part)
                .context("找不到母版或版式")?;
            value["part"] = json!(part);
            value["version"] = json!(template.version);
            if run.is_none()
                && cell.is_none()
                && let Some(id) = value["object"]
                    .as_u64()
                    .and_then(|id| u32::try_from(id).ok())
                    .or_else(|| value["id"].as_str().and_then(document::object_number))
                && let Some((parent, position)) = template.object_position(id)
            {
                value["parent"] = json!(parent);
                value["zorder"] = json!(position + 1);
                value["id"] = json!(format!("{part}#{id}"));
            }
            if run.is_none() {
                let orientation_key =
                    value["object"]
                        .as_u64()
                        .map(|id| id.to_string())
                        .or_else(|| {
                            value["index"]
                                .as_u64()
                                .map(|index| format!("placeholder:{index}"))
                        });
                if let Some(orientation) = orientation_key
                    .as_ref()
                    .and_then(|key| template.text_orientations.as_ref()?.get(key))
                {
                    value["textOrientation"] =
                        json!(orientation.map_or("inherit", document::TextBodyOrientation::native));
                }
                if let Some(anchor) = orientation_key
                    .as_ref()
                    .and_then(|key| template.text_anchors.as_ref()?.get(key))
                {
                    value["textAnchor"] =
                        json!(anchor.map_or("inherit", document::TextBodyAnchor::native));
                }
                if let Some(layout) = orientation_key
                    .as_ref()
                    .and_then(|key| template.text_layouts.as_ref()?.get(key))
                {
                    value["textInsets"] = json!(
                        layout
                            .insets
                            .map(|side| side.map(|emu| f64::from(emu) / 12700.))
                    );
                    value["textWrap"] = json!(match layout.wrap {
                        Some(true) => "on",
                        Some(false) => "off",
                        None => "inherit",
                    });
                }
            }
            if let Some(bounds) = bounds {
                for (key, number) in ["x", "y", "width", "height", "rotation"]
                    .into_iter()
                    .zip(bounds)
                {
                    value[key] = json!(number);
                }
            }
            return Ok(value);
        }
        ensure!(cell.is_none(), "单元格路径缺少模板表格");
        ensure!(run.is_none(), "模板文字路径缺少形状");
        let mut model = if let Some(master) = deck.masters.iter().find(|master| master.id == part) {
            serde_json::to_value(master)?
        } else {
            serde_json::to_value(
                deck.layouts
                    .iter()
                    .find(|layout| layout.id == part)
                    .context("找不到版式")?,
            )?
        };
        model["version"] = model["appearance"]["version"].clone();
        return Ok(model);
    }
    if let Some((shape_path, suffix)) = path.split_once("]/paragraph[") {
        let shape_path = format!("{shape_path}]");
        let object = get_deck_path(d, deck, &shape_path)?;
        let id = object["id"].as_str().context("需要形状路径")?;
        let shape = deck
            .slides
            .iter()
            .flat_map(|slide| slide.objects())
            .find(|shape| shape.id == id)
            .context("找不到文字对象")?;
        let (paragraph, run) = suffix
            .split_once('/')
            .map_or((suffix, None), |(p, r)| (p, Some(r)));
        let paragraph = indexed(&format!("paragraph[{paragraph}"), "paragraph")?;
        let paragraphs = shape.flow_paragraphs();
        let p = paragraphs.get(paragraph).context("段落号越界")?;
        if let Some(run) = run {
            let run = indexed(run, "run")?;
            let r = p.runs.get(run).context("文字区间越界")?;
            let mut result = serde_json::to_value(r)?;
            result["sizePt"] = json!(r.size.map(|pixels| (pixels * 75.).round() / 100.));
            if let Some(outline) = &r.outline {
                let width = outline
                    .width
                    .map(|emu| format!("{}pt", f64::from(emu) / 12700.));
                let color = outline
                    .paint
                    .as_ref()
                    .and_then(|paint| match &paint.binding {
                        Some(document::PaintBinding::Scheme { name, .. }) => Some(name.as_str()),
                        _ => paint.color.as_deref(),
                    });
                if let Some(width) = &width {
                    result["textOutline.width"] = json!(width);
                }
                if let Some(color) = color {
                    result["textOutline.color"] = json!(color);
                }
                if let Some(gradient) = outline
                    .paint
                    .as_ref()
                    .and_then(|paint| paint.gradient.as_ref())
                {
                    result["textOutline.gradient"] = json!(gradient);
                }
                if let Some(pattern) = &outline.pattern {
                    result["textOutline.pattern"] = json!(pattern);
                }
                result["textOutline.dash"] = json!(outline.dash);
                result["textOutline.compound"] = json!(outline.compound);
                if let Some(outline) = match (width, color) {
                    (Some(width), Some(color)) => Some(format!("{width}:{color}")),
                    (Some(width), None) => Some(width),
                    (None, Some(color)) => Some(color.into()),
                    (None, None) => None,
                } {
                    result["textOutline"] = json!(outline);
                }
            }
            result["id"] = json!(id);
            result["paragraphIndex"] = json!(paragraph);
            result["runIndex"] = json!(run);
            return Ok(result);
        }
        let mut result = serde_json::to_value(p)?;
        result["id"] = json!(id);
        result["paragraphIndex"] = json!(paragraph);
        result["version"] = json!(if shape.paragraphs.is_empty() {
            shape.version
        } else {
            p.version()
        });
        return Ok(result);
    }
    let path = path.strip_prefix('/').context("对象路径应以 / 开头")?;
    let (page, tail) = path.split_once('/').unwrap_or((path, ""));
    let i = indexed(page, "slide")?;
    let slide = deck.slides.get(i).context("页号越界")?;
    if tail.is_empty() {
        return Ok(serde_json::to_value(slide)?);
    }
    if tail == "background" {
        let mut model = serde_json::to_value(&slide.appearance)?;
        model["id"] = json!(slide.id);
        model["orderVersion"] = json!(d.order_version);
        return Ok(model);
    }
    if tail == "transition" {
        let mut result = slide
            .transition
            .settings
            .as_ref()
            .map_or_else(|| Ok(json!({ "advanceClick": true })), serde_json::to_value)?;
        result["id"] = json!(slide.id);
        if let Some(sound) = &slide.transition_sound {
            result["sound"] = json!(sound);
        }
        result["version"] = json!(slide.transition_version);
        result["orderVersion"] = json!(d.order_version);
        return Ok(result);
    }
    if tail == "animations" {
        return Ok(json!({"id": slide.id, "steps": slide.show_animations,
            "version": slide.animation_version, "orderVersion": d.order_version}));
    }
    if tail == "notes" {
        let mut notes = serde_json::to_value(&slide.notes)?;
        notes["id"] = json!(slide.id);
        notes["orderVersion"] = json!(d.order_version);
        return Ok(notes);
    }
    if let Some((selector, suffix)) = tail
        .strip_prefix("placeholder[")
        .and_then(|part| part.split_once(']'))
    {
        let number = selector.parse::<u32>().ok();
        let selector = selector.to_ascii_lowercase();
        let matches_slot = |index, kind: &str, object: &str| {
            number.map_or_else(
                || {
                    kind.eq_ignore_ascii_case(&selector)
                        || (matches!(object, "picture" | "table" | "chart") && selector == object)
                        || (selector == "tbl" && object == "table")
                        || matches!(
                            (selector.as_str(), kind),
                            ("title", "ctrTitle")
                                | ("date", "dt")
                                | ("footer", "ftr")
                                | ("slidenumber", "sldNum")
                        )
                        || (object == "shape"
                            && kind == "obj"
                            && matches!(selector.as_str(), "body" | "object"))
                },
                |expected| expected == index,
            )
        };
        let mut candidates = slide
            .visible_shapes()
            .filter_map(|shape| {
                let (slot, kind) = if let Some(ph) = &shape.placeholder {
                    (ph.index, ph.kind.as_str())
                } else {
                    let ph = shape.chart.as_ref()?.placeholder.as_ref()?;
                    (ph.index, ph.kind.as_str())
                };
                let object = shape.selector_kind();
                matches_slot(slot, kind, object)
                    .then(|| (shape.id.as_str(), object, serde_json::to_value(shape)))
            })
            .chain(slide.tables.iter().filter_map(|table| {
                let ph = table.placeholder.as_ref()?;
                matches_slot(ph.index, &ph.kind, "table")
                    .then(|| (table.id.as_str(), "table", serde_json::to_value(table)))
            }));
        let (id, role, value) = candidates.next().context("找不到幻灯片占位符")?;
        ensure!(
            candidates.next().is_none(),
            "存在同类占位符，请使用占位符原生编号"
        );
        if !suffix.is_empty() {
            ensure!(
                suffix.starts_with('/') && matches!(role, "chart" | "table"),
                "无效的占位符子路径"
            );
            let id = document::object_number(id).context("无效的占位符对象 ID")?;
            return get_deck_path(d, deck, &format!("/{page}/{role}[@id={id}]{suffix}"));
        }
        let mut value = stacked_value(slide, id, value?);
        if value["placeholder"]["kind"] == "dt"
            && let Ok(settings) = d.date_settings(id)
        {
            value["dateSettings"] = settings;
        }
        return Ok(value);
    }
    if tail.starts_with("group[") {
        let layout = slide.visible_grouping();
        let (group, member) = tail.split_once('/').unwrap_or((tail, ""));
        let group = if let Some(id) = group
            .strip_prefix("group[@id=")
            .and_then(|id| id.strip_suffix(']'))
        {
            let id: u32 = id.parse()?;
            layout.groups.iter().find(|group| group.id == id)
        } else if let Some(name) = group
            .strip_prefix("group[@name=")
            .and_then(|name| name.strip_suffix(']'))
        {
            layout
                .roots
                .iter()
                .filter_map(|id| layout.groups.iter().find(|group| group.id == *id))
                .find(|group| group.name.to_lowercase() == name.to_lowercase())
        } else {
            layout
                .roots
                .iter()
                .filter_map(|id| layout.groups.iter().find(|group| group.id == *id))
                .nth(indexed(group, "group")?)
        }
        .context("找不到组合")?;
        if member.is_empty() {
            let mut value = serde_json::to_value(group)?;
            value["effects_version"] = json!(slide.grouping_version);
            value["object"] = json!(format!("{}#{}", slide.id, group.id));
            value["zorder"] = json!(layout.zorder(group.id));
            value["version"] = json!(d.rev);
            if let Some(transform) = group.transform {
                for (name, coordinate) in ["x", "y", "width", "height"]
                    .into_iter()
                    .zip(transform.bounds)
                {
                    value[name] = json!(coordinate);
                }
                value["rotation"] =
                    json!(f64::from(transform.rotation) / document::UNITS_PER_DEGREE);
            }
            return Ok(value);
        }
        let (selector, rest) = member.split_once('/').unwrap_or((member, ""));
        let kind = selector.split_once('[').context("缺少组合成员索引")?.0;
        let mut candidates = group.children.iter().copied().filter(|id| match kind {
            "group" => layout.groups.iter().any(|group| group.id == *id),
            "shape" | "picture" | "chart" | "audio" | "video" | "connector" => {
                slide.visible_shapes().any(|shape| {
                    shape.matches_selector_kind(kind)
                        && document::object_number(&shape.id) == Some(*id)
                })
            }
            "table" => slide
                .tables
                .iter()
                .any(|table| document::object_number(&table.id) == Some(*id)),
            _ => false,
        });
        let target = if let Some(key) = selector
            .split_once("[@id=")
            .and_then(|(_, key)| key.strip_suffix(']'))
        {
            let id: u32 = key.parse()?;
            candidates.find(|node| *node == id)
        } else {
            candidates.nth(indexed(selector, kind)?)
        }
        .context("找不到组合成员")?;
        return get_deck_path(
            d,
            deck,
            &format!(
                "/{page}/{kind}[@id={target}]{}{rest}",
                if rest.is_empty() { "" } else { "/" }
            ),
        );
    }
    let kind = ["chart", "picture", "audio", "video", "connector"]
        .into_iter()
        .find(|kind| {
            tail.strip_prefix(kind)
                .is_some_and(|on| on.starts_with('['))
        })
        .unwrap_or("shape");
    let is_chart = kind == "chart";
    let mut shapes = slide
        .shapes_in_stack()
        .into_iter()
        .filter(|s| s.matches_selector_kind(kind));
    if let Some(name) = tail
        .strip_prefix(&format!("{kind}[@name="))
        .and_then(|s| s.strip_suffix(']'))
    {
        let name = name.strip_prefix("!!").unwrap_or(name).to_lowercase();
        ensure!(!name.is_empty(), "对象名称不能为空");
        let shape = shapes
            .find(|s| s.name.strip_prefix("!!").unwrap_or(&s.name).to_lowercase() == name)
            .context("页面中找不到指定名称的对象")?;
        return Ok(stacked_value(
            slide,
            &shape.id,
            serde_json::to_value(shape)?,
        ));
    }
    let mut parts = tail.split('/');
    let part = parts.next().context("缺少对象路径")?;
    if part.starts_with("table[") {
        let table = if let Some(id) = part
            .strip_prefix("table[@id=")
            .and_then(|s| s.strip_suffix(']'))
        {
            slide
                .tables
                .iter()
                .find(|t| t.id.rsplit_once('#').is_some_and(|(_, v)| v == id))
        } else if let Some(name) = part
            .strip_prefix("table[@name=")
            .and_then(|s| s.strip_suffix(']'))
        {
            slide.tables.iter().find(|t| t.name == name)
        } else {
            slide
                .tables_in_stack()
                .into_iter()
                .nth(indexed(part, "table")?)
        }
        .context("找不到表格")?;
        let Some(tr) = parts.next() else {
            return Ok(stacked_value(
                slide,
                &table.id,
                serde_json::to_value(table)?,
            ));
        };
        if let Some(coords) = tr.strip_prefix("cell[").and_then(|s| s.strip_suffix(']')) {
            ensure!(parts.next().is_none(), "单元格路径过长");
            let (row, col) = coords.split_once(',').context("需要 cell[行,列]")?;
            let row = indexed(&format!("tr[{}]", row.trim()), "tr")?;
            let col = indexed(&format!("tc[{}]", col.trim()), "tc")?;
            return Ok(serde_json::to_value(
                table
                    .rows
                    .get(row)
                    .and_then(|r| r.get(col))
                    .context("单元格坐标越界")?,
            )?);
        }
        let row = table.rows.get(indexed(tr, "tr")?).context("行号越界")?;
        let Some(tc) = parts.next() else {
            return Ok(serde_json::to_value(row)?);
        };
        ensure!(parts.next().is_none(), "单元格路径过长");
        return Ok(serde_json::to_value(
            row.get(indexed(tc, "tc")?).context("列号越界")?,
        )?);
    }
    let shape = if let Some(id) = part
        .strip_prefix(&format!("{kind}[@id="))
        .and_then(|v| v.strip_suffix(']'))
    {
        ensure!(
            !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()),
            "对象 ID 应为整数"
        );
        shapes
            .find(|s| s.id.rsplit_once('#').is_some_and(|(_, local)| local == id))
            .context("页面中找不到对象 ID")?
    } else {
        shapes.nth(indexed(part, kind)?).context("对象序号越界")?
    };
    if let Some(part) = parts.next() {
        ensure!(parts.next().is_none() && is_chart, "尚不支持此层级");
        let chart = shape.chart.as_ref().context("对象缺少图表")?;
        if part.starts_with("axis[") {
            return pptx::chart::style::axes::cli_axis_view(chart, &shape.id, part);
        }
        return chart_series(chart, &shape.id, part);
    }
    Ok(stacked_value(
        slide,
        &shape.id,
        serde_json::to_value(shape)?,
    ))
}

fn chart_series_id(chart: &document::Chart, index: usize) -> Option<usize> {
    if chart.series_ids.is_empty() {
        // 老草稿中的新增图表按系列次序写入 c:idx。
        Some(index)
    } else {
        chart.series_ids.get(index).copied().flatten()
    }
}

fn chart_series_index(chart: &document::Chart, selector: &str) -> Result<usize> {
    let index = if let Some(id) = selector
        .strip_prefix("series[@id=")
        .and_then(|part| part.strip_suffix(']'))
    {
        let id = id.parse::<usize>().context("系列 ID 应为非负整数")?;
        let mut matches =
            (0..chart.data.series.len()).filter(|&index| chart_series_id(chart, index) == Some(id));
        let index = matches.next().context("找不到指定 ID 的图表系列")?;
        ensure!(matches.next().is_none(), "图表系列 ID 重复，请使用序号");
        index
    } else if let Some(name) = selector
        .strip_prefix("series[@name=")
        .and_then(|part| part.strip_suffix(']'))
    {
        let name = name.to_lowercase();
        let mut matches = chart
            .data
            .series
            .iter()
            .enumerate()
            .filter(|(_, series)| series.name.to_lowercase() == name);
        let (index, _) = matches.next().context("找不到指定名称的图表系列")?;
        ensure!(matches.next().is_none(), "存在同名图表系列，请使用系列 ID");
        index
    } else {
        indexed(selector, "series")?
    };
    ensure!(index < chart.data.series.len(), "图表系列编号越界");
    Ok(index)
}

fn chart_series(chart: &document::Chart, object: &str, selector: &str) -> Result<Value> {
    let index = chart_series_index(chart, selector)?;
    let series = &chart.data.series[index];
    Ok(json!({
        "id":chart_series_id(chart, index), "object":object, "index":index + 1,
        "name":series.name, "values":series.values,
        "color":chart.style.colors.get(index), "version":chart.version,
        "fill":chart.style.series_fills.get(&index).or_else(|| chart.style.hierarchy.as_ref().and_then(|model| model.series_fill.as_ref())),
        "border":chart.style.bar_borders.get(&(index + 1).to_string()),
        "shadow":chart.style.series_shadows.get(&index),
        "markerShadow":chart.style.series_marker_shadows.get(&index),
        "invertIfNeg":chart.style.bar_inverted.contains(&index),
        "negativeColor":chart.style.bar_negative_colors.get(&index).and_then(|paint| paint.color.as_ref()),
        "barShape":chart.style.bar_3d.as_ref().map(|view| view.series_shape(index).unwrap_or(view.shape)),
        "barShapeOverride":chart.style.bar_3d.as_ref().and_then(|view| view.series_shape(index)),
        "errBars":chart.style.error_bars.get(&index),
        "xErrBars":chart.style.x_error_bars.get(&index),
        "trendlines":chart.style.trendlines.get(&index),
        "styleVersion":chart.style_version,
        "marker":chart.style.line_styles.get(index).map(|line| json!({
            "symbol":line.symbol,"size":line.size,"color":line.color,"smooth":line.smooth
        })),
        "lineWidth":chart.style.line_styles.get(index).and_then(|line| {
            line.width.unwrap_or_else(|| chart_series_id(chart, index)
                .and_then(|id| chart.series_line_widths.get(&id).copied()))
        }).map(|width| f64::from(width) / 12700.),
        "lineDash":chart.style.line_styles.get(index).and_then(|line| line.dash.as_ref()),
        "dataLabels":pptx::chart::style::read_series_labels(&chart.style, index),
        "secondaryAxis":chart.style.combination.as_ref().and_then(|combo|
            combo.line_index(index).map(|line| combo.line_uses_secondary_axis(line))),
        "sliceColors":chart.style.radial.as_ref().and_then(|radial| radial.slice_colors.get(index)),
        "xValues":chart.data.x_values.as_ref().and_then(|series| series.get(index)),
        "bubbleSizes":chart.data.bubble_sizes.as_ref().and_then(|series| series.get(index)),
    }))
}

fn split_chart_child(path: &str) -> Option<(&str, &str)> {
    path.rsplit_once('/').filter(|(parent, series)| {
        parent
            .rsplit('/')
            .next()
            .is_some_and(|part| part.starts_with("chart["))
            && (series.starts_with("series[") || series.starts_with("axis["))
    })
}

fn set_chart_child(draft: &mut Draft, request: &Value, actor: &str) -> Result<()> {
    let (parent, selector) = request["path"]
        .as_str()
        .and_then(split_chart_child)
        .context("需要图表系列或坐标轴路径")?;
    let target = get_path(draft, parent)?;
    let object = target["id"].as_str().context("需要图表路径")?;
    if let Some(expected) = request["object"].as_str() {
        ensure!(expected == object, "路径对应的图表已改变");
    } else {
        ensure!(
            draft.order_version == request["orderVersion"].as_u64().unwrap_or(0),
            "页面已移动，请重新读取并提供稳定对象 ID 或页序版本"
        );
    }
    let chart = draft
        .shape(object)?
        .chart
        .as_ref()
        .context("对象缺少图表")?;
    let version = request["version"].as_u64().context("缺少图表版本")?;
    let properties: BTreeMap<String, String> =
        serde_json::from_value(request["properties"].clone())?;
    if selector.starts_with("axis[") {
        let patch = pptx::chart::style::axes::cli_axis_patch(chart, selector, properties)?;
        return draft.set(
            actor,
            &[Change {
                object: object.into(),
                version,
                property: document::Field::ChartStyle,
                text: serde_json::to_string(&patch)?,
            }],
        );
    }
    let index = chart_series_index(chart, selector)?;
    let mut patch = pptx::chart::ChartEdit::default();
    let mut style = serde_json::Map::new();
    let mut marker = serde_json::Map::new();
    let mut labels = serde_json::Map::new();
    let mut series = chart.data.series[index].clone();
    let mut edit_series = false;
    for (key, value) in properties {
        let series_key = format!("series{}.{key}", index + 1);
        if pptx::chart::style::error_bars::cli(&mut style, &series_key, &value)?
            || pptx::chart::style::trendlines::cli(&mut style, &series_key, &value)?
            || pptx::chart::style::series_shadows::cli_property(&mut style, &series_key, &value)?
        {
            continue;
        }
        match key.as_str() {
            "name" => {
                series.name = value;
                edit_series = true;
            }
            "values" => {
                series.values = pptx::chart::cli_numbers(&value)?;
                edit_series = true;
            }
            "x" => {
                patch
                    .x_series
                    .insert(index + 1, pptx::chart::cli_numbers(&value)?);
            }
            "bubbleSize" => {
                patch
                    .size_series
                    .insert(index + 1, pptx::chart::cli_numbers(&value)?);
            }
            "color" => {
                let mut colors = chart.style.colors.clone();
                *colors.get_mut(index).context("此图表系列没有独立颜色")? = value;
                style.insert("colors".into(), json!(colors));
            }
            "fill" if chart.style.supports_series_fill(chart.kind, index) => {
                style.insert("areaFillEdits".into(), json!({ index.to_string(): value }));
            }
            "border" if chart.kind.is_area() || chart.style.is_bar_series(chart.kind, index) => {
                style.insert(
                    "barBorderEdits".into(),
                    json!({ (index + 1).to_string(): value }),
                );
            }
            "invertIfNeg" | "invertifneg" | "invertIfNegative" => {
                style.insert(
                    "barInvertEdits".into(),
                    json!({ (index + 1).to_string(): value.parse::<bool>()? }),
                );
            }
            "negativeColor" | "negativecolor" => {
                style.insert(
                    "barNegativeColorEdits".into(),
                    json!({ (index + 1).to_string(): value }),
                );
            }
            "shape" | "barShape" | "barshape" => {
                pptx::chart::style::bar_3d::cli_property(
                    &mut style,
                    &format!("series{}.shape", index + 1),
                    &value,
                )?;
            }
            "secondaryAxis" => {
                let axis = match value.as_str() {
                    "false" | "primary" => "primary",
                    "true" | "secondary" => "secondary",
                    _ => bail!("折线坐标轴需要 primary 或 secondary"),
                };
                style.insert(
                    "seriesAxes".into(),
                    json!({ (index + 1).to_string(): axis }),
                );
            }
            "dataLabels.numFmt" if matches!(value.as_str(), "" | "auto" | "inherit") => {
                ensure!(
                    labels
                        .insert("labelNumberFormat".into(), Value::Null)
                        .is_none(),
                    "系列数据标签数字格式重复"
                );
            }
            "dataLabels.numFmt"
            | "dataLabels.separator"
            | "dataLabels.separatorMode"
            | "dataLabels.legendKey" => {
                pptx::chart::style::labels::cli_property(&mut labels, &key, &value)?;
            }
            _ if pptx::chart::style::line_cli_property(&mut marker, &key, &value)? => {}
            _ => bail!("不支持的图表系列属性 {key}"),
        }
    }
    if edit_series {
        patch.series.insert(index + 1, series);
    }
    if !marker.is_empty() {
        style.insert(
            "seriesLineEdits".into(),
            json!({ (index + 1).to_string(): marker }),
        );
    }
    if !labels.is_empty() {
        style.insert(
            "seriesLabelEdits".into(),
            json!({ (index + 1).to_string(): labels }),
        );
    }
    let mut changes = Vec::new();
    if !patch.is_empty() {
        changes.push(Change {
            object: object.into(),
            version,
            property: document::Field::ChartData,
            text: serde_json::to_string(&patch)?,
        });
    }
    if !style.is_empty() {
        let style_version = match request["styleVersion"].as_u64() {
            Some(version) => version,
            None if changes.is_empty() => version,
            None => bail!("同时修改数据和样式时需要 --expect-style-version"),
        };
        changes.push(Change {
            object: object.into(),
            version: style_version,
            property: document::Field::ChartStyle,
            text: serde_json::to_string(&style)?,
        });
    }
    ensure!(!changes.is_empty(), "缺少图表系列属性");
    draft.set(actor, &changes)
}
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct ConnectionRequest {
    target: Option<String>,
    side: Option<String>,
    index: Option<u32>,
}

fn resolve_connections(
    d: &Draft,
    page: usize,
    requests: [ConnectionRequest; 2],
) -> Result<document::Connections> {
    let slide = d.deck.slides.get(page).context("页号越界")?;
    let resolve = |request: &ConnectionRequest| -> Result<Option<document::ConnectionTarget<'_>>> {
        let Some(key) = &request.target else {
            ensure!(
                request.side.is_none() && request.index.is_none(),
                "连接点需要指定对象"
            );
            return Ok(None);
        };
        let target = if let Some(target) = slide.connection_targets().find(|target| target.id() == key) {
            target
        } else if let Ok(n) = key.parse::<usize>() {
            n.checked_sub(1)
                .and_then(|i| slide.visible_shapes().nth(i))
                .map(document::ConnectionTarget::Shape)
                .context("找不到连接对象")?
        } else {
            let object = get_path(d, key)?;
            let id = object["id"].as_str().context("请选择具体连接对象")?;
            slide
                .connection_targets()
                .find(|target| target.id() == id)
                .context("请选择本页支持连接的对象")?
        };
        ensure!(!target.ports().is_empty(), "请选择本页支持连接的对象");
        Ok(Some(target))
    };
    let targets = [resolve(&requests[0])?, resolve(&requests[1])?];
    let placement = |item: document::ConnectionTarget<'_>| {
        slide
            .grouping
            .placement(document::object_number(item.id()).context("无效连接对象标识")?)
    };
    let center = |item: document::ConnectionTarget<'_>| -> Result<[f64; 2]> {
        let [x, y, w, h, rotation] = item.bounds();
        let [x, y, w, h] = if let Some(frame) = placement(item)? {
            frame.member([x, y, w, h], rotation, [false; 2])?.0
        } else {
            [x, y, w, h]
        };
        Ok([x + w / 2., y + h / 2.])
    };
    let binding = |end: usize| -> Result<Option<document::Connection>> {
        let Some(shape) = targets[end] else {
            return Ok(None);
        };
        let request = &requests[end];
        ensure!(
            request.index.is_none() || request.side.is_none(),
            "连接点索引和方向只能选择一种"
        );
        let bounds = shape.bounds();
        let [center_x, center_y] = center(shape)?;
        let frame = placement(shape)?;
        let site = if let Some(index) = request.index {
            ensure!((index as usize) < shape.ports().len(), "连接点索引越界");
            index
        } else {
            let other = targets[1 - end];
            let [ox, oy] = other
                .map(center)
                .transpose()?
                .unwrap_or([d.deck.width / 2., d.deck.height / 2.]);
            let dx = ox - center_x;
            let dy = oy - center_y;
            let side = request.side.as_deref().unwrap_or(if dx.abs() >= dy.abs() {
                if dx >= 0. { "right" } else { "left" }
            } else if dy >= 0. {
                "bottom"
            } else {
                "top"
            });
            let (axis, sign) = match side {
                "top" => (1, -1.),
                "bottom" => (1, 1.),
                "left" => (0, -1.),
                "right" => (0, 1.),
                _ => bail!("不支持连接点方向 {side}"),
            };
            let score = |site| {
                let [x, y] = shape.projected_site(site, bounds, None, frame).unwrap();
                let delta = [x - center_x, y - center_y];
                (sign * delta[axis], -delta[1 - axis].abs())
            };
            (0..shape.ports().len() as u32)
                .max_by(|&a, &b| {
                    let first = score(a);
                    let second = score(b);
                    first
                        .0
                        .total_cmp(&second.0)
                        .then(first.1.total_cmp(&second.1))
                })
                .context("对象没有可用连接点")?
        };
        Ok(Some(document::Connection {
            target: document::object_number(shape.id()).context("无效连接对象标识")?,
            site,
        }))
    };
    Ok([binding(0)?, binding(1)?])
}

fn find_scope(d: &Draft, path: Option<&str>, stable: Option<&str>) -> Result<FindScope> {
    if let Some(path) = path {
        if path == "/" {
            ensure!(stable.is_none(), "全文稿查找无单一对象标识");
            return Ok(FindScope::Deck);
        }
        let node = get_path(d, path)?;
        let id = node["id"]
            .as_str()
            .context("请选择文稿、幻灯片、备注、表格或文字对象")?;
        ensure!(
            stable.is_none_or(|expected| expected == id),
            "路径对应的对象已改变"
        );
        ensure!(node["runIndex"].is_null(), "查找范围须为对象或段落");
        if path.ends_with("/notes") {
            return Ok(FindScope::Notes(id.into()));
        }
        if node.get("shapes").is_some() {
            return Ok(FindScope::Slide(id.into()));
        }
        if node.get("rows").is_some() {
            return Ok(FindScope::Table(id.into()));
        }
        d.shape(id)?;
        return Ok(FindScope::Text {
            id: id.into(),
            paragraph: node["paragraphIndex"].as_u64().map(|index| index as usize),
        });
    }
    let id = stable.context("需要查找范围")?;
    if d.table(id).is_ok() {
        Ok(FindScope::Table(id.into()))
    } else {
        d.shape(id)?;
        Ok(FindScope::Text {
            id: id.into(),
            paragraph: None,
        })
    }
}

fn print_master_target(path: &str) -> Option<pptx::print_fields::Target> {
    use pptx::print_fields::Target;
    match path {
        "/notesMaster" => Some(Target::Notes),
        "/handoutMaster" => Some(Target::Handout),
        _ => None,
    }
}

fn resolve_show_slide(d: &Draft, v: &Value) -> Result<String> {
    if let Some(path) = v["path"].as_str() {
        let page_path = path.strip_suffix("/transition").unwrap_or(path);
        let index = indexed(page_path.trim_start_matches('/'), "slide")?;
        let id = &d.deck.slides.get(index).context("页面序号越界")?.id;
        if let Some(expected) = v["slide"].as_str() {
            ensure!(id == expected, "路径对应的页面已改变");
        } else {
            ensure!(
                d.order_version == v["orderVersion"].as_u64().unwrap_or(0),
                "页面已移动，请重新读取并提供稳定页面 ID 或页序版本"
            );
        }
        Ok(id.clone())
    } else {
        Ok(v["slide"].as_str().context("缺少幻灯片标识")?.to_owned())
    }
}

fn dispatch_transition(d: &mut Draft, v: Value, human: bool, bytes: Option<Vec<u8>>) -> Result<()> {
    let id = resolve_show_slide(d, &v)?;
    let slide = d
        .deck
        .slides
        .iter()
        .find(|slide| slide.id == id)
        .context("转场所在的页面不存在")?;
    let mut settings = slide.transition.settings.clone().unwrap_or_default();
    if let Some(value) = v.get("advanceClick") {
        settings.advance_click = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("advanceTime") {
        settings.advance_time = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("effect") {
        let effect = serde_json::from_value(value.clone())?;
        if settings.effect != effect {
            settings.effect = effect;
            settings.direction = None;
            settings.orientation = None;
            settings.spokes = None;
            settings.through_black = false;
            settings.prism_content = false;
            settings.prism_inverted = false;
            settings.glitter_pattern = None;
            settings.shred_pattern = None;
            settings.flythrough_bounce = false;
            settings.morph_option = None;
        }
    }
    if let Some(value) = v.get("transitionDirection") {
        settings.direction = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionOrientation") {
        settings.orientation = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionSpokes") {
        settings.spokes = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionThroughBlack") {
        settings.through_black = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionPrismContent") {
        settings.prism_content = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionPrismInverted") {
        settings.prism_inverted = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionGlitterPattern") {
        settings.glitter_pattern = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionShredPattern") {
        settings.shred_pattern = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionFlythroughBounce") {
        settings.flythrough_bounce = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionMorphOption") {
        settings.morph_option = serde_json::from_value(value.clone())?;
    }
    if let Some(value) = v.get("transitionDuration") {
        settings.transition_duration = serde_json::from_value(value.clone())?;
    }
    let version = v["version"].as_u64().context("缺少转场版本")?;
    let actor = if human { "用户" } else { "Agent" };
    let sound: Option<document::TransitionSoundEdit> = v
        .get("transitionSound")
        .cloned()
        .map(serde_json::from_value)
        .transpose()?;
    if let Some(bytes) = bytes {
        let name = v["transitionSoundName"]
            .as_str()
            .context("缺少 WAV 文件名")?;
        let looping = match sound {
            None | Some(document::TransitionSoundEdit::Once) => false,
            Some(document::TransitionSoundEdit::Loop) => true,
            _ => bail!("导入转场声音时请选择播放一次或循环播放"),
        };
        d.import_transition_sound(&id, version, settings, name, looping, bytes, actor)
    } else {
        d.set_transition(&id, version, settings, sound, actor)
    }
}

fn animation_slide(d: &Draft, v: &Value) -> Result<String> {
    let expected = v["slide"].as_str();
    let Some(path) = v["path"].as_str() else {
        return Ok(expected.context("缺少动画所在页")?.to_owned());
    };
    ensure!(path.ends_with("/animations"), "需要幻灯片动画路径");
    let current = get_path(d, path)?;
    let id = current["id"].as_str().context("缺少动画所在页")?;
    if let Some(expected) = expected {
        ensure!(id == expected, "路径对应的页面已改变");
    } else {
        ensure!(
            d.order_version == v["orderVersion"].as_u64().unwrap_or(0),
            "页面已移动，请重新读取并提供稳定页面 ID 或页序版本"
        );
    }
    Ok(id.to_owned())
}

fn dispatch(d: &mut Draft, v: Value, human: bool) -> Result<Value> {
    dispatch_with_state(d, v, human, state)
}

fn dispatch_with_state(d: &mut Draft, v: Value, human: bool, finish: fn(&Draft) -> Value) -> Result<Value> {
    match v["op"].as_str() {
        Some("previewTableStyle" | "previewTableBorders" | "tableStyleGallery") => {
            ensure!(human, "仅编辑器可以预览表格样式");
            let table = d.table(v["object"].as_str().context("缺少表格标识")?)?;
            if v["op"] == "tableStyleGallery" {
                return table.style_thumbnails();
            }
            ensure!(v["version"].as_u64() == Some(table.structure_version), "表格结构已改变");
            if v["op"] == "previewTableBorders" {
                let borders = table.preview_borders(serde_json::from_value(v["edit"].clone())?)?;
                return Ok(json!({ "borders": borders }));
            }
            let style = v["style"].as_str().context("缺少样式标识")?;
            return Ok(serde_json::to_value(d.preview_table_style(table, style.to_owned())?)?);
        }
        Some("previewAddedAnimations") => {
            ensure!(human, "仅编辑器可以预览动画");
            let slide = animation_slide(d, &v)?;
            return Ok(json!({ "effects": d.preview_added_animations(
                &slide,
                serde_json::from_value(v["targets"].clone())?,
                serde_json::from_value(v["effect"].clone())?,
                serde_json::from_value(v["motionPreset"].clone())?,
            )? }));
        }
        Some(
            "addAnimation"
            | "addAnimations"
            | "removeAnimation"
            | "copyAnimation"
            | "reorderAnimations"
            | "moveAnimationStep"
            | "replaceAnimationEffect"
            | "setAnimationMotionPath"
            | "setAnimationScaleEmphasis"
            | "setAnimationSpin"
            | "setAnimationRewind"
            | "setAnimationRepeat"
            | "setAnimationSpeed"
            | "setAnimationDirection",
        ) => {
            use crate::pptx::show_animation::{StepDirection, StructureChange};
            let slide = animation_slide(d, &v)?;
            let change = if v["op"] == "addAnimation" {
                StructureChange::Add {
                    target: serde_json::from_value(v["target"].clone())?,
                    effect: serde_json::from_value(v["effect"].clone())?,
                }
            } else if v["op"] == "addAnimations" {
                StructureChange::AddMany {
                    targets: serde_json::from_value(v["targets"].clone())?,
                    effect: serde_json::from_value(v["effect"].clone())?,
                    motion_preset: serde_json::from_value(v["motionPreset"].clone())?,
                }
            } else if v["op"] == "copyAnimation" {
                StructureChange::Copy {
                    source: serde_json::from_value(v["source"].clone())?,
                    targets: serde_json::from_value(v["targets"].clone())?,
                }
            } else if v["op"] == "reorderAnimations" {
                StructureChange::Reorder(serde_json::from_value(v["order"].clone())?)
            } else if v["op"] == "moveAnimationStep" {
                StructureChange::MoveClickStep {
                    animation: serde_json::from_value(v["timingId"].clone())?,
                    direction: serde_json::from_value::<StepDirection>(v["direction"].clone())?,
                }
            } else if v["op"] == "replaceAnimationEffect" {
                StructureChange::ReplaceEffect {
                    motion_preset: serde_json::from_value(v["motionPreset"].clone())?,
                    animation: serde_json::from_value(v["timingId"].clone())?,
                    effect: serde_json::from_value(v["effect"].clone())?,
                }
            } else if v["op"] == "setAnimationMotionPath" {
                StructureChange::MotionPath {
                    animation: serde_json::from_value(v["timingId"].clone())?,
                    path: serde_json::from_value(v["motionPath"].clone())?,
                    origin: serde_json::from_value(v["motionOrigin"].clone())?,
                }
            } else if v["op"] == "setAnimationScaleEmphasis" {
                StructureChange::ScaleEmphasis {
                    animation: serde_json::from_value(v["timingId"].clone())?,
                    width_percent: serde_json::from_value(v["widthPercent"].clone())?,
                    height_percent: serde_json::from_value(v["heightPercent"].clone())?,
                    auto_reverse: serde_json::from_value(v["autoReverse"].clone())?,
                }
            } else if v["op"] == "setAnimationSpin" {
                StructureChange::Spin {
                    animation: serde_json::from_value(v["timingId"].clone())?,
                    degrees: serde_json::from_value(v["spinDegrees"].clone())?,
                    auto_reverse: serde_json::from_value(v["spinAutoReverse"].clone())?,
                }
            } else if v["op"] == "setAnimationRewind" {
                StructureChange::Rewind {
                    animation: serde_json::from_value(v["timingId"].clone())?,
                    enabled: serde_json::from_value(v["rewindAtEnd"].clone())?,
                }
            } else if v["op"] == "setAnimationRepeat" {
                StructureChange::Repeat {
                    animation: serde_json::from_value(v["timingId"].clone())?,
                    repeat: serde_json::from_value(v["repeat"].clone())?,
                }
            } else if v["op"] == "setAnimationSpeed" {
                StructureChange::Speed {
                    animation: serde_json::from_value(v["timingId"].clone())?,
                    changes: serde_json::from_value(v["speed"].clone())?,
                }
            } else if v["op"] == "setAnimationDirection" {
                StructureChange::Direction {
                    animation: serde_json::from_value(v["timingId"].clone())?,
                    direction: serde_json::from_value(v["direction"].clone())?,
                }
            } else {
                StructureChange::Remove(serde_json::from_value(v["timingId"].clone())?)
            };
            d.change_animation_structure(
                &slide,
                v["version"].as_u64().context("缺少动画版本")?,
                change,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("setAnimationTiming" | "setAnimationDuration") => {
            let slide = animation_slide(d, &v)?;
            let animation = serde_json::from_value(v["timingId"].clone())?;
            let version = v["version"].as_u64().context("缺少动画版本")?;
            let timing = document::AnimationTiming {
                duration_ms: serde_json::from_value(v["durationMs"].clone())?,
                delay_ms: serde_json::from_value(v["delayMs"].clone())?,
            };
            let actor = if human { "用户" } else { "Agent" };
            if let Some(start) = v["start"].as_str() {
                use crate::pptx::show_animation::{AnimationStart, StructureChange};
                ensure!(
                    v["triggerObject"].is_null() || start == "objectClick",
                    "需要指定对象触发方式"
                );
                ensure!(
                    v["referenceTimingId"].is_null()
                        || matches!(start, "withPrevious" | "afterPrevious"),
                    "需要指定相对触发方式"
                );
                let start = match start {
                    "slideClick" => AnimationStart::SlideClick,
                    "slideOpen" => AnimationStart::SlideOpen,
                    "objectClick" => AnimationStart::ObjectClick(serde_json::from_value(
                        v["triggerObject"].clone(),
                    )?),
                    "withPrevious" | "afterPrevious" => {
                        AnimationStart::Relative(document::AnimationReference {
                            timing_id: serde_json::from_value(v["referenceTimingId"].clone())?,
                            after_end: start == "afterPrevious",
                        })
                    }
                    _ => bail!("未知动画触发方式：{start}"),
                };
                d.change_animation_structure(
                    &slide,
                    version,
                    StructureChange::Trigger {
                        animation,
                        start,
                        timing,
                    },
                    actor,
                )?;
            } else {
                ensure!(v["triggerObject"].is_null(), "需要指定对象触发方式");
                ensure!(v["referenceTimingId"].is_null(), "需要指定相对触发方式");
                d.set_animation_timing(&slide, animation, version, timing, actor)?;
            }
        }
        Some("dateFormats") => {
            return Ok(json!({
                "formats": d.date_formats(v["language"].as_str().unwrap_or_default())
            }));
        }
        Some("dateSettings") => {
            return d.date_settings(v["object"].as_str().context("缺少日期对象 ID")?);
        }
        Some("setPrintFields") => {
            d.set_print_fields(
                serde_json::from_value(v["target"].clone())?,
                v["version"].as_u64().context("缺少页眉页脚版本")?,
                v["settings"]
                    .as_object()
                    .cloned()
                    .context("缺少页眉页脚设置")?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("setShowSettings") => {
            d.set_show_settings(
                v["version"].as_u64().context("缺少放映设置版本")?,
                v["settings"].as_object().cloned().context("缺少放映设置")?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("query") => return query::query(d, v["selector"].as_str().context("缺少选择器")?),
        Some("get") => {
            if let Some(path) = v["path"].as_str() {
                if path == "/" {
                    return Ok(state(d));
                }
                return d
                    .with_display_deck(|deck| get_deck_path(d, deck, path))?
                    .map(|value| with_media_duration(d, value));
            }
            return if let Some(id) = v["object"].as_str() {
                d.with_display_deck(|deck| {
                    let slide = deck
                        .slides
                        .iter()
                        .find(|slide| id.split_once('#').is_some_and(|(page, _)| page == slide.id))
                        .context("找不到对象所在页")?;
                    let value =
                        if let Some(table) = slide.tables.iter().find(|table| table.id == id) {
                            serde_json::to_value(table)?
                        } else {
                            serde_json::to_value(
                                slide
                                    .objects()
                                    .find(|shape| shape.id == id)
                                    .context("找不到对象")?,
                            )?
                        };
                    Ok(with_media_duration(d, stacked_value(slide, id, value)))
                })?
            } else {
                Ok(state(d))
            };
        }
        Some(op @ ("groupObjects" | "ungroupObjects" | "groupGeometry" | "renameGroup")) => {
            let path = v["path"].as_str().context("缺少幻灯片路径")?;
            let version = v["version"].as_u64().context("缺少草稿版本")?;
            let (slide_path, tail) = path
                .strip_prefix('/')
                .context("需要 /slide[N]")?
                .split_once('/')
                .unwrap_or((path.trim_start_matches('/'), ""));
            let page = indexed(slide_path, "slide")?;
            let actor = if human { "用户" } else { "Agent" };
            if op != "groupObjects" {
                let id = if !tail.is_empty() {
                    ensure!(tail.starts_with("group["), "需要组合路径");
                    get_path(d, path)?["id"].as_u64().context("需要组合路径")?
                } else {
                    v["group"].as_u64().context("缺少组合 ID")?
                };
                let id = id.try_into()?;
                if op == "renameGroup" {
                    d.rename_group(
                        page,
                        version,
                        id,
                        v["name"].as_str().context("缺少组合名称")?,
                        actor,
                    )?;
                } else if op == "groupGeometry" {
                    d.transform_group(
                        page,
                        version,
                        id,
                        serde_json::from_value(v["geometry"].clone())?,
                        actor,
                    )?;
                } else {
                    d.ungroup_objects(page, version, id, actor)?;
                }
                return Ok(state(d));
            }
            ensure!(tail.is_empty(), "需要幻灯片路径");
            let objects: Vec<u32> = if let Some(selectors) = v["shapes"].as_str() {
                let slide = d.deck.slides.get(page).context("页号越界")?;
                let layout = slide.visible_grouping();
                let prefix = format!("/{slide_path}/");
                selectors
                    .split(',')
                    .map(|item| {
                        let item = item.trim();
                        if let Ok(position) = item.parse::<usize>() {
                            return position
                                .checked_sub(1)
                                .and_then(|index| layout.roots.get(index))
                                .copied()
                                .context("幻灯片对象序号越界");
                        }
                        ensure!(item.starts_with(&prefix), "组合成员必需属于同一页");
                        let result = get_path(d, item)?;
                        let id = &result["id"];
                        if let Some(id) = id.as_u64() {
                            return Ok(id.try_into()?);
                        }
                        ensure!(
                            result["paragraphIndex"].is_null() && result["cell"].is_null(),
                            "请选择整个对象"
                        );
                        id.as_str()
                            .and_then(document::object_number)
                            .context("找不到对象 ID")
                    })
                    .collect::<Result<_>>()?
            } else {
                serde_json::from_value(v["objects"].clone())?
            };
            let id = d.group_objects(page, version, &objects, v["name"].as_str(), actor)?;
            let mut result = state(d);
            result["insertedGroup"] = json!(id);
            return Ok(result);
        }
        Some("insertPlaceholder") => {
            let path = v["path"].as_str().context("需要幻灯片路径")?;
            let page = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")?;
            let version = v["version"].as_u64().context("缺少页序版本")?;
            let request = serde_json::from_value(v["placeholder"].clone())?;
            let id =
                d.insert_placeholder(page, version, request, if human { "用户" } else { "Agent" })?;
            let mut result = state(d);
            result["insertedObject"] = json!(id);
            return Ok(result);
        }
        Some(op @ ("textbox" | "insertShape"))
            if v["path"].as_str().is_some_and(is_template_path) =>
        {
            let path = v["path"].as_str().context("缺少模板路径")?;
            let (base, parent) = template_insert_target(path)?;
            let part = template_part(&d.deck, base)?.to_owned();
            ensure!(
                v["placement"].is_null() && v["bind"].is_null(),
                "模板对象按顺序添加到最前层，模板连线使用独立端点"
            );
            let id = d
                .set_template(
                    &part,
                    v["version"].as_u64().context("缺少母版或版式版本")?,
                    document::TemplateAppearanceEdit {
                        insert_object: Some(document::TemplateInsertObject {
                            kind: if op == "insertShape" {
                                Some(serde_json::from_value(v["geometry"].clone())?)
                            } else {
                                None
                            },
                            text: v["text"].as_str().unwrap_or_default().into(),
                            gradient: serde_json::from_value(v["gradient"].clone())?,
                            fill: serde_json::from_value(v["fill"].clone())?,
                            arrows: serde_json::from_value(v["arrows"].clone())?,
                            placeholder: None,
                            table: None,
                            chart: None,
                        }),
                        insert_parent: parent,
                        ..Default::default()
                    },
                    if human { "用户" } else { "Agent" },
                )?
                .context("新增模板对象失败")?;
            let mut result = state(d);
            result["insertedObject"] = json!(format!("{part}#{id}"));
            return Ok(result);
        }
        Some("textbox") => {
            let path = v["path"].as_str().context("需要幻灯片路径")?;
            let page = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")?;
            let version = v["version"].as_u64().context("缺少版本")?;
            let placement = request_stack_order(d, page, version, &v)?;
            let text = v["text"].as_str().unwrap_or_default().into();
            let actor = if human { "用户" } else { "Agent" };
            let frame = v.get("frame").map(|frame| serde_json::from_value(frame.clone())).transpose()?;
            let vertical = v["vertical"].as_bool().unwrap_or_default();
            let id = match (frame, vertical) {
                (None, false) => d.insert_text_box(page, version, placement, text, actor)?,
                (frame, vertical) => d.insert_text_box_with_frame(
                    page, version, placement, text, (frame.unwrap_or([None; 4]), vertical), actor,
                )?,
            };
            let mut result = state(d);
            result["insertedObject"] = json!(id);
            return Ok(result);
        }
        Some("insertShape") => {
            let path = v["path"].as_str().context("需要幻灯片路径")?;
            let page = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")?;
            let kind = serde_json::from_value(v["geometry"].clone()).context("暂未支持此图形")?;
            let arrows = serde_json::from_value(v["arrows"].clone()).context("无效的箭头")?;
            let requests: Option<[ConnectionRequest; 2]> =
                serde_json::from_value(v["bind"].clone())?;
            let connections = if let Some(requests) = requests {
                resolve_connections(d, page, requests)?
            } else {
                [None; 2]
            };
            let version = v["version"].as_u64().context("缺少版本")?;
            let id = d.insert_shape(
                page,
                version,
                request_stack_order(d, page, version, &v)?,
                InsertGeometry {
                    kind,
                    arrows,
                    connections,
                    drag: serde_json::from_value(v["drag"].clone())?,
                    fill: document::FillStyle::insert_fill(
                        serde_json::from_value(v["fill"].clone())?,
                        serde_json::from_value(v["gradient"].clone())?,
                    )?,
                },
                if human { "用户" } else { "Agent" },
            )?;
            let mut result = state(d);
            result["insertedObject"] = json!(id);
            return Ok(result);
        }
        Some("insertFreeform") => {
            let path = v["path"].as_str().context("需要幻灯片路径")?;
            let page = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")?;
            let version = v["version"].as_u64().context("缺少版本")?;
            let id = d.insert_freeform(
                page,
                version,
                request_stack_order(d, page, version, &v)?,
                serde_json::from_value(v["freeform"].clone())?,
                if human { "用户" } else { "Agent" },
            )?;
            let mut result = state(d);
            result["insertedObject"] = json!(id);
            return Ok(result);
        }
        Some("insertChart") if v["path"].as_str().is_some_and(is_template_path) => {
            let path = v["path"].as_str().context("需要母版或版式路径")?;
            ensure!(v["placement"].is_null(), "模板图表按顺序添加到最前层");
            let (base, parent) = template_insert_target(path)?;
            let part = template_part(&d.deck, base)?.to_owned();
            let inserted = d.set_template(
                &part,
                v["version"].as_u64().context("缺少母版或版式版本")?,
                document::TemplateAppearanceEdit {
                    insert_object: Some(document::TemplateInsertObject {
                        chart: Some(serde_json::from_value(v["chart"].clone())?),
                        ..Default::default()
                    }),
                    insert_parent: parent,
                    ..Default::default()
                },
                if human { "用户" } else { "Agent" },
            )?;
            let mut response = state(d);
            response["insertedObject"] = json!(inserted.map(|id| format!("{part}#{id}")));
            return Ok(response);
        }
        Some("insertChart") => {
            let path = v["path"].as_str().context("需要幻灯片路径")?;
            let page = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")?;
            let version = v["version"].as_u64().context("缺少版本")?;
            let id = d.insert_chart(
                page,
                version,
                request_stack_order(d, page, version, &v)?,
                serde_json::from_value(v["chart"].clone())?,
                if human { "用户" } else { "Agent" },
            )?;
            let mut result = state(d);
            result["insertedObject"] = json!(id);
            return Ok(result);
        }
        Some("addChartSeries") => {
            let path = v["path"].as_str().context("缺少图表路径")?;
            let node = get_path(d, path)?;
            let id = node["id"].as_str().context("需要图表路径")?;
            ensure!(
                v["object"].as_str().is_none_or(|expected| expected == id),
                "路径对应的图表已改变"
            );
            let number = d.add_chart_series(
                id,
                serde_json::from_value(v["series"].clone())?,
                v["version"].as_u64().context("缺少草稿版本")?,
                if human { "用户" } else { "Agent" },
            )?;
            let mut result = state(d);
            result["insertedSeries"] = json!(number);
            return Ok(result);
        }
        Some(op @ ("add" | "copy")) => {
            let from = v["path"].as_str().context("缺少幻灯片路径")?;
            let placement: Option<InsertionPlacement> =
                serde_json::from_value(v["placement"].clone())?;
            let parse =
                |path: &str| indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide");
            let (from, at) = if let Some(placement) = placement {
                ensure!(op == "add" && from == "/", "相邻插页需要在 / 下新增幻灯片");
                let (anchor, after) = match placement {
                    InsertionPlacement::Before(path) => (parse(&path)?, false),
                    InsertionPlacement::After(path) => (parse(&path)?, true),
                    InsertionPlacement::Order(_) => bail!("插页位置需要 --before 或 --after"),
                };
                (anchor, anchor + usize::from(after))
            } else {
                let from = if op == "add" && from == "/" {
                    d.deck.slides.len() - 1
                } else {
                    parse(from)?
                };
                (from, from + 1)
            };
            d.insert_slide(
                from,
                at,
                op == "add",
                v["version"].as_u64().context("缺少页序版本")?,
                if human { "用户" } else { "Agent" },
            )?;
            let mut result = state(d);
            result["insertedSlide"] = json!(d.deck.slides[at].id);
            return Ok(result);
        }
        Some("remove") => {
            let path = v["path"].as_str().context("需要幻灯片路径")?;
            let at = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")?;
            d.remove_slide(
                at,
                v["version"].as_u64().context("缺少页序版本")?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("removeObject") if v["path"].as_str().is_some_and(is_template_path) => {
            let path = v["path"].as_str().context("缺少模板对象路径")?;
            let (base, selector) = template_path(path);
            let part = template_part(&d.deck, base)?.to_owned();
            let selector = selector.context("请指定模板对象")?;
            let object = d.with_display_deck(|deck| -> Result<u32> {
                if let Some(id) = template_native_object(selector)? {
                    let (_, appearance) = deck
                        .part_appearances()
                        .find(|(id, _)| *id == part)
                        .context("找不到母版或版式")?;
                    appearance.object_position(id).context("找不到模板对象")?;
                    Ok(id)
                } else if let Some(object) = template_ordinary_object(deck, &part, selector)? {
                    Ok(object.object)
                } else {
                    Ok(template_placeholder(deck, &part, selector)?.native_id)
                }
            })??;
            let stable = format!("{part}#{object}");
            ensure!(
                v["object"]
                    .as_str()
                    .is_none_or(|expected| expected == stable),
                "路径对应的对象已改变"
            );
            d.set_template(
                &part,
                v["version"].as_u64().context("缺少母版或版式版本")?,
                document::TemplateAppearanceEdit {
                    remove_object: Some(object),
                    ..Default::default()
                },
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("removeObject") => {
            let stable = v["object"].as_str();
            if let Some((parent, series)) = v["path"].as_str().and_then(split_chart_child)
                && series.starts_with("series[")
            {
                let target = get_path(d, parent)?;
                let id = target["id"].as_str().context("需要图表路径")?.to_owned();
                ensure!(
                    stable.is_none_or(|expected| expected == id),
                    "路径对应的图表已改变"
                );
                let chart = d.shape(&id)?.chart.as_ref().context("对象缺少图表")?;
                let index = chart_series_index(chart, series)?;
                d.remove_chart_series(
                    &id,
                    index,
                    v["version"].as_u64().context("缺少草稿版本")?,
                    if human { "用户" } else { "Agent" },
                )?;
                return Ok(state(d));
            }
            let id = if let Some(path) = v["path"].as_str() {
                let node = get_path(d, path)?;
                let id = node["id"].as_str().context("需要形状或图片路径")?;
                ensure!(
                    node["paragraphIndex"].is_null() && node["w"].is_number(),
                    "需要形状或图片路径"
                );
                ensure!(
                    stable.is_none_or(|expected| expected == id),
                    "路径对应的对象已改变"
                );
                id.to_owned()
            } else {
                stable.context("缺少稳定对象 ID")?.to_owned()
            };
            d.remove_object(
                &id,
                v["version"].as_u64().context("缺少草稿版本")?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("move") => {
            let path = v["path"].as_str().context("需要幻灯片路径")?;
            let from = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")?;
            let to = v["to"]
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .and_then(|n| n.checked_sub(1))
                .context("目标页号应从 1 开始")?;
            let id = d.deck.slides.get(from).context("页号越界")?.id.clone();
            d.move_slide(
                &id,
                to,
                v["version"].as_u64().context("缺少页序版本")?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("tableLayout") => {
            let id = table_target(d, v["path"].as_str(), v["object"].as_str())?;
            let table = d.table(&id)?;
            let mut operation = v["edit"].clone();
            if operation["at"].is_null()
                && let Some(at) = match operation["kind"].as_str() {
                    Some("insertRow") => Some(table.rows.len() + 1),
                    Some("insertColumn") => Some(table.rows[0].len() + 1),
                    _ => None,
                }
            {
                operation["at"] = json!(at);
            }
            d.change_table(
                &id,
                v["version"].as_u64().context("缺少表格结构版本")?,
                serde_json::from_value(operation)?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("insertTable") if v["path"].as_str().is_some_and(is_template_path) => {
            let path = v["path"].as_str().context("需要母版或版式路径")?;
            ensure!(v["placement"].is_null(), "模板表格按顺序添加到最前层");
            let (base, parent) = template_insert_target(path)?;
            let part = template_part(&d.deck, base)?.to_owned();
            let inserted = d.set_template(
                &part,
                v["version"].as_u64().context("缺少母版或版式版本")?,
                document::TemplateAppearanceEdit {
                    insert_object: Some(document::TemplateInsertObject {
                        table: Some(serde_json::from_value(v["table"].clone())?),
                        ..Default::default()
                    }),
                    insert_parent: parent,
                    ..Default::default()
                },
                if human { "用户" } else { "Agent" },
            )?;
            let mut response = state(d);
            response["insertedObject"] = json!(inserted.map(|id| format!("{part}#{id}")));
            return Ok(response);
        }
        Some("insertTable") => {
            let path = v["path"].as_str().context("需要幻灯片路径")?;
            let page = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")?;
            let version = v["version"].as_u64().context("缺少版本")?;
            let id = d.insert_table(
                page,
                version,
                request_stack_order(d, page, version, &v)?,
                serde_json::from_value(v["table"].clone())?,
                if human { "用户" } else { "Agent" },
            )?;
            let mut result = state(d);
            result["insertedTable"] = json!(id);
            return Ok(result);
        }
        Some("reorderObjects") if v["path"].as_str().is_some_and(is_template_path) => {
            let path = v["path"].as_str().context("缺少模板对象路径")?;
            let (path, cell) = template_cell_path(path)?;
            let (path, run) = template_run_path(path)?;
            ensure!(cell.is_none() && run.is_none(), "请选择整个模板对象");
            let (base, selector) = template_path(path);
            let selector = selector.context("请选择模板对象")?;
            let (part, object) = d.with_display_deck(|deck| -> Result<_> {
                let part = template_part(deck, base)?;
                let object = if let Some(object) = template_native_object(selector)? {
                    object
                } else if let Some(object) = template_ordinary_object(deck, part, selector)? {
                    object.object
                } else {
                    template_placeholder(deck, part, selector)?.native_id
                };
                Ok((part.to_owned(), object))
            })??;
            ensure!(
                v["object"]
                    .as_str()
                    .is_none_or(|id| id == format!("{part}#{object}")),
                "路径对应的对象已改变"
            );
            d.set_template(
                &part,
                v["version"].as_u64().context("缺少模板版本")?,
                document::TemplateAppearanceEdit {
                    reorder_object: Some(document::TemplateOrderEdit {
                        object,
                        order: v["zorder"].as_str().context("缺少叠放顺序")?.into(),
                    }),
                    ..Default::default()
                },
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("reorderObjects") => {
            let path = v["path"].as_str();
            let stable = v["object"].as_str();
            let version = v["version"].as_u64().context("缺少草稿版本")?;
            ensure!(version == d.rev, "草稿已更改，请重新读取");
            let page = if let Some(path) = path {
                indexed(
                    path.strip_prefix('/')
                        .context("需要对象或幻灯片路径")?
                        .split('/')
                        .next()
                        .unwrap(),
                    "slide",
                )?
            } else {
                let (page, _) = stable
                    .and_then(|id| id.split_once('#'))
                    .context("缺少对象路径")?;
                d.deck
                    .slides
                    .iter()
                    .position(|slide| slide.id == page)
                    .context("找不到对象所在页")?
            };
            let slide = d.deck.slides.get(page).context("页号越界")?;
            let objects = if let Some(path) = path.filter(|path| path[1..].contains('/')) {
                let target = get_path(d, path)?;
                ensure!(
                    target["cell"].is_null() && target["paragraphIndex"].is_null(),
                    "请选择整个对象"
                );
                let id = if let Some(group) = target["id"].as_u64() {
                    group.try_into()?
                } else {
                    target["id"]
                        .as_str()
                        .and_then(document::object_number)
                        .context("无效的对象路径")?
                };
                ensure!(
                    stable.is_none_or(|stable| stable == format!("{}#{id}", slide.id)),
                    "路径对应的对象已改变"
                );
                vec![id]
            } else if let Some(stable) = stable {
                ensure!(
                    stable
                        .split_once('#')
                        .is_some_and(|(page, _)| page == slide.id),
                    "对象必须属于指定页"
                );
                vec![document::object_number(stable).context("请选择整个对象")?]
            } else {
                serde_json::from_value(v["objects"].clone())?
            };
            d.reorder_objects(
                page,
                version,
                &objects,
                v["zorder"].as_str().context("缺少叠放顺序")?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("arrange") => {
            let path = v["path"].as_str().context("需要幻灯片路径")?;
            let page = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")?;
            let version = v["version"].as_u64().context("缺少草稿版本")?;
            ensure!(d.rev == version, "草稿已更改，请重新读取");
            let ids: Option<Vec<String>> = if let Some(selectors) = v["targets"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
            {
                let slide = d.deck.slides.get(page).context("页号越界")?;
                let root_shapes: Vec<_> = slide
                    .top_level_shapes_in_stack()
                    .filter(|shape| {
                        shape.picture.is_none()
                            && shape.media.is_none()
                            && shape.endpoints.is_none()
                    })
                    .collect();
                let prefix = format!("{path}/");
                Some(
                    selectors
                        .split(',')
                        .map(|token| {
                            let token = token.trim();
                            let local = if token.starts_with('/') {
                                token
                                    .strip_prefix(&prefix)
                                    .context("对齐目标必须属于同一页")?
                            } else {
                                token
                            };
                            let ordinal = if local.bytes().all(|byte| byte.is_ascii_digit()) {
                                Some(
                                    local
                                        .parse::<usize>()?
                                        .checked_sub(1)
                                        .context("对象序号从 1 开始")?,
                                )
                            } else if local
                                .strip_prefix("shape[")
                                .is_some_and(|tail| !tail.starts_with('@'))
                            {
                                Some(indexed(local, "shape")?)
                            } else {
                                None
                            };
                            if let Some(ordinal) = ordinal {
                                return Ok(root_shapes
                                    .get(ordinal)
                                    .context("对象序号越界")?
                                    .id
                                    .clone());
                            }
                            ensure!(
                                [
                                    "shape[", "picture[", "table[", "group[", "chart[", "audio[",
                                    "video["
                                ]
                                .iter()
                                .any(|prefix| local.starts_with(prefix))
                                    && (!local.contains("]/")
                                        || local
                                            .split('/')
                                            .all(|segment| segment.starts_with("group["))),
                                "需要完整对象路径"
                            );
                            let result = get_path(d, &format!("{path}/{local}"))?;
                            if let Some(group) = result["id"].as_u64() {
                                return Ok(format!("{}#{group}", slide.id));
                            }
                            Ok(result["id"].as_str().context("找不到对齐对象")?.to_owned())
                        })
                        .collect::<Result<_>>()?,
                )
            } else {
                serde_json::from_value(v["objects"].clone())?
            };
            d.arrange_objects(
                page,
                version,
                ids.as_deref(),
                draft::Arrangement::parse(
                    v["align"].as_str(),
                    v["distribute"].as_str(),
                    [v["nudgeX"].as_str(), v["nudgeY"].as_str()],
                )?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("setTheme") => {
            let part = if let Some(path) = v["path"].as_str() {
                let page = theme_page(path).context("主题路径应为 /theme 或 /slide[N]/theme")?;
                let part =
                    d.with_display_deck(|deck| slide_theme_part(deck, page).map(str::to_owned))??;
                if let Some(expected) = v["part"].as_str() {
                    ensure!(part == expected, "页面对应的主题已改变");
                } else {
                    ensure!(
                        d.order_version == v["orderVersion"].as_u64().unwrap_or(0),
                        "页序已更改，请重新读取主题"
                    );
                }
                part
            } else {
                v["part"].as_str().context("缺少主题标识")?.to_owned()
            };
            d.set_theme(
                &part,
                v["version"].as_u64().context("缺少主题版本")?,
                serde_json::from_value(v.get("settings").unwrap_or(&v["colors"]).clone())?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("setTemplate") => {
            let mut edit = None;
            let path = v["path"].as_str();
            let part = if let Some(index) = path.and_then(slide_background_index) {
                slide_background_part(d, index, v["part"].as_str(), v["orderVersion"].as_u64())?
            } else if let Some(path) = path {
                let (path, cell) = template_cell_path(path)?;
                let (path, paragraph) = template_paragraph_path(path)?;
                let (path, run) = template_run_path(path)?;
                let (base, selector) = template_path(path);
                let part = template_part(&d.deck, base)?;
                if let Some(selector) = selector {
                    let bounds =
                        serde_json::from_value::<Option<[Option<f64>; 5]>>(v["bounds"].clone())?;
                    let flips =
                        serde_json::from_value::<Option<[Option<bool>; 2]>>(v["flips"].clone())?
                            .unwrap_or_default();
                    edit = Some(d.with_display_deck(|deck| -> Result<_> {
                        Ok(if let Some([row, col]) = cell {
                            let object = template_ordinary_object(deck, part, selector)?
                                .context("请选择模板表格")?
                                .object;
                            document::TemplateAppearanceEdit {
                                table_cells: vec![document::TemplateCellEdit {
                                    object,
                                    row,
                                    col,
                                    text: serde_json::from_value(v["text"].clone())?,
                                    text_anchor: serde_json::from_value(v["textAnchor"].clone())?,
                                    text_orientation: serde_json::from_value(
                                        v["textOrientation"].clone(),
                                    )?,
                                    text_insets: serde_json::from_value(v["textInsets"].clone())?,
                                    text_wrap: serde_json::from_value(v["textWrap"].clone())?,
                                    paragraph_align: serde_json::from_value(
                                        v["paragraphAlign"].clone(),
                                    )?,
                                }],
                                ..Default::default()
                            }
                        } else if v["copyObject"].as_bool() == Some(true)
                            || v["objectName"].is_string()
                        {
                            ensure!(
                                paragraph.is_none() && run.is_none(),
                                "请选择整个模板对象路径"
                            );
                            let object = if let Some(id) = template_native_object(selector)? {
                                id
                            } else if let Some(object) =
                                template_ordinary_object(deck, part, selector)?
                            {
                                object.object
                            } else {
                                template_placeholder(deck, part, selector)?.native_id
                            };
                            document::TemplateAppearanceEdit {
                                object_name: v["objectName"].as_str().map(|name| {
                                    document::TemplateObjectNameEdit {
                                        object,
                                        name: name.into(),
                                    }
                                }),
                                copy_object: v["copyObject"]
                                    .as_bool()
                                    .filter(|copy| *copy)
                                    .map(|_| object),
                                ..Default::default()
                            }
                        } else if let Some(paragraph) = paragraph {
                            let key = template_text_key(deck, part, selector)?;
                            let edit = |value: &str| document::TemplateParagraphEdit {
                                key: key.clone(),
                                paragraph,
                                value: value.into(),
                            };
                            let alignment = v["paragraphAlign"].as_str();
                            let spacing = v["paragraphSpacing"].as_str();
                            let direction = v["paragraphDirection"].as_str();
                            let indent = v["paragraphIndent"].as_str();
                            let marker = v["paragraphMarker"].as_str();
                            ensure!(
                                alignment.is_some()
                                    || spacing.is_some()
                                    || direction.is_some()
                                    || indent.is_some()
                                    || marker.is_some(),
                                "缺少段落对齐、间距、方向、缩进或项目符号"
                            );
                            document::TemplateAppearanceEdit {
                                paragraph_alignments: alignment.into_iter().map(edit).collect(),
                                paragraph_spacings: spacing.into_iter().map(edit).collect(),
                                paragraph_directions: direction.into_iter().map(edit).collect(),
                                paragraph_indents: indent.into_iter().map(edit).collect(),
                                paragraph_markers: marker.into_iter().map(edit).collect(),
                                ..Default::default()
                            }
                        } else if let Some(fill) = v.get("placeholderFill") {
                            ensure!(run.is_none(), "占位符填充修改请使用对象路径");
                            let slot = template_placeholder(deck, part, selector)?;
                            document::TemplateAppearanceEdit {
                                placeholder_fill: Some(document::TemplatePlaceholderFillEdit {
                                    object: slot.native_id,
                                    fill: serde_json::from_value(fill.clone())?,
                                }),
                                ..Default::default()
                            }
                        } else if ["textOrientation", "textAnchor", "textInsets", "textWrap"]
                            .iter()
                            .any(|key| !v[*key].is_null())
                        {
                            ensure!(run.is_none(), "文字体属性修改请使用对象路径");
                            let key = template_text_key(deck, part, selector)?;
                            let edit = |name: &str| {
                                v[name]
                                    .as_str()
                                    .map(|value| document::TemplateTextBodyEdit {
                                        key: key.clone(),
                                        value: value.into(),
                                    })
                            };
                            let text_layout =
                                if v["textInsets"].is_null() && v["textWrap"].is_null() {
                                    None
                                } else {
                                    Some(document::TemplateTextLayoutEdit {
                                        key: key.clone(),
                                        insets: serde_json::from_value(v["textInsets"].clone())?,
                                        wrap: serde_json::from_value(v["textWrap"].clone())?,
                                    })
                                };
                            document::TemplateAppearanceEdit {
                                text_orientation: edit("textOrientation"),
                                text_anchor: edit("textAnchor"),
                                text_layout,
                                ..Default::default()
                            }
                        } else if v["runStyle"].is_object() {
                            let object = template_ordinary_object(deck, part, selector)?
                                .context("只有普通对象支持模板文字编辑")?;
                            let source = if let Some(source) = run {
                                source
                            } else {
                                let [only] = object.runs.as_slice() else {
                                    bail!("多区间文字请指定段落和区间编号");
                                };
                                only.source
                            };
                            document::TemplateAppearanceEdit {
                                object_run: Some(document::TemplateRunEdit {
                                    object: object.object,
                                    source,
                                    text: serde_json::from_value(v["text"].clone())?,
                                    style: serde_json::from_value(v["runStyle"].clone())?,
                                }),
                                ..Default::default()
                            }
                        } else if v["paint"].is_object() {
                            ensure!(run.is_none(), "形状样式修改请使用对象路径");
                            let object = template_ordinary_object(deck, part, selector)?
                                .context("只有普通形状支持模板填充和描边编辑")?;
                            document::TemplateAppearanceEdit {
                                object_paint: Some(document::TemplatePaintEdit {
                                    object: object.object,
                                    fill: serde_json::from_value(v["paint"]["fill"].clone())?,
                                    stroke: serde_json::from_value(v["paint"]["stroke"].clone())?,
                                    arrows: serde_json::from_value(v["paint"]["arrows"].clone())?,
                                    connections: serde_json::from_value(
                                        v["paint"]["connections"].clone(),
                                    )?,
                                    preset: serde_json::from_value(v["paint"]["preset"].clone())?,
                                    route: serde_json::from_value(v["paint"]["route"].clone())?,
                                }),
                                ..Default::default()
                            }
                        } else if let Some(object) = template_ordinary_object(deck, part, selector)?
                        {
                            ensure!(run.is_none(), "位置和裁切修改请使用对象路径");
                            let crop: Option<[i32; 4]> = serde_json::from_value(v["crop"].clone())?;
                            let appearance: Option<document::PictureAppearanceEdit> =
                                serde_json::from_value(v["pictureAppearance"].clone())?;
                            ensure!(
                                (crop.is_none() && appearance.is_none()) || object.is_picture,
                                "裁切及图片外观需要图片对象"
                            );
                            ensure!(
                                bounds.is_some()
                                    || flips.iter().any(Option::is_some)
                                    || crop.is_some()
                                    || appearance.is_some(),
                                "普通对象没有可继承的位置"
                            );
                            document::TemplateAppearanceEdit {
                                object_frame: (bounds.is_some()
                                    || flips.iter().any(Option::is_some))
                                .then_some(document::TemplateObjectFrameEdit {
                                    object: object.object,
                                    bounds: bounds.unwrap_or_default(),
                                    flips,
                                }),
                                object_crop: crop.map(|crop| document::TemplateObjectCropEdit {
                                    object: object.object,
                                    crop,
                                }),
                                object_picture_appearance: appearance.map(|appearance| {
                                    document::TemplateObjectPictureAppearanceEdit {
                                        object: object.object,
                                        appearance,
                                    }
                                }),
                                ..Default::default()
                            }
                        } else {
                            ensure!(flips.iter().all(Option::is_none), "模板占位符不能单独翻转");
                            ensure!(
                                v["crop"].is_null() && v["pictureAppearance"].is_null(),
                                "裁切及图片外观需要图片对象"
                            );
                            let index = template_placeholder(deck, part, selector)?.index;
                            document::TemplateAppearanceEdit {
                                frame: Some(document::TemplateFrameEdit { index, bounds }),
                                ..Default::default()
                            }
                        })
                    })??);
                } else {
                    ensure!(cell.is_none(), "单元格路径缺少模板表格");
                    ensure!(
                        paragraph.is_none() && run.is_none() && !v["runStyle"].is_object(),
                        "模板文字路径缺少形状"
                    );
                }
                if let Some(expected) = v["part"].as_str() {
                    ensure!(part == expected, "路径对应的母版或版式已改变");
                }
                part
            } else {
                v["part"].as_str().context("缺少母版或版式标识")?
            }
            .to_owned();
            let inserted = d.set_template(
                &part,
                v["version"].as_u64().context("缺少母版或版式版本")?,
                edit.map_or_else(|| serde_json::from_value(v["appearance"].clone()), Ok)?,
                if human { "用户" } else { "Agent" },
            )?;
            if let Some(id) = inserted {
                let mut result = state(d);
                result["insertedObject"] = json!(format!("{part}#{id}"));
                return Ok(result);
            }
        }
        Some("setTransition") => dispatch_transition(d, v, human, None)?,
        Some("setSlideVisibility") => {
            let id = resolve_show_slide(d, &v)?;
            d.set_slide_visibility(
                &id,
                v["hidden"].as_bool().context("缺少幻灯片放映可见性")?,
                v["version"].as_u64().context("缺少放映可见性版本")?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("renameSlide") => {
            let id = resolve_show_slide(d, &v)?;
            d.rename_slide(
                &id,
                v["name"].as_str().context("缺少幻灯片名称")?,
                v["version"].as_u64().context("缺少幻灯片名称版本")?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("setLayout") => {
            let id = if let Some(path) = v["path"].as_str() {
                let page = d
                    .deck
                    .slides
                    .get(indexed(
                        path.strip_prefix('/').context("缺少幻灯片路径")?,
                        "slide",
                    )?)
                    .context("页号越界")?;
                if let Some(id) = v["slide"].as_str() {
                    ensure!(page.id == id, "路径对应的幻灯片已改变");
                } else {
                    ensure!(
                        d.order_version == v["orderVersion"].as_u64().unwrap_or(0),
                        "页序已更改，请重新读取幻灯片"
                    );
                }
                page.id.as_str()
            } else {
                v["slide"].as_str().context("缺少幻灯片标识")?
            }
            .to_owned();
            let requested = v["layout"].as_str().context("缺少目标版式")?;
            let layout = if is_template_path(requested) {
                let part = template_part(&d.deck, requested)?;
                ensure!(
                    d.deck.layouts.iter().any(|layout| layout.id == part),
                    "请选择版式"
                );
                part
            } else {
                requested
            }
            .to_owned();
            d.set_layout(
                &id,
                &layout,
                v["version"].as_u64().context("缺少版式版本")?,
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some(op @ ("setNotes" | "formatNoteRange")) => {
            let slide = if let Some(path) = v["path"].as_str() {
                let note = get_path(d, path)?;
                let id = note["id"].as_str().context("缺少备注所在页")?;
                if let Some(expected) = v["slide"].as_str() {
                    ensure!(id == expected, "路径对应的页面已改变");
                } else {
                    ensure!(
                        d.order_version == v["orderVersion"].as_u64().unwrap_or(0),
                        "页面已移动，请重新读取并提供稳定页面 ID 或页序版本"
                    );
                }
                id.to_owned()
            } else {
                v["slide"].as_str().context("缺少备注所在页")?.to_owned()
            };
            let actor = if human { "用户" } else { "Agent" };
            let version = v["version"].as_u64().context("缺少备注版本")?;
            if op == "formatNoteRange" {
                let start: usize = serde_json::from_value(v["start"].clone())?;
                let end: usize = serde_json::from_value(v["end"].clone())?;
                let style = serde_json::from_value(v["style"].clone())?;
                d.format_note_range(&slide, start..end, version, style, actor)?;
            } else {
                d.set_notes(
                    actor,
                    &slide,
                    version,
                    v["text"].as_str().context("缺少备注正文")?,
                )?;
            }
        }
        Some("setDate") => {
            let stable = v["object"].as_str();
            let id = if let Some(path) = v["path"].as_str() {
                let node = get_path(d, path)?;
                ensure!(node["paragraphIndex"].is_null(), "请选择整个日期占位符");
                let id = node["id"].as_str().context("路径须定位到日期占位符")?;
                if let Some(stable) = stable {
                    ensure!(stable == id, "路径对应的对象已改变");
                } else {
                    ensure!(
                        v["orderVersion"].as_u64().unwrap_or(0) == d.order_version,
                        "页面已移动，请重新读取并提供稳定对象 ID 或页序版本"
                    );
                }
                id.to_owned()
            } else {
                stable.context("缺少日期对象 ID")?.into()
            };
            d.set_date(
                &id,
                v["version"].as_u64().context("缺少日期版本")?,
                serde_json::from_value(v["dateFormat"].clone())?,
                v["dateLanguage"].as_str(),
                v["text"].as_str().unwrap_or_default(),
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some("setChartSeries" | "setChartAxis") => {
            set_chart_child(d, &v, if human { "用户" } else { "Agent" })?;
        }
        Some("set") => {
            let mut edits: Vec<Change> = serde_json::from_value(v["changes"].clone())?;
            if let Some(path) = v["path"].as_str().filter(|path| template_chart_path(path)) {
                let (base, selector) = template_path(path);
                let part = template_part(&d.deck, base)?.to_owned();
                let number = d.with_display_deck(|deck| -> Result<u32> {
                    template_ordinary_object(deck, &part, selector.context("需要模板图表路径")?)?
                        .map(|object| object.object)
                        .context("找不到模板图表")
                })??;
                let id = format!("{part}#{number}");
                ensure!(
                    edits
                        .iter()
                        .all(|edit| edit.object.is_empty() || edit.object == id),
                    "路径对应的对象已改变"
                );
                d.set_template_chart(&part, number, &edits, if human { "用户" } else { "Agent" })?;
                return Ok(state(d));
            }
            if let Some(path) = v["path"].as_str() {
                let node = get_path(d, path)?;
                if node["id"].is_u64() && let Some(id) = node["object"].as_str()
                    && path.rsplit('/').next().is_some_and(|s| s.starts_with("group["))
                {
                    for edit in &mut edits {
                        ensure!(edit.property == document::Field::Effects, "此路径仅支持修改组合效果");
                        ensure!(if edit.object.is_empty() {
                            d.order_version == v["orderVersion"].as_u64().unwrap_or(0)
                        } else { edit.object == id }, "组合已改变，请重新读取");
                        edit.object = id.into();
                    }
                    d.set(if human { "用户" } else { "Agent" }, &edits)?;
                    return Ok(state(d));
                }
                let id = node
                    .get("id")
                    .and_then(Value::as_str)
                    .context("写入路径必须定位到具体对象")?;
                let shape = d.shape(id)?;
                ensure!(
                    node["paragraphIndex"].is_null() || !node["runIndex"].is_null(),
                    "修改整个段落选区请用 replace"
                );
                for e in &mut edits {
                    if let (Some(paragraph), Some(run)) =
                        (node["paragraphIndex"].as_u64(), node["runIndex"].as_u64())
                    {
                        ensure!(
                            e.property == document::Field::Text,
                            "文字区间当前支持修改 text"
                        );
                        e.property = if (paragraph, run) == (0, 0)
                            && shape.paragraphs.is_empty()
                            && shape
                                .plain_flow
                                .as_ref()
                                .is_some_and(|p| p.runs.first().is_some_and(|run| run.editable))
                        {
                            document::Field::Text
                        } else {
                            document::Field::RunText {
                                paragraph: paragraph as usize,
                                run: run as usize,
                            }
                        };
                    }
                    ensure!(
                        !e.object.is_empty()
                            || d.order_version == v["orderVersion"].as_u64().unwrap_or(0),
                        "页面已移动，请重新读取并提供稳定对象 ID 或页序版本"
                    );
                    ensure!(
                        e.object.is_empty() || e.object == id,
                        "路径对应的对象已改变"
                    );
                    e.object = id.into();
                }
            }
            d.set(if human { "用户" } else { "Agent" }, &edits)?;
        }
        Some("findText") => {
            let hits = d.find_text(serde_json::from_value(v["query"].clone())?)?;
            return Ok(json!({"rev":d.rev, "hits":hits}));
        }
        Some("findEdit" | "replaceText") => {
            let (scope, edit) = if v["op"] == "replaceText" {
                ensure!(human, "仅编辑器可以按查找位置替换");
                let query: draft::EditorFind = serde_json::from_value(v["query"].clone())?;
                let target = if v["all"] == true {
                    None
                } else {
                    Some(serde_json::from_value(v["target"].clone())?)
                };
                let edit = FindEdit {
                    find: query.find.clone(),
                    whole_word: false,
                    regex: false,
                    replace: Some(v["replace"].as_str().context("缺少替换文字")?.into()),
                    style: Default::default(),
                };
                (FindScope::Editor { query, target }, edit)
            } else {
                (
                    find_scope(d, v["path"].as_str(), v["object"].as_str())?,
                    serde_json::from_value(v["edit"].clone())?,
                )
            };
            let count = d.find_edit(
                scope,
                v["version"].as_u64().context("缺少草稿版本")?,
                edit,
                if human { "用户" } else { "Agent" },
            )?;
            let mut current = state(d);
            current["matches"] = json!(count);
            return Ok(current);
        }
        Some("setRun") => {
            let stable = v["object"].as_str();
            let (id, target) = if let Some(path) = v["path"].as_str() {
                let run = get_path(d, path)?;
                let id = run["id"].as_str().context("需要文字区间路径")?.to_owned();
                if let Some(expected) = stable {
                    ensure!(
                        id == expected,
                        "路径对应的对象已改变（指定 {expected}，当前 {id}）。请用 query slide 和表格或对象选择器重新定位"
                    );
                } else {
                    ensure!(
                        d.order_version == v["orderVersion"].as_u64().unwrap_or(0),
                        "页序已更改（提交 {}，当前 {}）。请用 query slide 重新定位，并传 --object 或 get / 的 orderVersion",
                        v["orderVersion"].as_u64().unwrap_or(0),
                        d.order_version
                    );
                }
                let target = [
                    run["paragraphIndex"].as_u64().context("缺少段落路径")? as usize,
                    run["runIndex"].as_u64().context("缺少文字区间路径")? as usize,
                ];
                (id, target)
            } else {
                (
                    stable.context("缺少对象 ID")?.into(),
                    serde_json::from_value(v["target"].clone())?,
                )
            };
            d.edit_run(
                &id,
                target,
                v["version"].as_u64().context("缺少文字区间版本")?,
                serde_json::from_value(v["style"].clone())?,
                v["text"].as_str(),
                if human { "用户" } else { "Agent" },
            )?;
        }
        Some(
            op @ ("setMarkerSize"
            | "setMarkerChoice"
            | "setParagraphIndent"
            | "setParagraphSpacing"
            | "setParagraphAlign"
            | "setParagraphDirection"),
        ) => {
            let (id, paragraph) = if let Some(path) = v["path"].as_str() {
                let node = get_path(d, path)?;
                ensure!(node["runIndex"].is_null(), "请选择段落");
                let id = node["id"].as_str().context("缺少对象")?;
                if let Some(expected) = v["object"].as_str() {
                    ensure!(
                        id == expected,
                        "路径对应的对象已改变（指定 {expected}，当前 {id}）。请用 query slide 和表格或对象选择器重新定位"
                    );
                } else {
                    ensure!(
                        d.order_version == v["orderVersion"].as_u64().unwrap_or(0),
                        "页序已更改（提交 {}，当前 {}）。请用 query slide 重新定位，并传 --object 或 get / 的 orderVersion",
                        v["orderVersion"].as_u64().unwrap_or(0),
                        d.order_version
                    );
                }
                (
                    id.to_owned(),
                    node["paragraphIndex"].as_u64().context("请选择段落")?,
                )
            } else {
                ensure!(human, "CLI 请使用段落路径");
                (
                    v["object"].as_str().context("缺少对象")?.to_owned(),
                    v["paragraph"].as_u64().context("缺少段落")?,
                )
            };
            let index = usize::try_from(paragraph)?;
            let version = v["version"].as_u64().context("缺少段落版本")?;
            let actor = if human { "用户" } else { "Agent" };
            if op == "setMarkerSize" {
                let size =
                    document::MarkerSize::parse(v["size"].as_str().context("缺少项目符号字号")?)?;
                d.format_marker_size(&id, index, version, size, actor)?;
            } else if op == "setMarkerChoice" {
                let choice = document::MarkerChoice::parse(
                    v["choice"].as_str().context("缺少项目符号类型")?,
                )?;
                d.set_marker_choice(&id, index, version, choice, actor)?;
            } else if op == "setParagraphIndent" {
                let indent = document::ParagraphIndent::parse(
                    v["indent"].as_str().context("缺少段落缩进")?,
                )?;
                d.set_paragraph_indent(&id, index, version, indent, actor)?;
            } else if op == "setParagraphSpacing" {
                let spacing = document::ParagraphSpacing::parse(
                    v["spacing"].as_str().context("缺少段落间距")?,
                )?;
                d.set_paragraph_spacing(&id, index, version, spacing, actor)?;
            } else if op == "setParagraphAlign" {
                let align =
                    document::ParagraphAlign::parse(v["align"].as_str().context("缺少段落对齐")?)?;
                d.set_paragraph_format(&id, index, version, Some(align), None, actor)?;
            } else {
                let rtl = match v["direction"].as_str() {
                    Some("rtl") => true,
                    Some("ltr") => false,
                    _ => bail!("段落方向应为 ltr 或 rtl"),
                };
                d.set_paragraph_format(&id, index, version, None, Some(rtl), actor)?;
            }
        }
        Some(op @ ("setParagraphBatch" | "formatTableText")) => {
            ensure!(human, "仅编辑器可以批量设置段落");
            let id = v["object"].as_str().context("缺少对象")?;
            let value = v["value"].as_str().unwrap_or_default();
            let parse_paragraph = || -> Result<ParagraphEdit> { Ok(match v["field"].as_str() {
                Some("marker") => ParagraphEdit::Marker(document::MarkerChoice::parse(value)?),
                Some("align") => ParagraphEdit::Format(Some(document::ParagraphAlign::parse(value)?), None),
                Some("spacing") => ParagraphEdit::Spacing(document::ParagraphSpacing::parse(value)?),
                Some("indent") => ParagraphEdit::Indent(document::ParagraphIndent::parse(value)?),
                Some("shiftIndent") => ParagraphEdit::ShiftIndent(match value {
                    "increase" => 228_600,
                    "decrease" => -228_600,
                    _ => bail!("缩进操作无效"),
                }),
                _ => bail!("未知的段落格式"),
            }) };
            if op == "formatTableText" {
                d.format_table_text(
                    id, v["version"].as_u64().context("缺少文稿版本")?,
                    serde_json::from_value(v["area"].clone())?,
                    serde_json::from_value(v["style"].clone())?,
                    if v["field"].is_null() { None } else { Some(parse_paragraph()?) },
                )?;
            } else {
                let targets = serde_json::from_value::<Vec<(usize, u64)>>(v["paragraphs"].clone())?;
                d.edit_paragraphs(id, &targets, parse_paragraph()?, "用户", false)?;
            }
        }
        Some(op @ ("replace" | "insertRun" | "formatRange")) => {
            let node = get_path(d, v["path"].as_str().context("缺少形状或段落路径")?)?;
            let id = node["id"].as_str().context("需要形状或段落路径")?;
            ensure!(node["runIndex"].is_null(), "需要形状或段落路径");
            if let Some(expected) = v["object"].as_str() {
                ensure!(
                    id == expected,
                    "路径对应的对象已改变（指定 {expected}，当前 {id}）。请用 query slide 和表格或对象选择器重新定位"
                );
            } else {
                ensure!(
                    d.order_version == v["orderVersion"].as_u64().unwrap_or(0),
                    "页序已更改（提交 {}，当前 {}）。请用 query slide 重新定位，并传 --object 或 get / 的 orderVersion",
                    v["orderVersion"].as_u64().unwrap_or(0),
                    d.order_version
                );
            }
            let version = v["version"].as_u64().context("缺少文字版本")?;
            let actor = if human { "用户" } else { "Agent" };
            let paragraph = node["paragraphIndex"].as_u64().map(|value| value as usize);
            if op == "insertRun" {
                let anchor = serde_json::from_value(v["anchor"].clone())?;
                let text = v["text"].as_str().context("缺少编辑文字")?;
                d.insert_matching_run(id, paragraph, version, &anchor, text, actor)?;
            } else {
                let start = usize::try_from(v["start"].as_u64().context("缺少选区起点")?)?;
                let end = usize::try_from(v["end"].as_u64().context("缺少选区终点")?)?;
                if op == "formatRange" {
                    let style = serde_json::from_value(v["style"].clone())?;
                    d.format_range(id, paragraph, start..end, version, style, actor)?;
                } else if let Some(paragraph) = paragraph {
                    let text = v["text"].as_str().context("缺少编辑文字")?;
                    d.replace_range(id, paragraph, start..end, version, text, actor)?;
                } else {
                    let text = v["text"].as_str().context("缺少编辑文字")?;
                    d.replace_text_flow(id, start..end, version, text, actor)?;
                }
            }
        }
        Some("undo") | Some("redo") => {
            d.undo(v["id"].as_u64().context("缺少批次编号")?, v["op"] == "redo")?
        }
        Some("autoFitTargets") => {
            ensure!(human, "保存原件需要用户点击保存");
            return Ok(json!({
                "rev": d.rev,
                "objects": d.auto_fit_targets().into_keys().collect::<Vec<_>>(),
                "latest": (v["version"].as_u64() != Some(d.rev)).then(|| state(d)),
            }));
        }
        Some("save") => {
            ensure!(human, "保存原件需要用户点击保存");
            if let Some(scales) = v.get("autoFitScales") {
                ensure!(
                    v["version"].as_u64() == Some(d.rev),
                    "草稿已更新，请重新保存"
                );
                d.save_with_auto_fit(&serde_json::from_value(scales.clone())?)?;
            } else {
                d.save()?;
            }
        }
        Some("resizeDeck") => {
            ensure!(human, "页面设置需要用户操作");
            d.resize_deck(
                v["version"].as_u64().context("缺少草稿版本")?,
                v["width"].as_f64().context("缺少页面宽度")?,
                v["height"].as_f64().context("缺少页面高度")?,
                v["scale"].as_bool().unwrap_or(true),
                "用户",
            )?;
        }
        Some("saveCopy") => {
            ensure!(human, "另存演示文稿需要用户确认");
            ensure!(
                v["version"].as_u64() == Some(d.rev),
                "草稿已更新，请重新另存"
            );
            let path = Path::new(v["path"].as_str().context("缺少另存路径")?);
            d.save_copy(path, &serde_json::from_value(v["autoFitScales"].clone())?)?;
        }
        _ => bail!("未知操作"),
    }
    Ok(finish(d))
}

fn with_media_duration(draft: &Draft, mut value: Value) -> Value {
    if value["media"].is_object()
        && let Some(clip) = value["id"]
            .as_str()
            .and_then(|id| draft.shape(id).ok())
            .and_then(|shape| shape.media.as_ref())
    {
        let duration = draft.media_duration(clip);
        value["media"]["durationMs"] = json!(duration);
        value["media"]["trimEndMs"] =
            json!(duration.and_then(|length| length.checked_sub(clip.playback.trim_from_end_ms)));
    }
    value
}
fn opt<'a>(args: &'a [String], key: &str) -> Option<&'a str> {
    args.windows(2).find(|w| w[0] == key).map(|w| w[1].as_str())
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum InsertionPlacement {
    Order(String),
    Before(String),
    After(String),
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaUpload {
    format: document::MediaFormat,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    frame: [Option<f64>; 4],
    #[serde(default)]
    poster_length: usize,
    #[serde(default)]
    placement: Option<InsertionPlacement>,
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaReplacement {
    format: document::MediaFormat,
    version: u64,
    object: Option<String>,
    path: Option<String>,
    order_version: Option<u64>,
}

#[derive(serde::Deserialize)]
struct TemplatePictureUpload {
    target: String,
    version: u64,
    appearance: document::TemplateAppearanceEdit,
    part: Option<String>,
    #[serde(rename = "orderVersion")]
    order_version: Option<u64>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct BulletImageUpload {
    path: Option<String>,
    object: Option<String>,
    order_version: Option<u64>,
    paragraph: Option<usize>,
    version: u64,
}

#[derive(serde::Deserialize)]
struct CellPictureUpload {
    path: Option<String>,
    object: Option<String>,
    version: u64,
    row: usize,
    col: usize,
    rows: Option<usize>,
    cols: Option<usize>,
}

fn table_target(draft: &Draft, path: Option<&str>, object: Option<&str>) -> Result<String> {
    let Some(path) = path else {
        return Ok(object.context("缺少表格 ID")?.to_owned());
    };
    let value = get_path(draft, path)?;
    let id = value["id"].as_str().context("需要表格路径")?;
    ensure!(
        object.is_none_or(|stable| stable == id),
        "路径对应的表格已改变"
    );
    Ok(id.to_owned())
}

const MEDIA_UPLOAD_HEADER_LIMIT: usize = 64 * 1024;

fn read_upload<T: serde::de::DeserializeOwned>(
    reader: &mut dyn Read,
    limit: usize,
) -> Result<(T, Vec<u8>)> {
    let mut body = Vec::new();
    let max = MEDIA_UPLOAD_HEADER_LIMIT + limit;
    reader.take(max as u64 + 1).read_to_end(&mut body)?;
    ensure!(body.len() <= max, "上传请求过大");
    let header = body
        .iter()
        .take(MEDIA_UPLOAD_HEADER_LIMIT)
        .position(|&byte| byte == b'\n')
        .context("缺少上传信息")?;
    let upload = serde_json::from_slice(&body[..header])?;
    body.drain(..=header);
    ensure!(body.len() <= limit, "上传请求过大");
    Ok((upload, body))
}

fn local_media_format(path: &str) -> Result<document::MediaFormat> {
    Path::new(path)
        .extension()
        .and_then(|extension| extension.to_str())
        .and_then(document::MediaFormat::parse_extension)
        .context("请选择本机 MP4、M4V、MOV、WebM、3GP、3G2 视频或 WAV、M4A、AAC、MP3、AIFF 音频")
}

impl InsertionPlacement {
    fn resolve(&self, d: &Draft, page: usize, version: u64) -> Result<StackOrder> {
        ensure!(version == d.rev, "草稿已更改，请重新读取");
        let (path, after) = match self {
            Self::Order(order) => return order.parse(),
            Self::Before(path) => (path, false),
            Self::After(path) => (path, true),
        };
        let (slide, tail) = path
            .strip_prefix('/')
            .and_then(|p| p.split_once('/'))
            .context("需要幻灯片上相邻对象的完整路径")?;
        ensure!(indexed(slide, "slide")? == page, "相邻对象必须在同一页");
        ensure!(
            [
                "shape[", "picture[", "table[", "group[", "chart[", "audio[", "video["
            ]
            .iter()
            .any(|kind| tail.starts_with(kind))
                && !tail.contains("]/"),
            "需要同层的完整对象路径"
        );
        let object = get_path(d, path)?;
        let id = object["id"]
            .as_u64()
            .and_then(|id| u32::try_from(id).ok())
            .or_else(|| object["id"].as_str().and_then(document::object_number))
            .context("找不到相邻对象 ID")?;
        let roots = d.deck.slides[page].visible_grouping().roots;
        let index = roots
            .iter()
            .position(|&root| root == id)
            .context("相邻对象必须位于幻灯片顶层")?;
        Ok(StackOrder::Position(index as i64 + 1 + i64::from(after)))
    }
}

fn request_stack_order(
    d: &Draft,
    page: usize,
    version: u64,
    request: &Value,
) -> Result<Option<StackOrder>> {
    let placement: Option<InsertionPlacement> =
        serde_json::from_value(request["placement"].clone())?;
    placement
        .map(|order| order.resolve(d, page, version))
        .transpose()
}

fn is_stack_property(key: &str) -> bool {
    matches!(key, "zorder" | "z-order" | "order")
}

fn parse_text_insets(value: &str) -> Result<[Option<i32>; 4]> {
    let edges: Vec<_> = value.split(',').map(str::trim).collect();
    let [left, top, right, bottom] = edges.as_slice() else {
        bail!("文字边距需要按左、上、右、下输入四项");
    };
    Ok([
        parse_text_inset(left)?,
        parse_text_inset(top)?,
        parse_text_inset(right)?,
        parse_text_inset(bottom)?,
    ])
}

fn parse_text_inset(side: &str) -> Result<Option<i32>> {
    if side.trim() == "inherit" {
        return Ok(None);
    }
    let value = (length_px(side.trim())? * 9525.).round();
    ensure!(
        (i32::MIN as f64..=i32::MAX as f64).contains(&value),
        "文字边距超出范围"
    );
    Ok(Some(value as i32))
}

fn object_properties(args: &[String]) -> impl Iterator<Item = &str> {
    args.windows(2)
        .filter(|pair| pair[0] == "--prop")
        .map(|pair| pair[1].as_str())
        .filter(|value| {
            !value
                .split_once('=')
                .is_some_and(|(key, _)| is_stack_property(key))
        })
}

fn relative_placement(args: &[String]) -> Result<Option<InsertionPlacement>> {
    let mut placement = None;
    for (index, flag) in args.iter().enumerate() {
        let make = match flag.as_str() {
            "--before" => InsertionPlacement::Before,
            "--after" => InsertionPlacement::After,
            _ => continue,
        };
        let path = args
            .get(index + 1)
            .filter(|path| path.starts_with('/') || path.starts_with("find:"))
            .context("需要相邻对象的完整路径或 find:文字")?;
        ensure!(
            placement.replace(make(path.clone())).is_none(),
            "请只指定一个插入层级"
        );
    }
    Ok(placement)
}

fn insertion_order(args: &[String]) -> Result<Option<InsertionPlacement>> {
    let mut placement = relative_placement(args)?;
    let order = opt(args, "--index")
        .map(|raw| -> Result<_> {
            let index = raw.parse::<i64>()?;
            ensure!(index >= 0, "--index 从 0 开始");
            Ok(index
                .checked_add(1)
                .context("插入位置超出范围")?
                .to_string())
        })
        .transpose()?;
    if let Some(order) = order {
        ensure!(
            placement
                .replace(InsertionPlacement::Order(order))
                .is_none(),
            "请只指定一个插入层级"
        );
    }
    for pair in args.windows(2).filter(|pair| pair[0] == "--prop") {
        if let Some((key, value)) = pair[1].split_once('=')
            && is_stack_property(key)
        {
            value.parse::<StackOrder>()?;
            ensure!(
                placement
                    .replace(InsertionPlacement::Order(value.to_owned()))
                    .is_none(),
                "请只指定一个插入层级"
            );
        }
    }
    Ok(placement)
}
fn picture_appearance_property(
    props: &mut serde_json::Map<String, Value>,
    key: &str,
    value: &str,
) -> Result<bool> {
    let (name, value) = match key.to_ascii_lowercase().as_str() {
        "pictureopacity" => (
            "image_opacity",
            json!((parse_opacity(value)? * 100000.).round() as u32),
        ),
        "pictureinset" => ("stretch_inset", json!(parse_crop_percent(value)?)),
        "picturegrayscale" => ("grayscale", json!(value.parse::<bool>()?)),
        "picturebilevel" if value.eq_ignore_ascii_case("none") => ("clear_bilevel", json!(true)),
        "picturebilevel" => (
            "bilevel_threshold",
            json!((parse_opacity(value)? * 100000.).round() as u32),
        ),
        "pictureduotone" if value.eq_ignore_ascii_case("none") => ("clear_duotone", json!(true)),
        "pictureduotone" => ("duotone", json!(duotone_colors(value)?)),
        "picturebrightness" | "picturecontrast" => {
            let amount: f64 = value.trim().trim_end_matches('%').parse()?;
            ensure!(
                (-100. ..=100.).contains(&amount),
                "图片亮度和对比度须在 -100% 到 100% 之间"
            );
            let field = if key.eq_ignore_ascii_case("picturebrightness") {
                "brightness"
            } else {
                "contrast"
            };
            (field, json!((amount * 1000.).round() as i32))
        }
        _ => return Ok(false),
    };
    ensure!(
        props.insert(name.into(), value).is_none(),
        "图片外观属性重复"
    );
    Ok(true)
}

fn duotone_colors(value: &str) -> Result<[String; 2]> {
    let (dark, light) = value.split_once(',').context("双色效果格式为 暗色,亮色")?;
    let color = |value: &str| pptx::theme::color(value.trim()).context("双色效果颜色须为六位 RGB");
    Ok([color(dark)?, color(light)?])
}

fn parse_template_geometry(args: &[String]) -> Result<Value> {
    let mut bounds = [None; 5];
    let mut flips = [None; 2];
    let mut reset = false;
    let mut crop = None;
    let mut picture_appearance = serde_json::Map::new();
    for prop in args.windows(2).filter(|pair| pair[0] == "--prop") {
        let (key, value) = prop[1]
            .split_once('=')
            .context("占位符属性应为 --prop 名称=值")?;
        if picture_appearance_property(&mut picture_appearance, key, value)? {
            continue;
        }
        let axis = match key.to_ascii_lowercase().as_str() {
            "x" | "left" => 0,
            "y" | "top" => 1,
            "width" | "w" => 2,
            "height" | "h" => 3,
            "rotation" => 4,
            "fliph" | "flipv" => {
                let index = usize::from(key.eq_ignore_ascii_case("flipV"));
                ensure!(
                    flips[index].replace(value.parse::<bool>()?).is_none(),
                    "翻转属性重复"
                );
                continue;
            }
            "crop" => {
                ensure!(
                    crop.replace(parse_crop_percent(value)?).is_none(),
                    "裁切属性重复"
                );
                continue;
            }
            "resetframe" => {
                ensure!(
                    !reset && value == "true",
                    "恢复继承位置请用 resetFrame=true"
                );
                reset = true;
                continue;
            }
            _ => bail!("不支持的模板占位符属性 {key}"),
        };
        let number = if axis == 4 {
            value.trim_end_matches("deg").parse()?
        } else {
            length_px(value)?
        };
        ensure!(number.is_finite(), "占位符坐标或角度须为有限数值");
        ensure!(bounds[axis].replace(number).is_none(), "占位符属性重复");
    }
    let has_frame = bounds.iter().any(Option::is_some);
    ensure!(
        reset
            != (has_frame
                || flips.iter().any(Option::is_some)
                || crop.is_some()
                || !picture_appearance.is_empty()),
        "请单独提交占位符位置修改或恢复继承"
    );
    Ok(json!({
        "bounds": has_frame.then_some(bounds),
        "flips": flips,
        "crop": crop,
        "pictureAppearance": (!picture_appearance.is_empty()).then_some(picture_appearance),
    }))
}
fn parse_chart_request(args: &[String]) -> Result<pptx::chart::ChartRequest> {
    let mut chart = pptx::chart::ChartRequest::default();
    let mut combination = false;
    let mut dual_axis = false;
    let mut secondary = serde_json::Map::new();
    let mut seen = std::collections::BTreeSet::new();
    let chart_type = object_properties(args)
        .filter_map(|prop| prop.split_once('='))
        .find_map(|(key, value)| {
            matches!(key, "type" | "chartType").then(|| value.to_ascii_lowercase())
        });
    let waterfall = matches!(chart_type.as_deref(), Some("waterfall" | "wf"));
    let category_points = waterfall || chart_type.as_deref() == Some("pareto");
    let chart_ex_fill = matches!(
        chart_type.as_deref(),
        Some("treemap" | "sunburst" | "histogram" | "pareto" | "boxwhisker" | "box")
    );
    for prop in object_properties(args) {
        let (key, value) = prop.split_once('=').context("需要 属性=值")?;
        let key = match key {
            "type" | "chartType" => "chartType",
            "plotVisOnly" | "plotvisonly" | "plotVisibleOnly" | "plotvisibleonly" => {
                "plotVisibleOnly"
            }
            "x" | "left" => "x",
            "y" | "top" => "y",
            "w" | "width" => "width",
            "h" | "height" => "height",
            "min" | "axisMin" => "axisMin",
            "max" | "axisMax" => "axisMax",
            "gapWidth" | "gapwidth" => "gapWidth",
            "gridlines" | "majorGridlines" => "gridlines",
            key => key,
        };
        ensure!(seen.insert(key), "图表属性 {key} 重复");
        if pptx::chart::style::text::title_font_property(&mut chart.title_options, key, value)? {
            continue;
        }
        if pptx::chart::style::layout::title_cli(&mut chart.title_options, key, value)? {
            continue;
        }
        if pptx::chart::style::text_effects::cli_property(&mut chart.title_options, key, value) {
            continue;
        }
        if pptx::chart::style::series_shadows::cli_property(
            &mut chart.series_shadow_options,
            key,
            value,
        )? {
            continue;
        }
        if pptx::chart::style::secondary::cli_property(&mut secondary, key, value)? {
            continue;
        }
        if pptx::chart::style::labels::cli_property(&mut chart.label_options, key, value)? {
            continue;
        }
        if pptx::chart::style::axes::cli_property(&mut chart.axis_options, key, value)? {
            continue;
        }
        if pptx::chart::style::bar_3d::cli_property(&mut chart.bar_3d_options, key, value)? {
            continue;
        }
        let gridline_options = if key.starts_with(['x', 'X']) {
            &mut chart.axis_options
        } else {
            &mut chart.gridline_options
        };
        if pptx::chart::style::gridlines::cli_property(gridline_options, key, value)? {
            continue;
        }
        if chart_ex_fill && key.eq_ignore_ascii_case("fill") {
            pptx::chart::style::insert_series_fill(
                &mut chart.series_fill_edits,
                "0".into(),
                value,
            )?;
            continue;
        }
        if pptx::chart::hierarchy_cli(&mut chart.hierarchy_options, key, value)?
            || pptx::chart::waterfall_cli(&mut chart.waterfall_options, key, value)?
            || pptx::chart::statistical_cli(&mut chart.statistical_options, key, value)?
            || pptx::chart::box_whisker_cli(&mut chart.box_whisker_options, key, value)?
            || pptx::chart::funnel_cli(&mut chart.funnel_options, key, value)?
            || pptx::chart::style::radial::cli_property(&mut chart.radial_options, key, value)?
        {
            continue;
        }
        if let Some(slot) = pptx::chart::style::series_fill_slot(key)? {
            pptx::chart::style::insert_series_fill(&mut chart.series_fill_edits, slot, value)?;
            continue;
        }
        if pptx::chart::style::series_border_property(&mut chart.series_border_options, key, value)?
        {
            continue;
        }
        if pptx::chart::style::line_cli_property(&mut chart.line_options, key, value)? {
            continue;
        }
        if pptx::chart::style::bubble_cli_property(&mut chart.bubble_options, key, value)? {
            continue;
        }
        if pptx::chart::style::error_bars::cli(&mut chart.error_bar_options, key, value)? {
            continue;
        }
        if pptx::chart::style::trendlines::cli(&mut chart.trendline_options, key, value)? {
            continue;
        }
        if pptx::chart::style::reference_lines::cli(&mut chart.reference_options, key, value)? {
            continue;
        }
        if pptx::chart::style::color_rule::cli(&mut chart.color_rule_options, key, value)? {
            continue;
        }
        if pptx::chart::style::data_table::cli(&mut chart.data_table_options, key, value)? {
            continue;
        }
        if pptx::chart::style::bar_points::cli_property(&mut chart.bar_point_options, key, value)? {
            continue;
        }
        if pptx::chart::style::up_down::cli_property(&mut chart.up_down_options, key, value)? {
            continue;
        }
        if category_points
            && key == "data"
            && let Some((name, points)) = value.split_once(':')
            && points.contains(':')
        {
            let (categories, numbers): (Vec<_>, Vec<_>) = points
                .split(',')
                .map(|point| {
                    let (category, number) =
                        point.rsplit_once(':').context("图表数据需要 类别:数值")?;
                    ensure!(!category.trim().is_empty(), "图表类别名称不能为空");
                    Ok((category.to_owned(), number))
                })
                .collect::<Result<Vec<_>>>()?
                .into_iter()
                .unzip();
            ensure!(
                chart.data.categories.replace(categories).is_none(),
                "图表类别重复"
            );
            chart
                .data
                .property("data", &format!("{name}:{}", numbers.join(",")))?;
            continue;
        }
        if chart.data.property(key, value)? {
            continue;
        }
        let number = || -> Result<f64> {
            let n: f64 = value.parse()?;
            ensure!(n.is_finite(), "图表数值须为有限数值");
            Ok(n)
        };
        match key {
            "chartType" => {
                let lower = value.to_ascii_lowercase();
                dual_axis = lower == "columnlinesecondary";
                combination = dual_axis || lower == "columnline";
                let kind = match lower.as_str() {
                    "column3d" | "3dcolumn" | "bar3d" | "3dbar" => {
                        chart.bar_3d = true;
                        if lower.contains("column") {
                            "column"
                        } else {
                            "bar"
                        }
                    }
                    "columnstacked3d" | "3dstackedcolumn" | "barstacked3d" | "3dstackedbar" => {
                        chart.bar_3d = true;
                        if lower.contains("column") {
                            "columnStacked"
                        } else {
                            "barStacked"
                        }
                    }
                    "columnpercentstacked3d"
                    | "3dpercentstackedcolumn"
                    | "barpercentstacked3d"
                    | "3dpercentstackedbar" => {
                        chart.bar_3d = true;
                        if lower.contains("column") {
                            "columnPercentStacked"
                        } else {
                            "barPercentStacked"
                        }
                    }
                    "area3d" | "3darea" => {
                        chart.area_3d = true;
                        "area"
                    }
                    "areastacked3d" | "3dstackedarea" => {
                        chart.area_3d = true;
                        "areaStacked"
                    }
                    "areapercentstacked3d" | "3dpercentstackedarea" => {
                        chart.area_3d = true;
                        "areaPercentStacked"
                    }
                    "line3d" | "3dline" => {
                        chart.line_3d = true;
                        "line"
                    }
                    "pie3d" => {
                        chart.pie_3d = true;
                        "pie"
                    }
                    "waterfall" | "wf" => "waterfall",
                    "boxwhisker" | "box" => "boxWhisker",
                    "pieofpie" | "barofpie" => {
                        chart.split_pie = Some(if lower == "pieofpie" {
                            document::ChartSplitPieKind::PieOfPie
                        } else {
                            document::ChartSplitPieKind::BarOfPie
                        });
                        "pie"
                    }
                    "columnline" | "columnlinesecondary" => "column",
                    "columnstacked" => "columnStacked",
                    "columnpercentstacked" => "columnPercentStacked",
                    "barstacked" => "barStacked",
                    "barpercentstacked" => "barPercentStacked",
                    "linestacked" => "lineStacked",
                    "linepercentstacked" => "linePercentStacked",
                    "areastacked" => "areaStacked",
                    "areapercentstacked" => "areaPercentStacked",
                    "stock" | "ohlc" | "hlc" | "vohlc" | "vhlc" => "stock",
                    "radarmarker" => "radarMarker",
                    "radarfilled" => "radarFilled",
                    other => other,
                };
                chart.kind = serde_json::from_value(json!(kind)).context("暂未支持此图表类型")?;
                chart.stock_high_low_close = matches!(lower.as_str(), "hlc" | "vhlc");
                chart.stock_volume = matches!(lower.as_str(), "vhlc" | "vohlc");
            }
            "columnCount" => chart.column_count = Some(value.parse::<usize>()?),
            "secondarySeries" => {
                chart.secondary_series = Some(
                    value
                        .split(',')
                        .map(|item| item.trim().parse::<usize>())
                        .collect::<std::result::Result<Vec<_>, _>>()?,
                );
            }
            "title" => chart.title = value.into(),
            "titleOverlay" | "titleoverlay" | "title.overlay" => {
                chart.title_overlay = value.parse()?
            }
            "scatterStyle" => chart.scatter_style = Some(value.into()),
            "name" => chart.name = Some(value.into()),
            "placeholder" => chart.placeholder = Some(value.into()),
            "colors" => chart.colors = value.split(',').map(|v| v.trim().to_owned()).collect(),
            "legend" => chart.legend = Some(value.to_ascii_lowercase()),
            "legendFont" | "legendfont" | "legend.font" => {
                chart.legend_font = Some(pptx::chart::style::typography::from_cli(value)?);
            }
            "legendOverlay" | "legend.overlay" => chart.legend_overlay = value.parse()?,
            "legendLayout" => chart.legend_layout = pptx::chart::style::layout::from_cli(value)?,
            "plotLayout" => chart.plot_layout = pptx::chart::style::layout::from_cli(value)?,
            "plotVisibleOnly" => chart.plot_visible_only = Some(value.parse()?),
            "plotFill" | "plotAreaFill" => {
                chart.plot_fill = pptx::chart::style::chart_fill_from_cli(value)?
            }
            "chartFill" | "chartAreaFill" => {
                chart.chart_fill = pptx::chart::style::chart_fill_from_cli(value)?
            }
            "roundedCorners" | "roundedcorners" => chart.rounded_corners = value.parse()?,
            "serLines" | "serlines" | "seriesLines" | "serieslines" | "seriesLineStroke"
            | "serLineStroke" => {
                pptx::chart::style::cli_property(&mut chart.series_line_options, key, value)?;
            }
            "dropLines" | "hiLowLines" => {
                let index = usize::from(key == "hiLowLines");
                chart.line_guides[index] = Some(pptx::chart::style::line_guide_enabled(value)?);
            }
            "dropLineStroke" | "hiLowLineStroke" => {
                chart.line_guide_strokes[usize::from(key == "hiLowLineStroke")] =
                    Some(value.to_owned());
            }
            "plotBorder" | "plotborder" | "plotarea.border" => {
                chart.plot_border = Some(pptx::chart::style::border_from_cli(value)?);
            }
            "chartBorder" | "chartborder" | "chartarea.border" | "chartArea.border" => {
                chart.chart_border = Some(pptx::chart::style::border_from_cli(value)?);
            }
            "hiddenLegendEntries" => {
                chart.hidden_legend_entries = pptx::chart::style::legend_entries_from_cli(value)?;
            }
            "gridlines" | "minorGridlines" => {
                let enabled = Some(match value {
                    "true" => true,
                    "none" | "false" => false,
                    _ => bail!("网格线属性需要 true 或 false"),
                });
                if key == "minorGridlines" {
                    chart.minor_gridlines = enabled;
                } else {
                    chart.gridlines = enabled;
                }
            }
            "gapWidth" => chart.gap_width = Some(value.parse()?),
            "overlap" => chart.overlap = (value != "auto").then(|| value.parse()).transpose()?,
            "axisMin" => chart.axis[0] = Some(number()?),
            "axisMax" => chart.axis[1] = Some(number()?),
            "majorUnit" => chart.major_unit = Some(number()?),
            "minorUnit" => chart.minor_unit = Some(number()?),
            "x" | "y" | "width" | "height" => {
                let axis = ["x", "y", "width", "height"]
                    .iter()
                    .position(|name| *name == key)
                    .unwrap();
                ensure!(
                    chart.frame[axis].replace(length_px(value)?).is_none(),
                    "图表位置重复"
                );
            }
            "anchor" => {
                ensure!(chart.frame.iter().all(Option::is_none), "图表位置重复");
                let frame = value
                    .split(',')
                    .map(|value| length_px(value.trim()).map(Some))
                    .collect::<Result<Vec<_>>>()?;
                chart.frame = frame
                    .try_into()
                    .map_err(|_| anyhow::anyhow!("anchor 需要 x、y、宽、高"))?;
            }
            _ => bail!("暂未支持图表属性 {key}"),
        }
    }
    if combination {
        chart.column_count.get_or_insert(1);
    } else {
        ensure!(
            chart.column_count.is_none(),
            "columnCount 适用于柱形＋折线组合图"
        );
    }
    if dual_axis || !secondary.is_empty() {
        chart.secondary_axis = Some(secondary);
    }
    Ok(chart)
}

fn parse_run_properties<'a>(
    props: impl Iterator<Item = &'a str>,
) -> Result<(serde_json::Map<String, Value>, Option<&'a str>)> {
    let mut style = serde_json::Map::new();
    let mut text = None;
    for prop in props {
        let (key, value) = prop.split_once('=').context("属性需要 名称=值")?;
        if key.eq_ignore_ascii_case("textOutline")
            && !matches!(value.trim().to_ascii_lowercase().as_str(), "none" | "false")
        {
            let (width, color) = value.split_once(':').context("文字描边请输入 线宽:颜色")?;
            ensure!(
                style
                    .insert("outline_width".into(), json!(outline_width(width)?))
                    .is_none()
                    && style.insert("outline_color".into(), json!(color)).is_none(),
                "文字描边属性重复"
            );
            continue;
        }
        let (key, value) = match key {
            "text" => {
                ensure!(text.replace(value).is_none(), "区间文字重复");
                continue;
            }
            "font" | "font.name" => ("font", json!(value)),
            "color" | "font.color" => ("color", json!(value)),
            "highlight" => ("highlight", json!(value)),
            "size" | "font.size" => {
                let size = value.trim_end_matches("pt").parse::<f64>()?;
                ensure!(size.is_finite(), "字号须为有限数值");
                ("size", json!(size))
            }
            "bold" | "font.bold" => ("bold", json!(value.parse::<bool>()?)),
            "italic" | "font.italic" => ("italic", json!(value.parse::<bool>()?)),
            "underline" => (
                "underline_style",
                json!(match value {
                    "true" => "single",
                    "false" => "none",
                    _ => value,
                }),
            ),
            "strike" | "strikethrough" => ("strike", json!(value)),
            "spacing" | "charSpacing" | "letterSpacing" => {
                let spacing = value.trim_end_matches("pt").parse::<f64>()?;
                ensure!(spacing.is_finite(), "字符间距须为有限数值");
                ("spacing", json!(spacing))
            }
            "baseline" => {
                let percent = match value {
                    "super" => 30.,
                    "sub" => -25.,
                    "none" => 0.,
                    value => value.trim_end_matches('%').parse::<f64>()?,
                };
                ensure!(percent.is_finite(), "基线偏移须为有限数值");
                ("baseline", json!(percent))
            }
            "kern" => ("kern", json!(value.parse::<u32>()?)),
            "superscript" | "subscript" => (
                "baseline",
                json!(match (key, value.parse::<bool>()?) {
                    ("superscript", true) => 30.,
                    ("subscript", true) => -25.,
                    _ => 0.,
                }),
            ),
            key if key.eq_ignore_ascii_case("textOutline") => ("outline_color", json!("none")),
            key if key.eq_ignore_ascii_case("textOutline.color") => ("outline_color", json!(value)),
            key if key.eq_ignore_ascii_case("textOutline.pattern") => {
                ("outline_pattern", json!(parse_pattern(value)?))
            }
            key if key.eq_ignore_ascii_case("textOutline.gradient") => {
                ("outline_gradient", parse_gradient(value)?)
            }
            key if key.eq_ignore_ascii_case("textOutline.width") => {
                ("outline_width", json!(outline_width(value)?))
            }
            key if key.eq_ignore_ascii_case("textOutline.dash") => {
                ("outline_dash", json!(document::LineDash::parse(value)?))
            }
            key if key.eq_ignore_ascii_case("textOutline.compound") => (
                "outline_compound",
                json!(document::LineCompound::parse(value)?),
            ),
            _ => bail!("未知的文字区间属性 {key}"),
        };
        ensure!(
            style.insert(key.into(), value).is_none(),
            "文字区间属性 {key} 重复"
        );
    }
    Ok((style, text))
}

fn parse_find_edit(args: &[String]) -> Result<Option<FindEdit>> {
    let props = args
        .windows(2)
        .filter(|pair| pair[0] == "--prop")
        .map(|pair| pair[1].as_str());
    let mut find = opt(args, "--find");
    let mut replace = opt(args, "--replace");
    let mut regex = None;
    let mut style_props = Vec::new();
    for prop in props {
        match prop.split_once('=') {
            Some(("find", value)) => ensure!(find.replace(value).is_none(), "查找文字重复"),
            Some(("replace", value)) => ensure!(replace.replace(value).is_none(), "替换文字重复"),
            Some(("regex", value)) => {
                ensure!(regex.replace(value.parse()?).is_none(), "正则选项重复")
            }
            _ => style_props.push(prop),
        }
    }
    let regex_flag = args.iter().any(|arg| arg == "--regex");
    let whole_word = args.iter().any(|arg| arg == "--whole-word");
    let Some(find) = find else {
        ensure!(
            replace.is_none() && regex.is_none() && !regex_flag && !whole_word,
            "需要先指定查找文字"
        );
        return Ok(None);
    };
    ensure!(!regex_flag || regex.is_none(), "正则选项重复");
    let (style, text) = parse_run_properties(style_props.into_iter())?;
    ensure!(text.is_none(), "查找替换请使用 --replace");
    Ok(Some(FindEdit {
        find: find.into(),
        regex: regex.unwrap_or(regex_flag),
        whole_word,
        replace: replace.map(str::to_owned),
        style: serde_json::from_value(Value::Object(style))?,
    }))
}

fn outline_width(value: &str) -> Result<u32> {
    let units = (length_px(value.trim())? * 9525.).round();
    ensure!(
        (0. ..=f64::from(document::RunOutline::MAX_WIDTH)).contains(&units),
        "文字描边线宽超出范围"
    );
    Ok(units as u32)
}

fn table_size(value: &str) -> Result<u32> {
    let units = (length_px(value)? * 9525.).round();
    ensure!((1. ..=i32::MAX as f64).contains(&units), "表格行列尺寸越界");
    Ok(units as u32)
}

fn placeholder_fill_property(value: &str) -> Result<Option<document::FillStyle>> {
    if value == "inherit" {
        return Ok(None);
    }
    let color = (value != "none").then(|| format!("#{}", value.trim_start_matches('#')));
    let mut paint = document::Paint {
        color,
        ..Default::default()
    };
    paint.normalize()?;
    Ok(Some(paint.into()))
}

fn shape_style_prop(key: &str, value: &str) -> Result<Option<(usize, &'static str, Value)>> {
    let color = || {
        if value.eq_ignore_ascii_case("none") {
            Value::Null
        } else {
            json!(value)
        }
    };
    let opacity = || -> Result<Value> { Ok(json!(parse_opacity(value)?)) };
    Ok(Some(match key.to_ascii_lowercase().as_str() {
        "fill" | "fillcolor" | "fill.color" => (0, "color", color()),
        "gradient" | "fill.gradient" => (0, "gradient", parse_gradient(value)?),
        "fillpattern" | "fill.pattern" => (0, "pattern", json!(parse_pattern(value)?)),
        "fillopacity" | "fill.opacity" => (0, "opacity", opacity()?),
        "line" | "linecolor" | "line.color" => (1, "color", color()),
        "linegradient" | "line.gradient" => (1, "gradient", parse_gradient(value)?),
        "lineopacity" | "line.opacity" => (1, "opacity", opacity()?),
        "linewidth" | "line.width" => {
            let width = match value.parse::<f64>() {
                Ok(points) => points / 0.75,
                Err(_) => length_px(value)?,
            };
            ensure!(width.is_finite(), "描边宽度须为有限数值");
            (1, "width", json!(width))
        }
        "linedash" | "line.dash" => (1, "dash", json!(document::LineDash::parse(value)?)),
        "linedashpattern" | "line.dashpattern" => {
            let values = value
                .split(',')
                .map(|s| s.trim().parse::<f64>())
                .collect::<std::result::Result<Vec<_>, _>>()?;
            let (pairs, rest) = values.as_chunks::<2>();
            ensure!(rest.is_empty(), "每组虚线需要线段和间隔两个数值");
            let mut pattern = pairs.to_vec();
            document::normalize_dash_pattern(&mut pattern)?;
            (1, "dashPattern", json!(pattern))
        }
        "linecompound" | "line.compound" => {
            (1, "compound", json!(document::LineCompound::parse(value)?))
        }
        "linejoin" | "line.join" => {
            let join: document::LineJoin =
                serde_json::from_value(json!(value.to_ascii_lowercase()))?;
            (1, "join", json!(join))
        }
        "linealignment" | "line.alignment" => {
            let alignment = match value.to_ascii_lowercase().as_str() {
                "ctr" | "center" => document::LineAlignment::Center,
                "in" | "inset" => document::LineAlignment::Inset,
                _ => bail!("未知的描边位置 {value}"),
            };
            (1, "alignment", json!(alignment))
        }
        "linemiterlimit" | "line.miterlimit" => {
            let limit = value.parse::<f64>()?;
            ensure!(limit.is_finite(), "斜接限制须为有限数值");
            (1, "miterLimit", json!(limit))
        }
        "linecap" | "line.cap" => {
            let cap = match value.to_ascii_lowercase().as_str() {
                "flat" => document::LineCap::Flat,
                "round" | "rnd" => document::LineCap::Round,
                "square" | "sq" => document::LineCap::Square,
                _ => bail!("未知的线端形态 {value}"),
            };
            (1, "cap", json!(cap))
        }
        _ => return Ok(None),
    }))
}

fn template_paint_props(args: &[String]) -> Result<Option<Value>> {
    let mut styles: [serde_json::Map<String, Value>; 2] = Default::default();
    let mut arrows = [None, None];
    let mut connections = None;
    let mut preset = None;
    let mut route = None;
    let mut has_other = false;
    for prop in args.windows(2).filter(|pair| pair[0] == "--prop") {
        let (key, value) = prop[1]
            .split_once('=')
            .context("形状属性应为 --prop 名称=值")?;
        let end = match key.to_ascii_lowercase().as_str() {
            "headend" => Some(0),
            "tailend" => Some(1),
            _ => None,
        };
        if key.eq_ignore_ascii_case("geometry") || key.eq_ignore_ascii_case("preset") {
            ensure!(preset.replace(value).is_none(), "形状预设重复");
        } else if key.eq_ignore_ascii_case("route") || key.eq_ignore_ascii_case("adjustments") {
            ensure!(
                route.replace(parse_shape_adjustments(value)?).is_none(),
                "调整点属性重复"
            );
        } else if key.eq_ignore_ascii_case("connections") {
            let ends = serde_json::from_str::<document::Connections>(value)?;
            ensure!(connections.replace(ends).is_none(), "连接点属性重复");
        } else if let Some(end) = end {
            ensure!(arrows[end].replace(value).is_none(), "箭头属性重复");
        } else if let Some((group, property, value)) = shape_style_prop(key, value)? {
            ensure!(
                styles[group].insert(property.into(), value).is_none(),
                "形状样式属性重复"
            );
        } else {
            has_other = true;
        }
    }
    let [fill, stroke] = styles;
    let arrows = arrows.iter().any(Option::is_some).then_some(arrows);
    if fill.is_empty()
        && stroke.is_empty()
        && arrows.is_none()
        && connections.is_none()
        && preset.is_none()
        && route.is_none()
    {
        return Ok(None);
    }
    ensure!(!has_other, "模板形状样式须与位置分别提交");
    Ok(Some(json!({
        "fill": (!fill.is_empty()).then_some(fill),
        "stroke": (!stroke.is_empty()).then_some(stroke),
        "arrows": arrows,
        "connections": connections,
        "preset": preset,
        "route": route,
    })))
}

fn parse_drag(value: &str) -> Result<[f64; 4]> {
    value.split(',').map(|part| length_px(part.trim()))
        .collect::<Result<Vec<_>>>()?.try_into()
        .map_err(|_| anyhow::anyhow!("需要起点和终点共四个坐标"))
}

fn parse_shape_adjustments(values: &str) -> Result<Vec<f64>> {
    let values = values
        .split(',')
        .map(|value| value.trim().parse::<f64>())
        .collect::<std::result::Result<Vec<_>, _>>()?;
    ensure!(
        values.iter().all(|value| value.is_finite()),
        "调整点须为有限数值"
    );
    Ok(values)
}

fn parse_pattern(value: &str) -> Result<document::PatternFill> {
    if value.starts_with('{') {
        return Ok(serde_json::from_str(value)?);
    }
    let [preset, foreground, background] = value.split(';').collect::<Vec<_>>()[..] else {
        bail!("图案格式为 预设;前景色;背景色");
    };
    let paint = |color: &str| document::Paint {
        color: Some(color.into()),
        ..Default::default()
    };
    Ok(document::PatternFill {
        preset: preset.into(),
        foreground: paint(foreground),
        background: paint(background),
    })
}

fn parse_gradient(raw: &str) -> Result<Value> {
    if raw.starts_with('{') {
        return Ok(serde_json::from_str::<Value>(raw)?);
    }
    let mut fields: Vec<_> = if raw.contains(';') {
        raw.split(';').collect()
    } else {
        raw.split('-').collect()
    };
    use document::{GradientPath, GradientPathKind::*};
    let path = match fields
        .first()
        .map(|tag| tag.to_ascii_lowercase())
        .as_deref()
    {
        Some("radial" | "circle") => Some(Circle),
        Some("rectangle" | "rect") => Some(Rect),
        Some("path" | "shape") => Some(Shape),
        _ => None,
    }
    .map(|kind| GradientPath {
        kind,
        insets: [0.5; 4],
    });
    if path.is_some()
        || fields.first().is_some_and(|tag| {
            tag.eq_ignore_ascii_case("linear") || tag.eq_ignore_ascii_case("gradient")
        })
    {
        fields.remove(0);
    }
    let mut angle = 0.;
    if path.is_none()
        && fields.len() > 2
        && let Ok(value) = fields[fields.len() - 1].parse::<f64>()
    {
        // A six-digit RGB token (including an all-numeric one) is a color.
        let last = fields[fields.len() - 1];
        if last.len() != 6 || !last.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            angle = value;
            fields.pop();
        }
    }
    ensure!(fields.len() >= 2, "渐变需要至少两个颜色");
    let last = (fields.len() - 1) as f64;
    let stops = fields
        .into_iter()
        .enumerate()
        .map(|(index, field)| {
            let (color, position) = match field.split_once('@') {
                Some((color, position)) => {
                    (color, position.trim_end_matches('%').parse::<f64>()? / 100.)
                }
                None => (field, index as f64 / last),
            };
            Ok(document::GradientStop {
                color: color.into(),
                position,
                opacity: 1.,
                binding: None,
            })
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(json!(document::Gradient {
        angle,
        stops,
        scaled: true,
        rotate_with_shape: true,
        path,
        tile: None,
    }))
}
fn transition_effect_token(value: &str) -> Option<(&str, Option<&str>)> {
    let (effect, modifier) = value.split_once('-').unwrap_or((value, ""));
    let effect = match effect {
        "venetian" => "blinds",
        "checkerboard" => "checker",
        "bars" | "randombar" => "randomBar",
        "diagonal" => "strips",
        "zoom" | "box" | "blinds" | "checker" | "comb" | "randomBar" | "strips" | "pan"
        | "conveyor" | "gallery" | "reveal" | "doors" | "window" | "flip" | "switch" | "ferris"
        | "prism" | "vortex" | "ripple" | "glitter" | "warp" | "flythrough" | "shred" | "morph" => {
            effect
        }
        _ => return None,
    };
    let direction = match (effect, modifier) {
        (_, "") => None,
        ("zoom" | "box" | "warp" | "flythrough" | "shred", "in" | "out") => Some(modifier),
        ("morph", "byobject" | "byObject") => Some("byObject"),
        ("morph", "byword" | "byWord") => Some("byWord"),
        ("morph", "bychar" | "byChar") => Some("byChar"),
        (
            "blinds" | "checker" | "comb" | "randomBar" | "doors" | "window",
            "horizontal" | "horz",
        ) => Some("horz"),
        ("blinds" | "checker" | "comb" | "randomBar" | "doors" | "window", "vertical" | "vert") => {
            Some("vert")
        }
        ("strips" | "ripple", "leftup" | "lu") => Some("lu"),
        ("strips" | "ripple", "rightup" | "ru") => Some("ru"),
        ("strips" | "ripple", "leftdown" | "ld") => Some("ld"),
        ("strips" | "ripple", "rightdown" | "rd") => Some("rd"),
        ("ripple", "center") => Some("center"),
        (
            "pan" | "conveyor" | "gallery" | "reveal" | "flip" | "switch" | "ferris" | "prism"
            | "vortex" | "glitter",
            "left" | "l",
        ) => Some("l"),
        (
            "pan" | "conveyor" | "gallery" | "reveal" | "flip" | "switch" | "ferris" | "prism"
            | "vortex" | "glitter",
            "right" | "r",
        ) => Some("r"),
        ("pan" | "prism" | "vortex" | "glitter", "up" | "u") => Some("u"),
        ("pan" | "prism" | "vortex" | "glitter", "down" | "d") => Some("d"),
        _ => return None,
    };
    Some((effect, direction))
}

fn parse_opacity(value: &str) -> Result<f64> {
    let opacity = if let Some(percent) = value.strip_suffix('%') {
        percent.parse::<f64>()? / 100.
    } else {
        value.parse::<f64>()?
    };
    ensure!((0. ..=1.).contains(&opacity), "不透明度须在 0 到 1 之间");
    Ok(opacity)
}

fn parse_crop_percent(value: &str) -> Result<Vec<i32>> {
    value
        .split(',')
        .map(|part| {
            let value = part.trim().trim_end_matches('%').parse::<f64>()?;
            ensure!(value.is_finite() && value.abs() < 100., "裁切值须为百分比");
            Ok((value * 1000.).round() as i32)
        })
        .collect()
}

fn parse_picture_tile(value: &str) -> Result<document::PictureTile> {
    let tile = if value.starts_with('{') {
        serde_json::from_str(value)?
    } else {
        let fields: Vec<_> = value.split(';').map(str::trim).collect();
        let [scale, offset, alignment, flip] = fields.as_slice() else {
            bail!("平铺参数需要 缩放X,缩放Y;偏移X,偏移Y;对齐;镜像");
        };
        fn pair(values: &str) -> Option<[&str; 2]> {
            values.split_once(',').map(|(a, b)| [a.trim(), b.trim()])
        }
        let mut tile = document::PictureTile {
            alignment: serde_json::from_value(json!(alignment.to_ascii_lowercase()))?,
            flip: serde_json::from_value(json!(flip.to_ascii_lowercase()))?,
            ..Default::default()
        };
        for (i, value) in pair(scale)
            .context("平铺缩放需要横向和纵向百分比")?
            .into_iter()
            .enumerate()
        {
            let units = (value.trim_end_matches('%').parse::<f64>()? * 1000.).round();
            ensure!(
                (1. ..=f64::from(i32::MAX)).contains(&units),
                "无效的图片平铺缩放"
            );
            tile.scale[i] = units as u32;
        }
        for (i, value) in pair(offset)
            .context("平铺偏移需要横向和纵向的值")?
            .into_iter()
            .enumerate()
        {
            let units = (length_px(value)? * 9525.).round();
            ensure!(units.is_finite(), "无效的图片平铺偏移");
            tile.offset[i] = units as i64;
        }
        tile
    };
    tile.validate()?;
    Ok(tile)
}
fn header(key: &[u8], value: &[u8]) -> Header {
    Header::from_bytes(key, value).expect("有效的常量头")
}

fn desktop_editor_origin(origin: &str) -> bool {
    matches!(
        origin,
        "http://tauri.localhost" | "https://tauri.localhost" | "tauri://localhost"
    ) || ["http://localhost:", "http://127.0.0.1:"]
        .into_iter()
        .filter_map(|prefix| origin.strip_prefix(prefix))
        .any(|port| {
            port.parse::<u16>()
                .is_ok_and(|value| value > 0 && value.to_string() == port)
        })
}

fn recent_fonts(root: &Path) -> Vec<String> {
    std::fs::read(root.join("recent-fonts.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn remember_font(root: &Path, name: &str) -> anyhow::Result<()> {
    let Some(family) = fonts::find(name) else {
        return Ok(());
    };
    let mut list = recent_fonts(root);
    list.retain(|n| n != &family.name);
    list.insert(0, family.name.clone());
    list.truncate(10);
    let file = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(file.as_file(), &list)?;
    file.persist(root.join("recent-fonts.json"))?;
    Ok(())
}

fn draft_directory(profile: PathBuf, read_only: bool) -> Result<PathBuf> {
    let directory = profile.join("AAW-Presentation-Lab").join("drafts");
    if read_only {
        return Ok(directory);
    }
    fs::create_dir_all(&directory)?;
    // Windows 的恢复副本文件名含两段摘要，原生重命名需要规范化的长路径。
    Ok(directory.canonicalize()?)
}

#[cfg(windows)]
#[test]
fn draft_directory_supports_long_recovery_base_paths() -> Result<()> {
    let parent = tempfile::tempdir()?;
    let profile = parent.path().join("profile-directory-".repeat(6));
    let read_only = draft_directory(profile.clone(), true)?;
    assert!(!read_only.try_exists()?);

    let directory = draft_directory(profile, false)?;
    let checkpoint = directory.join(format!("{}.json", "a".repeat(64)));
    let base = checkpoint.with_extension(format!("{}.base", "b".repeat(64)));
    assert!(base.as_os_str().len() > 260);
    tempfile::NamedTempFile::new_in(&directory)?.persist(&base)?;
    assert!(base.is_file());

    Ok(())
}

fn editor_port_is_allowed(port: u16) -> bool {
    // 浏览器会阻止部分端口，包括系统可能分配的 1720。
    // https://fetch.spec.whatwg.org/#port-blocking
    !matches!(
        port,
        0..=1023 | 1719 | 1720 | 1723 | 2049 | 3659 | 4045 | 5060 | 5061
            | 6000 | 6566 | 6665..=6669 | 6697 | 10080
    )
}

fn bind_editor_server() -> Result<Server> {
    let mut rejected = Vec::new();
    for _ in 0..8 {
        let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
        if editor_port_is_allowed(listener.local_addr()?.port()) {
            return Server::from_listener(listener, None).map_err(|error| anyhow!("{error}"));
        }
        rejected.push(listener);
    }
    anyhow::bail!("未能分配浏览器可用的本地端口")
}

fn editor_page(read_only: bool, desktop_origin_js: &str, has_reference: bool) -> Vec<u8> {
    let shapes = format!(
        "const shapePresets = {}; const editableShapePresets = new Set({}); const shapeGalleryPresets = {};",
        preset_shapes::DATA,
        json!(
            document::PresetOutline::editable_kinds()
                .map(document::GeometryKind::preset)
                .collect::<Vec<_>>()
        ),
        json!(
            document::GeometryKind::closed_presets()
                .chain([document::GeometryKind::Line])
                .chain(document::GeometryKind::ROUTED_CONNECTORS)
                .flat_map(|kind| {
                    let name = json!(kind);
                    let model = json!([kind, kind.default_guides(), kind.is_connector(), kind.preset_scale()]);
                    [(kind.preset().to_owned(), model.clone()),
                     (name.as_str().unwrap().to_owned(), model)]
                })
                .collect::<std::collections::BTreeMap<_, _>>()
        )
    );
    let effects = include_str!("object-effects.js").replacen(
        "/* AAW_EFFECT_DEFAULTS */ {}", &pptx::object_effects::editor_defaults(), 1,
    );
    let tables = include_str!("table-tools.js").replacen(
        "/* AAW_TABLE_STYLES */ []", pptx::style_gallery(), 1,
    );
    let patterns = format!("const patternPresets = {};", document::PATTERN_PRESETS);

    // 按模板顺序一次拼接，避免每嵌入一个模块就扫描并复制整份编辑器。
    let mut rest = include_str!("editor.html");
    let parts: [(&str, &str); 12] = [
        ("/* AAW_EMBED_SSF */", include_str!("../vendor/ssf-0.11.3/ssf.js")),
        ("/* AAW_EMBED_PATTERNS */", &patterns),
        ("/* AAW_EMBED_SHAPE_PRESETS */", &shapes),
        ("/* AAW_EMBED_SHAPE_HANDLES */", include_str!("shape-handles.js")),
        ("/* AAW_DESKTOP_ORIGIN */ null", desktop_origin_js),
        ("/* AAW_READ_ONLY */ false", if read_only { "true" } else { "false" }),
        ("/* AAW_MOTION_PRESETS */ []", pptx::show_animation::MOTION_PRESETS_JSON),
        ("/* AAW_EMBED_OBJECT_EFFECTS */", &effects),
        ("/* AAW_EMBED_TABLE_TOOLS */", &tables),
        ("/* AAW_EMBED_THUMBNAILS */", include_str!("thumbnails.js")),
        ("/* AAW_EMBED_HOME_RIBBON */", concat!(include_str!("home-ribbon.js"), "\n", include_str!("selection-tools.js"))),
        ("/* AAW_HAS_REFERENCE */ false", if has_reference { "true" } else { "false" }),
    ];
    let mut html = String::with_capacity(rest.len() + parts.iter().map(|(_, s)| s.len()).sum::<usize>());
    for (marker, value) in parts {
        let (prefix, tail) = rest.split_once(marker).expect("编辑器模板缺少标记或顺序错误");
        html.push_str(prefix);
        html.push_str(value);
        rest = tail;
    }
    html.push_str(rest);
    html.into_bytes()
}

#[test]
fn editor_page_includes_all_modules_and_session_flags() {
    for enabled in [true, false] {
        let html = String::from_utf8(editor_page(enabled, "null", !enabled)).unwrap();
        assert!(!html.contains("/* AAW_"));
        assert!(html.contains("const desktopOrigin = null;"));
        assert!(html.contains(&format!("const readOnly = {enabled};")));
        assert!(html.contains(&format!(r#"$("compare").hidden = !({});"#, !enabled)));
    }
}

fn serve(args: &[String], new: bool) -> Result<()> {
    let read_only = args.iter().any(|arg| arg == "--read-only");
    let display_name = if read_only {
        opt(args, "--display-name")
    } else {
        None
    };
    ensure!(!read_only || !new, "只读预览不能创建文稿");
    let desktop_origin = opt(args, "--desktop-origin");
    ensure!(
        desktop_origin.is_none_or(desktop_editor_origin),
        "无效的 Desktop 编辑器来源"
    );
    let desktop_origin_js = serde_json::to_string(&desktop_origin)?;
    let path = Path::new(args.first().context("需要文件路径")?);
    let created = new.then(|| Draft::create(path)).transpose()?;
    let target = match &created {
        Some(draft) => draft.path.clone(),
        None => path.canonicalize()?,
    };
    let descriptor = PathBuf::from(opt(args, "--session").context("需要 --session 会话描述文件")?);
    let draft_root = draft_directory(
        env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(env::temp_dir),
        read_only,
    )?;
    use sha2::{Digest, Sha256};
    let key = format!(
        "{:x}",
        Sha256::digest(target.as_os_str().as_encoded_bytes())
    );
    let checkpoint = draft_root.join(format!("{key}.json"));
    let conflicts = draft::DraftConflicts::new(&checkpoint);
    let _owner = if read_only {
        None
    } else {
        let owner = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(draft_root.join(format!("{key}.lock")))?;
        owner
            .try_lock()
            .context("此文档已经有一个草稿窗口，请使用已打开的会话")?;
        Some(owner)
    };
    // 点击后，静态页面和原件解析并行。任何文稿操作都必须等同一路径的加锁与恢复成功。
    let file = checkpoint.clone();
    let load = move || -> Result<Draft> {
        let mut draft = match created {
            Some(draft) => draft,
            None => Draft::open(&target)?,
        };
        ensure!(draft.path == target, "打开时文件路径发生变化，请重新打开");
        if !read_only {
            let conflicts = draft::DraftConflicts::new(&file);
            conflicts.recover_on_open(&mut draft)?;
            draft.prepare_file_fingerprint();
        }
        Ok(draft)
    };
    let mut opening = None;
    let mut ready = if desktop_origin.is_some() && !read_only && !new {
        opening = Some(std::thread::Builder::new()
            .name("presentation-recovery".into())
            .stack_size(8 * 1024 * 1024)
            .spawn(load)?);
        None
    } else {
        Some(Ok(load()?))
    };
    let reference = opt(args, "--reference-dir").map(PathBuf::from);
    let reference_name = opt(args, "--reference-name").unwrap_or("PowerPoint");
    // 首屏排版与 GDI+ 枚举会争用 Windows 字体服务。等编辑器首次请求再启动枚举。
    let mut first_font_query = true;
    let mut agent: Option<std::process::Child> = None;
    let mut agent_status = String::new();
    let server = bind_editor_server()?;
    let addr = server.server_addr().to_ip().context("未能绑定本地服务")?;
    let cli = Uuid::new_v4().to_string();
    let ui = Uuid::new_v4().to_string();
    let origin = format!("http://{addr}");
    if !read_only {
        let mut f = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&descriptor)
            .context("会话描述文件已存在或不可写")?;
        f.write_all(&serde_json::to_vec(
            &json!({"addr":addr.to_string(),"token":cli}),
        )?)?;
    }
    println!("{origin}/#{ui}");
    std::io::stdout().flush()?;
    let closing = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    if desktop_origin.is_some() {
        let closing = closing.clone();
        std::thread::spawn(move || {
            let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
            closing.store(true, std::sync::atomic::Ordering::Release);
        });
    }
    let mut editing = DraftEditing::default();
    let managed = desktop_origin.is_some();
    let valid_turn = |token: &str| {
        Uuid::parse_str(token).is_ok()
            && descriptor
                .with_file_name(format!("turn-{token}.json"))
                .is_file()
    };
    let mut active_clips: BTreeMap<String, playback::Playback> = BTreeMap::new();
    while !closing.load(std::sync::atomic::Ordering::Acquire) {
        let mut req = if desktop_origin.is_some() {
            let Some(request) = server.recv_timeout(std::time::Duration::from_millis(250))? else {
                continue;
            };
            request
        } else {
            server.recv()?
        };
        let headers = req.headers();
        let h = |k: &'static str| {
            headers
                .iter()
                .find(|h| h.field.equiv(k))
                .map(|h| h.value.as_str())
        };
        let valid_host = h("Host") == Some(addr.to_string().as_str());
        let permitted_origin = h("Origin").is_none_or(|o| o == origin);
        let path = req
            .url()
            .split_once('?')
            .filter(|(path, _)| *path == "/")
            .map_or(req.url(), |(path, _)| path)
            .to_owned();
        if valid_host && permitted_origin && req.method() == &Method::Get && path == "/" {
            let html = editor_page(read_only, &desktop_origin_js, reference.is_some());
            send_editor_response(req, &path, desktop_origin, 200, "text/html; charset=utf-8", html);
            continue;
        }
        let auth = h("Authorization")
            .unwrap_or("")
            .strip_prefix("Bearer ")
            .unwrap_or("");
        let human = auth == ui;
        let reply = |result: Result<Value>| {
            json_response(result.map(|mut value| {
                if !human {
                    normalize_cli_text(&mut value);
                }
                value
            }))
        };
        let authorized = human
            || if managed {
                valid_turn(auth)
            } else {
                auth == cli
            };
        if let Some(worker) = opening.take() {
            ready = Some(worker.join().map_err(|_| anyhow!("草稿恢复线程异常退出"))?);
        }
        let draft = match ready.as_mut().expect("草稿恢复已结束") {
            Ok(draft) => draft,
            Err(error) => {
                let (status, mime, body) = if valid_host && permitted_origin && authorized {
                    json_response(Err(anyhow!("草稿恢复失败：{error:#}")))?
                } else {
                    (403, "text/plain", vec![])
                };
                send_editor_response(req, &path, desktop_origin, status, mime, body);
                continue;
            }
        };
        if valid_host && permitted_origin && authorized && req.method() == &Method::Post {
            editing.retain_live_turns(&valid_turn);
        }
        if valid_host
            && permitted_origin
            && authorized
            && req.method() == &Method::Get
            && let Some(asset) = path.strip_prefix("/media-info/")
            && let Ok(query) = draft.media_duration_query(asset)
        {
            std::thread::spawn(move || {
                let payload = json!({ "durationMs": query.resolve() }).to_string();
                let _ = req.respond(
                    Response::from_string(payload)
                        .with_header(header(b"Content-Type", b"application/json"))
                        .with_header(header(b"Cache-Control", b"no-store")),
                );
            });
            continue;
        }
        if valid_host
            && permitted_origin
            && matches!(req.method(), &Method::Get | &Method::Head)
            && h("Sec-Fetch-Site").is_none_or(|site| site == "same-origin")
            && let Some(playback) = active_clips.get(&path)
            && draft.has_clip(&playback.asset)
        {
            let clip = playback.clip.clone();
            std::thread::spawn(move || playback::respond(req, clip));
            continue;
        }
        let agent_writes_file = managed && !human;
        let (status, mime, data) = if !valid_host || !permitted_origin {
            (403, "text/plain", vec![])
        } else if req.method() == &Method::Get && path == "/chevron-down.svg" {
            (200, "image/svg+xml", include_bytes!("chevron-down.svg").to_vec())
        } else if req.method() == &Method::Get && path == "/licenses/sheetjs-ssf" {
            (
                200,
                "text/plain; charset=utf-8",
                include_bytes!("../vendor/ssf-0.11.3/LICENSE").to_vec(),
            )
        } else if authorized && req.method() == &Method::Get && path.starts_with("/reference/") {
            let img = path
                .trim_start_matches("/reference/")
                .parse::<usize>()
                .ok()
                .filter(|n| *n > 0 && *n <= draft.deck.slides.len())
                .and_then(|n| {
                    reference
                        .as_ref()?
                        .join(format!("reference-{n}.png"))
                        .canonicalize()
                        .ok()
                })
                .and_then(|p| fs::read(p).ok());
            img.map(|d| (200, "image/png", d))
                .unwrap_or((404, "text/plain", vec![]))
        } else if authorized && req.method() == &Method::Get && path.starts_with("/media/") {
            match draft.picture(&path["/media/".len()..]) {
                Ok((mime, asset)) => (200, mime, asset),
                Err(_) => (404, "text/plain", vec![]),
            }
        } else if human && req.method() == &Method::Post && path.starts_with("/playback/open/") {
            let asset = &path["/playback/open/".len()..];
            let result = (|| -> Result<Value> {
                let clip = draft.playback(asset)?.for_browser()?;
                let route = format!("/playback/{}", Uuid::new_v4().simple());
                if h("X-AAW-Playback-Scope") != Some("slideshow") {
                    active_clips.clear();
                }
                active_clips.insert(
                    route.clone(),
                    playback::Playback {
                        asset: asset.into(),
                        clip: Arc::new(clip),
                    },
                );
                Ok(json!({"url":route}))
            })();
            reply(result)?
        } else if human && req.method() == &Method::Delete && path.starts_with("/playback/") {
            active_clips.remove(&path);
            (204, "text/plain", vec![])
        } else if managed && !read_only && !authorized && req.method() == &Method::Post {
            (
                403,
                "application/json",
                br#"{"error":"PPTX edit session expired"}"#.to_vec(),
            )
        } else if read_only && req.method() == &Method::Post && path != "/cmd" {
            (
                403,
                "application/json",
                br#"{"error":"Read-only presentation"}"#.to_vec(),
            )
        } else if authorized
            && req.method() == &Method::Post
            && path != "/cmd"
            && let Err(error) = editing.authorize(
                managed,
                human,
                auth,
                agent_writes_file && draft.has_unsaved_human_edits(),
            )
        {
            reply(Err(error))?
        } else if authorized && req.method() == &Method::Post && path.starts_with("/media/insert/")
        {
            let result = apply_draft_write(draft, agent_writes_file, &checkpoint, |draft| {
                let (page, version) = path["/media/insert/".len()..]
                    .split_once('/')
                    .context("缺少媒体插入页号或版本")?;
                let page = page
                    .parse::<usize>()?
                    .checked_sub(1)
                    .context("页号从 1 开始")?;
                let version = version.parse()?;
                let (upload, mut body): (MediaUpload, _) = read_upload(
                    req.as_reader(),
                    pptx::MAX_INSERT_IMAGE + pptx::MAX_INSERT_MEDIA,
                )?;
                ensure!(
                    upload.poster_length <= pptx::MAX_INSERT_IMAGE
                        && upload.poster_length <= body.len(),
                    "媒体封面无效"
                );
                let poster = (upload.poster_length > 0)
                    .then(|| body.drain(..upload.poster_length).collect());
                let placement = upload
                    .placement
                    .map(|order| order.resolve(draft, page, version))
                    .transpose()?;
                let id = draft.insert_media(
                    page,
                    version,
                    placement,
                    draft::MediaInsertion {
                        format: upload.format,
                        name: upload.name,
                        frame: upload.frame,
                        data: body,
                        poster,
                    },
                    if human { "用户" } else { "Agent" },
                )?;

                let mut response = state(draft);
                response["insertedObject"] = json!(id);
                response["referenceName"] = json!(reference_name);
                Ok(response)
            });
            reply(result)?
        } else if authorized && req.method() == &Method::Post && path == "/transition/sound" {
            let result = apply_draft_write(draft, agent_writes_file, &checkpoint, |draft| {
                let (settings, body) = read_upload(req.as_reader(), pptx::MAX_INSERT_MEDIA)?;
                dispatch_transition(draft, settings, human, Some(body))?;

                let mut response = state(draft);
                response["referenceName"] = json!(reference_name);
                Ok(response)
            });
            reply(result)?
        } else if authorized && req.method() == &Method::Post && path == "/media/replace" {
            let result = apply_draft_write(draft, agent_writes_file, &checkpoint, |draft| {
                let (upload, body): (MediaReplacement, _) =
                    read_upload(req.as_reader(), pptx::MAX_INSERT_MEDIA)?;
                let id = if let Some(path) = upload.path {
                    let target = get_path(draft, &path)?;
                    let id = target["id"].as_str().context("路径必须指向具体媒体")?;
                    if let Some(expected) = upload.object {
                        ensure!(id == expected, "路径对应的对象已改变");
                    } else {
                        ensure!(
                            upload.order_version.unwrap_or_default() == draft.order_version,
                            "页面已移动，请重新读取并提供稳定对象 ID 或页序版本"
                        );
                    }
                    id.to_owned()
                } else {
                    upload.object.context("需要媒体对象路径或稳定标识")?
                };
                draft.replace_media(
                    &id,
                    upload.version,
                    upload.format,
                    body,
                    if human { "用户" } else { "Agent" },
                )?;

                let mut response = state(draft);
                response["replacedObject"] = json!(id);
                response["referenceName"] = json!(reference_name);
                Ok(response)
            });
            reply(result)?
        } else if authorized && req.method() == &Method::Post && path == "/picture-bullet" {
            let result = apply_draft_write(draft, agent_writes_file, &checkpoint, |draft| {
                let (upload, bytes): (BulletImageUpload, _) =
                    read_upload(req.as_reader(), pptx::MAX_INSERT_IMAGE)?;
                let (id, paragraph) = if let Some(path) = upload.path {
                    let node = get_path(draft, &path)?;
                    ensure!(node["runIndex"].is_null(), "请选择段落");
                    let id = node["id"].as_str().context("缺少对象")?;
                    if let Some(expected) = upload.object.as_deref() {
                        ensure!(id == expected, "路径对应对象已改变");
                    } else {
                        ensure!(
                            draft.order_version == upload.order_version.unwrap_or(0),
                            "页序已更改，请提供稳定对象 ID 或当前页序版本"
                        );
                    }
                    let index = node["paragraphIndex"].as_u64().context("请选择段落")?;
                    (id.to_owned(), usize::try_from(index)?)
                } else {
                    ensure!(human, "CLI 请使用段落路径");
                    (
                        upload.object.context("缺少对象")?,
                        upload.paragraph.context("缺少段落")?,
                    )
                };
                draft.set_marker_image(
                    &id,
                    paragraph,
                    upload.version,
                    bytes,
                    if human { "用户" } else { "Agent" },
                )?;

                Ok(state(draft))
            });
            reply(result)?
        } else if authorized && req.method() == &Method::Post && path == "/template/picture" {
            let result = apply_draft_write(draft, agent_writes_file, &checkpoint, |draft| {
                let (upload, bytes): (TemplatePictureUpload, _) =
                    read_upload(req.as_reader(), pptx::MAX_INSERT_IMAGE)?;
                let part = if let Some(index) = slide_background_index(&upload.target) {
                    slide_background_part(
                        draft,
                        index,
                        upload.part.as_deref(),
                        upload.order_version,
                    )?
                    .to_owned()
                } else if is_template_path(&upload.target) {
                    template_part(&draft.deck, &upload.target)?.to_owned()
                } else {
                    upload.target
                };
                ensure!(
                    upload.part.is_none_or(|expected| expected == part),
                    "路径对应的母版或版式已改变"
                );
                let inserted = draft.set_template_picture(
                    &part,
                    upload.version,
                    upload.appearance,
                    bytes,
                    if human { "用户" } else { "Agent" },
                )?;

                let mut result = state(draft);
                if let Some(id) = inserted {
                    result["insertedObject"] = json!(format!("{part}#{id}"));
                }
                Ok(result)
            });
            reply(result)?
        } else if authorized && req.method() == &Method::Post && path == "/cell/picture" {
            let result = apply_draft_write(draft, agent_writes_file, &checkpoint, |draft| {
                let (upload, bytes): (CellPictureUpload, _) =
                    read_upload(req.as_reader(), pptx::MAX_INSERT_IMAGE)?;
                let id = table_target(draft, upload.path.as_deref(), upload.object.as_deref())?;
                draft.set_cell_picture(
                    &id,
                    upload.version,
                    [upload.row, upload.col, upload.rows.unwrap_or(1), upload.cols.unwrap_or(1)],
                    bytes,
                    if human { "用户" } else { "Agent" },
                )?;

                Ok(state(draft))
            });
            reply(result)?
        } else if authorized && req.method() == &Method::Post && path.starts_with("/picture/") {
            let result = apply_draft_write(draft, agent_writes_file, &checkpoint, |draft| {
                let mut parts = path["/picture/".len()..].split('/');
                let page = parts
                    .next()
                    .context("缺少幻灯片页号")?
                    .parse::<usize>()?
                    .checked_sub(1)
                    .context("页号从 1 开始")?;
                let version = parts.next().context("缺少版本")?.parse()?;
                let route_placement = parts.next();
                ensure!(parts.next().is_none(), "无效的图片插入路径");
                let actor = if human { "用户" } else { "Agent" };
                let id = match route_placement {
                    Some("placeholder") => {
                        let (slot, bytes) = read_upload(req.as_reader(), pptx::MAX_INSERT_IMAGE)?;
                        draft.fill_picture_slot(page, version, slot, bytes, actor)?
                    }
                    Some("placement") => {
                        let (order, bytes): (InsertionPlacement, _) =
                            read_upload(req.as_reader(), pptx::MAX_INSERT_IMAGE)?;
                        let order = order.resolve(draft, page, version)?;
                        draft.insert_picture(page, version, Some(order), bytes, actor)?
                    }
                    order => {
                        let order = order.map(str::parse::<StackOrder>).transpose()?;
                        let mut bytes = Vec::new();
                        req.as_reader()
                            .take(pptx::MAX_INSERT_IMAGE as u64 + 1)
                            .read_to_end(&mut bytes)?;
                        draft.insert_picture(page, version, order, bytes, actor)?
                    }
                };

                let mut response = state(draft);
                response["insertedObject"] = json!(id);
                response["referenceName"] = json!(reference_name);
                Ok(response)
            });
            reply(result)?
        } else if authorized && req.method() == &Method::Post && path == "/cmd" {
            let auth = auth.to_owned();
            let mut stream_deck = false;
            let mut query_fonts = false;
            let result = (|| -> Result<Value> {
                let mut b = vec![];
                req.as_reader().take(1024 * 1024 + 1).read_to_end(&mut b)?;
                ensure!(b.len() <= 1024 * 1024, "请求过大");
                let v: Value = serde_json::from_slice(&b)?;
                ensure!(!read_only || matches!(v["op"].as_str(), Some("get" | "findText")), "此演示文稿只读");
                let editor = v["editorLease"]
                    .as_str()
                    .filter(|lease| human && valid_turn(lease))
                    .map(str::to_owned);
                let editor = editor.as_deref();
                if managed
                    && v["op"] == "get"
                    && let Some(editor) = editor
                {
                    editing.register_editor(editor);
                }
                if managed && human && v["op"] == "finishHandoff" {
                    let editor = editor.context("编辑器已经关闭")?;
                    editing.finish_handoff(
                        editor,
                        v["id"].as_str(),
                        v["clean"] == true && !draft.has_unsaved_human_edits(),
                    );
                    return Ok(
                        json!({"agentEditing": editing.owner.is_some() || editing.awaiting_agent(editor)}),
                    );
                }
                if !command_reads_draft(&v) {
                    editing.authorize(
                        managed,
                        human,
                        &auth,
                        agent_writes_file && draft.has_unsaved_human_edits(),
                    )?;
                }
                if let Some(child) = agent.as_mut() {
                    if let Some(status) = child.try_wait()? {
                        agent_status = if status.success() {
                            "Agent 已结束，请检查修改记录。"
                        } else {
                            "Agent 执行失败，当前草稿仍保留。"
                        }
                        .into();
                        agent = None;
                    }
                }
                if v["op"] == "agent" {
                    ensure!(desktop_origin.is_none(), "请在 Desktop 会话中发送批注");
                    ensure!(human && agent.is_none(), "仅支持用户在上一轮结束后发起修改");
                    let request = v["prompt"].as_str().context("缺少指令")?;
                    ensure!(
                        !request.trim().is_empty() && request.len() < 12000,
                        "请输入简短的修改指令"
                    );
                    let exe = env::current_exe()?;
                    let descriptor = descriptor.canonicalize()?;
                    let instruction = format!(
                        "在本机编辑已打开的演示文稿草稿。通过 PowerShell 调用 & '{}'，会话描述文件为 '{}'。用 help 查看命令，用 get 或 query 读取页序、稳定对象 ID 和属性版本。按要求用 set、replace、apply、add、copy、move 或 remove 修改草稿，完成后 get 核对。原件由用户保存。用户要求：{}",
                        exe.display().to_string().replace('\'', "''"),
                        descriptor.display().to_string().replace('\'', "''"),
                        request
                    );
                    let mut command = std::process::Command::new("icode");
                    #[cfg(windows)]
                    {
                        use std::os::windows::process::CommandExt;
                        command.creation_flags(0x08000000);
                    }
                    let workdir = descriptor.parent().context("缺少草稿目录")?;
                    agent = Some(
                        command
                            .current_dir(workdir)
                            .args(["run", "-q", "-a", "Code", "-C"])
                            .arg(workdir)
                            .arg(instruction)
                            .stdin(std::process::Stdio::null())
                            .stdout(std::process::Stdio::null())
                            .stderr(std::process::Stdio::from(fs::File::create(
                                descriptor.with_extension("agent.log"),
                            )?))
                            .spawn()?,
                    );
                    agent_status = "Agent 正在处理批注".into();
                    return Ok(json!({"message":agent_status}));
                }
                let unchanged = v["op"] == "get"
                    && v["object"].is_null()
                    && v["since"].as_u64() == Some(draft.rev);
                let op = v["op"].as_str().unwrap_or_default().to_owned();
                let mut result = if unchanged {
                    json!({"unchanged":true})
                } else if op == "fontFamilies" {
                    ensure!(human, "仅编辑器可以读取当前文稿字体");
                    query_fonts = true;
                    return Ok(json!({ "fonts": draft.font_families()?,
                        "recent": recent_fonts(draft_root.parent().unwrap()) }));
                } else if op == "rememberFont" {
                    ensure!(human && !read_only, "仅编辑器可以记录字体");
                    remember_font(draft_root.parent().unwrap(), v["name"].as_str().context("缺少字体")?)?;
                    return Ok(json!({}));
                } else if matches!(op.as_str(), "draftConflictDetails" | "restoreDraftConflict") {
                    ensure!(human, "仅用户可以查看和恢复旧草稿");
                    let id = Uuid::parse_str(v["id"].as_str().context("缺少旧草稿标识")?)?;
                    if op == "draftConflictDetails" {
                        return conflicts.details(id, &draft.path);
                    }
                    let destination = Path::new(v["path"].as_str().context("缺少恢复副本路径")?);
                    conflicts.restore_copy(id, &draft.path, destination)?;
                    return Ok(json!({}));
                } else if v["op"] == "discardDraft" {
                    ensure!(human, "仅用户可以放弃人工草稿");
                    draft.discard(&checkpoint)?;
                    state(draft)
                } else if human && op == "get" && v["path"].is_null() && v["object"].is_null() {
                    stream_deck = true;
                    editor_metadata(draft)
                } else if command_reads_draft(&v) {
                    dispatch(draft, v, human)?
                } else {
                    ensure!(
                        !agent_writes_file
                            || !matches!(
                                v["op"].as_str(),
                                Some("undo" | "redo" | "save" | "saveCopy")
                            ),
                        "Agent 已写入原件的修改不支持撤销或另存"
                    );
                    if human && op == "save" && !draft.dirty() {
                        draft.verify_current_source()?;
                    }
                    apply_draft_write(draft, agent_writes_file, &checkpoint, |draft| {
                        let formatting = human && matches!(op.as_str(),
                            "set" | "setRun" | "formatRange" | "setParagraphBatch");
                        if formatting && let Some(since) = v["shapeSince"].as_u64()
                            && since == draft.rev && let Some(target) = v["shapeTarget"].as_str()
                        {
                            let target = target.to_owned();
                            let mut result = dispatch_with_state(draft, v, human, editor_metadata)?;
                            if let Some(shape) = draft.single_shape_update(since, &target) {
                                result["shapePatch"] = json!(shape);
                            } else {
                                stream_deck = true;
                            }
                            return Ok(result);
                        }
                        stream_deck = formatting || human && matches!(op.as_str(), "tableLayout" | "undo" | "redo");
                        if stream_deck {
                            dispatch_with_state(draft, v, human, state_metadata)
                        } else {
                            dispatch(draft, v, human)
                        }
                    })?
                };
                if human {
                    if !read_only && op == "save" {
                        if conflicts.clear_after_save().is_err() {
                            result["draftConflictNotice"] = json!("文稿已保存，部分旧草稿暂未清理");
                        }
                        result["draftConflicts"] = conflicts.list()?;
                    } else if !read_only && op == "get" && !unchanged {
                        result["draftConflicts"] = conflicts.list()?;
                    }
                    result["agentEditing"] = json!(
                        editing.owner.is_some()
                            || editor.is_some_and(|editor| editing.awaiting_agent(editor))
                    );
                    result["editHandoff"] = json!(editor.and_then(|editor| {
                        editing
                            .handoff
                            .as_ref()
                            .filter(|handoff| handoff.waiting.contains(editor))
                            .map(|handoff| &handoff.id)
                    }));
                }
                result["agentStatus"] = json!(agent_status);
                result["referenceName"] = json!(reference_name);
                if let (Some(name), Some(file)) = (display_name, result.get_mut("file")) {
                    *file = json!(name);
                }
                Ok(result)
            })();
            // 直接序列化文稿，避免为每个单元格构造额外的 JSON 树。
            match result {
                Ok(mut meta) if query_fonts => {
                    // 只移交已授权的字体快照，避免冷枚举阻塞后续改色和撤销命令。
                    if first_font_query {
                        first_font_query = false;
                        std::thread::spawn(move || {
                            meta["installed"] = json!(fonts::installed());
                            if let Ok((code, mime, data)) = json_response(Ok(meta)) {
                                send_editor_response(req, "/cmd", None, code, mime, data);
                            }
                        });
                        continue;
                    }
                    meta["installed"] = json!(fonts::installed());
                    reply(Ok(meta))?
                }
                Ok(mut meta) if stream_deck => {
                    #[derive(serde::Serialize)]
                    struct EditorState<'a> {
                        #[serde(flatten)]
                        meta: &'a Value,
                        deck: &'a document::Deck,
                    }
                    match draft.with_display_deck(|deck| serde_json::to_vec(&EditorState { meta: &meta, deck })) {
                        Ok(bytes) => (200, "application/json", bytes?),
                        Err(_) => {
                            meta["deck"] = state(draft)["deck"].take();
                            reply(Ok(meta))?
                        }
                    }
                }
                other => reply(other)?,
            }
        } else {
            (403, "text/plain", vec![])
        };
        send_editor_response(req, &path, desktop_origin, status, mime, data);
    }
    if let Some(worker) = opening {
        let _ = worker.join();
    }
    Ok(())
}

fn send_editor_response(
    req: tiny_http::Request, path: &str, desktop_origin: Option<&str>,
    status: u16, mime: &str, data: Vec<u8>,
) {
    let density = if path.starts_with("/media/") {
        pptx::picture_density(mime, &data)
    } else {
        None
    };
    let desktop_frame = desktop_origin.filter(|_| status == 200 && path == "/");
    let csp = if mime == "image/svg+xml" {
        "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:".to_owned()
    } else {
        let ancestor = desktop_frame.unwrap_or("'none'");
        format!(
            "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' blob:; media-src 'self'; connect-src 'self'; frame-ancestors {ancestor}; base-uri 'none'; form-action 'none'"
        )
    };
    let mut resp = Response::from_data(data)
        .with_status_code(status)
        .with_header(header(b"Content-Type", mime.as_bytes()))
        .with_header(header(b"Cache-Control", b"no-store"))
        .with_header(header(b"Referrer-Policy", b"no-referrer"))
        .with_header(header(b"Content-Security-Policy", csp.as_bytes()));
    if desktop_frame.is_none() {
        resp = resp.with_header(header(b"X-Frame-Options", b"DENY"));
    }
    if let Some([x, y]) = density {
        let value = format!("{x},{y}");
        resp = resp.with_header(header(b"X-AAW-Image-Density", value.as_bytes()));
    }
    let _ = req.respond(resp);
}
fn command_reads_draft(command: &Value) -> bool {
    matches!(
        command["op"].as_str(),
        Some(
            "get"
                | "findText"
                | "query"
                | "dateFormats"
                | "dateSettings"
                | "autoFitTargets"
                | "draftConflictDetails"
                | "fontFamilies"
                | "previewAddedAnimations"
                | "previewTableStyle"
                | "previewTableBorders"
                | "tableStyleGallery"
        )
    )
}

fn apply_draft_write(
    draft: &mut Draft,
    agent_writes_file: bool,
    checkpoint: &Path,
    action: impl FnOnce(&mut Draft) -> Result<Value>,
) -> Result<Value> {
    if agent_writes_file {
        let mut candidate = draft.clone();
        let mut result = action(&mut candidate)?;
        if candidate.rev != draft.rev {
            candidate
                .save_agent_edit(checkpoint)
                .context("Agent 修改未写入原件")?;
            result["rev"] = json!(candidate.rev);
            result["dirty"] = json!(candidate.dirty());
            result["history"] = json!([]);
            result["redoTarget"] = Value::Null;
            *draft = candidate;
        }
        return Ok(result);
    }
    let before = draft.rev;
    let timing = std::env::var_os("AAW_SLIDES_PERF_DIR").map(|_| std::time::Instant::now());
    let result = action(draft)?;
    if draft.rev != before {
        let action_us = timing.map(|start| start.elapsed().as_micros());
        draft
            .checkpoint(checkpoint)
            .context("草稿仍在内存中，写入恢复记录失败")?;
        if let Some(action_us) = action_us {
            eprintln!("slides-perf rev={} action_us={action_us}", draft.rev);
        }
    }
    Ok(result)
}

#[derive(Default)]
struct DraftEditing {
    owner: Option<String>,
    handoff: Option<EditHandoff>,
    rejected: std::collections::BTreeSet<String>,
    editors: std::collections::BTreeSet<String>,
}

struct EditHandoff {
    turn: String,
    id: String,
    waiting: std::collections::BTreeSet<String>,
}

impl DraftEditing {
    fn retain_live_turns(&mut self, valid: &impl Fn(&str) -> bool) {
        if self.owner.as_deref().is_some_and(|owner| !valid(owner)) {
            self.owner = None;
        }
        if self
            .handoff
            .as_ref()
            .is_some_and(|handoff| !valid(&handoff.turn))
        {
            self.handoff = None;
        }
        self.rejected.retain(|turn| valid(turn));
        self.editors.retain(|editor| valid(editor));
        if let Some(handoff) = &mut self.handoff {
            handoff
                .waiting
                .retain(|editor| self.editors.contains(editor));
        }
        self.complete_handoff();
    }

    fn register_editor(&mut self, editor: &str) {
        if self.editors.insert(editor.to_owned())
            && let Some(handoff) = &mut self.handoff
        {
            handoff.waiting.insert(editor.to_owned());
        }
    }

    fn awaiting_agent(&self, editor: &str) -> bool {
        self.handoff
            .as_ref()
            .is_some_and(|handoff| !handoff.waiting.contains(editor))
    }

    fn finish_handoff(&mut self, editor: &str, id: Option<&str>, committed: bool) {
        if let Some(handoff) = &mut self.handoff
            && id == Some(handoff.id.as_str())
            && handoff.waiting.remove(editor)
        {
            if !committed {
                self.rejected.insert(handoff.turn.clone());
                self.handoff = None;
            }
            self.complete_handoff();
        }
    }

    fn complete_handoff(&mut self) {
        if self
            .handoff
            .as_ref()
            .is_some_and(|handoff| handoff.waiting.is_empty())
        {
            self.owner = self.handoff.take().map(|handoff| handoff.turn);
        }
    }

    fn authorize(
        &mut self,
        managed: bool,
        human: bool,
        auth: &str,
        human_dirty: bool,
    ) -> Result<()> {
        if !managed {
            return Ok(());
        }
        ensure!(
            !self.rejected.contains(auth),
            "演示文稿有未保存的修改，请先保存或放弃修改"
        );
        if let Some(owner) = &self.owner {
            ensure!(!human && owner == auth, "该演示文稿正在由 Agent 编辑");
        } else if !human {
            ensure!(!human_dirty, "演示文稿有未保存的修改，请先保存或放弃修改");
            if let Some(handoff) = &self.handoff {
                ensure!(handoff.turn == auth, "该演示文稿正在由另一个 Agent 接管");
                return Err(EditHandoffPending.into());
            }
            if !self.editors.is_empty() {
                self.handoff = Some(EditHandoff {
                    turn: auth.to_owned(),
                    id: Uuid::new_v4().to_string(),
                    waiting: self.editors.clone(),
                });
                return Err(EditHandoffPending.into());
            }
            self.owner = Some(auth.to_owned());
        }
        Ok(())
    }
}

#[derive(Debug)]
struct EditHandoffPending;

impl std::fmt::Display for EditHandoffPending {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("等待编辑器提交当前输入")
    }
}

impl std::error::Error for EditHandoffPending {}

fn json_response(result: Result<Value>) -> Result<(u16, &'static str, Vec<u8>)> {
    let (status, body) = match result {
        Ok(value) => (200, value),
        Err(error) => (
            if error.is::<EditHandoffPending>() {
                425
            } else {
                409
            },
            json!({"error":format!("{error:#}")}),
        ),
    };
    Ok((status, "application/json", serde_json::to_vec(&body)?))
}
fn client(args: &[String], body: Value) -> Result<()> {
    client_request(
        args,
        "/cmd",
        "application/json",
        &serde_json::to_vec(&body)?,
    )
}
fn upload_template_picture(args: &[String], path: &str, settings: Value) -> Result<()> {
    upload_picture(args, "/template/picture", path, settings)
}

fn upload_picture(args: &[String], route: &str, path: &str, settings: Value) -> Result<()> {
    let mut payload = serde_json::to_vec(&settings)?;
    payload.push(b'\n');
    let header = payload.len();
    fs::File::open(path)?
        .take(pptx::MAX_INSERT_IMAGE as u64 + 1)
        .read_to_end(&mut payload)?;
    ensure!(
        payload.len() - header <= pptx::MAX_INSERT_IMAGE,
        "图片不能超过 16 MiB"
    );
    client_request(args, route, "application/octet-stream", &payload)
}

fn normalize_cli_text(value: &mut Value) {
    match value {
        Value::Object(fields) => {
            if fields.contains_key("plainFlow") {
                if fields
                    .get("paragraphs")
                    .and_then(Value::as_array)
                    .is_some_and(|p| !p.is_empty())
                {
                    fields.remove("plainFlow");
                    fields.remove("hasPlainFlow");
                } else {
                    let text = fields.get("text").cloned();
                    let version = fields.get("version").cloned();
                    if let Some(run) = fields
                        .get_mut("plainFlow")
                        .and_then(|flow| flow["runs"].as_array_mut())
                        .and_then(|runs| runs.first_mut())
                    {
                        if let Some(text) = text {
                            run["text"] = text;
                        }
                        if let Some(version) = version {
                            run["version"] = version;
                        }
                    }
                }
            }
            for field in fields.values_mut() {
                normalize_cli_text(field);
            }
        }
        Value::Array(values) => {
            for value in values {
                normalize_cli_text(value);
            }
        }
        _ => {}
    }
}

fn print_cli_document(mut value: Value) {
    normalize_cli_text(&mut value);
    println!("{value}");
}

fn client_request(args: &[String], route: &str, mime: &str, data: &[u8]) -> Result<()> {
    let path = opt(args, "--session").context("需要 --session")?;
    let desc: Value = serde_json::from_slice(&fs::read(path)?)?;
    let addr: SocketAddr = desc["addr"].as_str().context("无效地址")?.parse()?;
    ensure!(addr.ip().is_loopback(), "只允许连接本机草稿");
    let token = desc["token"].as_str().context("无效令牌")?;
    Uuid::parse_str(token)?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        let mut s = TcpStream::connect(addr)?;
        write!(
            s,
            "POST {route} HTTP/1.0\r\nHost: {addr}\r\nAuthorization: Bearer {token}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            data.len()
        )?;
        s.write_all(data)?;
        let mut answer = String::new();
        s.read_to_string(&mut answer)?;
        let (status, payload) = answer.split_once("\r\n\r\n").context("服务响应不完整")?;
        let line = status.lines().next().unwrap_or("");
        if line.contains(" 425 ") && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(125));
            continue;
        }
        ensure!(line.contains(" 200 "), "{payload}");
        println!("{payload}");
        return Ok(());
    }
}
fn presentation_command(command: impl FnOnce() -> Result<()> + Send + 'static) -> Result<()> {
    // Opening PPTX files and restoring drafts can decode deeply nested chart styles.
    std::thread::Builder::new()
        .name("presentation-commands".into())
        .stack_size(8 * 1024 * 1024)
        .spawn(command)?
        .join()
        .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
}

fn main() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("serve") | Some("create")
            if args[0] == "serve" || opt(&args, "--session").is_some() =>
        {
            let new = args[0] == "create";
            presentation_command(move || serve(&args[1..], new))
        }
        Some("create") => {
            let mut draft = Draft::create(Path::new(args.get(1).context("需要新建路径")?))?;
            draft.save()?;
            println!(
                "{}",
                json!({"path": draft.path, "slides": draft.deck.slides.len()})
            );
            Ok(())
        }
        Some("inspect") => presentation_command(move || {
            print_cli_document(state(&Draft::open(Path::new(
                args.get(1).context("缺少路径")?,
            ))?));
            Ok(())
        }),
        Some("add" | "remove")
            if args
                .get(1)
                .is_some_and(|path| path.ends_with("/animations")) =>
        {
            let path = &args[1];
            let add = args[0] == "add";
            let mut values = BTreeMap::new();
            for pair in args.windows(2).filter(|pair| pair[0] == "--prop") {
                let (name, value) = pair[1].split_once('=').context("需要 属性=值")?;
                ensure!(
                    if add {
                        matches!(name, "target" | "effect")
                    } else {
                        name == "timingId"
                    },
                    "未知动画属性：{name}"
                );
                ensure!(values.insert(name, value).is_none(), "动画属性重复");
            }
            let mut request = json!({
                "path": path,
                "version": opt(&args, "--expect-version").context("缺少动画版本")?.parse::<u64>()?,
                "orderVersion": opt(&args, "--order-version").map(str::parse::<u64>).transpose()?,
                "slide": opt(&args, "--object"),
            });
            if add {
                request["op"] = json!("addAnimation");
                request["target"] = json!(
                    values
                        .get("target")
                        .context("缺少 target")?
                        .parse::<u32>()?
                );
                request["effect"] = json!(values.get("effect").context("缺少 effect")?);
            } else {
                request["op"] = json!("removeAnimation");
                request["timingId"] = json!(
                    values
                        .get("timingId")
                        .context("缺少 timingId")?
                        .parse::<u32>()?
                );
            }
            client(&args, request)
        }
        Some("add") if opt(&args, "--type") == Some("run") => {
            let (path, after) = match relative_placement(&args)? {
                Some(InsertionPlacement::Before(path)) => (path, false),
                Some(InsertionPlacement::After(path)) => (path, true),
                _ => bail!("需要 --before 或 --after find:文字"),
            };
            ensure!(
                opt(&args, "--index").is_none(),
                "文字锚点不能和 --index 同用"
            );
            let needle = path.strip_prefix("find:").context("需要 find:文字锚点")?;
            let mut text = None;
            let mut regex = None;
            for pair in args.windows(2).filter(|pair| pair[0] == "--prop") {
                let (key, value) = pair[1].split_once('=').context("属性格式为 名称=值")?;
                match key {
                    "text" => ensure!(text.replace(value).is_none(), "区间文字重复"),
                    "regex" => ensure!(
                        regex.replace(value.parse::<bool>()?).is_none(),
                        "正则选项重复"
                    ),
                    _ => bail!("未知的文字区间属性 {key}"),
                }
            }
            let shorthand = needle
                .strip_prefix("r\"")
                .and_then(|body| body.strip_suffix('"'));
            let regex = regex.unwrap_or(shorthand.is_some());
            let anchor = TextAnchor {
                needle: if regex {
                    shorthand.unwrap_or(needle)
                } else {
                    needle
                }
                .into(),
                after,
                regex,
            };
            client(
                &args,
                json!({"op":"insertRun","path":args.get(1).context("缺少形状或段落路径")?,
                    "version":opt(&args,"--expect-version").context("缺少文字版本")?.parse::<u64>()?,
                    "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    "object":opt(&args,"--object"),"anchor":anchor,"text":text.context("缺少 --prop text=内容")?}),
            )
        }
        Some("add") if opt(&args, "--type") == Some("placeholder") => {
            let path = args.get(1).context("需要幻灯片或模板路径")?;
            if is_template_path(path) {
                ensure!(template_path(path).1.is_none(), "请指定母版或版式路径");
                let mut kind = None;
                let mut text = None;
                for property in object_properties(&args) {
                    match property.split_once('=') {
                        Some(("phType", value)) if kind.is_none() => kind = Some(value),
                        Some(("text", value)) if text.is_none() => text = Some(value),
                        _ => bail!("模板占位符只接受 phType 和 text 属性，各指定一次"),
                    }
                }
                return client(
                    &args,
                    json!({"op":"setTemplate","path":path,
                        "version":opt(&args,"--expect-version").context("缺少母版或版式版本")?.parse::<u64>()?,
                        "appearance":{"insert_object":{"placeholder":kind.context("需要指定 phType")?,"text":text.unwrap_or_default()}}}),
                );
            }
            let mut props = std::collections::BTreeMap::new();
            for property in args
                .windows(2)
                .filter(|pair| pair[0] == "--prop")
                .map(|pair| &pair[1])
            {
                let (name, value) = property
                    .split_once('=')
                    .context("占位符属性应为 --prop 名称=值")?;
                let name = match name {
                    "phType" | "type" | "phIndex" | "idx" => "selector",
                    "name" | "text" | "dateFormat" | "dateLanguage" => name,
                    _ => bail!("不支持的占位符属性 {name}"),
                };
                ensure!(props.insert(name, value).is_none(), "占位符属性重复");
            }
            let selector = props
                .get("selector")
                .context("需要指定 phType 或 phIndex")?;
            let layout_version = opt(&args, "--layout-version")
                .map(str::parse::<u64>)
                .transpose()?;
            let date_format = props
                .get("dateFormat")
                .map(|value| value.parse::<u8>())
                .transpose()?;
            client(
                &args,
                json!({"op":"insertPlaceholder", "path":args.get(1).context("需要幻灯片路径")?,
                "version":opt(&args,"--expect-version").context("缺少页序版本")?.parse::<u64>()?,
                "placeholder":{"selector":selector,"text":props.get("text").copied().unwrap_or_default(),"name":props.get("name"),"dateFormat":date_format,"dateLanguage":props.get("dateLanguage"),"layoutVersion":layout_version}}),
            )
        }
        Some("add") if opt(&args, "--type") == Some("textbox") => {
            let placement = insertion_order(&args)?;
            let mut text = None;
            let mut frame = [None; 4];
            for property in object_properties(&args) {
                let (key, value) = property.split_once('=').context("需要 属性=值")?;
                let axis = match key {
                    "text" => {
                        ensure!(text.replace(value).is_none(), "文本框属性 text 重复");
                        continue;
                    }
                    "x" => 0,
                    "y" => 1,
                    "width" => 2,
                    "height" => 3,
                    _ => bail!("未知的文本框属性 {key}"),
                };
                ensure!(
                    value.trim().parse::<f64>().is_err(),
                    "请为文本框属性 {key} 指定单位，如 100px 或 75pt"
                );
                ensure!(
                    frame[axis].replace(length_px(value.trim())?).is_none(),
                    "文本框属性 {key} 重复"
                );
            }
            client(
                &args,
                json!({"op":"textbox","path":args.get(1).context("需要幻灯片路径")?,"version":opt(&args,"--expect-version").context("缺少版本")?.parse::<u64>()?,"text":text.unwrap_or_default(),"frame":frame,"placement":placement}),
            )
        }
        Some("add") if opt(&args, "--type") == Some("group") => {
            let mut shapes = None;
            let mut name = None;
            for pair in args.windows(2).filter(|pair| pair[0] == "--prop") {
                let (key, value) = pair[1].split_once('=').context("需要 属性=值")?;
                match key {
                    "name" => ensure!(name.replace(value).is_none(), "重复的组合名称"),
                    "shapes" => ensure!(shapes.replace(value).is_none(), "重复的成员列表"),
                    _ => bail!("暂未支持此组合属性 {key}"),
                };
            }
            let path = args.get(1).context("需要幻灯片或模板路径")?;
            let version = opt(&args, "--expect-version")
                .context("缺少版本")?
                .parse::<u64>()?;
            let shapes = shapes.context("需要 --prop shapes=1,2")?;
            if is_template_path(path) {
                ensure!(template_path(path).1.is_none(), "请指定母版或版式路径");
                let objects = shapes
                    .split(',')
                    .map(|id| id.trim().parse::<u32>())
                    .collect::<std::result::Result<Vec<_>, _>>()
                    .context("请选择模板对象的原生编号")?;
                return client(
                    &args,
                    json!({"op":"setTemplate","path":path,"version":version,
                    "appearance":{"group_objects":{"objects":objects,"name":name}}}),
                );
            }
            client(
                &args,
                json!({"op":"groupObjects","path":path,"version":version,"shapes":shapes,"name":name}),
            )
        }
        Some("add") if opt(&args, "--type") == Some("series") => {
            let path = args.get(1).context("缺少图表路径")?;
            let mut name = None;
            let mut values = None;
            let mut x = None;
            let mut bubble_size = None;
            let mut group = None;
            for property in object_properties(&args) {
                let (key, value) = property.split_once('=').context("需要 属性=值")?;
                match key {
                    "name" => ensure!(name.replace(value).is_none(), "系列名称重复"),
                    "values" => ensure!(
                        values.replace(pptx::chart::cli_numbers(value)?).is_none(),
                        "系列数值重复"
                    ),
                    "x" => ensure!(
                        x.replace(pptx::chart::cli_numbers(value)?).is_none(),
                        "X 值重复"
                    ),
                    "bubbleSize" => ensure!(
                        bubble_size
                            .replace(pptx::chart::cli_numbers(value)?)
                            .is_none(),
                        "气泡尺寸重复"
                    ),
                    "group" => ensure!(group.replace(value).is_none(), "系列分组重复"),
                    _ => bail!("不支持的新增系列属性 {key}"),
                }
            }
            client(
                &args,
                json!({"op":"addChartSeries","path":path,"object":opt(&args,"--object"),
                "version":opt(&args,"--expect-version").context("缺少草稿版本")?.parse::<u64>()?,
                "series":{"name":name.context("缺少系列名称")?,"values":values.context("缺少系列数值")?,
                    "x":x,"bubbleSize":bubble_size,"group":group}}),
            )
        }
        Some("add") if opt(&args, "--type") == Some("chart") => {
            let placement = insertion_order(&args)?;
            let mut chart = parse_chart_request(&args)?;
            chart.layout_version = opt(&args, "--layout-version").map(str::parse).transpose()?;
            let path = args.get(1).context("需要幻灯片、母版或版式路径")?;
            let version = opt(&args, "--expect-version")
                .context("缺少版本")?
                .parse::<u64>()?;
            client(
                &args,
                json!({"op":"insertChart","path":path,"version":version,"chart":chart,"placement":placement}),
            )
        }
        Some("add") if opt(&args, "--type") == Some("freeform") => {
            let placement = insertion_order(&args)?;
            let mut properties = object_properties(&args);
            let (Some(property), None) = (properties.next(), properties.next()) else {
                bail!("需要 --prop path=JSON");
            };
            let path = property
                .strip_prefix("path=")
                .context("需要 --prop path=JSON")?;
            let freeform: pptx::FreeformPath = serde_json::from_str(path)?;
            client(
                &args,
                json!({"op":"insertFreeform","path":args.get(1).context("需要幻灯片路径")?,
                    "version":opt(&args,"--expect-version").context("缺少版本")?.parse::<u64>()?,
                    "freeform":freeform,"placement":placement}),
            )
        }
        Some("add") if opt(&args, "--type") == Some("shape") => {
            let placement = insertion_order(&args)?;
            let mut geometry = None;
            let mut drag = None;
            let mut fill = None;
            for prop in object_properties(&args) {
                let (key, value) = prop.split_once('=').context("需要 属性=值")?;
                match key {
                    "drag" => ensure!(drag.replace(parse_drag(value)?).is_none(), "坐标重复"),
                    "geometry" | "preset" => {
                        ensure!(geometry.replace(value).is_none(), "图形类型重复")
                    }
                    "gradient" | "fill.gradient" => ensure!(
                        fill.replace(document::FillStyle::gradient(serde_json::from_value(
                            parse_gradient(value)?
                        )?))
                        .is_none(),
                        "请只设置一种填充类型"
                    ),
                    "fillPattern" | "fillpattern" | "fill.pattern" => ensure!(
                        fill.replace(document::FillStyle::Pattern(parse_pattern(value)?))
                            .is_none(),
                        "请只设置一种填充类型"
                    ),
                    _ => bail!("暂未支持此新增图形属性 {key}"),
                }
            }
            client(
                &args,
                json!({"op":"insertShape","path":args.get(1).context("需要幻灯片路径")?,"version":opt(&args,"--expect-version").context("缺少版本")?.parse::<u64>()?,"geometry":geometry.unwrap_or("rect"),"drag":drag,"fill":fill,"placement":placement}),
            )
        }
        Some("add")
            if matches!(
                opt(&args, "--type"),
                Some("connector" | "connection" | "line")
            ) =>
        {
            let placement = insertion_order(&args)?;
            let mut ends = [None, None];
            let mut preset = None;
            let mut drag = None;
            let mut bindings: [ConnectionRequest; 2] = Default::default();
            for prop in object_properties(&args) {
                let (key, value) = prop.split_once('=').context("需要 属性=值")?;
                let i = match key {
                    "endpoints" | "drag" => {
                        ensure!(drag.replace(parse_drag(value)?).is_none(), "坐标重复");
                        continue;
                    }
                    "from" | "startShape" | "to" | "endShape" => {
                        let end = usize::from(matches!(key, "to" | "endShape"));
                        ensure!(
                            bindings[end].target.replace(value.into()).is_none(),
                            "连接对象重复"
                        );
                        continue;
                    }
                    "fromSide" | "startSide" | "toSide" | "endSide" => {
                        let end = usize::from(matches!(key, "toSide" | "endSide"));
                        ensure!(
                            bindings[end].side.replace(value.into()).is_none(),
                            "连接点方向重复"
                        );
                        continue;
                    }
                    "fromIdx" | "startIdx" | "toIdx" | "endIdx" => {
                        let end = usize::from(matches!(key, "toIdx" | "endIdx"));
                        ensure!(
                            bindings[end].index.replace(value.parse()?).is_none(),
                            "连接点索引重复"
                        );
                        continue;
                    }
                    "preset" => {
                        ensure!(preset.is_none(), "连线预设重复");
                        preset = Some(
                            document::GeometryKind::connector_preset(value)
                                .with_context(|| format!("暂未支持此连线预设 {value}"))?,
                        );
                        continue;
                    }
                    "headEnd" | "headend" => 0,
                    "tailEnd" | "tailend" => 1,
                    _ => bail!("暂未支持此连线属性 {key}={value}"),
                };
                ensure!(ends[i].is_none(), "箭头属性重复");
                ends[i] = Some(document::ArrowEnd::default().edited(value)?);
            }
            let arrows = ends
                .iter()
                .any(Option::is_some)
                .then(|| ends.map(Option::unwrap_or_default));
            let bind = bindings
                .iter()
                .any(|binding| {
                    binding.target.is_some() || binding.side.is_some() || binding.index.is_some()
                })
                .then_some(bindings);
            client(
                &args,
                json!({"op":"insertShape","path":args.get(1).context("需要幻灯片或模板路径")?,"version":opt(&args,"--expect-version").context("缺少版本")?.parse::<u64>()?,"geometry":preset.unwrap_or(document::GeometryKind::Line),"arrows":arrows,"bind":bind,"drag":drag,"placement":placement}),
            )
        }
        Some("add") if matches!(opt(&args, "--type"), Some("picture" | "pic")) => {
            let placement = insertion_order(&args)?;
            let path = args.get(1).context("需要幻灯片或模板路径")?;
            let version = opt(&args, "--expect-version")
                .context("缺少目标版本")?
                .parse::<u64>()?;
            let mut src = None;
            let mut slot = None;
            let mut name = None;
            for property in object_properties(&args) {
                let (key, value) = property
                    .split_once('=')
                    .context("图片属性应为 --prop 名称=值")?;
                match key {
                    "src" | "path" => ensure!(src.replace(value).is_none(), "图片路径重复"),
                    "placeholder" => ensure!(slot.replace(value).is_none(), "图片槽位重复"),
                    "name" => ensure!(name.replace(value.to_owned()).is_none(), "图片名称重复"),
                    _ => bail!("不支持的图片属性 {key}"),
                }
            }
            let src = src.context("请用 --prop src=图片路径")?;
            if is_template_path(path) {
                ensure!(
                    slot.is_none() && name.is_none() && placement.is_none(),
                    "模板图片按顺序添加到最前层，仅接受 src 属性"
                );
                let (base, parent) = template_insert_target(path)?;
                return upload_template_picture(
                    &args,
                    src,
                    json!({"target":base,"version":version,"appearance":{"insert_picture":true,"insert_parent":parent}}),
                );
            }
            let page = indexed(path.strip_prefix('/').context("需要 /slide[N]")?, "slide")? + 1;
            ensure!(slot.is_some() || name.is_none(), "只可为占位符图片指定名称");
            ensure!(
                slot.is_none() || placement.is_none(),
                "占位符图片沿用槽位的叠放顺序"
            );
            let mut data = Vec::new();
            fs::File::open(src)?
                .take(pptx::MAX_INSERT_IMAGE as u64 + 1)
                .read_to_end(&mut data)?;
            ensure!(data.len() <= pptx::MAX_INSERT_IMAGE, "图片不能超过 16 MiB");
            let mut route = format!("/picture/{page}/{version}");
            if let Some(selector) = slot {
                route.push_str("/placeholder");
                let request = draft::PictureSlotRequest {
                    selector: selector.to_owned(),
                    layout_version: opt(&args, "--layout-version")
                        .context("缺少版式版本 --layout-version")?
                        .parse()?,
                    name,
                };
                let mut payload = serde_json::to_vec(&request)?;
                payload.push(b'\n');
                payload.append(&mut data);
                data = payload;
            } else if let Some(placement) = placement {
                route.push_str("/placement");
                let mut payload = serde_json::to_vec(&placement)?;
                payload.push(b'\n');
                payload.append(&mut data);
                data = payload;
            }
            client_request(&args, &route, "application/octet-stream", &data)
        }
        Some("add") if matches!(opt(&args, "--type"), Some("video" | "audio" | "media")) => {
            let path = args
                .get(1)
                .and_then(|target| target.strip_prefix('/'))
                .context("需要 /slide[N]")?;
            let page = indexed(path, "slide")? + 1;
            let version = opt(&args, "--expect-version")
                .context("缺少页序版本")?
                .parse::<u64>()?;
            let mut media = None;
            let mut poster = None;
            let mut name = None;
            let mut frame = [None; 4];
            for prop in object_properties(&args) {
                let (key, value) = prop.split_once('=').context("需要 属性=值")?;
                match key {
                    "src" | "path" => ensure!(media.replace(value).is_none(), "媒体源重复"),
                    "poster" => ensure!(poster.replace(value).is_none(), "媒体封面重复"),
                    "name" => ensure!(name.replace(value.to_owned()).is_none(), "媒体名称重复"),
                    "x" | "y" | "width" | "height" => {
                        let axis = ["x", "y", "width", "height"]
                            .iter()
                            .position(|&name| name == key)
                            .unwrap();
                        ensure!(
                            frame[axis].replace(length_px(value)?).is_none(),
                            "媒体坐标重复"
                        );
                    }
                    _ => bail!("未知的媒体属性 {key}"),
                }
            }
            let source = media.context("请用 --prop src=本机媒体文件")?;
            let format = local_media_format(source)?;
            ensure!(
                opt(&args, "--type")
                    .is_some_and(|kind| kind == "media" || kind == format.kind().name()),
                "媒体与对象类型不匹配"
            );
            let mut bytes = Vec::new();
            if let Some(path) = poster {
                fs::File::open(path)?
                    .take(pptx::MAX_INSERT_IMAGE as u64 + 1)
                    .read_to_end(&mut bytes)?;
                ensure!(bytes.len() <= pptx::MAX_INSERT_IMAGE, "图片不能超过 16 MiB");
                ensure!(!bytes.is_empty(), "媒体封面为空");
            }
            let upload = MediaUpload {
                format,
                name,
                frame,
                poster_length: bytes.len(),
                placement: insertion_order(&args)?,
            };
            let mut data = serde_json::to_vec(&upload)?;
            data.push(b'\n');
            data.append(&mut bytes);
            let offset = data.len();
            fs::File::open(source)?
                .take(pptx::MAX_INSERT_MEDIA as u64 + 1)
                .read_to_end(&mut data)?;
            ensure!(
                data.len() - offset <= pptx::MAX_INSERT_MEDIA,
                "媒体不能超过 64 MiB"
            );
            client_request(
                &args,
                &format!("/media/insert/{page}/{version}"),
                "application/octet-stream",
                &data,
            )
        }
        Some("add") if opt(&args, "--type") == Some("table") => {
            let placement = insertion_order(&args)?;
            let mut table = serde_json::Map::new();
            for prop in object_properties(&args) {
                let (key, value) = prop.split_once('=').context("属性格式为 名称=值")?;
                let value = match key {
                    "rows" | "cols" => json!(value.parse::<usize>()?),
                    "x" | "y" | "width" | "height" => json!(length_px(value)?),
                    "colWidths" => json!(
                        value
                            .split([',', ';'])
                            .map(length_px)
                            .collect::<Result<Vec<_>>>()?
                    ),
                    "name" | "headerFill" | "bodyFill" | "placeholder" => json!(value),
                    "data" if value.starts_with('[') => serde_json::from_str(value)?,
                    "data" => json!(
                        value
                            .split(';')
                            .map(|row| row.split(',').collect::<Vec<_>>())
                            .collect::<Vec<_>>()
                    ),
                    _ => bail!("未知的表格属性 {key}"),
                };
                ensure!(
                    table.insert(key.to_owned(), value).is_none(),
                    "表格属性 {key} 重复"
                );
            }
            if let Some(version) = opt(&args, "--layout-version") {
                table.insert("layoutVersion".into(), json!(version.parse::<u64>()?));
            }
            client(
                &args,
                json!({"op":"insertTable", "table":table,
                "path":args.get(1).context("需要幻灯片路径")?,
                "version":opt(&args,"--expect-version").context("缺少版本")?.parse::<u64>()?,
                "placement":placement}),
            )
        }
        Some("add") if matches!(opt(&args, "--type"), Some("row" | "tr" | "column" | "col")) => {
            let row = matches!(opt(&args, "--type"), Some("row" | "tr"));
            let mut at = None;
            let mut size = None;
            let mut values = Vec::<String>::new();
            for pair in args.windows(2).filter(|pair| pair[0] == "--prop") {
                let (key, value) = pair[1].split_once('=').context("属性格式为 名称=值")?;
                match key {
                    "at" => at = Some(value.parse::<usize>()?),
                    "height" if row => size = Some(table_size(value)?),
                    "width" if !row => size = Some(table_size(value)?),
                    _ if row && key.starts_with('c') => {
                        let column = key[1..].parse::<usize>()?;
                        ensure!((1..=256).contains(&column), "列号越界");
                        if values.len() < column {
                            values.resize(column, String::new());
                        }
                        values[column - 1] = value.to_owned();
                    }
                    _ => bail!("未知的表格行列属性 {key}"),
                }
            }
            let edit = if row {
                json!({"kind":"insertRow", "at":at, "size":size, "values":values})
            } else {
                json!({"kind":"insertColumn", "at":at, "size":size})
            };
            client(
                &args,
                json!({"op":"tableLayout","path":args.get(1).context("需要表格路径")?,
                "object":opt(&args,"--object"),"edit":edit,
                "version":opt(&args,"--expect-version").context("缺少表格结构版本")?.parse::<u64>()?}),
            )
        }
        Some("add") if opt(&args, "--type").is_some_and(|t| t != "slide") => {
            bail!("不支持此新增对象类型")
        }
        Some("copy") if args.get(1).is_some_and(|path| is_template_path(path)) => {
            let path = &args[1];
            ensure!(template_path(path).1.is_some(), "请选择要复制的模板对象");
            client(
                &args,
                json!({"op":"setTemplate", "path":path, "copyObject":true,
                "version":opt(&args,"--expect-version").context("缺少模板版本")?.parse::<u64>()?}),
            )
        }
        Some(op @ ("add" | "copy")) => client(
            &args,
            json!({"op":op,"path":args.get(1).context("缺少幻灯片路径")?,"placement":relative_placement(&args)?,
                "version":opt(&args,"--expect-version").context("缺少页序版本")?.parse::<u64>()?}),
        ),
        Some("remove") => {
            let path = args.get(1).context("缺少幻灯片或对象路径")?;
            let object = path.trim_start_matches('/').contains('/');
            let version = opt(&args, "--expect-version")
                .context("缺少版本")?
                .parse::<u64>()?;
            if let Some((table, part)) = path.rsplit_once('/')
                && table.contains("/table[")
                && let Some(tag) = ["tr", "col"]
                    .into_iter()
                    .find(|tag| part.starts_with(&format!("{tag}[")))
            {
                let at = indexed(part, tag)? + 1;
                return client(
                    &args,
                    json!({"op":"tableLayout","path":table,"version":version,
                    "object":opt(&args,"--object"),"edit":{"kind":if tag == "tr" {"deleteRow"}else{"deleteColumn"},"at":at}}),
                );
            }
            client(
                &args,
                json!({"op":if object {"removeObject"} else {"remove"},
                "path":path,"version":version,"object":opt(&args,"--object")}),
            )
        }
        Some("move")
            if args
                .get(1)
                .is_some_and(|path| path.ends_with("/animations")) =>
        {
            let timing = opt(&args, "--timing-id")
                .context("缺少动画编号 --timing-id")?
                .parse::<u32>()?;
            let direction = opt(&args, "--to").context("缺少 earlier 或 later")?;
            ensure!(
                matches!(direction, "earlier" | "later"),
                "动画步骤只支持 earlier 或 later"
            );
            client(
                &args,
                json!({
                    "op":"moveAnimationStep", "path":args[1], "timingId":timing,
                    "direction":direction, "slide":opt(&args,"--object"),
                    "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    "version":opt(&args,"--expect-version").context("缺少动画版本")?.parse::<u64>()?,
                }),
            )
        }
        Some("move") => client(
            &args,
            json!({"op":"move","path":args.get(1).context("缺少页面路径")?,
            "to":opt(&args,"--to").context("缺少目标页号")?.parse::<usize>()?,
            "version":opt(&args,"--expect-version").context("缺少页序版本")?.parse::<u64>()?}),
        ),
        Some("query") => client(
            &args,
            json!({"op":"query","selector":args.get(1).context("缺少选择器")?}),
        ),
        Some("get") => {
            let path = args.get(1).filter(|p| p.starts_with('/'));
            ensure!(
                path.is_none() || opt(&args, "--object").is_none(),
                "请选择对象路径或稳定 ID"
            );
            client(
                &args,
                json!({"op":"get","object":opt(&args,"--object"),"path":path}),
            )
        }
        Some(action @ ("replace" | "format")) => {
            let path = args.get(1).context("缺少形状或段落路径")?;
            let start = opt(&args, "--start")
                .context("缺少 --start")?
                .parse::<usize>()?;
            let end = opt(&args, "--end")
                .context("缺少 --end")?
                .parse::<usize>()?;
            let version = opt(&args, "--expect-version")
                .context("缺少文字版本")?
                .parse::<u64>()?;
            let order_version = opt(&args, "--order-version")
                .map(str::parse::<u64>)
                .transpose()?;
            let mut payload = json!({
                "path":path, "start":start, "end":end, "version":version,
                "object":opt(&args,"--object"), "orderVersion":order_version
            });
            if action == "format" {
                let (style, text) = parse_run_properties(
                    args.windows(2)
                        .filter(|pair| pair[0] == "--prop")
                        .map(|pair| pair[1].as_str()),
                )?;
                ensure!(
                    text.is_none() && opt(&args, "--text").is_none(),
                    "选区样式请通过 --prop 提交"
                );
                ensure!(!style.is_empty(), "缺少要修改的 --prop 文字样式");
                if path.ends_with("/notes") {
                    payload["op"] = json!("formatNoteRange");
                    payload["slide"] = payload["object"].take();
                } else {
                    payload["op"] = json!("formatRange");
                }
                payload["style"] = json!(style);
            } else {
                payload["op"] = json!("replace");
                payload["text"] =
                    json!(opt(&args, "--text").context("缺少 --text，删除选区请传空字符串")?);
            }
            client(&args, payload)
        }
        Some("table-edit") => {
            let edit: Value = serde_json::from_str(opt(&args, "--edit").context("缺少 --edit JSON")?)?;
            client(&args, json!({"op":"tableLayout","path":args.get(1).context("需要表格路径")?,
                "object":opt(&args,"--object"),"edit":edit,
                "version":opt(&args,"--expect-version").context("缺少表格结构版本")?.parse::<u64>()?}))
        }
        Some("set") => {
            let version: u64 = opt(&args, "--expect-version")
                .or_else(|| opt(&args, "--expect-text-version"))
                .context("缺少版本")?
                .parse()?;
            let path = args.get(1).filter(|p| p.starts_with('/'));
            let id = opt(&args, "--object").unwrap_or("");
            ensure!(path.is_some() || !id.is_empty(), "需要对象路径或稳定标识");
            let properties = args.windows(2).filter(|pair| pair[0] == "--prop");
            if let Some(path) = path.filter(|path| path.ends_with("/animations")) {
                let page = path
                    .strip_prefix('/')
                    .unwrap()
                    .strip_suffix("/animations")
                    .unwrap();
                indexed(page, "slide")?;
                let mut values = BTreeMap::new();
                for pair in properties {
                    let (key, value) = pair[1].split_once('=').context("需要 属性=值")?;
                    ensure!(
                        matches!(
                            key,
                            "timingId"
                                | "effect"
                                | "direction"
                                | "motionPath"
                                | "motionOrigin"
                                | "widthPercent"
                                | "heightPercent"
                                | "autoReverse"
                                | "spinDegrees"
                                | "spinAutoReverse"
                                | "rewindAtEnd"
                                | "repeat"
                                | "repeatCount"
                                | "repeatDurationMs"
                                | "accelerate"
                                | "decelerate"
                                | "durationMs"
                                | "delayMs"
                                | "start"
                                | "triggerObject"
                                | "referenceTimingId"
                        ),
                        "未知动画属性：{key}"
                    );
                    ensure!(values.insert(key, value).is_none(), "动画属性重复");
                }
                let motion_origin = values.remove("motionOrigin");
                ensure!(
                    motion_origin.is_none() || values.contains_key("motionPath"),
                    "motionOrigin 需要配合 motionPath"
                );
                if let Some(rewind) = values.get("rewindAtEnd") {
                    ensure!(
                        values
                            .keys()
                            .all(|key| matches!(*key, "timingId" | "rewindAtEnd")),
                        "结束后复位只接受 timingId 和 rewindAtEnd"
                    );
                    return client(
                        &args,
                        json!({
                            "op": "setAnimationRewind", "path": path, "version": version,
                            "slide": Some(id).filter(|id| !id.is_empty()),
                            "timingId": values.get("timingId").context("缺少 timingId")?.parse::<u32>()?,
                            "rewindAtEnd": rewind.parse::<bool>()?,
                        }),
                    );
                }
                let speed_properties = ["accelerate", "decelerate"];
                if speed_properties.iter().any(|key| values.contains_key(key)) {
                    ensure!(
                        values
                            .keys()
                            .all(|key| *key == "timingId" || speed_properties.contains(key)),
                        "速度设置只接受 timingId、accelerate 和 decelerate"
                    );
                    let percent = |name| -> Result<Option<u32>> {
                        values
                            .get(name)
                            .map(|value| {
                                let value = value.parse::<f64>()?;
                                ensure!(
                                    (0.0..=100.0).contains(&value),
                                    "加速或减速比例须在 0 到 100% 之间"
                                );
                                Ok((value * 1000.).round() as u32)
                            })
                            .transpose()
                    };
                    return client(
                        &args,
                        json!({
                            "op": "setAnimationSpeed", "path": path, "version": version,
                            "slide": Some(id).filter(|id| !id.is_empty()),
                            "timingId": values.get("timingId").context("缺少计时节点")?.parse::<u32>()?,
                            "speed": [percent("accelerate")?, percent("decelerate")?],
                        }),
                    );
                }
                let repeat_properties = ["repeat", "repeatCount", "repeatDurationMs"];
                if repeat_properties.iter().any(|key| values.contains_key(key)) {
                    ensure!(
                        values
                            .keys()
                            .all(|key| *key == "timingId" || repeat_properties.contains(key)),
                        "设置重复时只接受 timingId、repeat、repeatCount 和 repeatDurationMs"
                    );
                    let mode = values.get("repeat").copied();
                    ensure!(
                        matches!(mode, Some("none" | "indefinite") | None),
                        "repeat 应为 none 或 indefinite"
                    );
                    let count = values
                        .get("repeatCount")
                        .map(|value| -> Result<u32> {
                            let count = value.parse::<f64>()? * 1000.;
                            ensure!(
                                (1000. ..=f64::from(u32::MAX)).contains(&count),
                                "重复次数超出允许范围"
                            );
                            Ok(count.round() as u32)
                        })
                        .transpose()?;
                    let duration = values
                        .get("repeatDurationMs")
                        .map(|value| value.parse::<u32>())
                        .transpose()?;
                    ensure!(
                        mode.is_none() || count.is_none() && duration.is_none(),
                        "连续或取消重复不能与次数或时长同时设置"
                    );
                    return client(
                        &args,
                        json!({
                            "op": "setAnimationRepeat", "path": path, "version": version,
                            "slide": Some(id).filter(|id| !id.is_empty()),
                            "orderVersion": opt(&args, "--order-version").map(str::parse::<u64>).transpose()?,
                            "timingId": values.get("timingId").context("缺少 timingId")?.parse::<u32>()?,
                            "repeat": { "countThousandths": count, "durationMs": duration, "indefinite": mode == Some("indefinite") },
                        }),
                    );
                }
                if values.contains_key("spinDegrees") || values.contains_key("spinAutoReverse") {
                    ensure!(
                        values.keys().all(|key| matches!(
                            *key,
                            "timingId" | "spinDegrees" | "spinAutoReverse"
                        )),
                        "修改旋转时只接受 timingId、spinDegrees 和 spinAutoReverse"
                    );
                    let degrees = values
                        .get("spinDegrees")
                        .map(|value| value.parse::<f64>())
                        .transpose()?;
                    ensure!(degrees.is_none_or(f64::is_finite), "旋转角度需要为有限数字");
                    return client(
                        &args,
                        json!({
                            "op": "setAnimationSpin", "path": path, "version": version,
                            "slide": Some(id).filter(|id| !id.is_empty()),
                            "orderVersion": opt(&args, "--order-version").map(str::parse::<u64>).transpose()?,
                            "timingId": values.get("timingId").context("缺少 timingId")?.parse::<u32>()?,
                            "spinDegrees": degrees,
                            "spinAutoReverse": values.get("spinAutoReverse").map(|value| value.parse::<bool>()).transpose()?,
                        }),
                    );
                }
                let scale_properties = ["widthPercent", "heightPercent", "autoReverse"];
                if scale_properties.iter().any(|key| values.contains_key(key)) {
                    ensure!(
                        values
                            .keys()
                            .all(|key| *key == "timingId" || scale_properties.contains(key)),
                        "修改缩放时只接受 timingId、widthPercent、heightPercent 和 autoReverse"
                    );
                    let percent = |key| -> Result<Option<f64>> {
                        values
                            .get(key)
                            .map(|value| {
                                let percent = value.parse::<f64>()?;
                                ensure!(percent.is_finite(), "缩放比例需要为有限数字");
                                Ok(percent)
                            })
                            .transpose()
                    };
                    return client(
                        &args,
                        json!({
                            "op": "setAnimationScaleEmphasis", "path": path, "version": version,
                            "slide": Some(id).filter(|id| !id.is_empty()),
                            "orderVersion": opt(&args, "--order-version").map(str::parse::<u64>).transpose()?,
                            "timingId": values.get("timingId").context("缺少 timingId")?.parse::<u32>()?,
                            "widthPercent": percent("widthPercent")?,
                            "heightPercent": percent("heightPercent")?,
                            "autoReverse": values.get("autoReverse").map(|value| value.parse::<bool>()).transpose()?,
                        }),
                    );
                }
                if let Some(property) = ["effect", "direction", "motionPath"]
                    .into_iter()
                    .find(|property| values.contains_key(property))
                {
                    ensure!(
                        values.len() == 2 && values.contains_key("timingId"),
                        "修改动画特效、方向或路径时只接受 timingId 和 {property}"
                    );
                    let op = match property {
                        "effect" => "replaceAnimationEffect",
                        "direction" => "setAnimationDirection",
                        _ => "setAnimationMotionPath",
                    };
                    return client(
                        &args,
                        json!({
                            "op": op, "path": path, "version": version,
                            "slide": Some(id).filter(|id| !id.is_empty()),
                            "orderVersion": opt(&args, "--order-version").map(str::parse::<u64>).transpose()?,
                            "timingId": values["timingId"].parse::<u32>()?, (property): values[property],
                            "motionOrigin": motion_origin,
                        }),
                    );
                }
                return client(
                    &args,
                    json!({
                        "op": "setAnimationTiming", "path": path, "version": version,
                        "slide": Some(id).filter(|id| !id.is_empty()),
                        "orderVersion": opt(&args, "--order-version").map(str::parse::<u64>).transpose()?,
                        "timingId": values.get("timingId").context("缺少 timingId")?.parse::<u32>()?,
                        "durationMs": values.get("durationMs").map(|value| value.parse::<u32>()).transpose()?,
                        "delayMs": values.get("delayMs").map(|value| value.parse::<u32>()).transpose()?,
                        "start": values.get("start"),
                        "triggerObject": values.get("triggerObject").map(|value| value.parse::<u32>()).transpose()?,
                        "referenceTimingId": values.get("referenceTimingId").map(|value| value.parse::<u32>()).transpose()?,
                    }),
                );
            }
            if path.is_some_and(|path| path == "/show") {
                let mut settings = serde_json::Map::new();
                for pair in properties {
                    let (key, value) = pair[1].split_once('=').context("需要 属性=值")?;
                    let value = match key {
                        "looping" | "useTimings" | "showAnimation" => json!(value.parse::<bool>()?),
                        "showType" => {
                            json!(serde_json::from_value::<document::ShowType>(json!(value))?)
                        }
                        "slideRange" => {
                            ensure!(
                                settings.insert("customShow".into(), Value::Null).is_none(),
                                "放映范围只能指定一次"
                            );
                            if value == "all" {
                                Value::Null
                            } else {
                                let (start, end) =
                                    value.split_once('-').context("页码范围应为 起始-结束")?;
                                json!([start.parse::<usize>()?, end.parse::<usize>()?])
                            }
                        }
                        "customShow" => {
                            ensure!(
                                settings.insert("slideRange".into(), Value::Null).is_none(),
                                "放映范围只能指定一次"
                            );
                            json!(value.parse::<u32>()?)
                        }
                        "customShows" => serde_json::from_str(value)?,
                        _ => bail!("未知放映设置：{key}"),
                    };
                    ensure!(
                        settings.insert(key.into(), value).is_none(),
                        "放映设置重复：{key}"
                    );
                }
                ensure!(!settings.is_empty(), "缺少放映设置");
                return client(
                    &args,
                    json!({"op":"setShowSettings","settings":settings,"version":version}),
                );
            }
            if let Some((path, child)) =
                path.and_then(|path| split_chart_child(path).map(|(_, child)| (path, child)))
            {
                let mut data = BTreeMap::new();
                for pair in properties {
                    let (key, value) = pair[1].split_once('=').context("需要 属性=值")?;
                    ensure!(data.insert(key, value).is_none(), "图表系列属性重复 {key}");
                }
                return client(
                    &args,
                    json!({"op":if child.starts_with("axis[") {"setChartAxis"} else {"setChartSeries"},
                        "path":path,"properties":data,"version":version,
                        "object":Some(id).filter(|id| !id.is_empty()),
                        "styleVersion":opt(&args,"--expect-style-version").map(str::parse::<u64>).transpose()?,
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?}),
                );
            }
            if let Some(file) = properties
                .clone()
                .find_map(|pair| pair[1].strip_prefix("bulletImage="))
            {
                ensure!(properties.count() == 1, "项目符号图片需单独提交");
                let path = path.context("项目符号图片需要段落路径")?;
                return upload_picture(
                    &args,
                    "/picture-bullet",
                    file,
                    json!({
                        "path":path, "version":version,
                        "object":Some(id).filter(|id| !id.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    }),
                );
            }
            if let Some(align) = properties
                .clone()
                .find_map(|pair| pair[1].strip_prefix("paragraphAlign="))
                && !path
                    .filter(|path| is_template_path(path))
                    .map(|path| template_cell_path(path))
                    .transpose()?
                    .is_some_and(|(_, cell)| cell.is_some())
            {
                ensure!(properties.count() == 1, "段落对齐需单独提交");
                let path = path.context("段落对齐需要段落路径")?;
                if is_template_path(path) {
                    ensure!(
                        template_paragraph_path(path)?.1.is_some(),
                        "模板段落对齐需要段落路径"
                    );
                    return client(
                        &args,
                        json!({
                            "op":"setTemplate", "path":path, "version":version, "paragraphAlign":align,
                            "part":Some(id).filter(|id| !id.is_empty()),
                        }),
                    );
                }
                return client(
                    &args,
                    json!({
                        "op":"setParagraphAlign", "path":path, "align":align, "version":version,
                        "object":Some(id).filter(|id| !id.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    }),
                );
            }
            if let Some(direction) = properties
                .clone()
                .find_map(|pair| pair[1].strip_prefix("paragraphDirection="))
            {
                ensure!(properties.count() == 1, "段落方向需单独提交");
                let path = path.context("段落方向需要段落路径")?;
                if is_template_path(path) {
                    ensure!(
                        template_paragraph_path(path)?.1.is_some(),
                        "模板段落方向需要段落路径"
                    );
                    return client(
                        &args,
                        json!({
                            "op":"setTemplate", "path":path, "version":version, "paragraphDirection":direction,
                            "part":Some(id).filter(|id| !id.is_empty()),
                        }),
                    );
                }
                return client(
                    &args,
                    json!({
                        "op":"setParagraphDirection", "path":path, "direction":direction, "version":version,
                        "object":Some(id).filter(|id| !id.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    }),
                );
            }
            if let Some(spacing) = properties
                .clone()
                .find_map(|pair| pair[1].strip_prefix("paragraphSpacing="))
            {
                ensure!(properties.count() == 1, "段落间距需单独提交");
                let path = path.context("段落间距需要段落路径")?;
                if is_template_path(path) {
                    ensure!(
                        template_paragraph_path(path)?.1.is_some(),
                        "模板段落间距需要段落路径"
                    );
                    return client(
                        &args,
                        json!({
                            "op":"setTemplate", "path":path, "version":version, "paragraphSpacing":spacing,
                            "part":Some(id).filter(|id| !id.is_empty()),
                        }),
                    );
                }
                return client(
                    &args,
                    json!({
                        "op":"setParagraphSpacing", "path":path, "spacing":spacing, "version":version,
                        "object":Some(id).filter(|id| !id.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    }),
                );
            }
            if let Some(indent) = properties
                .clone()
                .find_map(|pair| pair[1].strip_prefix("paragraphIndent="))
            {
                ensure!(properties.count() == 1, "段落缩进需单独提交");
                let path = path.context("段落缩进需要段落路径")?;
                if is_template_path(path) {
                    ensure!(
                        template_paragraph_path(path)?.1.is_some(),
                        "模板段落缩进需要段落路径"
                    );
                    return client(
                        &args,
                        json!({
                            "op":"setTemplate", "path":path, "version":version, "paragraphIndent":indent,
                            "part":Some(id).filter(|id| !id.is_empty()),
                        }),
                    );
                }
                return client(
                    &args,
                    json!({
                        "op":"setParagraphIndent", "path":path, "indent":indent, "version":version,
                        "object":Some(id).filter(|id| !id.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    }),
                );
            }
            if let Some(choice) = properties
                .clone()
                .find_map(|pair| pair[1].strip_prefix("bullet="))
            {
                ensure!(properties.count() == 1, "项目符号类型需单独提交");
                let path = path.context("项目符号类型需要段落路径")?;
                if is_template_path(path) {
                    ensure!(
                        template_paragraph_path(path)?.1.is_some(),
                        "模板项目符号需要段落路径"
                    );
                    return client(
                        &args,
                        json!({
                            "op":"setTemplate", "path":path, "version":version, "paragraphMarker":choice,
                            "part":Some(id).filter(|id| !id.is_empty()),
                        }),
                    );
                }
                return client(
                    &args,
                    json!({
                        "op":"setMarkerChoice", "path":path, "choice":choice, "version":version,
                        "object":Some(id).filter(|id| !id.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    }),
                );
            }
            if let Some(size) = properties
                .clone()
                .find_map(|pair| pair[1].strip_prefix("bulletSize="))
            {
                ensure!(properties.count() == 1, "项目符号字号需单独提交");
                let path = path.context("项目符号字号需要段落路径")?;
                return client(
                    &args,
                    json!({
                        "op":"setMarkerSize", "path":path, "size":size, "version":version,
                        "object":Some(id).filter(|id| !id.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    }),
                );
            }
            if let Some(order) = properties.clone().find_map(|pair| {
                pair[1]
                    .strip_prefix("zorder=")
                    .or_else(|| pair[1].strip_prefix("z-order="))
            }) {
                ensure!(properties.count() == 1, "叠放顺序须单独提交");
                return client(
                    &args,
                    json!({
                        "op":"reorderObjects", "path":path, "object":Some(id).filter(|s| !s.is_empty()),
                        "version":version, "zorder":order
                    }),
                );
            }
            let page_background = path
                .filter(|path| indexed(path.trim_start_matches('/'), "slide").is_ok())
                .filter(|_| {
                    properties
                        .clone()
                        .any(|pair| pair[1].to_ascii_lowercase().starts_with("background"))
                })
                .map(|path| format!("{path}/background"));
            if let Some(path) = page_background
                .as_deref()
                .or(path.map(String::as_str))
                .filter(|path| is_template_path(path) || slide_background_index(path).is_some())
                .filter(|path| {
                    !template_chart_path(path)
                        || object_properties(&args).all(|prop| {
                            prop.split_once('=').is_some_and(|(key, _)| {
                                matches!(
                                    key,
                                    "x" | "y"
                                        | "w"
                                        | "h"
                                        | "width"
                                        | "height"
                                        | "rotation"
                                        | "flipH"
                                        | "flipV"
                                        | "name"
                                )
                            })
                        })
                })
            {
                if template_cell_path(path)?.1.is_some() {
                    let mut request = json!({
                        "op":"setTemplate", "path":path, "version":version,
                        "part":Some(id).filter(|id| !id.is_empty()),
                    });
                    let mut props = object_properties(&args).peekable();
                    ensure!(props.peek().is_some(), "请指定要修改的单元格文字或样式");
                    for prop in props {
                        let (name, value) = prop
                            .split_once('=')
                            .context("模板单元格属性格式为名称=值")?;
                        ensure!(
                            matches!(
                                name,
                                "text"
                                    | "textAnchor"
                                    | "textOrientation"
                                    | "textInsets"
                                    | "textWrap"
                                    | "paragraphAlign"
                            ),
                            "不支持的模板单元格属性 {name}"
                        );
                        ensure!(request.get(name).is_none(), "模板单元格属性 {name} 重复");
                        request[name] = if name == "textInsets" {
                            json!(parse_text_insets(value)?)
                        } else {
                            json!(value)
                        };
                    }
                    return client(&args, request);
                }
                let (target, run) = template_run_path(path)?;
                if run.is_some()
                    || (template_path(target).1.is_some()
                        && args
                            .windows(2)
                            .any(|pair| pair[0] == "--prop" && pair[1].starts_with("text=")))
                {
                    let (style, text) = parse_run_properties(
                        args.windows(2)
                            .filter(|pair| pair[0] == "--prop")
                            .map(|pair| pair[1].as_str()),
                    )?;
                    ensure!(
                        text.is_some() || !style.is_empty(),
                        "缺少模板文字内容或样式"
                    );
                    return client(
                        &args,
                        json!({
                            "op":"setTemplate", "path":path, "version":version, "runStyle":style, "text":text,
                            "part":Some(id).filter(|id| !id.is_empty()),
                        }),
                    );
                }
                if template_path(path).1.is_some() {
                    let props: Vec<_> = object_properties(&args).collect();
                    if props.as_slice() == ["ungroup=true"] {
                        let (base, selector) = template_path(path);
                        let object = template_native_object(selector.context("需要模板组合路径")?)?
                            .context("请通过 object[ID] 指定模板组合")?;
                        return client(
                            &args,
                            json!({"op":"setTemplate","path":base,"version":version,
                            "appearance":{"ungroup_object":object}}),
                        );
                    }
                    if let [prop] = props.as_slice()
                        && let Some(source) = prop.strip_prefix("src=")
                    {
                        let (base, selector) = template_path(path);
                        let object = template_native_object(selector.context("需要模板对象路径")?)?
                            .context("请通过 object[ID] 指定模板图片")?;
                        return upload_template_picture(
                            &args,
                            source,
                            json!({
                                "target": base, "version": version,
                                "appearance": { "replace_picture": object },
                                "part": Some(id).filter(|id| !id.is_empty()),
                            }),
                        );
                    }
                    if let [prop] = props.as_slice()
                        && let Some(name) = prop.strip_prefix("name=")
                    {
                        return client(
                            &args,
                            json!({
                                "op":"setTemplate", "path":path, "version":version, "objectName":name,
                                "part":Some(id).filter(|id| !id.is_empty()),
                            }),
                        );
                    }
                    if let [prop] = props.as_slice()
                        && let Some(fill) = prop.strip_prefix("placeholderFill=")
                    {
                        return client(
                            &args,
                            json!({
                                "op": "setTemplate", "path": path, "version": version,
                                "placeholderFill": placeholder_fill_property(fill)?,
                                "part": Some(id).filter(|id| !id.is_empty()),
                            }),
                        );
                    }
                    let is_body_property = |prop: &str| {
                        prop.split_once('=').is_some_and(|(key, _)| {
                            matches!(
                                key,
                                "textOrientation" | "textAnchor" | "textInsets" | "textWrap"
                            )
                        })
                    };
                    if props.iter().any(|prop| is_body_property(prop)) {
                        let mut body = serde_json::Map::new();
                        for prop in props {
                            ensure!(is_body_property(prop), "请将模板文字体属性单独提交");
                            let (key, value) = prop.split_once('=').expect("已校验属性格式");
                            let value = if key == "textInsets" {
                                json!(parse_text_insets(value)?)
                            } else {
                                json!(value)
                            };
                            ensure!(
                                body.insert(key.into(), value).is_none(),
                                "模板文字体属性重复"
                            );
                        }
                        body.extend(
                            json!({
                                "op":"setTemplate", "path":path, "version":version,
                                "part":Some(id).filter(|id| !id.is_empty()),
                            })
                            .as_object()
                            .expect("请求对象")
                            .clone(),
                        );
                        return client(&args, Value::Object(body));
                    }
                    if let Some(paint) = template_paint_props(&args)? {
                        return client(
                            &args,
                            json!({
                                "op":"setTemplate", "path":path, "version":version, "paint":paint,
                                "part":Some(id).filter(|id| !id.is_empty()),
                            }),
                        );
                    }
                    let geometry = parse_template_geometry(&args)?;
                    return client(
                        &args,
                        json!({
                            "op":"setTemplate", "path":path, "version":version,
                            "bounds":geometry["bounds"], "crop":geometry["crop"],
                            "flips":geometry["flips"],
                            "pictureAppearance":geometry["pictureAppearance"],
                            "part":Some(id).filter(|id| !id.is_empty()),
                        }),
                    );
                }
                let mut appearance = serde_json::Map::new();
                let mut new_picture = None;
                let mut picture_options = serde_json::Map::new();
                let mut edge_options = serde_json::Map::new();
                let mut shadow_options = serde_json::Map::new();
                let mut outer_options = serde_json::Map::new();
                let mut reflection_options = serde_json::Map::new();
                let mut glow_options = serde_json::Map::new();
                let mut overlay_options = serde_json::Map::new();
                for prop in args.windows(2).filter(|pair| pair[0] == "--prop") {
                    let (key, value) = prop[1]
                        .split_once('=')
                        .context("母版和版式属性应为 --prop 名称=值")?;
                    let key = key.to_ascii_lowercase();
                    let (key, value) = match key.as_str() {
                        "name" | "background" => (key, json!(value)),
                        "backgroundoverlay"
                        | "backgroundoverlaycolor"
                        | "backgroundoverlaygradient"
                        | "backgroundoverlayopacity" => {
                            let (field, value) = match key.as_str() {
                                "backgroundoverlay" => {
                                    match value.trim().to_ascii_lowercase().as_str() {
                                        "on" | "true" => ("enabled", json!(true)),
                                        "off" | "false" | "none" => ("enabled", json!(false)),
                                        mode => (
                                            "mode",
                                            json!(
                                            serde_json::from_value::<document::BackgroundBlend>(
                                                json!(mode)
                                            )
                                            .context("背景混色模式无效")?
                                        ),
                                        ),
                                    }
                                }
                                "backgroundoverlaycolor" => ("color", json!(value)),
                                "backgroundoverlaygradient" => ("gradient", parse_gradient(value)?),
                                _ => ("opacity", json!(parse_opacity(value)?)),
                            };
                            ensure!(
                                overlay_options.insert(field.into(), value).is_none(),
                                "背景混色参数重复"
                            );
                            continue;
                        }
                        "backgroundreflection"
                        | "backgroundreflectionblur"
                        | "backgroundreflectiondistance"
                        | "backgroundreflectionangle"
                        | "backgroundreflectionfadeangle"
                        | "backgroundreflectionstartopacity"
                        | "backgroundreflectionendopacity"
                        | "backgroundreflectionstartposition"
                        | "backgroundreflectionendposition" => {
                            let suffix = key.strip_prefix("backgroundreflection").unwrap_or("");
                            let (field, parsed) = match suffix {
                                "" => (
                                    "enabled",
                                    json!(match value.to_ascii_lowercase().as_str() {
                                        "on" | "true" => true,
                                        "off" | "false" => false,
                                        _ => bail!("背景倒影需要 on 或 off"),
                                    }),
                                ),
                                "blur" => ("blurRadius", json!(length_px(value.trim())?)),
                                "distance" => ("distance", json!(length_px(value.trim())?)),
                                "angle" | "fadeangle" => {
                                    let angle: f64 = value
                                        .trim()
                                        .strip_suffix("deg")
                                        .unwrap_or(value.trim())
                                        .parse()?;
                                    ensure!(angle.is_finite(), "背景倒影角度无效");
                                    (
                                        if suffix == "angle" {
                                            "angle"
                                        } else {
                                            "fadeAngle"
                                        },
                                        json!(angle),
                                    )
                                }
                                scalar => {
                                    let field = match scalar {
                                        "startopacity" => "startOpacity",
                                        "endopacity" => "endOpacity",
                                        "startposition" => "startPosition",
                                        _ => "endPosition",
                                    };
                                    (field, json!(parse_opacity(value)?))
                                }
                            };
                            ensure!(
                                reflection_options.insert(field.into(), parsed).is_none(),
                                "背景倒影参数重复"
                            );
                            continue;
                        }
                        "backgroundshadow"
                        | "backgroundshadowblur"
                        | "backgroundshadowdistance"
                        | "backgroundshadowangle"
                        | "backgroundshadowcolor"
                        | "backgroundshadowopacity"
                        | "backgroundoutershadow"
                        | "backgroundoutershadowblur"
                        | "backgroundoutershadowdistance"
                        | "backgroundoutershadowangle"
                        | "backgroundoutershadowcolor"
                        | "backgroundoutershadowopacity" => {
                            let (style, suffix) =
                                if let Some(suffix) = key.strip_prefix("backgroundoutershadow") {
                                    (&mut outer_options, suffix)
                                } else {
                                    (
                                        &mut shadow_options,
                                        key.trim_start_matches("backgroundshadow"),
                                    )
                                };
                            let finite = |value: f64| -> Result<Value> {
                                ensure!(value.is_finite(), "阴影参数无效");
                                Ok(json!(value))
                            };
                            let (field, value) = match suffix {
                                "" => (
                                    "enabled",
                                    json!(match value.to_ascii_lowercase().as_str() {
                                        "true" | "on" => true,
                                        "false" | "off" | "none" => false,
                                        _ => bail!("阴影开关应为 on 或 off"),
                                    }),
                                ),
                                "blur" => ("blurRadius", finite(length_px(value.trim())?)?),
                                "distance" => ("distance", finite(length_px(value.trim())?)?),
                                "angle" => (
                                    "angle",
                                    finite(value.trim_end_matches("deg").trim().parse()?)?,
                                ),
                                "color" => ("color", json!(value)),
                                _ => ("opacity", json!(parse_opacity(value)?)),
                            };
                            ensure!(style.insert(field.into(), value).is_none(), "阴影参数重复");
                            continue;
                        }
                        "backgroundglow"
                        | "backgroundglowradius"
                        | "backgroundglowcolor"
                        | "backgroundglowopacity" => {
                            let (field, value) = match key.as_str() {
                                "backgroundglow" => (
                                    "enabled",
                                    json!(match value.to_ascii_lowercase().as_str() {
                                        "true" | "on" => true,
                                        "false" | "off" | "none" => false,
                                        _ => bail!("发光开关应为 on 或 off"),
                                    }),
                                ),
                                "backgroundglowradius" => {
                                    let radius = length_px(value.trim())?;
                                    ensure!(radius.is_finite(), "发光半径无效");
                                    ("radius", json!(radius))
                                }
                                "backgroundglowcolor" => ("color", json!(value)),
                                _ => ("opacity", json!(parse_opacity(value)?)),
                            };
                            ensure!(
                                glow_options.insert(field.into(), value).is_none(),
                                "发光参数重复"
                            );
                            continue;
                        }
                        "backgroundblur" | "backgroundsoftedge" => {
                            let field = if key == "backgroundblur" {
                                "blurRadius"
                            } else {
                                "softEdgeRadius"
                            };
                            let radius = length_px(value.trim())?;
                            ensure!(radius.is_finite(), "背景特效半径无效");
                            ensure!(
                                edge_options.insert(field.into(), json!(radius)).is_none(),
                                "背景特效半径重复"
                            );
                            continue;
                        }
                        "backgroundgradient" | "background.gradient" => {
                            ("background_gradient".into(), parse_gradient(value)?)
                        }
                        "backgroundpattern" | "background.pattern" => {
                            ("background_pattern".into(), json!(parse_pattern(value)?))
                        }
                        "backgroundpicture" | "background.picture" => {
                            ensure!(new_picture.replace(value).is_none(), "背景图片路径重复");
                            continue;
                        }
                        "backgroundcrop" | "backgroundinset" => {
                            let field = if key == "backgroundcrop" {
                                "crop"
                            } else {
                                "inset"
                            };
                            ensure!(
                                picture_options
                                    .insert(field.into(), json!(parse_crop_percent(value)?))
                                    .is_none(),
                                "背景图片属性重复"
                            );
                            continue;
                        }
                        "backgroundbilevel" => {
                            ensure!(
                                !picture_options.contains_key("bilevel_threshold")
                                    && !picture_options.contains_key("clear_bilevel"),
                                "背景图片属性重复"
                            );
                            if value.eq_ignore_ascii_case("off") {
                                picture_options.insert("clear_bilevel".into(), json!(true));
                            } else {
                                let threshold = (parse_opacity(value)
                                    .context("黑白阈值须为 0% 到 100%")?
                                    * 100000.)
                                    .round() as u32;
                                picture_options
                                    .insert("bilevel_threshold".into(), json!(threshold));
                            }
                            continue;
                        }
                        "backgroundtransparentcolor" | "backgroundreplacementcolor" => {
                            let color = if value.eq_ignore_ascii_case("off") {
                                ""
                            } else {
                                value
                            };
                            let field = if key == "backgroundtransparentcolor" {
                                "transparent_color"
                            } else {
                                "replacement_color"
                            };
                            ensure!(
                                picture_options.insert(field.into(), json!(color)).is_none(),
                                "背景图片颜色属性重复"
                            );
                            continue;
                        }
                        "backgroundduotone" => {
                            ensure!(
                                !picture_options.contains_key("duotone")
                                    && !picture_options.contains_key("clear_duotone"),
                                "背景图片属性重复"
                            );
                            if value.eq_ignore_ascii_case("off") {
                                picture_options.insert("clear_duotone".into(), json!(true));
                            } else {
                                picture_options
                                    .insert("duotone".into(), json!(duotone_colors(value)?));
                            }
                            continue;
                        }
                        "backgroundgrayscale" => {
                            ensure!(
                                picture_options
                                    .insert("grayscale".into(), json!(value.parse::<bool>()?))
                                    .is_none(),
                                "背景图片属性重复"
                            );
                            continue;
                        }
                        "backgroundopacity" => {
                            let opacity = (parse_opacity(value)? * 100000.).round() as u32;
                            ensure!(
                                picture_options
                                    .insert("opacity".into(), json!(opacity))
                                    .is_none(),
                                "背景图片不透明度重复"
                            );
                            continue;
                        }
                        "backgroundalphareplacement" => {
                            ensure!(
                                !picture_options.contains_key("alpha_replacement")
                                    && !picture_options.contains_key("clear_alpha_replacement"),
                                "图片替换不透明度重复"
                            );
                            if value.eq_ignore_ascii_case("off") {
                                picture_options
                                    .insert("clear_alpha_replacement".into(), json!(true));
                            } else {
                                let alpha = (parse_opacity(value)? * 100000.).round() as u32;
                                picture_options.insert("alpha_replacement".into(), json!(alpha));
                            }
                            continue;
                        }
                        "backgroundtile" => {
                            ensure!(
                                !picture_options.contains_key("tile")
                                    && !picture_options.contains_key("stretch"),
                                "背景图片平铺重复"
                            );
                            if value.eq_ignore_ascii_case("stretch") {
                                picture_options.insert("stretch".into(), json!(true));
                            } else {
                                picture_options
                                    .insert("tile".into(), json!(parse_picture_tile(value)?));
                            }
                            continue;
                        }
                        _ => bail!("不支持的母版或版式属性 {key}"),
                    };
                    ensure!(
                        appearance.insert(key, value).is_none(),
                        "母版或版式属性重复"
                    );
                }
                if !picture_options.is_empty() {
                    appearance.insert("background_picture".into(), Value::Object(picture_options));
                }
                if !edge_options.is_empty() {
                    appearance.insert("background_edges".into(), Value::Object(edge_options));
                }
                if !glow_options.is_empty() {
                    appearance.insert("background_glow".into(), Value::Object(glow_options));
                }
                if !outer_options.is_empty() {
                    appearance.insert(
                        "background_outer_shadow".into(),
                        Value::Object(outer_options),
                    );
                }
                if !reflection_options.is_empty() {
                    appearance.insert(
                        "background_reflection".into(),
                        Value::Object(reflection_options),
                    );
                }
                if !shadow_options.is_empty() {
                    appearance.insert("background_shadow".into(), Value::Object(shadow_options));
                }
                if !overlay_options.is_empty() {
                    appearance.insert("background_overlay".into(), Value::Object(overlay_options));
                }
                if let Some(picture) = new_picture {
                    return upload_template_picture(
                        &args,
                        picture,
                        json!({"target":path,"version":version,"appearance":appearance,"part":Some(id).filter(|id| !id.is_empty()),
                            "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?}),
                    );
                }
                ensure!(!appearance.is_empty(), "缺少母版或版式属性");
                return client(
                    &args,
                    json!({
                        "op":"setTemplate", "path":path, "version":version, "appearance":appearance,
                        "part":Some(id).filter(|id| !id.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                    }),
                );
            }
            if let Some(path) = path.filter(|path| theme_page(path).is_some()) {
                let mut settings = std::collections::BTreeMap::new();
                for prop in args
                    .windows(2)
                    .filter(|pair| pair[0] == "--prop")
                    .map(|pair| &pair[1])
                {
                    let (key, value) = prop
                        .split_once('=')
                        .context("主题属性应为 --prop 名称=值")?;
                    let key = match key.to_ascii_lowercase().as_str() {
                        "dark1" => "dk1".to_owned(),
                        "dark2" => "dk2".to_owned(),
                        "light1" => "lt1".to_owned(),
                        "light2" => "lt2".to_owned(),
                        "hyperlink" => "hlink".to_owned(),
                        "folhlink" | "followedhyperlink" => "folHlink".to_owned(),
                        "headingfont" | "majorfont" => "headingFont".to_owned(),
                        "headingfont.ea" | "majorfont.ea" => "headingFont.ea".to_owned(),
                        "headingfont.cs" | "majorfont.cs" => "headingFont.cs".to_owned(),
                        "bodyfont" | "minorfont" => "bodyFont".to_owned(),
                        "bodyfont.ea" | "minorfont.ea" => "bodyFont.ea".to_owned(),
                        "bodyfont.cs" | "minorfont.cs" => "bodyFont.cs".to_owned(),
                        normalized => normalized.to_owned(),
                    };
                    ensure!(settings.insert(key, value).is_none(), "主题属性重复");
                }
                ensure!(!settings.is_empty(), "缺少主题属性");
                return client(
                    &args,
                    json!({"op":"setTheme", "path":path, "version":version, "settings":settings,
                    "part":Some(id).filter(|id| !id.is_empty()),
                    "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?}),
                );
            }
            let properties = args.windows(2).filter(|pair| pair[0] == "--prop");
            if (path.is_some_and(|path| indexed(path.trim_start_matches('/'), "slide").is_ok())
                || (path.is_none() && id.starts_with("ppt/slides/") && id.ends_with(".xml")))
                && let Some(name) = properties
                    .clone()
                    .find_map(|pair| pair[1].strip_prefix("name="))
            {
                ensure!(properties.clone().count() == 1, "幻灯片名称需单独提交");
                return client(
                    &args,
                    json!({
                        "op":"renameSlide", "path":path, "name":name,
                        "slide":Some(id).filter(|s| !s.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                        "version":version,
                    }),
                );
            }
            if let Some(hidden) = properties
                .clone()
                .find_map(|pair| pair[1].strip_prefix("hidden="))
            {
                ensure!(properties.clone().count() == 1, "放映可见性需单独提交");
                if let Some(path) = path {
                    indexed(path.trim_start_matches('/'), "slide")?;
                }
                return client(
                    &args,
                    json!({
                        "op":"setSlideVisibility", "path":path,
                        "slide":Some(id).filter(|s| !s.is_empty()),
                        "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?,
                        "version":version, "hidden":hidden.parse::<bool>()?,
                    }),
                );
            }
            if path.is_some_and(|path| path.ends_with("/transition"))
                || properties.clone().any(|pair| {
                    [
                        "advanceClick=",
                        "advanceTime=",
                        "transition=",
                        "transitionDuration=",
                        "transitionDirection=",
                        "transitionOrientation=",
                        "transitionSpokes=",
                        "transitionThroughBlack=",
                        "transitionPrismContent=",
                        "transitionPrismInverted=",
                        "transitionGlitterPattern=",
                        "transitionShredPattern=",
                        "transitionFlythroughBounce=",
                        "transitionMorphOption=",
                        "transitionSound=",
                        "transitionSoundFile=",
                    ]
                    .iter()
                    .any(|key| pair[1].starts_with(key))
                })
            {
                let transition_path = path.map(|path| {
                    if path.ends_with("/transition") {
                        path.to_owned()
                    } else {
                        format!("{path}/transition")
                    }
                });
                if let Some(path) = &transition_path {
                    indexed(
                        path.strip_prefix('/')
                            .unwrap()
                            .strip_suffix("/transition")
                            .unwrap(),
                        "slide",
                    )?;
                }
                let mut payload = json!({"op":"setTransition","path":transition_path,"slide":Some(id).filter(|s| !s.is_empty()),
                    "version":version,"orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?});
                let mut any = false;
                let mut sound_file = None;
                for pair in properties {
                    let (key, value) = pair[1]
                        .split_once('=')
                        .context("转场属性应为 --prop 名称=值")?;
                    let key = if key == "transition" { "effect" } else { key };
                    if key == "effect"
                        && let Some(count) = value.strip_prefix("wheel-")
                    {
                        ensure!(
                            payload.get("effect").is_none()
                                && payload.get("transitionSpokes").is_none(),
                            "转场属性重复"
                        );
                        payload["effect"] = json!("wheel");
                        payload["transitionSpokes"] = json!(count.parse::<u32>()?);
                        any = true;
                        continue;
                    }
                    if key == "effect"
                        && let Some((effect, modifier)) = transition_effect_token(value)
                    {
                        let attribute = if effect == "morph" {
                            "transitionMorphOption"
                        } else {
                            "transitionDirection"
                        };
                        ensure!(
                            payload.get("effect").is_none()
                                && (modifier.is_none() || payload.get(attribute).is_none()),
                            "转场属性重复"
                        );
                        payload["effect"] = json!(effect);
                        if let Some(modifier) = modifier {
                            payload[attribute] = json!(modifier);
                        }
                        any = true;
                        continue;
                    }
                    if key == "transitionSoundFile" {
                        ensure!(sound_file.replace(value).is_none(), "转场声音文件重复");
                        any = true;
                        continue;
                    }
                    let value = match key {
                        "effect"
                        | "transitionDirection"
                        | "transitionOrientation"
                        | "transitionGlitterPattern"
                        | "transitionShredPattern"
                        | "transitionMorphOption" => {
                            json!((value != "none").then_some(value))
                        }
                        "transitionSound" => json!(value),
                        "advanceClick"
                        | "transitionThroughBlack"
                        | "transitionPrismContent"
                        | "transitionPrismInverted"
                        | "transitionFlythroughBounce" => json!(value.parse::<bool>()?),
                        "advanceTime" | "transitionDuration" | "transitionSpokes" => {
                            json!(if value == "none" {
                                None
                            } else {
                                Some(value.parse::<u32>()?)
                            })
                        }
                        _ => bail!("不支持的转场属性 {key}"),
                    };
                    ensure!(payload.get(key).is_none(), "转场属性重复");
                    payload[key] = value;
                    any = true;
                }
                ensure!(any, "缺少转场属性");
                if let Some(source) = sound_file {
                    ensure!(
                        local_media_format(source).ok() == Some(document::MediaFormat::Wav),
                        "转场声音请选择 WAV 文件"
                    );
                    payload["transitionSoundName"] = json!(
                        Path::new(source)
                            .file_name()
                            .and_then(|name| name.to_str())
                            .context("无效的转场声音文件名")?
                    );
                    let mut data = serde_json::to_vec(&payload)?;
                    data.push(b'\n');
                    let offset = data.len();
                    fs::File::open(source)?
                        .take(pptx::MAX_INSERT_MEDIA as u64 + 1)
                        .read_to_end(&mut data)?;
                    ensure!(
                        data.len() - offset <= pptx::MAX_INSERT_MEDIA,
                        "媒体不能超过 64 MiB"
                    );
                    return client_request(
                        &args,
                        "/transition/sound",
                        "application/octet-stream",
                        &data,
                    );
                }
                return client(&args, payload);
            }
            if let Some(layout) = properties
                .clone()
                .find_map(|pair| pair[1].strip_prefix("layout="))
            {
                ensure!(properties.count() == 1, "切换版式须单独提交");
                return client(
                    &args,
                    json!({"op":"setLayout", "path":path, "version":version, "layout":layout,
                    "slide":Some(id).filter(|id| !id.is_empty()),
                    "orderVersion":opt(&args,"--order-version").map(str::parse::<u64>).transpose()?}),
                );
            }
            if let Some(edit) = parse_find_edit(&args)? {
                return client(
                    &args,
                    json!({
                        "op":"findEdit", "path":path, "object":Some(id).filter(|id| !id.is_empty()),
                        "version":version, "edit":edit
                    }),
                );
            }
            let props = args.windows(2).filter(|pair| pair[0] == "--prop");
            if let Some(source) = props.clone().find_map(|pair| {
                pair[1]
                    .strip_prefix("src=")
                    .or_else(|| pair[1].strip_prefix("path="))
            }) {
                ensure!(props.count() == 1, "媒体替换须单独提交");
                let upload = MediaReplacement {
                    format: local_media_format(source)?,
                    version,
                    object: Some(id.to_owned()).filter(|id| !id.is_empty()),
                    path: path.cloned(),
                    order_version: opt(&args, "--order-version")
                        .map(str::parse::<u64>)
                        .transpose()?,
                };
                let mut data = serde_json::to_vec(&upload)?;
                data.push(b'\n');
                let offset = data.len();
                fs::File::open(source)?
                    .take(pptx::MAX_INSERT_MEDIA as u64 + 1)
                    .read_to_end(&mut data)?;
                ensure!(
                    data.len() - offset <= pptx::MAX_INSERT_MEDIA,
                    "媒体不能超过 64 MiB"
                );
                return client_request(&args, "/media/replace", "application/octet-stream", &data);
            }
            if path.is_some_and(|path| path.contains("]/run["))
                && props.clone().any(|pair| !pair[1].starts_with("text="))
            {
                let (style, text) = parse_run_properties(props.map(|pair| pair[1].as_str()))?;
                let order_version = opt(&args, "--order-version")
                    .map(str::parse::<u64>)
                    .transpose()?;
                return client(
                    &args,
                    json!({"op":"setRun", "path":path, "object":Some(id).filter(|id| !id.is_empty()),
                    "version":version,"orderVersion":order_version,"style":style,"text":text}),
                );
            }
            let slide_path = path.is_some_and(|path| {
                path.starts_with("/slide[") && path[1..].split('/').count() == 1
            });
            if slide_path
                && props.clone().any(|pair| {
                    ["align=", "distribute=", "nudgeX=", "nudgeY="]
                        .iter()
                        .any(|prefix| pair[1].starts_with(prefix))
                })
            {
                let mut values = serde_json::Map::new();
                for pair in props {
                    let (key, value) = pair[1].split_once('=').context("属性需要 名称=值")?;
                    ensure!(
                        matches!(
                            key,
                            "align" | "distribute" | "nudgeX" | "nudgeY" | "targets"
                        ),
                        "不支持与对齐混用的属性 {key}"
                    );
                    ensure!(
                        values.insert(key.to_owned(), json!(value)).is_none(),
                        "重复的对齐属性 {key}"
                    );
                }
                values.insert("op".into(), json!("arrange"));
                values.insert("path".into(), json!(path));
                values.insert("version".into(), json!(version));
                return client(&args, Value::Object(values));
            }
            if let Some(target) = path.and_then(|path| print_master_target(path)) {
                let mut settings = serde_json::Map::new();
                let mut date_format = None;
                let mut date_language = None;
                for pair in props {
                    let (key, value) = pair[1].split_once('=').context("需要 属性=值")?;
                    let value = match key {
                        "header" | "footer" | "date" => json!(value),
                        "showHeader" | "showFooter" | "showDate" | "showPageNumber" => {
                            json!(value.parse::<bool>()?)
                        }
                        "dateFormat" => {
                            ensure!(date_format.replace(value).is_none(), "日期格式重复");
                            continue;
                        }
                        "dateLanguage" => {
                            ensure!(date_language.replace(value).is_none(), "日期语言重复");
                            continue;
                        }
                        _ => bail!("不支持的页眉页脚属性 {key}"),
                    };
                    ensure!(
                        settings.insert(key.into(), value).is_none(),
                        "页眉页脚属性重复"
                    );
                }
                ensure!(
                    date_language.is_none() || date_format.is_some(),
                    "日期语言需要与自动日期格式一起设置"
                );
                if let Some(format) = date_format {
                    let field = if format == "fixed" {
                        ensure!(date_language.is_none(), "固定日期不需要指定格式语言");
                        Value::Null
                    } else {
                        ensure!(
                            !settings.contains_key("date"),
                            "自动日期不能同时指定固定文字"
                        );
                        json!({"format": format.parse::<u8>()?, "language":date_language.unwrap_or("")})
                    };
                    settings.insert("dateField".into(), field);
                }
                return client(
                    &args,
                    json!({"op":"setPrintFields","target":target,"version":version,"settings":settings}),
                );
            }
            if props.clone().any(|pair| {
                pair[1].starts_with("dateFormat=") || pair[1].starts_with("dateLanguage=")
            }) {
                let mut date = serde_json::Map::new();
                for pair in props {
                    let (key, raw) = pair[1].split_once('=').context("需要 属性=值")?;
                    let value = match key {
                        "dateFormat" if raw == "fixed" => Value::Null,
                        "dateFormat" => json!(raw.parse::<u8>()?),
                        "dateLanguage" | "text" => json!(raw),
                        _ => bail!("日期设置须单独提交"),
                    };
                    ensure!(date.insert(key.into(), value).is_none(), "日期属性重复");
                }
                ensure!(date.contains_key("dateFormat"), "缺少日期格式");
                date.insert("op".into(), json!("setDate"));
                date.insert("path".into(), json!(path));
                date.insert("object".into(), json!(Some(id).filter(|s| !s.is_empty())));
                date.insert("version".into(), json!(version));
                date.insert(
                    "orderVersion".into(),
                    json!(
                        opt(&args, "--order-version")
                            .map(str::parse::<u64>)
                            .transpose()?
                    ),
                );
                return client(&args, Value::Object(date));
            }
            let on_notes = path.is_some_and(|target| target.ends_with("/notes"));
            if on_notes || opt(&args, "--prop").is_some_and(|prop| prop.starts_with("notes=")) {
                ensure!(
                    args.iter().filter(|arg| *arg == "--prop").count() == 1,
                    "备注须单独提交"
                );
                let text = opt(&args, "--prop")
                    .and_then(|p| p.strip_prefix(if on_notes { "text=" } else { "notes=" }))
                    .context("缺少备注正文")?;
                let note_path = path.map(|p| {
                    if on_notes {
                        p.to_owned()
                    } else {
                        format!("{p}/notes")
                    }
                });
                let order_version = opt(&args, "--order-version")
                    .map(str::parse::<u64>)
                    .transpose()?;
                return client(
                    &args,
                    json!({
                        "op":"setNotes", "path":note_path, "slide":Some(id).filter(|s| !s.is_empty()),
                        "version":version, "text":text, "orderVersion":order_version
                    }),
                );
            }
            if path.is_some_and(|target| target.contains("/group["))
                && opt(&args, "--prop") == Some("ungroup=true")
            {
                ensure!(
                    args.iter().filter(|arg| *arg == "--prop").count() == 1,
                    "取消组合须单独提交"
                );
                return client(
                    &args,
                    json!({"op":"ungroupObjects", "path":path, "version":version}),
                );
            }
            if path.is_some_and(|target| {
                target
                    .rsplit('/')
                    .next()
                    .is_some_and(|part| part.starts_with("group["))
            }) && !args.windows(2).any(|pair| pair[0] == "--prop" && pair[1].starts_with("effects=")) {
                if let Some(name) = args
                    .windows(2)
                    .filter(|pair| pair[0] == "--prop")
                    .find_map(|pair| pair[1].strip_prefix("name="))
                {
                    ensure!(
                        args.iter().filter(|arg| *arg == "--prop").count() == 1,
                        "组合重命名须单独提交"
                    );
                    return client(
                        &args,
                        json!({
                            "op":"renameGroup", "path":path, "version":version, "name":name
                        }),
                    );
                }
                let mut geometry = GroupGeometry::default();
                let mut count = 0;
                for pair in args.windows(2).filter(|pair| pair[0] == "--prop") {
                    let (name, value) = pair[1].split_once('=').context("需要 属性=值")?;
                    let target = match name {
                        "x" | "left" => &mut geometry.x,
                        "y" | "top" => &mut geometry.y,
                        "width" | "w" => &mut geometry.width,
                        "height" | "h" => &mut geometry.height,
                        "rotation" | "rotate" => {
                            ensure!(
                                geometry
                                    .rotation
                                    .replace(value.trim_end_matches("deg").parse()?)
                                    .is_none(),
                                "组合角度重复"
                            );
                            count += 1;
                            continue;
                        }
                        "flipH" | "flipV" => {
                            let flip = if name == "flipH" {
                                &mut geometry.flip_h
                            } else {
                                &mut geometry.flip_v
                            };
                            ensure!(flip.replace(value.parse()?).is_none(), "组合翻转属性重复");
                            count += 1;
                            continue;
                        }
                        "keepAspect" => {
                            geometry.keep_aspect = value.parse()?;
                            continue;
                        }
                        _ => bail!("暂未支持此组合属性 {name}"),
                    };
                    ensure!(target.replace(length_px(value)?).is_none(), "组合坐标重复");
                    count += 1;
                }
                ensure!(count > 0, "缺少组合变换属性");
                return client(
                    &args,
                    json!({"op":"groupGeometry", "path":path, "version":version, "geometry":geometry}),
                );
            }
            if path.is_some_and(|target| {
                target
                    .rsplit('/')
                    .next()
                    .is_some_and(|part| part.starts_with("table["))
            }) && let Some(name) = args
                .windows(2)
                .filter(|pair| pair[0] == "--prop")
                .find_map(|pair| pair[1].strip_prefix("name="))
            {
                ensure!(
                    args.iter().filter(|arg| *arg == "--prop").count() == 1,
                    "表格重命名须单独提交"
                );
                return client(
                    &args,
                    json!({"op":"tableLayout","version":version,"path":path,
                    "object":opt(&args,"--object"),"edit":{"kind":"rename","name":name}}),
                );
            }
            if let Some((key, border)) = args
                .windows(2)
                .filter(|pair| pair[0] == "--prop")
                .filter_map(|pair| pair[1].split_once('='))
                .find(|(key, _)| {
                    matches!(
                        *key,
                        "borderGradient"
                            | "borderPaint"
                            | "borderStroke"
                            | "cellFill"
                            | "cellGradient"
                            | "cellPattern"
                            | "cellPicture"
                            | "cellPictureCrop"
                            | "cellPictureInset"
                            | "cellPictureBrightness"
                            | "cellPictureContrast"
                    )
                })
            {
                ensure!(
                    args.iter().filter(|arg| *arg == "--prop").count() == 1,
                    "单元格填充或边线样式须单独提交"
                );
                let (table, cell) = path
                    .and_then(|path| path.rsplit_once("/cell["))
                    .context("需要表格单元格路径")?;
                let (row, col) = cell
                    .strip_suffix(']')
                    .and_then(|cell| cell.split_once(','))
                    .context("单元格路径需要行号和列号")?;
                let (row, col) = (row.parse::<usize>()?, col.parse::<usize>()?);
                let object = opt(&args, "--object")
                    .map(|object| -> Result<&str> {
                        let (id, coordinates) =
                            object.rsplit_once("/cell[").context("需要稳定单元格标识")?;
                        ensure!(
                            coordinates == format!("{row},{col}]"),
                            "路径对应的单元格已改变"
                        );
                        Ok(id)
                    })
                    .transpose()?;
                if key == "cellPicture" {
                    return upload_picture(
                        &args,
                        "/cell/picture",
                        border,
                        json!({"path":table,"object":object,"version":version,"row":row,"col":col}),
                    );
                }
                let (side, value) = if key.starts_with("border") {
                    border.split_once(';').context("边线样式使用 边线;值")?
                } else {
                    ("", border)
                };
                let parse_paint = || -> Result<Option<Paint>> {
                    Ok(match value {
                        "inherit" => None,
                        "none" => Some(Paint::default()),
                        _ => {
                            let (color, opacity) = value.split_once(';').unwrap_or((value, "1"));
                            Some(Paint {
                                color: Some(color.into()),
                                opacity: opacity.parse()?,
                                ..Default::default()
                            })
                        }
                    })
                };
                let edit = if key == "cellPictureCrop" || key == "cellPictureInset" {
                    let values: [i32; 4] = parse_crop_percent(value)?
                        .try_into()
                        .map_err(|_| anyhow!("输入左、上、右、下四个百分比"))?;
                    let field = if key == "cellPictureCrop" {
                        "crop"
                    } else {
                        "inset"
                    };
                    json!({"kind":"setCellPictureLayout","row":row,"col":col,(field):values})
                } else if matches!(key, "cellPictureBrightness" | "cellPictureContrast") {
                    let mut properties = serde_json::Map::new();
                    let property = if key == "cellPictureBrightness" {
                        "pictureBrightness"
                    } else {
                        "pictureContrast"
                    };
                    picture_appearance_property(&mut properties, property, value)?;
                    let field = if key == "cellPictureBrightness" {
                        "brightness"
                    } else {
                        "contrast"
                    };
                    json!({"kind":"setCellPictureLuminance","row":row,"col":col,(field):properties[field]})
                } else if key == "cellFill" {
                    json!({"kind":"setCellFill","row":row,"col":col,"fill":parse_paint()?})
                } else if key == "cellGradient" {
                    json!({"kind":"setCellFill","row":row,"col":col,
                        "fill":{"gradient":parse_gradient(value)?,"opacity":1}})
                } else if key == "cellPattern" {
                    json!({"kind":"setCellFill","row":row,"col":col,"fill":parse_pattern(value)?})
                } else if key == "borderGradient" {
                    json!({"kind":"setBorderGradient","row":row,"col":col,"side":side,"gradient":parse_gradient(value)?})
                } else if key == "borderStroke" {
                    let mut fields = value.split(';').map(str::trim);
                    let mut next = || fields.next().filter(|field| !field.is_empty());
                    let width = next().map(length_px).transpose()?;
                    let dash = next().map(LineDash::parse).transpose()?;
                    let cap: Option<LineCap> = next()
                        .map(|cap| serde_json::from_value(json!(cap)))
                        .transpose()?;
                    let compound = next().map(LineCompound::parse).transpose()?;
                    ensure!(
                        fields.next().is_none(),
                        "边线样式使用 borderStroke=边线;宽度;线型;端点;复合类型"
                    );
                    json!({"kind":"setBorderStroke","row":row,"col":col,"side":side,
                        "stroke":{"width":width,"dash":dash,"cap":cap,"compound":compound}})
                } else {
                    json!({"kind":"setBorderPaint","row":row,"col":col,"side":side,"paint":parse_paint()?})
                };
                return client(
                    &args,
                    json!({"op":"tableLayout","path":table,"version":version,"object":object,
                    "edit":edit}),
                );
            }
            if let Some((operation, raw)) = args
                .windows(2)
                .filter(|pair| pair[0] == "--prop")
                .filter_map(|pair| pair[1].split_once('='))
                .find(|(key, _)| matches!(*key, "merge" | "split"))
            {
                ensure!(
                    args.iter().filter(|arg| *arg == "--prop").count() == 1,
                    "合并或拆分须单独提交"
                );
                let coords = raw
                    .split(',')
                    .map(|part| part.trim().parse::<usize>())
                    .collect::<Result<Vec<_>, _>>()?;
                let edit = match (operation, coords.as_slice()) {
                    ("merge", &[row, col, rows, cols]) => {
                        json!({"kind":"merge","row":row,"col":col,"rows":rows,"cols":cols})
                    }
                    ("split", &[row, col]) => json!({"kind":"split","row":row,"col":col}),
                    _ => bail!("合并使用 merge=起始行,起始列,行数,列数，拆分使用 split=行,列"),
                };
                return client(
                    &args,
                    json!({"op":"tableLayout","version":version,"path":path,
                    "object":opt(&args,"--object"),"edit":edit}),
                );
            }
            let mut changes = vec![];
            let mut styles: [serde_json::Map<String, Value>; 2] = Default::default();
            let mut chart = pptx::chart::ChartEdit::default();
            let mut chart_style = serde_json::Map::new();
            let mut media_playback = serde_json::Map::new();
            let mut picture_appearance = serde_json::Map::new();
            let mut picture_mask = serde_json::Map::new();
            let mut text_layout = serde_json::Map::new();
            let mut cell_padding = serde_json::Map::new();
            for prop in args.windows(2).filter(|w| w[0] == "--prop") {
                let (k, v) = prop[1].split_once('=').context("需要 属性=值")?;
                let padding = match k {
                    "padding" => Some(&["left", "top", "right", "bottom"][..]),
                    "padding.left" => Some(&["left"][..]),
                    "padding.top" => Some(&["top"][..]),
                    "padding.right" => Some(&["right"][..]),
                    "padding.bottom" => Some(&["bottom"][..]),
                    _ => None,
                };
                if let Some(sides) = padding {
                    let value = json!(parse_text_inset(v)?);
                    for side in sides {
                        ensure!(
                            cell_padding.insert((*side).into(), value.clone()).is_none(),
                            "单元格边距重复"
                        );
                    }
                    continue;
                }
                if let Some((key, value)) = match k {
                    "textInsets" => Some(("insets", json!(parse_text_insets(v)?))),
                    "textWrap" => Some(("wrap", json!(v))),
                    "wrap" | "wordwrap" => {
                        Some(("wrap", json!(if v.parse::<bool>()? { "on" } else { "off" })))
                    }
                    _ => None,
                } {
                    ensure!(
                        text_layout.insert(key.into(), value).is_none(),
                        "文字布局属性重复"
                    );
                    continue;
                }
                if let Some((key, value)) = match k {
                    "trimStart" => Some(("trimStartMs", json!(v.parse::<u32>()?))),
                    "trimFromEnd" => Some(("trimFromEndMs", json!(v.parse::<u32>()?))),
                    "clickDelay" => Some(("clickDelayMs", json!(v.parse::<u32>()?))),
                    "startDelay" => Some(("authoredDelayMs", json!(v.parse::<u32>()?))),
                    "trimEnd" => Some(("trimEndMs", json!(v.parse::<u64>()?))),
                    "volume" => {
                        let volume = v.parse::<f64>()?;
                        ensure!((0. ..=100.).contains(&volume), "音量须为 0 到 100");
                        Some(("volume", json!(volume)))
                    }
                    "muted" | "repeat" | "autoplay" => Some((k, json!(v.parse::<bool>()?))),
                    _ => None,
                } {
                    ensure!(
                        media_playback.insert(key.into(), value).is_none(),
                        "媒体播放属性重复"
                    );
                    continue;
                }
                if picture_appearance_property(&mut picture_appearance, k, v)? {
                    continue;
                }
                if k.eq_ignore_ascii_case("pictureTile") {
                    let tile = if v.eq_ignore_ascii_case("stretch") {
                        None
                    } else {
                        Some(parse_picture_tile(v)?)
                    };
                    changes.push(json!({
                        "property":"pictureTile",
                        "text":serde_json::to_string(&tile)?,
                        "object":id,
                        "version":version,
                    }));
                    continue;
                }
                if let Some((key, value)) = match k {
                    "pictureShape" | "pictureMask" => Some(("kind", json!(v.trim()))),
                    "pictureAdjustments" => Some((
                        "adjustments",
                        json!(
                            v.split(',')
                                .map(|point| point.trim().parse::<f64>())
                                .collect::<Result<Vec<_>, _>>()?
                        ),
                    )),
                    _ => None,
                } {
                    ensure!(
                        picture_mask.insert(key.into(), value).is_none(),
                        "图片轮廓属性重复"
                    );
                    continue;
                }
                // 折线图与形状的线条属性同名。显式形状路径必须走描边解析器。
                let shape_path = path.is_some_and(|p| p.rsplit('/').next().is_some_and(|s| s.starts_with("shape[")));
                if !shape_path && pptx::chart::style::cli_property(&mut chart_style, k, v)? {
                    continue;
                }
                if chart.property(k, v)? {
                    continue;
                }
                if let Some((group, property, value)) = shape_style_prop(k, v)? {
                    ensure!(
                        styles[group].insert(property.into(), value).is_none(),
                        "图形样式属性重复"
                    );
                    continue;
                }
                let key = match k {
                    "name" => "objectName",
                    "left" => "x",
                    "top" => "y",
                    "w" => "width",
                    "h" => "height",
                    "headend" => "headEnd",
                    "tailend" => "tailEnd",
                    "adjustments" => "route",
                    "geometry" | "preset" => "shapePreset",
                    "resetFrame" => "placeholderFrame",
                    k => k,
                };
                let value = match key {
                    "placeholderFrame" if v == "true" => "null".into(),
                    "placeholderFill" => serde_json::to_string(&placeholder_fill_property(v)?)?,
                    "x" | "y" | "width" | "height" => length_px(v)?.to_string(),
                    "text" | "color" | "headEnd" | "tailEnd" | "textAnchor" | "textOrientation"
                    | "shapePreset" | "objectName" | "effects" => v.into(),
                    "rotation" => v.trim_end_matches("deg").into(),
                    "textRotation" => {
                        let degrees = v.trim_end_matches("deg").parse::<f64>()?;
                        let angle = (degrees * document::UNITS_PER_DEGREE).round();
                        ensure!(
                            (f64::from(i32::MIN)..=f64::from(i32::MAX)).contains(&angle),
                            "文字体旋转角度超出范围"
                        );
                        (angle as i32).to_string()
                    }
                    "textUpright" | "textAnchorCenter" | "textEdgeParagraphSpacing" => {
                        v.parse::<bool>()?.to_string()
                    }
                    "textOverflow" => {
                        let (vertical, horizontal) = v
                            .split_once(',')
                            .context("文字溢出格式为 textOverflow=纵向,横向")?;
                        let value = serde_json::json!({
                            "vertical": vertical.trim(),
                            "horizontal": horizontal.trim(),
                        });
                        serde_json::json!(serde_json::from_value::<document::ShapeTextOverflow>(
                            value
                        )?)
                        .to_string()
                    }
                    "textColumns" => {
                        let parts: Vec<_> = v.split(',').map(str::trim).collect();
                        let [count, spacing, direction] = parts.as_slice() else {
                            bail!("分栏使用 栏数,栏间距,列顺序（ltr 或 rtl）");
                        };
                        let spacing = (length_px(spacing)? * 9525.).round();
                        ensure!(
                            (0. ..=f64::from(i32::MAX)).contains(&spacing),
                            "栏间距超出范围"
                        );
                        serde_json::json!(document::ShapeTextColumns {
                            count: count.parse()?,
                            spacing: spacing as i32,
                            rtl: match *direction {
                                "ltr" => false,
                                "rtl" => true,
                                _ => bail!("列顺序使用 ltr 或 rtl"),
                            },
                        })
                        .to_string()
                    }
                    "endpoints" => json!(parse_drag(v)?).to_string(),
                    "connections" => {
                        serde_json::json!(serde_json::from_str::<document::Connections>(v)?)
                            .to_string()
                    }
                    "route" if v == "auto" => "auto".into(),
                    "route" => json!(parse_shape_adjustments(v)?).to_string(),
                    "customPoints" => {
                        serde_json::to_string(&serde_json::from_str::<Vec<[String; 2]>>(v)?)?
                    }
                    "customArcs" => {
                        serde_json::to_string(&serde_json::from_str::<Vec<[String; 4]>>(v)?)?
                    }
                    "customNode" => {
                        serde_json::to_string(&serde_json::from_str::<pptx::CustomNodeEdit>(v)?)?
                    }
                    "crop" => json!(parse_crop_percent(v)?).to_string(),
                    "showAction" | "showHoverAction" => {
                        json!(document::ShowAction::from_cli(v)?).to_string()
                    }
                    _ => bail!("不支持属性 {key}"),
                };
                changes.push(json!({"property":key,"text":value,"object":id,"version":version}));
            }
            for (property, style) in ["fill", "stroke"].into_iter().zip(styles) {
                if !style.is_empty() {
                    changes.push(json!({"property":property,"text":serde_json::to_string(&style)?,"object":id,"version":version}));
                }
            }
            if !chart.is_empty() {
                changes.push(json!({"property":"chartData","text":serde_json::to_string(&chart)?,"object":id,"version":version}));
            }
            if !chart_style.is_empty() {
                changes.push(json!({"property":"chartStyle","text":serde_json::to_string(&chart_style)?,"object":id,"version":version}));
            }
            if !media_playback.is_empty() {
                changes.push(json!({"property":"mediaPlayback","text":serde_json::to_string(&media_playback)?,"object":id,"version":version}));
            }
            if !picture_appearance.is_empty() {
                changes.push(json!({"property":"pictureAppearance","text":serde_json::to_string(&picture_appearance)?,"object":id,"version":version}));
            }
            if !picture_mask.is_empty() {
                changes.push(json!({"property":"pictureMask","text":serde_json::to_string(&picture_mask)?,"object":id,"version":version}));
            }
            if !cell_padding.is_empty() {
                text_layout.insert("padding".into(), Value::Object(cell_padding));
            }
            if !text_layout.is_empty() {
                changes.push(json!({"property":"textBodyLayout","text":serde_json::to_string(&text_layout)?,"object":id,"version":version}));
            }
            ensure!(!changes.is_empty(), "缺少 --prop");
            let order_version = opt(&args, "--order-version")
                .map(str::parse::<u64>)
                .transpose()?;
            client(
                &args,
                json!({"op":"set","path":path,"changes":changes,"orderVersion":order_version}),
            )
        }
        Some(op @ ("undo" | "redo")) => {
            let id: u64 = args.get(1).context("缺少批次编号")?.parse()?;
            client(&args, json!({"op":op,"id":id}))
        }
        Some("apply") => {
            let changes: Vec<Change> = serde_json::from_slice(&fs::read(
                opt(&args, "--changes").context("缺少 JSON 批次路径")?,
            )?)?;
            client(&args, json!({"op":"set","changes":changes}))
        }
        None | Some("help" | "--help" | "-h") => {
            println!("aaw-slides set /slide[N]/shape[M] --prop effects=<JSON> --expect-version effects_version --session 描述文件（shape 或 text 下的 shadow、reflection、glow、softEdge、format3d、rotation3d 和文字 fill、outline，长度 pt，角度 °，百分数 0–100，null 清除）");
            println!(
                "aaw-slides get /theme 或 /slide[N]/theme --session 描述文件\naaw-slides set /theme --prop accent1=CC4422 --expect-version 主题版本 --session 描述文件"
            );
            println!(
                "aaw-slides add /slide[N] --type placeholder --prop phType=title --prop text=标题 --expect-version 页序版本 --session 描述文件（也可用 phIndex=原生编号）"
            );
            println!(
                "aaw-slides add /slideLayout[N] --type placeholder --prop phType=body --expect-version 版式版本 --session 描述文件\naaw-slides remove /slideLayout[N]/placeholder[原生编号] --object 稳定对象ID --expect-version 版式版本 --session 描述文件（母版使用 /slideMaster[N]）"
            );
            println!(
                "aaw-slides add /slideLayout[N]/object[组合编号] --type textbox --prop text=内容 --expect-version 版式版本 --session 描述文件（也可添加形状、连线、表格或图片）"
            );
            println!(
                "aaw-slides add /slideLayout[N] --type chart --prop chartType=column --expect-version 模板版本 --session 描述文件（也支持 /slideMaster[N]，读取或删除用 /chart[M]）"
            );
            println!(
                "aaw-slides remove /slideLayout[N]/object[原生编号] --expect-version 版式版本 --session 描述文件（可删除组合或组内成员，母版使用 /slideMaster[N]）"
            );
            println!(
                "aaw-slides set /slide[N]/placeholder[title] --prop x=180pt --prop width=420pt --expect-version placeholder.frame_version --session 描述文件（恢复继承时改用 --prop resetFrame=true）"
            );
            println!(
                "aaw-slides set /slide[N]/placeholder[date] --prop dateFormat=2 --prop dateLanguage=en-US --expect-version 日期对象版本 --session 描述文件（固定时使用 dateFormat=fixed 和 text=文字）"
            );
            println!(
                "aaw-slides get /notesMaster 或 /handoutMaster --session 描述文件\naaw-slides set /notesMaster --prop header=页眉 --prop showHeader=true --expect-version 母版版本 --session 描述文件"
            );
            println!(
                "aaw-slides add|copy /slide[N] --expect-version 页序版本 --session 描述文件（在该页后新增空白页或复制该页）"
            );
            println!(
                "aaw-slides copy /slideLayout[N]/object[ID] --expect-version 模板版本 --session 描述文件（同样支持 /slideMaster[N]）"
            );
            println!(
                "aaw-slides add /slide[N] --type textbox --prop text=文字 --prop x=100px --prop y=200px --prop width=1080px --prop height=150px --expect-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides add /slide[N] --type shape --prop geometry=rect --expect-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M] --prop geometry=triangle --expect-version route_version --session 描述文件（更改现有预设形状）"
            );
            println!(
                r#"aaw-slides add /slide[N] --type freeform --prop 'path={{"start":[20,30],"segments":[{{"op":"line","points":[[80,90]]}}]}}' --expect-version 页序版本 --session 描述文件（画布像素，直线段用 line，贝塞尔段用 quadratic 或 cubic，可加 "closed":true）"#
            );
            println!(
                "aaw-slides add /slide[N] --type chart --prop chartType=column --prop 'data=计划:4,6,5;完成:3,4,7' --expect-version 页序版本 --session 描述文件（column、bar、line、area 及其堆积类型，另有 pie 和 doughnut）"
            );
            println!(
                "aaw-slides set /slide[N]/chart[M] --prop chartType=bar --expect-version 图表样式版本 --session 描述文件（柱条互转、饼环互转，以及 radar、radarMarker、radarFilled）"
            );
            println!(
                "aaw-slides set /slide[N]/chart[M] --prop grouping=stacked --expect-version 图表样式版本 --session 描述文件（单图组柱形、条形、折线及面积；还支持 percentStacked、clustered 或 standard）"
            );
            println!(
                "aaw-slides set /slide[N]/chart[M]/series[K] --prop 'errBars=custom:1,2,3|3,2,1:both:cap' --expect-version 图表样式版本 --session 描述文件（正负误差按数据点顺序填写，散点图和气泡图用 xErrBars 设置 X 轴）"
            );
            println!(
                "aaw-slides set /slide[N]/chart[M]/series[K] --prop trendline=poly:3:2:0 --expect-version 图表样式版本 --session 描述文件（类型:多项式阶数:向前预测:向后预测）"
            );
            println!(
                "aaw-slides add /slide[N] --type chart --prop chartType=scatter --prop scatterStyle=lineMarker --prop x1=2,5,10 --prop 'series1=实测:3,7,9' --expect-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides add /slide[N] --type chart --prop chartType=funnel --prop 'data=阶段:120,75,42' --prop 'categories=接洽,试用,成交' --expect-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/chart[M] --prop funnelGap=0.12 --prop funnelPoint2.fill=CC8833 --prop dataLabels=value --expect-version 图表样式版本 --session 描述文件（阶段编号沿用源数据顺序，从 1 开始）"
            );
            println!(
                "aaw-slides add /slide[N] --type chart --prop chartType=waterfall --prop 'data=现金流:期初:100,收入:45,费用:-20,期末:125' --prop waterfallTotals=1,4 --expect-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/chart[M] --prop waterfallTotals=1,4 --prop waterfallConnectors=false --prop increaseColor=228B22 --expect-version 图表样式版本 --session 描述文件（汇总点编号按源数据顺序从 1 开始）"
            );
            println!(
                "新建瀑布图可使用 --prop waterfallTotal=true 将最后一点替换为前面各点之和，false 保留最后一点为变化值。此属性与 waterfallTotals 互斥。"
            );
            println!(
                r#"aaw-slides add /slide[N] --type chart --prop chartType=treemap --prop 'hierarchyPaths=[["北区","直销"],["南区","直销"]]' --prop 'data=销售:60,40' --expect-version 页序版本 --session 描述文件（旭日图使用 chartType=sunburst）"#
            );
            println!(
                r#"aaw-slides set /slide[N]/chart[M] --prop 'hierarchyPaths=[["北区","渠道"],["南区","直销"]]' --expect-version 图表数据版本 --session 描述文件"#
            );
            println!(
                "aaw-slides set /slide[N]/chart[M] --prop parentLabelLayout=banner --prop hierarchyPoint2.fill=CC8833 --expect-version 图表样式版本 --session 描述文件（编号为 hierarchyNodes 中的 index 加一）"
            );
            println!(
                "aaw-slides add /slide[N] --type chart --prop chartType=histogram --prop 'data=观察值:-5,0,4,5,9,15,21' --prop binWidth=5 --prop underflow=-5 --prop overflow=15 --expect-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides add /slide[N] --type chart --prop chartType=pareto --prop 'data=次数:甲:7,乙:11,甲:5' --prop paretoLineColor=B754A7 --expect-version 页序版本 --session 描述文件（按数值分箱时使用 statisticalMode=bins 和原始数值）"
            );
            println!(
                "aaw-slides set /slide[N]/chart[M] --prop binCount=4 --prop intervalClosed=left --expect-version 图表样式版本 --session 描述文件"
            );
            println!(
                "aaw-slides add /slide[N] --type chart --prop chartType=boxWhisker --prop 'data=对照:5,7,10,13,35;实验:4,8,12,18,24' --prop boxSeries2.quartileMethod=inclusive --expect-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/chart[M] --prop boxSeries2.outlineColor=314766 --prop boxSeries2.outlineWidth=2.5 --prop boxSeries2.outlineDash=dash --expect-version 图表样式版本 --session 描述文件"
            );
            println!(
                r#"aaw-slides set /slide[N]/chart[M] --prop 'boxCategorySeries={{"2":["北区","北区","南区"]}}' --expect-version 图表数据版本 --session 描述文件（用于第二系列独立类别范围）"#
            );
            println!(
                "aaw-slides add /slide[N] --type chart --prop chartType=stock --prop 'series1=最高:16,18,16' --prop 'series2=最低:8,9,10' --prop 'series3=收盘:14,11,12' --expect-version 页序版本 --session 描述文件"
            );
            println!(
                "填充专用图表或表格槽位时，对 add --type chart 或 add --type table 附加 --prop placeholder=原生编号 --layout-version 版式版本"
            );
            println!(
                "aaw-slides add /slide[N] --type connector [--prop preset=straight|elbow|curve] [--prop endpoints=10px,10px,200px,80px] [--prop from=1] [--prop fromIdx=3] [--prop to=2] [--prop tailEnd=arrow,med,lg] --expect-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M] --prop zorder=front --expect-version 草稿版本 --session 描述文件"
            );
            println!(
                "aaw-slides add /slide[N] --type shape --before /slide[N]/shape[M] --expect-version 草稿版本 --session 描述文件（也可用 --after、从 0 开始的 --index 或 --prop zorder=back）\naaw-slides add / --type slide --before /slide[N] --expect-version 页序版本 --session 描述文件\naaw-slides undo|redo 批次编号 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N] --prop align=slide-center --prop targets=shape[1],shape[2] --expect-version 草稿版本 --session 描述文件\naaw-slides set /slide[N] --prop distribute=horizontal --expect-version 草稿版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N] --prop nudgeX=10 --prop targets=shape[1],table[1] --expect-version 草稿版本 --session 描述文件（也可使用 nudgeY，单位为画布像素）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M] --prop endpoints=起点x,起点y,终点x,终点y --expect-version endpoints_version --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M] --prop route=0.4,0.6 --expect-version route_version --session 描述文件（调整点个数由连线预设决定，route=auto 重新布线）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M] --prop fill=50A963 --prop fillOpacity=70% --expect-version fill_version --session 描述文件\naaw-slides set /slide[N]/shape[M] --prop 'gradient=linear;1B62A6;F5E8A8;45' --expect-version fill_version --session 描述文件\naaw-slides set /slide[N]/shape[M] --prop lineColor=30409F --prop lineWidth=3pt --prop lineDash=dash --prop lineCap=round --expect-version stroke_version --session 描述文件\naaw-slides set /slide[N]/shape[M] --prop lineDashPattern=1.75,0.65,3.1,1.2 --expect-version stroke_version --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M] --prop 'connections=[{{\"target\":4,\"site\":3}},null]' --expect-version connections_version --session 描述文件（本页原生对象 ID 和从零开始的连接点）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M] --prop tailEnd=triangle,lg,sm --expect-version arrow_versions[1] --session 描述文件"
            );
            println!(
                "aaw-slides add /slide[N] --type picture --prop src=图片路径 --expect-version 页序版本 --session 描述文件（PNG / JPEG / GIF / BMP / SVG，Windows 另支持 EMF / WMF）"
            );
            println!(
                "填充版式图片槽位时，附加 --prop placeholder=原生编号 --layout-version 版式版本，可再指定 --prop name=名称"
            );
            println!(
                "aaw-slides add /slide[N] --type group --prop shapes=1,2 [--prop name=组合名称] --expect-version 草稿版本 --session 描述文件\naaw-slides set /slide[N]/group[M] --prop ungroup=true --expect-version 草稿版本 --session 描述文件\naaw-slides query 'group[name~=名称]' --session 描述文件（草稿版本来自 get 的 rev）"
            );
            println!(
                "aaw-slides set /slide[N]/group[M] --prop x=40pt --prop width=340pt --prop rotation=18deg --expect-version 草稿版本 --session 描述文件（可加 --prop keepAspect=true）"
            );
            println!(
                "aaw-slides replace <形状、单元格或段落路径> --start 起点 --end 终点 --text 替换文字 --expect-version 文字版本 --object 稳定标识 --session 描述文件（以 UTF-16 计，从 0 开始，右边界不计入）"
            );
            println!(
                "aaw-slides format 形状、单元格或段落路径 --start 起点 --end 终点 --prop 样式=值 --expect-version 文字版本 --session 描述文件（以 UTF-16 计，从 0 开始，右边界不计入）"
            );
            println!(
                "aaw-slides set 范围 --find 文字 [--regex | --whole-word] [--replace 新文字] [--prop 样式=值] --expect-version 草稿版本 --session 描述文件"
            );
            println!(
                "aaw-slides add /slide[N]/shape[M][/paragraph[K]] --type run --after find:文字 --prop text=内容 --expect-version 文字版本 --session 描述文件（可用 --before 或 --prop regex=true）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M] --prop textAnchor=bottom --expect-version text_anchor_version --session 描述文件（也支持 top、center，文本占位符可用 inherit 恢复版式）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M]/paragraph[P] --prop paragraphAlign=center --expect-version 段落版本 --session 描述文件（也支持 left、right、justify）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M]/paragraph[P] --prop paragraphDirection=rtl --expect-version 段落版本 --session 描述文件（也支持 ltr）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M]/paragraph[P] --prop paragraphSpacing=120%,4pt,8pt --expect-version 段落版本 --session 描述文件（顺序为行距、段前、段后，留空保留当前值）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M]/paragraph[P] --prop paragraphIndent=36pt,-24pt --expect-version 段落版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M]/paragraph[P] --prop bullet=arabicPeriod:4 --expect-version 段落版本 --session 描述文件（也支持 bullet=bullet、bullet=none 或 bullet=char:◆）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M]/paragraph[P] --prop bulletSize=125% --expect-version 段落版本 --session 描述文件（也支持 bulletSize=18pt 或 bulletSize=text）"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M]/paragraph[P] --prop bulletImage=本地图片 --expect-version 段落版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/shape[M]/paragraph[P]/run[R] --prop size=24pt --prop bold=true --expect-version 区间版本 --session 描述文件（还可设置 font、color、highlight、italic、underline、strike、spacing、baseline、kern）"
            );
            println!("aaw-slides remove /slide[N] --expect-version 页序版本 --session 描述文件");
            println!(
                "aaw-slides set /slide[N]/shape[M] --prop showAction=custom:演示ID:return --expect-version show_action_version --session 描述文件（也支持 showHoverAction、slide:幻灯片ID、first、previous、next、last、return、end、none）"
            );
            println!(
                "aaw-slides get /show --session 描述文件\naaw-slides set /show --prop looping=true --prop slideRange=2-5 --expect-version 放映设置版本 --session 描述文件（也支持 showType=speaker|browse|kiosk、slideRange=all、customShow=编号、useTimings 和 showAnimation）"
            );
            println!(
                "aaw-slides get /slide[N]/animations --session 描述文件\naaw-slides set /slide[N]/animations --prop timingId=动画标识 --prop durationMs=1100 --prop delayMs=300 --expect-version 动画版本 --order-version 页序版本 --session 描述文件（时长、延迟可单独设置）"
            );
            println!(
                "aaw-slides add /slide[N]/animations --prop target=原生对象编号 --prop effect=fadeIn --expect-version 动画版本 --order-version 页序版本 --session 描述文件\naaw-slides remove /slide[N]/animations --prop timingId=动画标识 --expect-version 动画版本 --order-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/animations --prop timingId=动画标识 --prop effect=flyIn --expect-version 动画版本 --order-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/animations --prop timingId=动画标识 --prop direction=topLeft --expect-version 动画版本 --order-version 页序版本 --session 描述文件"
            );
            println!(
                "aaw-slides set /slide[N]/animations --prop timingId=动画标识 --prop start=objectClick --prop triggerObject=触发对象编号 --expect-version 动画版本 --order-version 页序版本 --session 描述文件（start 也支持 slideClick 和 slideOpen）"
            );
            println!(
                "aaw-slides set /slide[N]/animations --prop timingId=动画标识 --prop start=afterPrevious --prop referenceTimingId=参照动画标识 --expect-version 动画版本 --order-version 页序版本 --session 描述文件（同时开始时用 withPrevious）"
            );
            println!(
                "aaw-slides remove /slide[N]/picture[M] --expect-version 草稿版本 [--object 稳定对象ID] --session 描述文件（图片或形状，草稿版本来自 get 的 rev）"
            );
            println!(
                "aaw-slides move /slide[N] --to 目标页号 --expect-version 页序版本 --session 描述文件\n页序版本来自 query slide 的 orderVersion。页序改变后按路径 set 请提供 --object 或 --order-version。"
            );
            println!(
                "aaw-slides set /slide[N] --prop hidden=true --expect-version visibility_version --session 描述文件（hidden=false 可恢复正常放映）"
            );
            println!(
                "aaw-slides set /slide[N] --prop name=页面名 --expect-version name_version --session 描述文件（name= 清除自定义名称）"
            );
            println!(
                "aaw-slides move /slide[N]/animations --timing-id 动画编号 --to earlier|later --expect-version 动画版本 --session 描述文件（移动整步点击动画）"
            );
            println!(
                "aaw-slides query 'slide[2] > table[1] > cell[text~=交付]' --session 描述文件\naaw-slides query 'slide[2] > chart[1] > series[name=计划]' --session 描述文件"
            );
            println!(
                "aaw-slides create 新文件.pptx [--session 描述文件（打开新建草稿，保存时写入）]\naaw-slides inspect 文件\naaw-slides serve 文件 --session 描述文件 [--reference-dir 参考图目录]\naaw-slides query 选择器 --session 描述文件（slide、shape、textbox、table；例：slide[2] > shape[name~=Box][width>=1in]）\naaw-slides get [路径] --session 描述文件 [--object 对象标识]\n文字字号 size 以 px 返回，18 pt = 24 px。使用当前 paragraphs[].runs，未分段时使用 plainFlow.runs。\n路径示例：/slide[2]/shape[@name=TextBox 2]、/slide[1]/table[1]/cell[2,3]\naaw-slides set [对象路径] --session 描述文件 [--object 稳定标识] --expect-version 属性版本 --prop 属性=值（可重复）\n属性：text、color、x、y、width、height、rotation（单位为度，版本为 rotation_version）。长度支持 cm、mm、in、pt、px、emu，裸数字为 EMU。\naaw-slides table-edit /slide[1]/table[1] --edit JSON --expect-version 表格结构版本 --session 描述文件（支持 batch、paste、divide、resizeColumn、resizeRow、move、themeRows、styleFlags、setBorders。setBorders 使用 area:[起始行,起始列,行数,列数]，从 1 起算；range:all/inside/horizontal/vertical/outside/top/right/bottom/left/diagonalDown/diagonalUp/none，可指定 color、widthPt、dash。mode 默认 paint 完整绘制，range 保留已有颜色并补线，color/width/dash 分别只改可见线的颜色/粗细/线型。例：--edit {{\"kind\":\"setBorders\",\"area\":[1,1,1,2],\"range\":\"all\",\"mode\":\"width\",\"widthPt\":2.25}}）\naaw-slides apply --session 描述文件 --changes 批次.json"
            );
            Ok(())
        }
        Some(other) => bail!("未知命令 {other}，运行 help 查看支持的命令"),
    }
}
