use crate::document::{
    self, ArrowEnd, Connection, Connections, Deck, Edits, Field, FillStyle, GeometryKind, Grouping,
    InsertedImage, InsertedMedia, InsertedObject, MediaFormat, NoteValue, Paint, Picture, Shape,
    Slide, SlideTemplate, SpeakerNotes, Stroke, Table, TextFlow,
};
mod animation;
mod arrange;
mod routing;
pub(crate) use arrange::Arrangement;
mod find_text;
pub(crate) use find_text::{EditorFind, FindEdit, FindScope};
mod grouping;
pub(crate) use grouping::{GroupGeometry, StackOrder};
mod layout;
mod page_size;
mod print_fields;
mod recovery;
pub(crate) use recovery::DraftConflicts;
mod show_settings;
mod text_flow;
mod theme;
mod transition;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::value::{RawValue, to_raw_value};
use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{self, Read, Seek, SeekFrom, Write},
    ops::Range,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};
pub(crate) use text_flow::{ParagraphEdit, TextAnchor};

fn object_name(raw: &str) -> Result<&str> {
    let name = raw.trim();
    ensure!(
        !name.is_empty()
            && name.chars().count() <= 255
            && raw
                .chars()
                .all(|c| !c.is_control() && !matches!(c, '\u{fffe}' | '\u{ffff}')),
        "对象名称须为 1 至 255 个字符，且不能含控制字符"
    );
    Ok(name)
}

pub(crate) struct InsertGeometry {
    pub kind: GeometryKind,
    pub arrows: Option<[ArrowEnd; 2]>,
    pub connections: Connections,
    pub fill: Option<FillStyle>,
    pub drag: Option<[f64; 4]>,
}

enum ObjectContent {
    Text(String, [Option<f64>; 4], bool),
    Placeholder(document::InsertedPlaceholder, String),
    Picture(
        InsertedImage,
        [f64; 2],
        Option<document::InsertedPlaceholder>,
    ),
    Geometry(InsertGeometry),
    Freeform(crate::pptx::FreeformPath),
    Chart(
        document::InsertedChart,
        [Option<f64>; 4],
        Option<document::InsertedPlaceholder>,
    ),
    Media(InsertedMedia, InsertedImage, [f64; 2], [Option<f64>; 4]),
}

fn slot_connection_edits(
    slide: &Slide,
    blank: u32,
    target: Option<u32>,
) -> Vec<(String, Field, String, String)> {
    slide
        .shapes
        .iter()
        .filter_map(|shape| {
            let mut connections = shape.connections;
            for end in &mut connections {
                if let Some(current) = end.filter(|connection| connection.target == blank) {
                    *end = target.map(|target| Connection { target, ..current });
                }
            }
            (connections != shape.connections).then(|| {
                (
                    shape.id.clone(),
                    Field::Connections,
                    Field::Connections.value(shape).0,
                    serde_json::json!(connections).to_string(),
                )
            })
        })
        .collect()
}
#[derive(Deserialize)]
pub(crate) struct PlaceholderRequest {
    pub selector: String,
    #[serde(default)]
    pub text: String,
    pub name: Option<String>,
    #[serde(rename = "dateFormat")]
    pub date_format: Option<u8>,
    #[serde(rename = "dateLanguage")]
    pub date_language: Option<String>,
    #[serde(rename = "layoutVersion")]
    pub layout_version: Option<u64>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PictureSlotRequest {
    pub selector: String,
    pub layout_version: u64,
    pub name: Option<String>,
}
pub(crate) struct MediaInsertion {
    pub format: MediaFormat,
    pub name: Option<String>,
    pub frame: [Option<f64>; 4],
    pub data: Vec<u8>,
    pub poster: Option<Vec<u8>>,
}

pub(crate) struct MediaScratch(Mutex<fs::File>);

impl MediaScratch {
    pub fn collect(source: &mut dyn Read, length: u64) -> Result<Self> {
        let mut file = tempfile::tempfile()?;
        let count = io::copy(&mut source.take(length.saturating_add(1)), &mut file)?;
        ensure!(count == length, "媒体解压后大小不一致");
        Ok(Self(Mutex::new(file)))
    }

    pub fn read_at(&self, offset: u64, buffer: &mut [u8]) -> io::Result<usize> {
        let mut file = self
            .0
            .lock()
            .map_err(|_| io::Error::other("媒体文件不可用"))?;
        file.seek(SeekFrom::Start(offset))?;
        file.read(buffer)
    }
}
impl From<GeometryKind> for InsertGeometry {
    fn from(kind: GeometryKind) -> Self {
        Self {
            kind,
            arrows: None,
            connections: [None; 2],
            fill: None,
            drag: None,
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Change {
    #[serde(default)]
    pub property: Field,
    pub object: String,
    pub text: String,
    pub version: u64,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Batch {
    pub id: u64,
    pub actor: String,
    pub undone: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    undone_at: Option<u64>,
    values: Vec<(String, Field, String, String)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    movement: Option<SlideMove>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    deletion: Option<SlideRemoval>,
    #[serde(default, rename = "textbox", skip_serializing_if = "Option::is_none")]
    insertion: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    object_removal: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "read_table_layouts"
    )]
    table_layout: Vec<TableLayout>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    grouping: Option<grouping::GroupBatch>,
    #[serde(
        default,
        rename = "note",
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "read_note_edits"
    )]
    notes: Vec<NotesEdit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    theme: Option<theme::ThemeEdit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    layout: Option<layout::LayoutEdit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    print_fields: Option<print_fields::Edit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    show_settings: Option<show_settings::Edit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    transition: Option<transition::Edit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    animation: Option<animation::Edit>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page_size: Option<page_size::Edit>,
}
impl Batch {
    fn cache_key(&self) -> (u64, bool, Option<u64>) {
        (self.id, self.undone, self.undone_at)
    }

    pub fn response(&self) -> serde_json::Value {
        if let [layout] = self.table_layout.as_slice() {
            serde_json::json!({"id":self.id, "actor":self.actor, "undone":self.undone, "table":layout.id})
        } else if let Some(grouping) = &self.grouping {
            serde_json::json!({"id": self.id, "actor": self.actor, "undone": self.undone, "grouping": grouping.slide})
        } else if !self.table_layout.is_empty() {
            serde_json::json!({"id":self.id, "actor":self.actor, "undone":self.undone, "tables":self.table_layout.iter().map(|layout| &layout.id).collect::<Vec<_>>()})
        } else {
            serde_json::json!(self)
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct TableContents {
    xml: String,
    text: Vec<(String, String)>,
}
impl TableContents {
    fn capture(table: &Table) -> Result<Self> {
        Ok(Self {
            xml: table.layout().context("此表格不支持结构编辑")?.to_owned(),
            text: table.text_values().collect(),
        })
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct TableLayout {
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    before: Option<TableContents>,
    after: Option<TableContents>,
}
fn read_table_layouts<'de, D: serde::Deserializer<'de>>(
    data: D,
) -> Result<Vec<TableLayout>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Stored {
        Single(TableLayout),
        Multiple(Vec<TableLayout>),
    }
    Ok(match Stored::deserialize(data)? {
        Stored::Single(layout) => vec![layout],
        Stored::Multiple(layouts) => layouts,
    })
}
impl TableLayout {
    fn contains_cell(&self, cell: &str) -> bool {
        in_table(cell, &self.id)
            || self
                .before
                .iter()
                .chain(self.after.iter())
                .flat_map(|table| &table.text)
                .any(|(key, _)| key.split_once(':').map_or(key.as_str(), |(id, _)| id) == cell)
    }
}
fn in_table(cell: &str, table: &str) -> bool {
    cell.strip_prefix(table)
        .is_some_and(|rest| rest.starts_with("/cell["))
}
#[derive(Clone, Serialize, Deserialize)]
struct SlideMove {
    id: String,
    from: usize,
    to: usize,
}
#[derive(Clone, Serialize, Deserialize)]
struct SlideRemoval {
    #[serde(default)]
    insertion: bool,
    id: String,
    at: usize,
}

#[derive(Clone, Serialize, Deserialize)]
struct NotesEdit {
    slide: String,
    before: NoteValue,
    after: NoteValue,
}

#[derive(Clone)]
struct EncodedBatch {
    key: (u64, bool, Option<u64>),
    json: Arc<RawValue>,
}

#[derive(Clone)]
pub struct Draft {
    date_clock: crate::date_field::DateClock,
    additions: Vec<SlideTemplate>,
    insertions: Vec<InsertedObject>,
    images: BTreeMap<String, Vec<u8>>,
    cell_pictures: BTreeMap<String, InsertedImage>,
    bullet_assets: BTreeMap<String, document::MarkerImage>,
    media_assets: BTreeMap<String, Arc<Vec<u8>>>,
    media_durations: RefCell<BTreeMap<String, Arc<OnceLock<Option<u64>>>>>,
    pub path: PathBuf,
    is_new: bool,
    source: Arc<Vec<u8>>,
    saved_source: Arc<Vec<u8>>,
    source_order: Vec<String>,
    source_values: Edits,
    removed: Vec<Slide>,
    removed_objects: BTreeMap<String, Shape>,
    pub deck: Deck,
    original: Edits,
    saved_order: Vec<String>,
    pub reference_order: Vec<String>,
    pub order_version: u64,
    pub history: Vec<Batch>,
    encoded_history: RefCell<Vec<EncodedBatch>>,
    undo_floor: u64,
    theme_view: RefCell<Option<(u64, Deck)>>,
    theme_saved_values: Edits,
    pub rev: u64,
    fingerprint: Arc<OnceLock<String>>,
}
fn read_note_edits<'de, D: serde::Deserializer<'de>>(data: D) -> Result<Vec<NotesEdit>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Stored {
        Single(NotesEdit),
        Multiple(Vec<NotesEdit>),
    }
    Ok(match Option::<Stored>::deserialize(data)? {
        Some(Stored::Single(note)) => vec![note],
        Some(Stored::Multiple(notes)) => notes,
        None => Vec::new(),
    })
}

fn normalize_notes_text(text: &str) -> Result<String> {
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    ensure!(
        text.chars().all(|ch| matches!(ch, '\n' | '\t' | ' '..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..='\u{10ffff}')),
        "备注包含无效的 XML 字符"
    );
    Ok(text)
}

fn fingerprint(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}
fn byte_at_utf16(text: &str, mut units: usize) -> Result<usize> {
    for (byte, ch) in text.char_indices() {
        if units == 0 {
            return Ok(byte);
        }
        units = units
            .checked_sub(ch.len_utf16())
            .context("选区边界落在同一个字符中间")?;
    }
    ensure!(units == 0, "选区越界");
    Ok(text.len())
}
fn editable_value(shape: &Shape, field: Field) -> bool {
    // 旧草稿的历史按单轴记录，新位置修改由同一个原生变换记录。
    if shape.placeholder.is_some() && field.is_frame_axis() {
        return true;
    }
    match field {
        Field::TextFlow => !shape.paragraphs.is_empty() || shape.plain_flow.is_some(),
        Field::RunText { paragraph, run } => shape
            .paragraphs
            .get(paragraph)
            .and_then(|p| p.runs.get(run))
            .is_some_and(|r| r.editable),
        _ => shape.fields().any(|f| f == field),
    }
}

fn date_paragraph(shape: &Shape) -> Result<document::TextParagraph> {
    ensure!(
        shape
            .placeholder
            .as_ref()
            .is_some_and(|slot| slot.kind == "dt"),
        "请选择日期占位符"
    );
    let paragraphs = shape.flow_paragraphs();
    let [paragraph] = paragraphs.as_ref() else {
        anyhow::bail!("请选择单段日期占位符");
    };
    ensure!(
        matches!(paragraph.runs.as_slice(), [run] if run.editable || run.date().is_some()),
        "请选择单独的日期字段或固定文字"
    );
    Ok(paragraph.clone())
}
fn contains_object(values: &Edits, id: &str) -> bool {
    [Field::X, Field::Endpoints, Field::PlaceholderFrame]
        .iter()
        .any(|field| values.contains_key(&field.key(id)))
}

fn same_note_value(left: Option<&String>, right: &str) -> bool {
    let Some(left) = left else {
        return false;
    };
    if left == right {
        return true;
    }
    match (serde_json::from_str(left), serde_json::from_str(right)) {
        (Ok(NoteValue::Native { xml: left }), Ok(NoteValue::Native { xml: right })) => {
            crate::pptx::print_fields::same_notes_body(left.as_deref(), right.as_deref())
        }
        _ => false,
    }
}
fn normalized_endpoints(points: [f64; 4], rotation: f64) -> Result<String> {
    ensure!(
        points.iter().all(|v| v.is_finite() && v.abs() < 1e8),
        "端点坐标超出范围"
    );
    let (bounds, [flip_h, flip_v]) = document::connector_frame(points, rotation);
    let bounds = bounds.map(|v| (v * 9525.).round() / 9525.);
    ensure!(bounds[2] > 0. || bounds[3] > 0., "线段须有长度");
    let points = document::line_points(bounds, flip_h, flip_v, rotation);
    Ok(serde_json::json!(points).to_string())
}
fn normalized_route(value: &str, count: usize) -> Result<String> {
    let points = normalized_guides(serde_json::from_str(value)?, count)?;
    Ok(serde_json::json!(points).to_string())
}

fn normalized_guides(points: Vec<f64>, count: usize) -> Result<Vec<f64>> {
    let precision = 100000.;
    ensure!(points.len() == count, "调整点数量与图形预设不匹配");
    points
        .into_iter()
        .map(|point| -> Result<f64> {
            let units = (point * precision).round();
            ensure!(
                units.abs() <= 9_007_199_254_740_991., // largest safe integer in the JS editor
                "调整点超出文件格式范围"
            );
            Ok(units / precision)
        })
        .collect()
}
fn merge_style<T: serde::de::DeserializeOwned>(
    before: &str,
    patch: &str,
    optional: &[&str],
) -> Result<T> {
    let mut style: BTreeMap<String, serde_json::Value> = serde_json::from_str(before)?;
    let patch: BTreeMap<String, serde_json::Value> = serde_json::from_str(patch)?;
    ensure!(
        patch
            .keys()
            .all(|key| key != "binding"
                && (optional.contains(&key.as_str()) || style.contains_key(key))),
        "未知的图形样式属性"
    );
    if patch.contains_key("color") {
        style.remove("binding");
        style.remove("gradient");
    }
    if patch.contains_key("dash") {
        style.remove("dashPattern");
    }
    if patch.get("gradient").is_some_and(|value| !value.is_null()) {
        ensure!(
            patch.get("color").is_none_or(serde_json::Value::is_null),
            "请只设置一种颜色类型"
        );
        ensure!(!patch.contains_key("opacity"), "请在色标上设置渐变不透明度");
    } else if style.contains_key("gradient") && patch.contains_key("opacity") {
        anyhow::bail!("请在色标上设置渐变不透明度");
    }
    style.extend(patch);
    Ok(serde_json::from_value(serde_json::json!(style))?)
}

fn edited_fill(before: &str, patch: &str) -> Result<FillStyle> {
    let edit: BTreeMap<String, serde_json::Value> = serde_json::from_str(patch)?;
    if let Some(pattern) = edit.get("pattern") {
        ensure!(edit.len() == 1, "请只设置一种填充类型");
        let mut fill = FillStyle::Pattern(serde_json::from_value(pattern.clone())?);
        fill.normalize()?;
        return Ok(fill);
    }
    let plain_before;
    let before = if matches!(
        serde_json::from_str::<FillStyle>(before)?,
        FillStyle::Pattern(_)
    ) {
        ensure!(
            edit.contains_key("color") || edit.contains_key("gradient"),
            "请在图案颜色上设置不透明度"
        );
        plain_before = serde_json::to_string(&Paint::default())?;
        &plain_before
    } else {
        before
    };
    let mut paint: Paint = merge_style(before, patch, &["gradient"])?;
    paint.normalize()?;
    Ok(paint.into())
}

fn edited_stroke(before: &str, patch: &str) -> Result<Stroke> {
    let mut stroke: Stroke = merge_style(
        before,
        patch,
        &[
            "compound",
            "join",
            "alignment",
            "miterLimit",
            "dashPattern",
            "gradient",
        ],
    )?;
    stroke.normalize()?;
    Ok(stroke)
}
fn decode_style(field: Field, value: &str) -> Result<()> {
    match field {
        Field::Effects => crate::pptx::object_effects::decode(value),
        Field::TextAnchor => document::TextBodyAnchor::parse_edit(value).map(|_| ()),
        Field::TextOrientation => document::TextBodyOrientation::parse_edit(value).map(|_| ()),
        Field::TextRotation => value.parse::<i32>().map(|_| ()).map_err(Into::into),
        Field::TextUpright | Field::TextAnchorCenter | Field::TextEdgeParagraphSpacing => {
            value.parse::<bool>().map(|_| ()).map_err(Into::into)
        }
        Field::TextOverflow => serde_json::from_str::<document::ShapeTextOverflow>(value)
            .map(|_| ())
            .map_err(Into::into),
        Field::TextColumns => document::ShapeTextColumns::decode(value).map(|_| ()),
        Field::TextBodyLayout => serde_json::from_str::<document::TextBodyLayout>(value)
            .map(|_| ())
            .map_err(Into::into),
        Field::Fill => serde_json::from_str::<FillStyle>(value)?.normalize(),
        Field::Stroke => serde_json::from_str::<Stroke>(value)?.normalize(),
        Field::ChartData => serde_json::from_str::<document::ChartData>(value)
            .map(|_| ())
            .map_err(Into::into),
        Field::ChartStyle => serde_json::from_str::<document::ChartStyle>(value)
            .map(|_| ())
            .map_err(Into::into),
        Field::ChartStructure => serde_json::from_str::<document::ChartSeriesStructure>(value)
            .map(|_| ())
            .map_err(Into::into),
        Field::PictureAppearance => document::PictureAppearance::decode(value).map(|_| ()),
        Field::PictureTile => document::PictureTile::decode(value).map(|_| ()),
        Field::PictureMask => document::PresetOutline::decode_picture_mask(value).map(|_| ()),
        Field::ShapePreset => document::PresetOutline::decode_shape(value).map(|_| ()),
        Field::MediaPlayback => document::MediaPlayback::decode(value).map(|_| ()),
        Field::PlaceholderFrame => document::PlaceholderFrame::decode(value).map(|_| ()),
        Field::PlaceholderFill => document::PlaceholderFill::decode(value).map(|_| ()),
        _ => Ok(()),
    }
}
fn fields_overlap(left: Field, right: Field) -> bool {
    left == right
        || (left == Field::PlaceholderFrame && right.is_frame_axis())
        || (right == Field::PlaceholderFrame && left.is_frame_axis())
        || matches!(
            (left, right),
            (
                Field::TextFlow,
                Field::Text | Field::Color | Field::RunText { .. }
            ) | (
                Field::Text | Field::Color | Field::RunText { .. },
                Field::TextFlow
            ) | (Field::Endpoints, Field::Rotation)
                | (Field::Rotation, Field::Endpoints)
                | (Field::Endpoints, Field::StraightFrame)
                | (Field::StraightFrame, Field::Endpoints)
                | (Field::MediaSource, Field::MediaPlayback)
                | (Field::MediaPlayback, Field::MediaSource)
                | (Field::PictureTile, Field::PictureAppearance)
                | (Field::PictureAppearance, Field::PictureTile)
                | (Field::Route, Field::ShapePreset)
                | (Field::ShapePreset, Field::Route)
        )
}
#[derive(Serialize, Deserialize)]
struct Snapshot<H = Vec<Batch>> {
    path: PathBuf,
    #[serde(default)]
    is_new: bool,
    fingerprint: String,
    #[serde(default)]
    has_unsaved_edits: Option<bool>,
    rev: u64,
    history: H,
    #[serde(default)]
    undo_floor: u64,
    changes: Vec<Change>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    removed_objects: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    additions: Vec<SlideTemplate>,
    #[serde(default, rename = "text_boxes", skip_serializing_if = "Vec::is_empty")]
    insertions: Vec<InsertedObject>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    base_hash: Option<String>,
    #[serde(default)]
    order: Vec<String>,
    #[serde(default)]
    reference_order: Vec<String>,
    #[serde(default)]
    order_version: u64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    table_layouts: Vec<(String, u64, String)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    cell_pictures: Vec<InsertedImage>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    saved_text_flows: Edits,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    themes: BTreeMap<String, document::ThemePalette>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    slide_layouts: Vec<(String, String, u64)>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    template_appearances: BTreeMap<String, document::TemplateAppearance>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    theme_saved_values: Edits,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    grouping: Vec<(String, u64, Grouping)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    speaker_notes: Vec<(String, u64, NoteValue)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    slide_transitions: Vec<(String, u64, document::SlideTransitionValue)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    slide_visibility: Vec<(String, u64, bool)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    slide_names: Vec<(String, u64, String)>,
    #[serde(
        default,
        alias = "animation_durations",
        skip_serializing_if = "Vec::is_empty"
    )]
    animation_timing: Vec<(String, u64, BTreeMap<u32, document::AnimationTiming>)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    animation_structure: Vec<(String, String)>,
    #[serde(
        default,
        alias = "saved_animation_structure",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    saved_animation_values: Edits,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    print_masters: BTreeMap<crate::pptx::print_fields::Target, crate::pptx::print_fields::Master>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    show_settings: Option<(document::ShowSettings, u64)>,
    #[serde(default)]
    show_catalogue_aware: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    page_size: Option<[f64; 2]>,
}
impl Draft {
    pub(crate) fn date_formats(&self, language: &str) -> Vec<(u8, String)> {
        crate::date_field::DateField::FORMATS
            .filter_map(|format| {
                let field = crate::date_field::DateField {
                    format,
                    language: language.into(),
                };
                Some((format, self.date_clock.render(&field)?))
            })
            .collect()
    }

    fn values(deck: &Deck) -> Edits {
        let mut values: Edits = deck
            .slides
            .iter()
            .flat_map(|s| s.objects())
            .flat_map(|s| s.fields().map(|f| (f.key(&s.id), f.value(s).0)))
            .collect();
        values.extend(
            deck.slides
                .iter()
                .flat_map(|s| &s.tables)
                .filter_map(|table| {
                    table
                        .layout()
                        .map(|layout| (table.layout_key(), layout.to_owned()))
                }),
        );
        values.extend(deck.slides.iter().map(|slide| {
            (
                slide.group_layout_key(),
                serde_json::json!(slide.visible_grouping()).to_string(),
            )
        }));
        values.extend(
            deck.slides
                .iter()
                .map(|slide| (slide.notes_key(), slide.notes.field())),
        );
        values.extend(theme::values(&deck.themes));
        values.extend(layout::template_values(deck));
        values.extend(print_fields::values(deck));
        values.extend([
            show_settings::value(deck),
            crate::pptx::page_size_value(deck),
        ]);
        values.extend(deck.slides.iter().map(transition::value));
        values.extend(deck.slides.iter().map(layout::visibility_value));
        values.extend(deck.slides.iter().map(layout::name_value));
        values.extend(deck.slides.iter().filter_map(animation::value));
        values.extend(deck.slides.iter().map(animation::structure_value));
        values.extend(
            deck.slides
                .iter()
                .filter_map(|slide| Some((layout::key(&slide.id), slide.layout.clone()?))),
        );
        values
    }

    fn source_values(deck: &Deck, mut values: Edits) -> Edits {
        for slide in deck
            .slides
            .iter()
            .filter(|slide| slide.animation_native.is_some())
        {
            // The draft uses slide coordinates; the original package still stores a locked layout path.
            values.insert(
                crate::pptx::show_animation::structure_key(&slide.id),
                "null".into(),
            );
        }
        values
    }
    pub fn open(path: &Path) -> Result<Self> {
        let path = path.canonicalize()?;
        ensure!(
            path.extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pptx")),
            "仅支持 .pptx 演示文稿"
        );
        let source = fs::read(&path)?;
        Self::from_bytes(path, source, false)
    }
    pub fn create(path: &Path) -> Result<Self> {
        let path = if path.extension().is_none() {
            path.with_extension("pptx")
        } else {
            path.to_owned()
        };
        ensure!(
            path.extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pptx")),
            "新建演示文稿须使用 .pptx"
        );
        let name = path.file_name().context("缺少新建文件名")?;
        let dir = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."))
            .canonicalize()?;
        ensure!(dir.is_dir(), "新建目标的父路径须是目录");
        let path = dir.join(name);
        ensure!(
            !path.try_exists()?,
            "新建目标已存在，请换一个文件名或打开已有文件"
        );
        Self::from_bytes(path, crate::pptx::blank_deck()?, true)
    }
    fn from_bytes(path: PathBuf, source: Vec<u8>, is_new: bool) -> Result<Self> {
        let date_clock = crate::date_field::DateClock::now();
        let mut deck = document::read(&source)?;
        deck.refresh_dates(&date_clock);
        ensure!(
            !deck.slides.is_empty() && deck.width > 0.0 && deck.height > 0.0,
            "缺少有效页面"
        );
        let original: Edits = Self::values(&deck);

        ensure!(
            original.len()
                == deck
                    .slides
                    .iter()
                    .flat_map(|s| s.objects())
                    .map(|shape| shape.fields().count())
                    .sum::<usize>()
                    + 2
                    + 7 * deck.slides.len()
                    + deck
                        .slides
                        .iter()
                        .filter(|slide| {
                            slide
                                .show_animations
                                .iter()
                                .flat_map(|step| &step.effects)
                                .any(|effect| effect.timing_id.is_some())
                        })
                        .count()
                    + deck.print_masters.len()
                    + deck.masters.len()
                    + deck.layouts.len()
                    + deck
                        .slides
                        .iter()
                        .filter(|slide| slide.layout.is_some())
                        .count()
                    + deck
                        .themes
                        .values()
                        .map(|theme| theme.colors.len() + theme.fonts.len())
                        .sum::<usize>()
                    + deck
                        .slides
                        .iter()
                        .flat_map(|slide| &slide.tables)
                        .filter(|table| table.layout().is_some())
                        .count(),
            "对象标识冲突"
        );
        let saved_order: Vec<_> = deck.slides.iter().map(|s| s.id.clone()).collect();
        ensure!(
            saved_order.iter().collect::<BTreeSet<_>>().len() == saved_order.len(),
            "页面标识重复"
        );
        let source = Arc::new(source);
        Ok(Self {
            date_clock,
            reference_order: saved_order.clone(),
            source_order: saved_order.clone(),
            source_values: Self::source_values(&deck, original.clone()),
            removed: Vec::new(),
            removed_objects: BTreeMap::new(),
            additions: vec![],
            insertions: vec![],
            images: BTreeMap::new(),
            cell_pictures: BTreeMap::new(),
            bullet_assets: BTreeMap::new(),
            media_assets: BTreeMap::new(),
            media_durations: RefCell::new(BTreeMap::new()),
            saved_order,
            order_version: 0,
            path,
            is_new,
            fingerprint: Arc::new(OnceLock::new()),
            saved_source: Arc::clone(&source),
            source,
            deck,
            original,
            history: vec![],
            encoded_history: RefCell::default(),
            undo_floor: 0,
            theme_view: RefCell::new(None),
            theme_saved_values: Edits::new(),
            rev: 0,
        })
    }
    fn file_fingerprint(&self) -> &str {
        self.fingerprint.get_or_init(|| fingerprint(&self.saved_source))
    }

    pub(crate) fn prepare_file_fingerprint(&self) {
        if self.fingerprint.get().is_some() {
            return;
        }
        let source = Arc::clone(&self.saved_source);
        let digest = Arc::clone(&self.fingerprint);
        // Both paths hash the bytes captured at open, even if another app changes the file.
        let _ = std::thread::Builder::new()
            .name("presentation-fingerprint".into())
            .spawn(move || {
                digest.get_or_init(|| fingerprint(&source));
            });
    }

    pub(crate) fn font_families(&self) -> Result<Vec<String>> {
        crate::pptx::font_families(&self.saved_source)
    }

    // 批次追加后只会改变撤销状态。保留已编码的 JSON，写入时仍原子替换完整快照。
    fn encode_history(&self) -> Result<()> {
        let mut cache = self.encoded_history.borrow_mut();
        cache.truncate(self.history.len());
        for (index, batch) in self.history.iter().enumerate() {
            let key = batch.cache_key();
            if cache.get(index).is_some_and(|entry| entry.key == key) {
                continue;
            }
            let entry = EncodedBatch { key, json: to_raw_value(batch)?.into() };
            if let Some(old) = cache.get_mut(index) {
                *old = entry;
            } else {
                cache.push(entry);
            }
        }
        Ok(())
    }

    pub fn checkpoint(&self, path: &Path) -> Result<()> {
        // The history performance runner sets this for the isolated fixture.
        // Emit only timings, after the durable write and atomic replacement.
        let timing = std::env::var_os("AAW_SLIDES_PERF_DIR").map(|_| std::time::Instant::now());
        let elapsed = || timing.map_or(0, |start| start.elapsed().as_micros());
        let directory = path.parent().context("缺少草稿目录")?;
        let has_unsaved_edits = self.has_unsaved_human_edits();
        if has_unsaved_edits {
            self.preserve_recovery_source(path)?;
        }
        let assets = self
            .images
            .iter()
            .map(|(digest, bytes)| ("image", digest, bytes.as_slice()))
            .chain(
                self.media_assets
                    .iter()
                    .map(|(digest, bytes)| ("media", digest, bytes.as_slice())),
            );
        for (extension, digest, bytes) in assets {
            let asset = path.with_extension(format!("{digest}.{extension}"));
            if !asset.try_exists()? {
                let mut tmp = tempfile::NamedTempFile::new_in(directory)?;
                tmp.write_all(bytes)?;
                tmp.as_file().sync_all()?;
                tmp.persist(asset)?;
            }
        }
        let changes = self
            .deck
            .slides
            .iter()
            .chain(&self.removed)
            .flat_map(Slide::all_objects)
            .chain(self.removed_objects.values())
            .flat_map(|s| {
                let combined_outline = s.editable_preset().is_some();
                s.fields()
                    .filter(move |property| !combined_outline || *property != Field::Route)
                    .filter_map(move |property| {
                        let (v, version) = property.value(s);
                        if version == 0 { return None; }
                        Some(Change {
                            object: s.id.clone(),
                            property,
                            text: v.to_owned(),
                            version,
                        })
                    })
            })
            .filter(|c| {
                !matches!(c.property, Field::CustomPoints | Field::CustomArcs)
            })
            .collect();
        // Keep the source parts needed for undo after saving native edits.
        let native = &self.source_order[..self.source_order.len() - self.additions.len()];
        let structural_edit_saved = self.original.keys().any(|key| key.ends_with(":flow"));
        let native_parts_changed = self.original.iter().any(|(key, value)| {
            if self.source_values.get(key) == Some(value) {
                return false;
            }
            key.ends_with(":endpoints")
                || key.ends_with(":effects")
                || key.ends_with("#group-layout")
                || key.ends_with(":shape-preset")
                || key.ends_with("#slide-visibility")
                || key.ends_with("#slide-name")
                || key.ends_with(":placeholder-frame")
                || key.ends_with(":chart-style")
                || key.ends_with(":chart-series")
                || key.ends_with(":media-source")
                || key.ends_with("#animation-structure")
                || theme::is_key(key)
                || layout::is_key(key)
                || (key.ends_with(":media-playback")
                    && document::MediaPlayback::decode(value)
                        .ok()
                        .map(|playback| playback.autoplay)
                        != self.source_values.get(key).and_then(|source| {
                            document::MediaPlayback::decode(source)
                                .ok()
                                .map(|playback| playback.autoplay)
                        }))
                || (key.ends_with(":fill")
                    && serde_json::from_str::<Paint>(value)
                        .is_ok_and(|paint| paint.binding.is_some() || paint.gradient.is_some()))
                || (key.ends_with(":stroke")
                    && serde_json::from_str::<Stroke>(value)
                        .is_ok_and(|stroke| stroke.paint.binding.is_some()))
        });
        let base_hash = if native.len() != self.saved_order.len()
            || structural_edit_saved
            || native_parts_changed
            || self.history.iter().any(|entry| {
                !entry.table_layout.is_empty()
                    || entry.grouping.is_some()
                    || !entry.notes.is_empty()
            })
            || self.history.iter().any(|entry| {
                entry.object_removal.as_ref().is_some_and(|id| {
                    !contains_object(&self.original, id)
                        && !self.insertions.iter().any(|spec| spec.id() == *id)
                })
            })
            || self
                .additions
                .iter()
                .any(|a| self.saved_order.contains(&a.id))
            || self
                .insertions
                .iter()
                .any(|b| contains_object(&self.original, &b.id()))
        {
            let hash = fingerprint(&self.source);
            let base = path.with_extension(format!("{hash}.base"));
            if !base.try_exists()? {
                let mut tmp =
                    tempfile::NamedTempFile::new_in(path.parent().context("缺少草稿目录")?)?;
                tmp.write_all(&self.source)?;
                tmp.as_file().sync_all()?;
                tmp.persist(base)?;
            }
            Some(hash)
        } else {
            None
        };
        self.encode_history()?;
        let prepare = elapsed();
        let history = self.encoded_history.borrow();
        let data = Snapshot {
            cell_pictures: self.cell_pictures.values().cloned().collect(),
            show_catalogue_aware: true,
            page_size: Some([self.deck.width, self.deck.height]),
            saved_animation_values: self.saved_animation_values(),
            animation_structure: self
                .deck
                .slides
                .iter()
                .chain(&self.removed)
                .filter_map(|slide| Some((slide.id.clone(), slide.animation_native.clone()?)))
                .collect(),
            animation_timing: self
                .deck
                .slides
                .iter()
                .chain(&self.removed)
                .filter(|slide| slide.animation_version > 0)
                .map(|slide| {
                    (
                        slide.id.clone(),
                        slide.animation_version,
                        animation::timings(slide),
                    )
                })
                .collect(),
            show_settings: (self.deck.show_properties.version > 0).then(|| {
                (
                    self.deck.show_properties.settings.clone(),
                    self.deck.show_properties.version,
                )
            }),
            slide_transitions: self
                .deck
                .slides
                .iter()
                .chain(&self.removed)
                .filter(|slide| slide.transition_version > 0)
                .map(|slide| {
                    (
                        slide.id.clone(),
                        slide.transition_version,
                        slide.transition.clone(),
                    )
                })
                .collect(),
            slide_visibility: self
                .deck
                .slides
                .iter()
                .chain(&self.removed)
                .filter(|slide| slide.visibility_version > 0)
                .map(|slide| {
                    (
                        slide.id.clone(),
                        slide.visibility_version,
                        slide.hidden_in_show,
                    )
                })
                .collect(),
            slide_names: self
                .deck
                .slides
                .iter()
                .chain(&self.removed)
                .filter(|slide| slide.name_version > 0)
                .map(|slide| (slide.id.clone(), slide.name_version, slide.name.clone()))
                .collect(),
            print_masters: self
                .deck
                .print_masters
                .iter()
                .filter(|(_, master)| master.version > 0)
                .map(|(target, master)| (*target, master.clone()))
                .collect(),
            speaker_notes: self
                .deck
                .slides
                .iter()
                .chain(&self.removed)
                .filter(|slide| slide.notes.version > 0)
                .map(|slide| (slide.id.clone(), slide.notes.version, slide.notes.value()))
                .collect(),
            grouping: self
                .deck
                .slides
                .iter()
                .chain(&self.removed)
                .filter(|slide| slide.grouping_version > 0)
                .map(|slide| {
                    (
                        slide.id.clone(),
                        slide.grouping_version,
                        slide.grouping.clone(),
                    )
                })
                .collect(),
            base_hash,
            additions: self.additions.clone(),
            insertions: self.insertions.clone(),
            path: self.path.clone(),
            is_new: self.is_new,
            fingerprint: self.file_fingerprint().to_owned(),
            has_unsaved_edits: Some(has_unsaved_edits),
            rev: self.rev,
            history: history.iter().map(|entry| entry.json.as_ref()).collect::<Vec<_>>(),
            undo_floor: self.undo_floor,
            removed_objects: self.removed_objects.keys().cloned().collect(),
            changes,
            themes: self
                .deck
                .themes
                .iter()
                .filter(|(_, palette)| palette.version > 0)
                .map(|(part, palette)| (part.clone(), palette.clone()))
                .collect(),
            theme_saved_values: self.theme_saved_values.clone(),
            template_appearances: self
                .deck
                .part_appearances()
                .chain(
                    self.removed
                        .iter()
                        .map(|slide| (slide.id.as_str(), &slide.appearance)),
                )
                .filter(|(_, appearance)| appearance.version > 0)
                .map(|(part, appearance)| (part.to_owned(), appearance.clone()))
                .collect(),
            slide_layouts: self
                .deck
                .slides
                .iter()
                .chain(&self.removed)
                .filter(|slide| slide.layout_version > 0)
                .filter_map(|slide| {
                    Some((
                        slide.id.clone(),
                        slide.layout.clone()?,
                        slide.layout_version,
                    ))
                })
                .collect(),
            saved_text_flows: self
                .original
                .iter()
                .filter_map(|(key, flow)| {
                    let id = key.strip_suffix(":flow")?;
                    let source_key = id.split_once("/cell[").map_or_else(
                        || Field::Color.key(id),
                        |(table, _)| format!("{table}:table-layout"),
                    );
                    let source = self.original.get(&source_key).cloned().unwrap_or_default();
                    Some([(key.clone(), flow.clone()), (source_key, source)])
                })
                .flatten()
                .collect(),
            order: self.deck.slides.iter().map(|s| s.id.clone()).collect(),
            reference_order: self.reference_order.clone(),
            order_version: self.order_version,
            table_layouts: self
                .deck
                .slides
                .iter()
                .chain(&self.removed)
                .flat_map(|p| &p.tables)
                .filter(|table| table.structure_version > 0)
                .filter_map(|table| {
                    table.layout().map(|layout| {
                        (table.id.clone(), table.structure_version, layout.to_owned())
                    })
                })
                .collect(),
        };
        // The checkpoint will be persisted. Let Windows start normal write-back
        // while serializing instead of marking the entire file as discardable.
        #[cfg(windows)]
        let mut tmp = tempfile::Builder::new().make_in(directory, |candidate| {
            std::fs::OpenOptions::new()
                .create_new(true)
                .read(true)
                .write(true)
                .open(candidate)
        })?;
        #[cfg(not(windows))]
        let mut tmp = tempfile::NamedTempFile::new_in(directory)?;
        let snapshot = elapsed();
        // 合并序列化器产生的小写入，刷新成功后再同步落盘和原子替换。
        {
            // 大型历史有数百段已编码的表格数据，合并成大块写入，仍在同步落盘后才确认操作。
            let capacity = history.iter().map(|entry| entry.json.get().len()).sum::<usize>()
                .clamp(64 * 1024, 1024 * 1024);
            let mut writer = std::io::BufWriter::with_capacity(capacity, tmp.as_file_mut());
            serde_json::to_writer(&mut writer, &data)?;
            writer.flush()?;
        }
        let written = elapsed();
        tmp.as_file().sync_all()?;
        let synced = elapsed();
        tmp.persist(path)?;
        if timing.is_some() {
            let replaced = elapsed();
            eprintln!(
                "slides-perf rev={} prepare_us={} snapshot_us={} write_us={} sync_and_replace_us={} sync_us={} replace_us={}",
                self.rev, prepare, snapshot - prepare, written - snapshot, replaced - written,
                synced - written, replaced - synced
            );
        }
        Ok(())
    }
    pub fn recover(&mut self, path: &Path) -> Result<()> {
        if !path.try_exists()? {
            return Ok(());
        }
        recovery::on_recovery_stack(|| self.restore_snapshot(path, path))
    }

    fn restore_snapshot(&mut self, path: &Path, assets: &Path) -> Result<()> {
        // 从内存切片解析，避免未缓冲的文件读取为每个字节执行一次系统调用。
        let bytes = fs::read(path)?;
        let mut saved: Snapshot<Vec<&RawValue>> = serde_json::from_slice(&bytes)?;
        // 借用快照中的原始批次供检查点复用，仍逐条完整反序列化和校验。
        let mut history = saved.history.iter()
            .map(|raw| serde_json::from_str::<Batch>(raw.get()))
            .collect::<serde_json::Result<Vec<_>>>()?;
        if saved.path != self.path
            || saved.is_new != self.is_new
            || saved.fingerprint != self.file_fingerprint()
        {
            return Err(recovery::SourceChanged {
                checkpoint: path.to_owned(),
                has_unsaved_edits: saved.has_unsaved_edits != Some(false),
            }
            .into());
        }
        self.undo_floor = saved.undo_floor;
        if let Some(hash) = &saved.base_hash {
            ensure!(
                hash.len() == 64 && hash.bytes().all(|v| v.is_ascii_hexdigit()),
                "草稿源摘要无效"
            );
            let bytes = fs::read(assets.with_extension(format!("{hash}.base")))?;
            ensure!(fingerprint(&bytes) == *hash, "草稿源文件已改变");
            // 新打开的文稿通常就是表格草稿的基线。仍校验基线文件，内容完全相同时复用已解析的文稿。
            if self.rev != 0 || !self.history.is_empty() || self.source.as_slice() != bytes {
                let mut deck = document::read(&bytes)?;
                deck.refresh_dates(&self.date_clock);
                self.source_values = Self::source_values(&deck, Self::values(&deck));
                self.source_order = deck.slides.iter().map(|p| p.id.clone()).collect();
                self.deck = deck;
                self.source = Arc::new(bytes);
            }
        }
        if let Some([width, height]) = saved.page_size {
            ensure!(
                width.is_finite() && width > 0. && height.is_finite() && height > 0.,
                "恢复的页面尺寸无效"
            );
            [self.deck.width, self.deck.height] = [width, height];
        }
        self.restore_themes(saved.themes, &history, saved.rev)?;
        self.restore_template_pictures(assets, &saved.template_appearances, &history)?;
        if !saved.show_catalogue_aware {
            let imported = &self.deck.show_properties.settings.custom_shows;
            if let Some((settings, _)) = &mut saved.show_settings {
                settings.custom_shows.clone_from(imported);
            }
            for edit in history
                .iter_mut()
                .filter_map(|batch| batch.show_settings.as_mut())
            {
                edit.before.custom_shows.clone_from(imported);
                edit.after.custom_shows.clone_from(imported);
            }
        }
        if let Some((settings, version)) = saved.show_settings {
            ensure!(version > 0 && version <= saved.rev, "放映设置版本无效");
            self.deck.show_properties.settings = settings;
            self.deck.show_properties.version = version;
        }
        for (target, master) in saved.print_masters {
            ensure!(
                master.version > 0 && master.version <= saved.rev,
                "打印设置版本无效"
            );
            master.settings.validate()?;
            self.deck.print_masters.insert(target, master);
        }
        for edit in history
            .iter()
            .filter_map(|batch| batch.print_fields.as_ref())
        {
            edit.before.validate()?;
            edit.after.validate()?;
        }
        self.theme_saved_values = saved.theme_saved_values;
        self.original.extend(self.theme_saved_values.clone());
        self.original.extend(saved.saved_animation_values);
        for spec in saved.additions {
            let original = self
                .deck
                .slides
                .iter()
                .find(|s| s.id == spec.template)
                .context("找不到新增页的版式源")?;
            let page = Self::clone_slide(original.clone(), &spec, 0, !spec.blank)?;
            self.register_template(spec, page, self.deck.slides.len())?;
        }
        self.restore_template_appearances(saved.template_appearances, saved.rev)?;
        self.restore_layouts(saved.slide_layouts, &history, saved.rev)?;
        for (id, version, hidden) in saved.slide_visibility {
            ensure!(
                version > 0 && version <= saved.rev,
                "放映可见性草稿版本错误"
            );
            let page = self.timing_slide_mut(&id)?;
            page.hidden_in_show = hidden;
            page.visibility_version = version;
        }
        for (id, version, name) in saved.slide_names {
            ensure!(
                version > 0 && version <= saved.rev,
                "幻灯片名称草稿版本错误"
            );
            let page = self.timing_slide_mut(&id)?;
            page.name = name;
            page.name_version = version;
        }
        self.restore_transition_audio_assets(assets, &saved.slide_transitions, &history)?;
        for (id, version, value) in saved.slide_transitions {
            ensure!(version <= saved.rev, "转场草稿版本错误");
            self.restore_transition(&id, value, version)?;
        }
        for (id, native) in saved.animation_structure {
            self.restore_animation_structure(&id, Some(native))?;
        }
        for (id, version, timing) in saved.animation_timing {
            ensure!(version <= saved.rev, "动画草稿版本错误");
            self.restore_animation_timing(&id, timing, version)?;
        }
        for (id, version, value) in saved.speaker_notes {
            ensure!(version <= saved.rev, "备注草稿版本错误");
            *self.speaker_notes_mut(&id)? = self.prepare_notes(&id, value, version)?;
        }
        for spec in saved.insertions {
            if let Some(media) = &spec.media {
                self.restore_media_asset(assets, &media.part())?;
            }
            if let Some(image) = &spec.image {
                self.restore_image_asset(assets, image)?;
            }
            self.register_object(spec, 0, &history)?;
        }
        // Grid edits materialize paragraph XML, so register staged image relations
        // before restoring any of the table layouts that can reference them.
        for batch in &history {
            for (_, field, before, after) in &batch.values {
                if *field == Field::TextFlow {
                    self.restore_bullet_images(assets, before)?;
                    self.restore_bullet_images(assets, after)?;
                }
            }
        }
        for image in saved.cell_pictures {
            self.restore_image_asset(assets, &image)?;
            self.cell_pictures
                .insert(crate::pptx::cell_picture_relation(&image), image);
        }
        for layout in history.iter().filter(|entry| !entry.undone).flat_map(|b| &b.table_layout) {
            if layout.after.is_none() {
                self.drop_table(&layout.id);
            }
        }
        for (id, version, xml) in saved.table_layouts {
            ensure!(version <= saved.rev, "表格草稿版本错误");
            let mut layout = self.restore_table_model(&id, &xml)?;
            layout.structure_version = version;
            self.place_table(layout)?;
        }
        for (key, flow) in &mut saved.saved_text_flows {
            if let Some(id) = key.strip_suffix(":flow") {
                self.restore_bullet_images(assets, flow)?;
                self.restore_run_typography(id, flow)?;
            }
        }
        self.original.extend(saved.saved_text_flows);
        for change in &mut saved.changes {
            if change.property == Field::TextFlow {
                self.restore_bullet_images(assets, &change.text)?;
                self.restore_run_typography(&change.object, &mut change.text)?;
            }
            if change.property == Field::ChartStyle {
                self.restore_chart_style(&change.object, &mut change.text)?;
            }
            if change.property == Field::MediaSource {
                self.restore_media_source(assets, &change.object, &change.text)?;
            }
            if change.property == Field::MediaPlayback {
                self.restore_media_playback(&change.object, &mut change.text)?;
            }
        }
        for batch in &mut history {
            for (id, field, before, after) in &mut batch.values {
                if *field == Field::TextFlow {
                    self.restore_run_typography(id, before)?;
                    self.restore_run_typography(id, after)?;
                }
                if *field == Field::ChartStyle {
                    self.restore_chart_style(id, before)?;
                    self.restore_chart_style(id, after)?;
                }
                if *field == Field::MediaSource {
                    self.restore_media_source(assets, id, before)?;
                    self.restore_media_source(assets, id, after)?;
                }
                if *field == Field::MediaPlayback {
                    self.restore_media_playback(id, before)?;
                    self.restore_media_playback(id, after)?;
                }
            }
        }
        for c in &saved.changes {
            ensure!(
                editable_value(self.shape(&c.object)?, c.property),
                "草稿属性不存在"
            );
            if c.property.axis().is_some() || c.property == Field::Rotation {
                ensure!(c.text.parse::<f64>()?.is_finite(), "坐标无效");
            }
            if c.property == Field::Crop {
                Picture::parse_crop(&c.text)?;
            }
            if c.property == Field::Endpoints {
                serde_json::from_str::<[f64; 4]>(&c.text)?;
            }
            if c.property == Field::Flips {
                serde_json::from_str::<[bool; 2]>(&c.text)?;
            }
            if c.property == Field::StraightFrame {
                serde_json::from_str::<Option<document::StraightFrame>>(&c.text)?;
            }
            if c.property == Field::Connections {
                serde_json::from_str::<Connections>(&c.text)?;
            }
            decode_style(c.property, &c.text)?;
            if c.property == Field::Route {
                let count = self
                    .shape(&c.object)?
                    .geometry
                    .as_ref()
                    .unwrap()
                    .kind
                    .guide_count()
                    .unwrap();
                normalized_route(&c.text, count)?;
            }
            if c.property == Field::CustomPoints {
                self.validated_custom_points(&c.object, &c.text)?;
            }
            if c.property == Field::CustomArcs {
                self.validated_custom_arcs(&c.object, &c.text)?;
            }
            if c.property == Field::CustomCommands {
                self.validated_custom_commands(&c.object, &c.text)?;
            }
            if c.property.arrow_end().is_some() {
                serde_json::from_str::<ArrowEnd>(&c.text)?;
            }
            ensure!(c.version <= saved.rev, "草稿版本错误")
        }
        for b in &history {
            for (k, field, before, after) in &b.values {
                if !self
                    .insertions
                    .iter()
                    .any(|spec| spec.id() == *k && spec.hidden)
                {
                    if !(matches!(field, Field::Text | Field::RunText { .. } | Field::TextFlow)
                        && history.iter().any(|entry| {
                            entry
                                .table_layout
                                .iter()
                                .any(|layout| layout.contains_cell(k))
                        }))
                    {
                        ensure!(editable_value(self.shape(k)?, *field), "草稿历史属性不存在");
                    }
                }
                if *field == Field::Crop {
                    Picture::parse_crop(before)?;
                    Picture::parse_crop(after)?;
                }
                if *field == Field::Endpoints {
                    serde_json::from_str::<[f64; 4]>(before)?;
                    serde_json::from_str::<[f64; 4]>(after)?;
                }
                if *field == Field::Flips {
                    serde_json::from_str::<[bool; 2]>(before)?;
                    serde_json::from_str::<[bool; 2]>(after)?;
                }
                if *field == Field::StraightFrame {
                    serde_json::from_str::<Option<document::StraightFrame>>(before)?;
                    serde_json::from_str::<Option<document::StraightFrame>>(after)?;
                }
                if *field == Field::Connections {
                    serde_json::from_str::<Connections>(before)?;
                    serde_json::from_str::<Connections>(after)?;
                }
                decode_style(*field, before)?;
                decode_style(*field, after)?;
                if *field == Field::Route {
                    serde_json::from_str::<Vec<f64>>(before)?;
                    serde_json::from_str::<Vec<f64>>(after)?;
                }
                if *field == Field::CustomPoints {
                    serde_json::from_str::<Vec<[String; 2]>>(before)?;
                    serde_json::from_str::<Vec<[String; 2]>>(after)?;
                }
                if *field == Field::CustomArcs {
                    serde_json::from_str::<Vec<[String; 4]>>(before)?;
                    serde_json::from_str::<Vec<[String; 4]>>(after)?;
                }
                if *field == Field::CustomCommands {
                    serde_json::from_str::<crate::pptx::CustomCommands>(before)?;
                    serde_json::from_str::<crate::pptx::CustomCommands>(after)?;
                }
                if field.arrow_end().is_some() {
                    serde_json::from_str::<ArrowEnd>(before)?;
                    serde_json::from_str::<ArrowEnd>(after)?;
                }
            }
        }
        if !saved.order.is_empty() {
            let ids: BTreeSet<_> = self.source_order.iter().collect();
            let active: BTreeSet<_> = saved.order.iter().collect();
            ensure!(
                active.len() == saved.order.len() && active.is_subset(&ids),
                "草稿页序错误"
            );
            let reference: BTreeSet<_> = saved.reference_order.iter().collect();
            ensure!(
                reference.len() == saved.reference_order.len()
                    && self.source_order[..self.source_order.len() - self.additions.len()]
                        .iter()
                        .all(|id| reference.contains(id)),
                "草稿参考页不完整"
            );
            let positions: std::collections::BTreeMap<_, _> = saved
                .order
                .iter()
                .enumerate()
                .map(|(i, id)| (id, i))
                .collect();
            self.deck
                .slides
                .sort_by_key(|s| positions.get(&s.id).copied().unwrap_or(usize::MAX));
            self.order_version = saved.order_version;
            self.reference_order = saved.reference_order;
        }
        for c in saved.changes {
            self.rev = c.version;
            self.write(&c.object, c.property, c.text)
        }
        for batch in history
            .iter_mut()
            .filter_map(|batch| batch.grouping.as_mut())
        {
            let slide = self
                .deck
                .slides
                .iter()
                .find(|slide| slide.id == batch.slide)
                .context("组合所在的草稿页面已不存在")?;
            batch.restore_transforms(slide);
        }
        for (id, version, mut layout) in saved.grouping {
            ensure!(version <= saved.rev, "组合草稿版本错误");
            let slide = self
                .deck
                .slides
                .iter_mut()
                .find(|slide| slide.id == id)
                .context("组合所在的草稿页面已不存在")?;
            grouping::restore_group_transform(slide, &mut layout);
            slide.grouping = layout;
            slide.grouping_version = version;
        }
        for id in saved.removed_objects {
            self.hide_object(&id)?;
        }
        for slide in &mut self.deck.slides {
            slide.update_content_slots();
            let layout_version = slide.layout_version;
            for shape in slide.objects_mut() {
                if shape
                    .placeholder
                    .as_ref()
                    .is_some_and(|slot| slot.frame_version < layout_version)
                {
                    shape.touch_placeholder_frame(layout_version);
                }
            }
        }
        self.rev = saved.rev;
        if !saved.order.is_empty() {
            self.removed = self.deck.slides.split_off(saved.order.len());
        }
        self.deck.refresh_slide_numbers(self.order_version);
        self.history = history;
        // 必须在旧版草稿的字段迁移完成后再缓存，不能带入另一份快照的同号批次。
        let cache = self.encoded_history.get_mut();
        cache.clear();
        for (batch, raw) in self.history.iter().zip(saved.history) {
            let key = batch.cache_key();
            // 表格布局含前后两份 XML。只复用未涉及上方文字、组合及放映设置迁移的批次。
            let json = if !batch.table_layout.is_empty()
                && batch.values.is_empty()
                && batch.grouping.is_none()
                && batch.show_settings.is_none()
            {
                raw.to_owned()
            } else {
                to_raw_value(batch)?
            };
            cache.push(EncodedBatch { key, json: json.into() });
        }
        Ok(())
    }
    fn require_preserved_imports(&self, target: Option<&str>) -> Result<()> {
        let limits = &self.deck.import_restrictions;
        let conflicts = match target {
            None => !limits.is_empty(),
            Some(id) => {
                let page = id.split_once('#').map_or(id, |(page, _)| page);
                let object = id.split_once("/cell[").map_or(id, |(parent, _)| parent);
                limits.get(page).is_some_and(|entries| {
                    id == page || entries.contains(&None)
                        || entries.iter().flatten().any(|entry| entry == object)
                })
            }
        };
        ensure!(!conflicts, "此操作可能改写暂未支持的 PPTX 内容");
        Ok(())
    }

    pub fn shape(&self, id: &str) -> Result<&Shape> {
        self.deck
            .slides
            .iter()
            .flat_map(|s| s.objects())
            .find(|s| s.id == id)
            .context("目标对象不存在")
    }
    pub fn table(&self, id: &str) -> Result<&Table> {
        self.deck
            .slides
            .iter()
            .flat_map(|slide| &slide.tables)
            .find(|table| table.id == id)
            .context("目标表格不存在")
    }
    fn drop_table(&mut self, id: &str) {
        for slide in &mut self.deck.slides {
            let count = slide.tables.len();
            slide.tables.retain(|table| table.id != id);
            if count != slide.tables.len() { slide.update_content_slots(); }
        }
    }
    fn place_table(&mut self, mut table: Table) -> Result<()> {
        let page = table.id.rsplit_once('#').context("表格标识无效")?.0;
        let index = self
            .deck
            .slides
            .iter()
            .position(|slide| slide.id == page)
            .context("表格所在页不存在")?;
        let number = self.deck.slide_number(index);
        for cell in table.rows.iter_mut().flatten() {
            cell.refresh_slide_number(&number, self.order_version);
            cell.refresh_dates(&self.date_clock);
        }
        let slide = &mut self.deck.slides[index];
        if let Some(target) = slide
            .tables
            .iter_mut()
            .find(|current| current.id == table.id)
        {
            *target = table;
        } else {
            let at = slide
                .tables
                .partition_point(|item| item.rows[0][0].layer < table.rows[0][0].layer);
            slide.tables.insert(at, table);
        }
        Ok(())
    }
    fn restore_table_model(&self, id: &str, xml: &str) -> Result<Table> {
        if let Ok(table) = self.table(id) {
            return crate::pptx::restore_table(table, xml, &self.bullet_assets);
        }
        let (page, number) = id.rsplit_once('#').context("表格标识无效")?;
        let number = number.parse::<u32>()?;
        let slide = self
            .deck
            .slides
            .iter()
            .find(|slide| slide.id == page)
            .context("表格所在页不存在")?;
        let layer = slide
            .objects()
            .filter(|shape| {
                shape
                    .id
                    .rsplit_once('#')
                    .and_then(|(_, value)| value.split('/').next())
                    .and_then(|value| value.parse::<u32>().ok())
                    .is_some_and(|id| id < number)
            })
            .map(|shape| shape.layer)
            .max()
            .unwrap_or(1)
            + 1;
        crate::pptx::read_new_table(id, layer, xml, (&self.source, self.source_slide(&slide.id)), &self.bullet_assets)
    }
    fn reserved_table_number(&self, page: &str) -> u32 {
        self.history
            .iter()
            .flat_map(|entry| &entry.table_layout)
            .filter_map(|layout| layout.id.rsplit_once('#'))
            .filter(|(slide, _)| *slide == page)
            .filter_map(|(_, number)| number.parse::<u32>().ok())
            .max()
            .unwrap_or(1)
    }
    pub fn insert_table(
        &mut self,
        page: usize,
        version: u64,
        placement: Option<StackOrder>,
        mut spec: crate::pptx::TableSpec,
        actor: &str,
    ) -> Result<String> {
        self.validate_insertion(version, placement)?;
        let slide = self.deck.slides.get(page).context("页号越界")?;
        self.require_preserved_imports(Some(&slide.id))?;
        let slot = if let Some(selector) = spec.placeholder.as_deref() {
            ensure!(placement.is_none(), "占位符表格沿用槽位的叠放顺序");
            let layout_version = spec
                .layout_version
                .context("缺少版式版本 --layout-version")?;
            let (_, layout, slot) = self.graphic_slot(page, "tbl", selector, layout_version)?;
            let [x, y, width, _] = self.graphic_slot_bounds(slide, &layout, slot.index)?;
            spec.x.get_or_insert(x);
            spec.y.get_or_insert(y);
            spec.width.get_or_insert(width);
            Some(slot)
        } else {
            None
        };
        let prefix = format!("{}#", slide.id);
        let objects: Vec<_> = slide
            .objects()
            .chain(
                self.removed_objects
                    .values()
                    .filter(|shape| shape.id.starts_with(&prefix)),
            )
            .collect();
        let pending: Vec<_> = self
            .insertions
            .iter()
            .filter(|shape| shape.slide == slide.id)
            .collect();
        let number = objects
            .iter()
            .filter_map(|shape| {
                shape
                    .id
                    .strip_prefix(&prefix)?
                    .split('/')
                    .next()?
                    .parse::<u32>()
                    .ok()
            })
            .chain(pending.iter().map(|shape| shape.number))
            .chain(std::iter::once(self.reserved_structure_number(slide)))
            .max()
            .unwrap_or(1)
            .max(self.reserved_table_number(&slide.id))
            .checked_add(1)
            .context("绘图对象编号已用尽")?;
        let layer = objects
            .iter()
            .map(|shape| shape.layer)
            .chain(pending.iter().map(|shape| shape.layer))
            .max()
            .unwrap_or(1)
            + 1;
        let size = [self.deck.width, self.deck.height];
        let mut spec = spec;
        let mut edits = Vec::new();
        if !spec.styles.is_empty() || !spec.fills.is_empty() {
            edits.push(crate::pptx::TableOp::Paste {
                row: 1, col: 1, values: spec.data.clone(),
                styles: std::mem::take(&mut spec.styles),
                fills: std::mem::take(&mut spec.fills),
            });
        }
        for [row, col, rows, cols] in std::mem::take(&mut spec.merges) {
            edits.push(crate::pptx::TableOp::Merge { row, col, rows, cols });
        }
        let mut table = crate::pptx::new_table(&slide.id, number, layer, size, spec, (&self.source, self.source_slide(&slide.id)), slot.as_ref())?;
        let id = table.id.clone();
        if !edits.is_empty() {
            table = crate::pptx::edit_table(&table, crate::pptx::TableOp::Batch { edits }, &self.bullet_assets, &|run, style| {
                let paints = self.run_paints(&id, &style)?;
                text_flow::apply_run_style(run, style, &paints)
            })?;
        }
        let mut values = Vec::new();
        let grouping = if let Some(blank) = slot
            .as_ref()
            .and_then(|slot| slide.replaced_slot_number(slot.index))
        {
            values = slot_connection_edits(slide, blank, None);
            Some(grouping::GroupBatch::for_slot_insertion(
                slide, blank, number,
            ))
        } else {
            placement.map(|order| grouping::GroupBatch::for_insertion(slide, number, order))
        };
        self.apply_table_layout(table, None, actor, grouping, values)?;
        self.deck.slides[page].update_content_slots();
        Ok(id)
    }
    pub fn preview_table_style(&self, table: &Table, style: String) -> Result<Table> {
        use crate::pptx::TableOp;
        let edit = TableOp::Style { id: style };
        crate::pptx::edit_table(table, edit, &self.bullet_assets, &|_, _| unreachable!())
    }
    pub fn change_table(
        &mut self,
        id: &str,
        version: u64,
        operation: crate::pptx::TableOp,
        actor: &str,
    ) -> Result<()> {
        let table = self.table(id)?;
        ensure!(
            table.structure_version == version,
            "表格结构已改变，请重新读取"
        );
        if matches!(operation, crate::pptx::TableOp::DeleteTable) {
            ensure!(table.can_edit_structure, "当前表格只读");
            self.require_disconnected(id)?;
            let (page, local) = id.rsplit_once('#').context("表格标识无效")?;
            if self.source_values.contains_key(&table.layout_key()) {
                crate::pptx::check_removed_object(&self.source, self.source_slide(page), local)?;
            }
            let layout = TableLayout {
                id: id.to_owned(), before: Some(TableContents::capture(table)?), after: None,
            };
            return self.apply_object_batch(actor, vec![], None, vec![(table.clone(), layout)], vec![]);
        }
        let operation = match operation {
            crate::pptx::TableOp::Rename { name } => {
                let name = object_name(&name)?;
                if name == table.name {
                    return Ok(());
                }
                crate::pptx::TableOp::Rename {
                    name: name.to_owned(),
                }
            }
            operation => operation,
        };
        let borders = matches!(operation, crate::pptx::TableOp::SetBorders { .. });
        let before = TableContents::capture(table)?;
        let next = crate::pptx::edit_table(table, operation, &self.bullet_assets, &|run, style| {
            let paints = self.run_paints(id, &style)?;
            text_flow::apply_run_style(run, style, &paints)
        })?;
        if borders && next.layout() == table.layout() {
            return Ok(());
        }
        let mut values = Vec::new();
        if table.bounds != next.bounds {
            let [x, y, w, h] = next.bounds;
            self.plan_connections(
                &BTreeMap::from([(&table.id, [x, y, w, h, next.rotation])]),
                &mut values,
            )?;
        }
        self.apply_table_layout(next, Some(before), actor, None, values)
    }
    fn apply_table_layout(
        &mut self,
        next: Table,
        before: Option<TableContents>,
        actor: &str,
        grouping: Option<grouping::GroupBatch>,
        values: Vec<(String, Field, String, String)>,
    ) -> Result<()> {
        let after = TableContents::capture(&next)?;
        let id = next.id.clone();
        self.apply_object_batch(
            actor,
            values,
            grouping,
            vec![(next, TableLayout { id, before, after: Some(after) })],
            vec![],
        )
    }

    pub fn set_cell_picture(
        &mut self,
        id: &str,
        version: u64,
        area: [usize; 4],
        data: Vec<u8>,
        actor: &str,
    ) -> Result<()> {
        let (format, _) = crate::pptx::inspect_upload(&data)?;
        let image = InsertedImage {
            digest: fingerprint(&data),
            format,
        };
        let picture = document::BackgroundPicture::new(image.part());
        self.change_table(
            id,
            version,
            crate::pptx::TableOp::SetCellPicture { area, picture },
            actor,
        )?;
        self.images.entry(image.digest.clone()).or_insert(data);
        self.cell_pictures
            .insert(crate::pptx::cell_picture_relation(&image), image);
        Ok(())
    }
    fn visible_clip(&self, asset: &str) -> Option<&document::Media> {
        self.deck
            .slides
            .iter()
            .flat_map(|slide| {
                let sound = match &slide.transition_sound {
                    Some(document::TransitionSound::Start { clip, .. }) => Some(clip),
                    _ => None,
                };
                slide
                    .shapes
                    .iter()
                    .filter_map(|shape| shape.media.as_ref())
                    .chain(sound)
            })
            .find(|clip| clip.asset.as_deref() == Some(asset))
    }

    pub fn has_clip(&self, asset: &str) -> bool {
        self.visible_clip(asset).is_some()
    }

    pub fn playback(&self, asset: &str) -> Result<crate::playback::Clip> {
        let clip = self.visible_clip(asset).context("媒体不可预览")?;
        if let Some((format, digest)) = clip.part.as_deref().and_then(MediaFormat::from_part)
            && let Some(bytes) = self.media_assets.get(digest)
        {
            return Ok(crate::playback::Clip::memory(format.mime(), bytes.clone()));
        }
        crate::playback::Clip::embedded(self.source.clone(), clip)
    }

    pub fn media_duration(&self, clip: &document::Media) -> Option<u64> {
        self.media_duration_query(clip.asset.as_deref()?)
            .ok()?
            .resolve()
    }

    pub fn media_duration_query(&self, asset: &str) -> Result<MediaDurationQuery> {
        ensure!(self.has_clip(asset), "媒体不可预览");
        let value = self
            .media_durations
            .borrow_mut()
            .entry(asset.to_owned())
            .or_default()
            .clone();
        let source = value
            .get()
            .is_none()
            .then(|| self.playback(asset))
            .transpose()?;
        Ok(MediaDurationQuery { value, source })
    }

    #[cfg(test)]
    pub fn media(&self, asset: &str) -> Result<(&'static str, Vec<u8>)> {
        if self.has_clip(asset) {
            let clip = self.playback(asset)?;
            let mut data = Vec::new();
            std::io::Read::read_to_end(&mut clip.read(0..clip.size())?, &mut data)?;
            return Ok((clip.mime(), data));
        }
        self.picture(asset)
    }

    pub fn picture(&self, asset: &str) -> Result<(&'static str, Vec<u8>)> {
        if let Some(marker) = self.bullet_assets.values().find(|marker| marker.asset() == asset)
            && self.deck.slides.iter().flat_map(Slide::all_objects).any(|shape| {
                shape.paragraphs.iter().chain(&shape.plain_flow).any(|paragraph| {
                    paragraph.list_style.as_ref().and_then(|style| style.marker.as_ref())
                        .is_some_and(|marker| matches!(&marker.kind, document::ParagraphMarkerKind::Picture { asset: key } if key == asset))
                })
            })
        {
            let bytes = self
                .images
                .get(&marker.image.digest)
                .context("找不到草稿项目符号图片")?;
            return crate::pptx::render_picture(
                marker.image.format.mime(),
                bytes.as_slice().into(),
            );
        }
        if let Some(picture) = self.deck.bullet_pictures.get(asset) {
            return crate::pptx::picture_preview(&self.source, picture);
        }
        let shape = self
            .deck
            .slides
            .iter()
            .flat_map(|slide| &slide.shapes)
            .chain(self.deck.template_scenes().flat_map(|scene| &scene.shapes))
            .find(|shape| {
                shape
                    .picture
                    .as_ref()
                    .is_some_and(|picture| picture.asset == asset)
            });
        let Some(shape) = shape else {
            let picture = self
                .with_display_deck(|deck| {
                    deck.slides
                        .iter()
                        .filter_map(|page| page.background_picture.as_ref())
                        .map(|pic| &pic.image)
                        .chain(
                            deck.slides
                                .iter()
                                .flat_map(Slide::all_objects)
                                .chain(deck.template_scenes().flat_map(|scene| &scene.shapes))
                                .filter_map(|shape| shape.geometry.as_ref()?.picture_fill.as_ref())
                                .map(|picture| &picture.image),
                        )
                        .chain(
                            deck.slides
                                .iter()
                                .flat_map(|slide| &slide.tables)
                                .chain(deck.template_scenes().flat_map(|scene| &scene.tables))
                                .flat_map(|table| table.rows.iter().flatten())
                                .filter_map(|shape| shape.cell.as_ref()?.fill_picture.as_ref())
                                .map(|picture| &picture.image),
                        )
                        .chain(
                            deck.template_scenes()
                                .flat_map(|scene| &scene.shapes)
                                .filter_map(|shape| shape.picture.as_ref()),
                        )
                        .find(|pic| pic.asset == asset)
                        .cloned()
                })?
                .context("找不到画布图片")?;
            if let Some(image) = InsertedImage::from_part(&picture.part)
                && let Some(bytes) = self.images.get(&image.digest)
            {
                return crate::pptx::render_picture(image.format.mime(), bytes.as_slice().into());
            }
            return crate::pptx::picture_preview(&self.source, &picture);
        };
        if let Some(image) = self
            .insertions
            .iter()
            .find(|spec| spec.id() == shape.id)
            .and_then(|spec| spec.image.as_ref())
        {
            return crate::pptx::render_picture(
                image.format.mime(),
                self.images[&image.digest].as_slice().into(),
            );
        }
        let picture = shape.picture.as_ref().expect("已校验图片");
        crate::pptx::picture_preview(&self.source, picture)
    }
    fn write(&mut self, id: &str, field: Field, value: String) {
        let shape = self
            .deck
            .slides
            .iter_mut()
            .flat_map(|s| s.objects_mut())
            .find(|s| s.id == id)
            .expect("已校验对象");
        match field {
            Field::Effects => {
                shape.effects.set(&value);
                shape.effects_version = self.rev;
            }
            Field::ObjectName => {
                shape.name = value;
                shape.name_version = self.rev;
            }
            axis if axis.is_frame_axis() && shape.placeholder.is_some() => {
                let mut frame = shape
                    .placeholder
                    .as_ref()
                    .and_then(|placeholder| placeholder.frame)
                    .unwrap_or_else(|| document::PlaceholderFrame::from_shape(shape));
                frame.set_axis(axis, &value).expect("已校验占位符历史位置");
                shape.set_placeholder_frame(Some(frame), self.rev);
            }
            Field::PlaceholderFrame => shape.set_placeholder_frame(
                document::PlaceholderFrame::decode(&value).expect("已校验占位符变换"),
                self.rev,
            ),
            Field::PlaceholderFill => shape
                .placeholder
                .as_mut()
                .and_then(|slot| slot.paint.as_mut())
                .expect("已校验占位符填充")
                .set(
                    document::PlaceholderFill::decode(&value).expect("已校验占位符填充"),
                    self.rev,
                ),
            Field::Endpoints => {
                shape.set_endpoints(serde_json::from_str(&value).expect("已校验端点"), self.rev)
            }
            Field::StraightFrame => {
                shape.straight_frame = serde_json::from_str(&value).expect("已校验直线变换");
                shape.endpoints_version = self.rev;
            }
            Field::Connections => {
                shape.connections = serde_json::from_str(&value).expect("已校验绑定");
                shape.connections_version = self.rev;
            }
            Field::Fill => {
                shape
                    .geometry
                    .as_mut()
                    .unwrap()
                    .set_fill(serde_json::from_str::<FillStyle>(&value).expect("已校验填充"));
                shape.fill_version = self.rev;
            }
            Field::Stroke => {
                shape
                    .geometry
                    .as_mut()
                    .unwrap()
                    .set_stroke(serde_json::from_str(&value).expect("已校验描边"));
                shape.stroke_version = self.rev;
            }
            Field::ShowAction => {
                shape.show_action = serde_json::from_str(&value).expect("已校验放映动作");
                shape.show_action_version = self.rev;
            }
            Field::ShowHoverAction => {
                shape.show_hover_action = serde_json::from_str(&value).expect("已校验放映动作");
                shape.show_hover_action_version = self.rev;
            }
            Field::Route => {
                shape.geometry.as_mut().expect("已校验图形").route =
                    Some(serde_json::from_str(&value).expect("已校验调整点"));
                shape.route_version = self.rev;
                if shape.endpoints.is_none() {
                    shape.update_ports();
                }
            }
            Field::ShapePreset => {
                shape
                    .set_preset(document::PresetOutline::decode_shape(&value).expect("已校验形状"));
                shape.route_version = self.rev;
            }
            Field::CustomPoints => {
                shape
                    .geometry
                    .as_mut()
                    .and_then(|geometry| geometry.custom.as_mut())
                    .expect("已校验自定义形状")
                    .replace_points(serde_json::from_str(&value).expect("已校验自定义形状控制点"));
                shape.route_version = self.rev;
            }
            Field::CustomArcs => {
                shape
                    .geometry
                    .as_mut()
                    .and_then(|geometry| geometry.custom.as_mut())
                    .expect("已校验自定义形状")
                    .replace_arcs(serde_json::from_str(&value).expect("已校验自定义形状圆弧"));
                shape.route_version = self.rev;
            }
            Field::CustomCommands => {
                shape
                    .geometry
                    .as_mut()
                    .and_then(|geometry| geometry.custom.as_mut())
                    .expect("已校验自定义形状")
                    .replace_commands(serde_json::from_str(&value).expect("已校验路径命令"));
                shape.route_version = self.rev;
            }
            f @ (Field::HeadEnd | Field::TailEnd) => {
                let i = f.arrow_end().unwrap();
                shape
                    .geometry
                    .as_mut()
                    .and_then(|g| g.arrows.as_mut())
                    .expect("已校验箭头")[i] = serde_json::from_str(&value).expect("已校验箭头");
                shape.arrow_versions[i] = self.rev;
            }
            Field::Crop => {
                let p = shape.picture.as_mut().expect("已校验图片");
                p.crop = Picture::parse_crop(&value).expect("已校验裁切");
                p.version = self.rev;
            }
            Field::PictureMask => {
                let p = shape.picture.as_mut().expect("已校验图片");
                p.mask =
                    document::PresetOutline::decode_picture_mask(&value).expect("已校验图片轮廓");
                p.mask_version = self.rev;
            }
            Field::PictureAppearance => {
                let p = shape.picture.as_mut().expect("已校验图片");
                let appearance = document::PictureAppearance::decode_against(&value, &p.appearance)
                    .expect("已校验图片外观");
                if p.appearance.stretch_inset != appearance.stretch_inset {
                    p.tile_version = self.rev;
                }
                p.appearance = appearance;
                p.appearance_version = self.rev;
            }
            Field::PictureTile => {
                let picture = shape.picture.as_mut().expect("已校验图片平铺");
                let tile = document::PictureTile::decode(&value).expect("已校验平铺设置");
                if picture.tile.is_some() != tile.is_some() {
                    picture.appearance_version = self.rev;
                }
                picture.tile = tile;
                picture.tile_version = self.rev;
            }
            Field::MediaPlayback => {
                let clip = shape.media.as_mut().expect("已校验媒体");
                clip.playback = document::MediaPlayback::decode(&value).expect("已校验播放设置");
                clip.version = self.rev;
            }
            Field::MediaSource => {
                let clip = shape.media.as_mut().expect("已校验媒体");
                clip.asset = Some(document::Media::embedded_asset(&value));
                clip.part = Some(value);
                clip.version = self.rev;
            }
            Field::ChartData => {
                let chart = shape.chart.as_mut().expect("已校验图表");
                let mut data: document::ChartData =
                    serde_json::from_str(&value).expect("已校验图表数据");
                if data.x_values.is_none() {
                    data.x_values = chart.data.x_values.take();
                }
                if chart.data.hierarchy_nodes != data.hierarchy_nodes
                    && let Some(hierarchy) = &mut chart.style.hierarchy
                {
                    hierarchy.point_fills = crate::pptx::chart::remap_hierarchy_fills(
                        &chart.data.hierarchy_nodes,
                        &data.hierarchy_nodes,
                        &hierarchy.point_fills,
                    )
                    .expect("已校验层级图点样式");
                    chart.style_version = self.rev;
                }
                chart.data = data;
                chart.version = self.rev;
            }
            Field::ChartStyle => {
                let chart = shape.chart.as_mut().expect("已校验图表");
                let mut style: document::ChartStyle =
                    serde_json::from_str(&value).expect("已校验图表样式");
                style.grouping_kind = style.grouping_kind.or(chart.style.grouping_kind);
                if style.radar_colors.is_empty() && chart.kind.radar_style().is_some() {
                    style.radar_colors.clone_from(&chart.style.radar_colors);
                    let slot = chart.kind.radar_color_slot();
                    for (index, paints) in style.radar_colors.iter_mut().enumerate() {
                        if style.colors.get(index) != chart.style.colors.get(index) {
                            paints[slot] = style.colors.get(index).cloned();
                        }
                    }
                    if chart.kind == document::ChartKind::RadarFilled
                        && style.line_styles.is_empty()
                    {
                        style.line_styles.clone_from(&chart.style.line_styles);
                    }
                }
                chart.style = style;
                if let Some(kind) = chart.style.grouping_kind {
                    chart.kind = kind;
                }
                if let Some(radial) = &chart.style.radial {
                    chart.kind = if radial.hole_size.is_some() {
                        document::ChartKind::Doughnut
                    } else {
                        document::ChartKind::Pie
                    };
                    chart.refresh_series_structure_capability();
                }
                shape.text.clone_from(&chart.style.title);
                chart.style_version = self.rev;
            }
            Field::ChartStructure => {
                let chart = shape.chart.as_mut().expect("已校验图表");
                let structure: document::ChartSeriesStructure =
                    serde_json::from_str(&value).expect("已校验图表系列");
                chart.series_ids = structure.ids;
                chart.source_formats = structure.formats;
                chart.added_series = structure.added;
                chart.bubble_source_formats = structure.bubble_formats;
                chart.refresh_series_structure_capability();
                chart.series_version = self.rev;
            }
            Field::Rotation => {
                shape.rotation = value.parse().expect("已校验角度");
                shape.rotation_version = self.rev;
            }
            Field::Flips => {
                shape.set_flips(serde_json::from_str(&value).expect("已校验翻转"));
                shape.rotation_version = self.rev;
            }
            Field::TextAnchor => {
                shape.set_text_anchor(
                    document::TextBodyAnchor::parse_edit(&value).expect("已校验纵向对齐"),
                    self.rev,
                );
            }
            Field::TextOrientation => {
                shape.set_text_orientation(
                    document::TextBodyOrientation::parse_edit(&value).expect("已校验文字方向"),
                    self.rev,
                );
            }
            Field::TextRotation => {
                shape.set_text_rotation(value.parse().expect("已校验文字体旋转"), self.rev);
            }
            Field::TextUpright => {
                shape.set_text_upright(value.parse().expect("已校验文字直立"), self.rev);
            }
            Field::TextAnchorCenter => {
                shape.set_text_anchor_center(value.parse().expect("已校验文字块对齐"), self.rev);
            }
            Field::TextEdgeParagraphSpacing => {
                shape.set_text_edge_paragraph_spacing(
                    value.parse().expect("已校验首尾段落间距"),
                    self.rev,
                );
            }
            Field::TextOverflow => {
                shape.set_text_overflow(
                    serde_json::from_str(&value).expect("已校验文字溢出"),
                    self.rev,
                );
            }
            Field::TextColumns => {
                shape.set_text_columns(
                    document::ShapeTextColumns::decode(&value).expect("已校验文字分栏"),
                    self.rev,
                );
            }
            Field::TextBodyLayout => {
                shape.set_text_body_layout(
                    serde_json::from_str(&value).expect("已校验文本布局"),
                    self.rev,
                );
            }
            Field::Text | Field::RunText { .. } | Field::TextFlow => {
                shape.write_text(field, value, self.rev);
                if field == Field::TextFlow {
                    shape.refresh_dates(&self.date_clock);
                    if shape.cell.is_none() {
                        let mut runs = shape.paragraphs.iter().flat_map(|p| &p.runs);
                        let color = runs.next().and_then(|first| {
                            let mixed = runs.any(|r| r.color != first.color);
                            if mixed { Some(serde_json::Value::Null) }
                            else { first.color.as_ref().map(|s| serde_json::json!(s)) }
                        });
                        shape.effects.sync_color(color);
                    }
                }
            }
            Field::Color => {
                shape.effects.sync_color(Some(serde_json::json!(value)));
                shape.color = value;
                shape.color_version = self.rev;
            }
            f => {
                let i = f.axis().unwrap();
                let n = value.parse().expect("已校验坐标");
                match i {
                    0 => shape.x = n,
                    1 => shape.y = n,
                    2 => shape.w = n,
                    _ => shape.h = n,
                }
                if i >= 2 && shape.geometry.as_ref().is_some_and(|g| g.route.is_some()) {
                    shape.update_ports();
                }
                shape.geometry_versions[i] = self.rev;
            }
        }
        if matches!(
            field,
            Field::TextFlow | Field::TextOrientation | Field::TextBodyLayout
        ) && let Some((table_id, _)) = id.split_once("/cell[")
        {
            let table = self
                .deck
                .slides
                .iter_mut()
                .flat_map(|slide| &mut slide.tables)
                .find(|table| table.id == table_id)
                .expect("已校验单元格所属表格");
            crate::pptx::reflow_table(table);
        }
    }
    pub fn set(&mut self, actor: &str, changes: &[Change]) -> Result<()> {
        ensure!(!changes.is_empty(), "空修改");
        let topology = changes
            .iter()
            .filter(|change| change.property == Field::CustomCommands)
            .map(|change| &change.object)
            .collect::<BTreeSet<_>>();
        ensure!(
            !changes.iter().any(|change| {
                matches!(change.property, Field::CustomPoints | Field::CustomArcs)
                    && topology.contains(&change.object)
            }),
            "请将路径节点增删与参数编辑分开提交"
        );
        let mut seen = BTreeSet::new();
        let mut values = vec![];
        let mut flows = BTreeMap::<&str, TextFlow>::new();
        let mut multi_line = Vec::<(&Shape, &str)>::new();
        let mut colors = BTreeMap::<&str, String>::new();
        let mut bounds = std::collections::BTreeMap::new();
        let mut route_frames = Vec::new();
        let mut line_bounds = BTreeMap::<&str, [f64; 4]>::new();
        let mut placeholder_frames =
            BTreeMap::<&str, [Option<document::PlaceholderFrame>; 2]>::new();
        let tile_changes = changes
            .iter()
            .filter(|change| change.property == Field::PictureTile)
            .map(|change| {
                Ok((
                    change.object.as_str(),
                    document::PictureTile::decode(&change.text)?,
                ))
            })
            .collect::<Result<BTreeMap<_, _>>>()?;
        let mut group_batch: Option<grouping::GroupBatch> = None;
        let mut group_frames = BTreeMap::<u32, grouping::GroupGeometry>::new();
        let mut group_slide = None;
        for c in changes {
            if (c.property == Field::Effects || c.property.axis().is_some() || c.property == Field::Rotation)
                && let Some((page, id)) = c.object.rsplit_once('#')
                && let Ok(number) = id.parse::<u32>()
                && let Some(slide) = self.deck.slides.iter().find(|s| s.id == page)
                && let Some(group) = slide.grouping.groups.iter().find(|g| g.id == number)
            {
                ensure!(seen.insert((&c.object, c.property)), "批次含重复属性");
                if c.property != Field::Effects {
                    ensure!(self.rev == c.version, "草稿已更改，请重新读取");
                    if group_slide.is_none() {
                        ensure!(
                            changes.iter().all(|e| e.object.rsplit_once('#').is_some_and(|(part, _)| part == page)
                                && (e.property.axis().is_some() || e.property == Field::Rotation)),
                            "组合尺寸批次只能修改同页位置、大小与角度"
                        );
                        group_slide = Some(slide);
                    }
                    let edit = group_frames.entry(number).or_default();
                    let value = Some(c.text.parse::<f64>()?);
                    match c.property {
                        Field::X => edit.x = value,
                        Field::Y => edit.y = value,
                        Field::Width => edit.width = value,
                        Field::Height => edit.height = value,
                        Field::Rotation => edit.rotation = value,
                        _ => unreachable!(),
                    }
                    continue;
                }
                ensure!(slide.grouping_version == c.version, "组合已更改，请重新读取版本");
                let effects = crate::pptx::object_effects::change_group(&group.effects, &c.text)?;
                if effects != group.effects {
                    let batch = group_batch.get_or_insert_with(|| grouping::GroupBatch {
                        slide: slide.id.clone(),
                        before: slide.grouping.clone(),
                        after: slide.grouping.clone(),
                    });
                    ensure!(batch.slide == page, "一批只能编辑同一页的组合效果");
                    batch.after.groups.iter_mut().find(|g| g.id == number).unwrap().effects = effects;
                }
                continue;
            }
            ensure!(
                c.property != Field::ChartStructure,
                "请通过图表系列命令修改结构"
            );
            let shape = self.shape(&c.object)?;
            let property = if c.property == Field::Route && shape.editable_preset().is_some() {
                Field::ShapePreset
            } else {
                c.property
            };
            ensure!(seen.insert((&c.object, property)), "批次含重复属性");
            ensure!(shape.editable, "此对象样式只读");
            if let Some(placeholder) = &shape.placeholder
                && (c.property.axis().is_some()
                    || matches!(c.property, Field::Rotation | Field::PlaceholderFrame))
            {
                ensure!(
                    c.version == placeholder.frame_version,
                    "占位符位置已更改，请重新读取版本"
                );
                let entries = placeholder_frames.entry(&shape.id);
                if c.property == Field::PlaceholderFrame {
                    ensure!(
                        c.text == "null"
                            && matches!(entries, std::collections::btree_map::Entry::Vacant(_)),
                        "恢复版式位置须与位置编辑分开提交"
                    );
                    if placeholder.frame.is_some() {
                        ensure!(
                            self.with_display_deck(|deck| deck
                                .slides
                                .iter()
                                .flat_map(|slide| slide.objects())
                                .find(|item| item.id == shape.id)
                                .and_then(|item| item.placeholder.as_ref())
                                .is_some_and(|item| item.can_reset_frame))?,
                            "当前版式没有可恢复的位置"
                        );
                    }
                    entries.or_insert([placeholder.frame, None]);
                    continue;
                }
                let [_, target] = match entries {
                    std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                    std::collections::btree_map::Entry::Vacant(entry) => {
                        let frame = self
                            .with_display_deck(|deck| {
                                deck.slides
                                    .iter()
                                    .flat_map(|slide| slide.objects())
                                    .find(|item| item.id == shape.id)
                                    .map(document::PlaceholderFrame::from_shape)
                            })?
                            .context("无法读取占位符位置")?;
                        entry.insert([Some(frame), Some(frame)])
                    }
                };
                target
                    .as_mut()
                    .context("恢复版式位置须与位置编辑分开提交")?
                    .set_axis(c.property, &c.text)?;
                continue;
            }
            if shape.endpoints.is_some()
                && let Some(axis) = c.property.axis()
            {
                ensure!(
                    shape.endpoints_version == c.version,
                    "端点已更改，请重新读取版本"
                );
                let value = c.text.parse::<f64>()?;
                ensure!(value.is_finite() && value.abs() < 1e8, "坐标超出范围");
                ensure!(axis < 2 || value >= 0., "直线宽高不能为负");
                line_bounds
                    .entry(&shape.id)
                    .or_insert([shape.x, shape.y, shape.w, shape.h])[axis] = value;
                continue;
            }
            ensure!(
                !matches!(
                    c.property,
                    Field::TextFlow
                        | Field::Flips
                        | Field::StraightFrame
                        | Field::MediaSource
                        | Field::PlaceholderFrame
                ) && !(c.property == Field::Rotation && shape.endpoints.is_some())
                    && editable_value(shape, c.property),
                "请选择有效的文字区间或可编辑属性"
            );
            ensure!(
                shape.cell.is_none()
                    || matches!(
                        c.property,
                        Field::Text
                            | Field::RunText { .. }
                            | Field::TextAnchor
                            | Field::TextOrientation
                            | Field::TextBodyLayout
                    ),
                "单元格几何由表格行列控制"
            );
            let (old, version) = c.property.value(shape);
            ensure!(version == c.version, "属性已更改，请重新读取版本");
            if c.property == Field::Color {
                ensure!(
                    shape.can_color
                        && !shape.has_text_flow
                        && c.text.len() == 7
                        && c.text.starts_with('#')
                        && c.text[1..].bytes().all(|b| b.is_ascii_hexdigit()),
                    "此对象不支持该颜色"
                );
            }
            let multi_paragraph = c.property == Field::Text
                && shape.cell.is_none()
                && shape.plain_flow.is_some()
                && c.text.contains('\n');
            if multi_paragraph {
                if old != c.text {
                    multi_line.push((shape, &c.text));
                }
                continue;
            }
            let text_property = matches!(c.property, Field::Text | Field::RunText { .. });
            let line_breaks = text_property && shape.cell.is_none();
            ensure!(
                c.text
                    .chars()
                    .all(|c| (c >= ' ' && !matches!(c, '\u{fffe}' | '\u{ffff}'))
                        || (text_property && c == '\t')
                        || (line_breaks && c == '\n')),
                "此属性含不支持的控制字符"
            );
            let new = if c.property == Field::Effects {
                shape.effects.change(&c.text, shape.picture.is_none() && (shape.textbox || !shape.paragraphs.is_empty() || shape.plain_flow.is_some()))?
            } else if c.property == Field::ObjectName {
                object_name(&c.text)?.to_owned()
            } else if let Some(i) = c.property.axis() {
                let n = c.text.parse::<f64>()?;
                ensure!(n.is_finite() && n.abs() < 1e8, "坐标超出范围");
                let scale = 9525.;
                let rounded = (n * scale).round() / scale;
                ensure!(i < 2 || rounded > 0., "文本框宽高必须大于零");
                bounds.entry(&c.object).or_insert([
                    shape.x,
                    shape.y,
                    shape.w,
                    shape.h,
                    shape.rotation,
                ])[i] = rounded;
                rounded.to_string()
            } else if c.property == Field::Rotation {
                let n = c.text.parse::<f64>()?;
                ensure!(n.is_finite(), "旋转角度必须为有限数值");
                let scale = 60000.;
                let rounded = ((n.rem_euclid(360.) * scale).round() / scale).rem_euclid(360.);
                bounds.entry(&c.object).or_insert([
                    shape.x,
                    shape.y,
                    shape.w,
                    shape.h,
                    shape.rotation,
                ])[4] = rounded;
                rounded.to_string()
            } else if c.property == Field::Endpoints {
                normalized_endpoints(serde_json::from_str(&c.text)?, shape.rotation)?
            } else if c.property == Field::Connections {
                serde_json::json!(serde_json::from_str::<Connections>(&c.text)?).to_string()
            } else if c.property == Field::Fill {
                ensure!(
                    shape
                        .geometry
                        .as_ref()
                        .is_none_or(|geometry| geometry.picture_fill.is_none()),
                    "此图形使用原生图片填充"
                );
                serde_json::json!(edited_fill(&old, &c.text)?).to_string()
            } else if c.property == Field::Stroke {
                let stroke = edited_stroke(&old, &c.text)?;
                ensure!(
                    shape.endpoints.is_none()
                        || stroke.alignment == document::LineAlignment::Center,
                    "开放连线使用居中描边"
                );
                serde_json::json!(stroke).to_string()
            } else if matches!(c.property, Field::ShowAction | Field::ShowHoverAction) {
                let action: Option<document::ShowAction> = serde_json::from_str(&c.text)?;
                if let Some(document::ShowAction::Slide { target }) = &action {
                    ensure!(
                        self.deck.slides.iter().any(|slide| &slide.id == target),
                        "放映动作的目标幻灯片不存在"
                    );
                }
                if let Some(document::ShowAction::Custom { id, .. }) = &action {
                    ensure!(
                        self.deck
                            .show_properties
                            .settings
                            .custom_shows
                            .iter()
                            .any(|show| show.id == *id),
                        "放映动作的目标自定义演示不存在"
                    );
                }
                serde_json::to_string(&action)?
            } else if c.property == Field::ShapePreset {
                let current = shape.editable_preset().context("此对象没有可替换的预设")?;
                let kind = document::PresetOutline::editable_kind(c.text.trim())
                    .context("请选择支持文字的预设形状")?;
                serde_json::json!(if kind == current.kind {
                    current
                } else {
                    document::PresetOutline::new(kind)
                })
                .to_string()
            } else if c.property == Field::Route && c.text == "auto" {
                let slide = self.deck.slides.iter().find(|s| c.object.split_once('#').is_some_and(|(id,_)| id == s.id)).context("找不到幻灯片")?;
                let kind = shape.geometry.as_ref().context("请选择肘形连接符")?.kind;
                ensure!(matches!(kind, GeometryKind::Elbow3 | GeometryKind::Elbow5) && shape.rotation == 0.
                    && slide.grouping.placement(document::object_number(&shape.id).context("无效对象")?)?.is_none(),
                    "仅支持未旋转、未组合的三段或五段肘形连接符");
                let mut frame = shape.endpoints.context("需要连线")?;
                let route = routing::plan(slide, &mut frame, shape.connections, kind, false, &BTreeMap::new())
                    .context("当前折线无法绕开障碍，请调整拐点")?;
                if Some(frame) != shape.endpoints {
                    route_frames.push((shape.id.clone(), Field::Endpoints, Field::Endpoints.value(shape).0, normalized_endpoints(frame, 0.)?));
                }
                serde_json::to_string(&route)?
            } else if c.property == Field::Route {
                normalized_route(
                    &c.text,
                    shape.geometry.as_ref().unwrap().kind.guide_count().unwrap(),
                )?
            } else if c.property == Field::CustomPoints {
                serde_json::to_string(&self.validated_custom_points(&c.object, &c.text)?)?
            } else if c.property == Field::CustomArcs {
                serde_json::to_string(&self.validated_custom_arcs(&c.object, &c.text)?)?
            } else if c.property == Field::CustomCommands {
                let geometry = shape
                    .geometry
                    .as_ref()
                    .and_then(|geometry| geometry.custom.as_ref())
                    .context("目标没有自定义轮廓")?;
                serde_json::to_string(&geometry.edit_node(
                    serde_json::from_str(&c.text)?,
                    shape.w,
                    shape.h,
                )?)?
            } else if c.property.arrow_end().is_some() {
                serde_json::from_str::<ArrowEnd>(&old)?
                    .edited(&c.text)?
                    .encode()
            } else if c.property == Field::ChartData {
                let chart = shape.chart.as_ref().expect("已校验图表");
                let data = crate::pptx::chart::edit_data(chart, &c.text)?;
                if let Some(hierarchy) = &chart.style.hierarchy {
                    crate::pptx::chart::remap_hierarchy_fills(
                        &chart.data.hierarchy_nodes,
                        &data.hierarchy_nodes,
                        &hierarchy.point_fills,
                    )?;
                }
                if !self
                    .insertions
                    .iter()
                    .any(|entry| entry.chart.is_some() && entry.id() == shape.id)
                {
                    let (slide, number) = shape.id.rsplit_once('#').context("图表标识无效")?;
                    crate::pptx::chart::validate_edit(
                        &self.source,
                        self.source_slide(slide),
                        number,
                        &data,
                        (chart.series_version > 0)
                            .then(|| chart.series_structure())
                            .as_ref(),
                    )?;
                }
                serde_json::json!(data).to_string()
            } else if c.property == Field::ChartStyle {
                let chart = shape.chart.as_ref().expect("已校验图表");
                let mut style = crate::pptx::chart::style::edit(
                    &chart.style,
                    chart.kind,
                    &chart.data,
                    &c.text,
                )?;
                if !self
                    .insertions
                    .iter()
                    .any(|entry| entry.chart.is_some() && entry.id() == shape.id)
                {
                    let (slide, number) = shape.id.rsplit_once('#').context("图表标识无效")?;
                    crate::pptx::chart::validate_style(
                        &self.source,
                        self.source_slide(slide),
                        number,
                        &style,
                        (chart.series_version > 0)
                            .then(|| chart.series_structure())
                            .as_ref(),
                        chart.kind.is_hierarchical().then_some(&chart.data),
                    )?
                    .apply(&mut style);
                }
                serde_json::json!(style).to_string()
            } else if c.property == Field::Crop {
                let crop = Picture::parse_crop(&c.text)?;
                serde_json::json!(crop).to_string()
            } else if c.property == Field::PictureMask {
                let picture = shape.picture.as_ref().expect("已校验图片");
                #[derive(Deserialize)]
                #[serde(deny_unknown_fields)]
                struct MaskEdit {
                    kind: Option<String>,
                    adjustments: Option<Vec<f64>>,
                }
                let input = c.text.trim();
                let edit = if input.starts_with('{') {
                    serde_json::from_str::<MaskEdit>(input)?
                } else {
                    MaskEdit {
                        kind: Some(input.into()),
                        adjustments: None,
                    }
                };
                let kind = match edit.kind {
                    Some(kind) => {
                        document::GeometryKind::closed_preset(&kind).context("不支持的图片轮廓")?
                    }
                    None => picture
                        .mask
                        .as_ref()
                        .map_or(document::GeometryKind::Rect, |mask| mask.kind),
                };
                let mut mask = (kind != document::GeometryKind::Rect).then(|| {
                    picture
                        .mask
                        .as_ref()
                        .filter(|mask| mask.kind == kind)
                        .cloned()
                        .unwrap_or_else(|| document::PresetOutline::new(kind))
                });
                if let Some(adjustments) = edit.adjustments {
                    let mask = mask.as_mut().context("当前图片轮廓没有调整点")?;
                    let count = mask.kind.guide_count().context("当前图片轮廓没有调整点")?;
                    mask.route = Some(normalized_guides(adjustments, count)?);
                }
                serde_json::json!(mask).to_string()
            } else if c.property == Field::PictureAppearance {
                let picture = shape.picture.as_ref().expect("已校验图片");
                let appearance = picture.appearance.edit(serde_json::from_str(&c.text)?)?;
                ensure!(
                    tile_changes
                        .get(c.object.as_str())
                        .unwrap_or(&picture.tile)
                        .is_none()
                        || appearance.stretch_inset == [0; 4],
                    "平铺图片不使用拉伸边距"
                );
                serde_json::json!(appearance).to_string()
            } else if c.property == Field::PictureTile {
                serde_json::json!(tile_changes[c.object.as_str()]).to_string()
            } else if c.property == Field::MediaPlayback {
                let clip = shape.media.as_ref().expect("已校验媒体");
                let edit: document::MediaPlaybackEdit = serde_json::from_str(&c.text)?;
                let duration = edit
                    .changes_trim()
                    .then(|| self.media_duration(clip))
                    .flatten();
                serde_json::json!(clip.edit_playback(edit, duration)?).to_string()
            } else if c.property == Field::TextAnchor {
                let anchor = document::TextBodyAnchor::parse_edit(&c.text)?;
                ensure!(
                    anchor.is_some() || shape.placeholder.is_some(),
                    "仅占位符可以恢复版式对齐"
                );
                anchor
                    .map_or("inherit", document::TextBodyAnchor::native)
                    .into()
            } else if c.property == Field::PlaceholderFill {
                serde_json::to_string(&document::PlaceholderFill::decode(&c.text)?)?
            } else if c.property == Field::TextOrientation {
                let orientation = document::TextBodyOrientation::parse_edit(&c.text)?;
                ensure!(
                    orientation.is_some() || shape.placeholder.is_some(),
                    "仅占位符可以恢复版式文字方向"
                );
                orientation
                    .map_or("inherit", document::TextBodyOrientation::native)
                    .into()
            } else if c.property == Field::TextRotation {
                c.text.parse::<i32>()?.to_string()
            } else if matches!(
                c.property,
                Field::TextUpright | Field::TextAnchorCenter | Field::TextEdgeParagraphSpacing
            ) {
                c.text.parse::<bool>()?.to_string()
            } else if c.property == Field::TextOverflow {
                serde_json::json!(serde_json::from_str::<document::ShapeTextOverflow>(
                    &c.text
                )?)
                .to_string()
            } else if c.property == Field::TextColumns {
                serde_json::json!(document::ShapeTextColumns::decode(&c.text)?).to_string()
            } else if c.property == Field::TextBodyLayout {
                let edit: document::TextBodyLayoutChange = serde_json::from_str(&c.text)?;
                let mut layout = shape.text_body_layout.context("此对象缺少可编辑的文字体")?;
                layout.edit(edit.insets, edit.wrap.as_deref())?;
                ensure!(
                    edit.padding.is_empty() || (shape.cell.is_some() && edit.insets.is_none()),
                    "单边 padding 属性仅用于表格单元格，须与整组边距分开提交"
                );
                for (side, value) in edit.padding {
                    layout.insets[side as usize] = value;
                }
                serde_json::to_string(&layout)?
            } else if c.property == Field::Color {
                c.text.to_ascii_uppercase()
            } else {
                c.text.clone()
            };
            if c.property == Field::Color
                && let Some(change) = shape.effects.release_color(&shape.id, &mut [])
            {
                ensure!(!changes.iter().any(|e| e.object == shape.id && e.property == Field::Effects),
                    "文字颜色与效果覆盖请分开提交");
                values.push(change);
            }
            if old != new {
                if let Field::RunText { paragraph, run } = c.property
                    && shape.has_text_flow
                {
                    flows
                        .entry(&c.object)
                        .or_insert_with(|| shape.text_flow())
                        .paragraphs[paragraph]
                        .runs[run]
                        .text = new;
                } else {
                    if c.property == Field::Color {
                        colors.insert(&c.object, new.clone());
                    }
                    if property == Field::ShapePreset && c.property == Field::Route {
                        let mut outline = shape.editable_preset().expect("已校验形状");
                        outline.route = Some(serde_json::from_str(&new)?);
                        values.push((
                            c.object.clone(),
                            property,
                            property.value(shape).0,
                            serde_json::json!(outline).to_string(),
                        ));
                    } else {
                        values.push((c.object.clone(), c.property, old, new));
                    }
                }
            }
        }
        for (id, tile) in tile_changes {
            let shape = self.shape(id)?;
            let picture = shape.picture.as_ref().expect("已校验图片");
            if tile.is_some()
                && picture.appearance.stretch_inset != [0; 4]
                && !values
                    .iter()
                    .any(|(object, field, _, _)| object == id && *field == Field::PictureAppearance)
            {
                // 切成平铺时清理拉伸边距，撤销可恢复原来数值。
                let appearance = document::PictureAppearance {
                    stretch_inset: [0; 4],
                    ..picture.appearance.clone()
                };
                values.push((
                    id.into(),
                    Field::PictureAppearance,
                    Field::PictureAppearance.value(shape).0,
                    serde_json::json!(appearance).to_string(),
                ));
            }
        }
        for (id, bounds) in line_bounds {
            ensure!(
                !changes
                    .iter()
                    .any(|c| c.object == id && c.property == Field::Endpoints),
                "请使用端点或位置尺寸其中一种方式修改直线"
            );
            let shape = self.shape(id)?;
            if bounds != [shape.x, shape.y, shape.w, shape.h] {
                let [x1, y1, x2, y2] = shape.endpoints.context("缺少直线端点")?;
                let points = document::line_points(bounds, x1 > x2, y1 > y2, 0.);
                let previous = Field::Endpoints.value(shape).0;
                let next = normalized_endpoints(points, shape.rotation)?;
                if previous != next {
                    values.push((id.into(), Field::Endpoints, previous, next));
                }
            }
        }
        for (shape, replacement) in multi_line {
            let color = colors.get(shape.id.as_str()).unwrap_or(&shape.color);
            let whole = 0..shape.text.encode_utf16().count();
            flows.insert(
                &shape.id,
                self.plan_text_flow(shape, whole, replacement, color)?,
            );
        }
        for (id, flow) in flows {
            values.push((
                id.into(),
                Field::TextFlow,
                self.shape(id)?.text_flow().encode(),
                flow.encode(),
            ));
        }
        for (id, [before, after]) in placeholder_frames {
            if before != after {
                let field = Field::PlaceholderFrame;
                let old = field.value(self.shape(id)?).0;
                values.push((id.into(), field, old, serde_json::json!(after).to_string()));
            }
        }
        bounds.extend(self.table_reflow_bounds(&values)?);
        if let Some(slide) = group_slide {
            self.require_preserved_imports(Some(&slide.id))?;
            let mut layout = slide.grouping.clone();
            for group in &mut layout.groups {
                if let Some(edit) = group_frames.remove(&group.id)
                    && let Some(transform) = Self::group_transform(slide, group, edit)?
                {
                    group.transform = Some(transform);
                }
            }
            if layout != slide.grouping {
                let connections = grouping::group_connection_updates(slide, &layout, &bounds)?;
                ensure!(!connections.iter().any(|(id, field, _, _)| values.iter().any(|v| v.0 == *id && v.1 == *field)), "请单独调整已绑定的连线");
                values.extend(connections);
                self.reset_straight_frames(&mut values);
                group_batch = Some(grouping::GroupBatch::new(slide, layout));
            } else {
                self.plan_connections(&bounds, &mut values)?;
            }
        } else {
            self.plan_connections(&bounds, &mut values)?;
        }
        for edit in route_frames {
            ensure!(!values.iter().any(|v| v.0 == edit.0 && v.1 == Field::Endpoints), "请在移动端点后重新布线");
            values.push(edit);
        }
        self.apply_object_batch(actor, values, group_batch, vec![], vec![])?;
        Ok(())
    }

    fn reset_straight_frames(&self, values: &mut Vec<(String, Field, String, String)>) {
        let reset_frames: Vec<_> = values
            .iter()
            .filter(|(_, field, _, _)| *field == Field::Endpoints)
            .filter_map(|(id, _, _, _)| {
                let shape = self.shape(id).expect("已校验连线");
                shape.straight_frame.map(|frame| {
                    (
                        id.clone(),
                        Field::StraightFrame,
                        serde_json::json!(frame).to_string(),
                        "null".into(),
                    )
                })
            })
            .collect();
        values.extend(reset_frames);
    }

    fn plan_connections(
        &self,
        bounds: &BTreeMap<&String, [f64; 5]>,
        values: &mut Vec<(String, Field, String, String)>,
    ) -> Result<()> {
        let mut edited: BTreeMap<String, [Option<usize>; 2]> = BTreeMap::new();
        let mut guides = BTreeMap::<String, Vec<f64>>::new();
        let mut presets = BTreeMap::<String, Shape>::new();
        for (index, (id, field, _, _)) in values.iter().enumerate() {
            if matches!(field, Field::Connections | Field::Endpoints) {
                edited.entry(id.clone()).or_default()[usize::from(*field == Field::Endpoints)] =
                    Some(index);
            }
            if *field == Field::Route && self.shape(id)?.endpoints.is_none() {
                guides.insert(id.clone(), serde_json::from_str(&values[index].3)?);
            }
            if *field == Field::ShapePreset {
                let mut shape = self.shape(id)?.clone();
                shape.set_preset(document::PresetOutline::decode_shape(&values[index].3)?);
                presets.insert(id.clone(), shape);
            }
        }
        ensure!(
            presets.keys().all(|id| !guides.contains_key(id)),
            "更改形状后再编辑调整点"
        );
        if edited.is_empty() && bounds.is_empty() && guides.is_empty() && presets.is_empty() {
            return Ok(());
        }
        let mut derived = Vec::new();
        for slide in &self.deck.slides {
            let mut targets = None;
            let lines = grouping::connection_order(&slide.shapes, |line| {
                Ok(match edited.get(&line.id).and_then(|edits| edits[0]) {
                    Some(index) => serde_json::from_str(&values[index].3)?,
                    None => line.connections,
                })
            })?;
            let mut moved_lines = BTreeMap::new();
            for (line, _) in lines
                .iter()
                .filter(|(line, _)| line.is_line_connection_target())
            {
                if let Some(index) = edited.get(&line.id).and_then(|edits| edits[1]) {
                    let number = document::object_number(&line.id).context("无效直线标识")?;
                    moved_lines.insert(number, serde_json::from_str::<[f64; 4]>(&values[index].3)?);
                }
            }
            for (line, links) in lines {
                let original = line.endpoints.expect("已查找原生连线端点");
                let number = document::object_number(&line.id).context("无效连线标识")?;
                let [link_edit, point_edit] = edited.get(&line.id).copied().unwrap_or_default();
                ensure!(
                    link_edit.is_none() || links.iter().flatten().all(|link| link.target != number),
                    "连线不能绑定到自身"
                );
                let mut points = if let Some(index) = point_edit {
                    serde_json::from_str(&values[index].3)?
                } else {
                    original
                };
                let mut cross = [None; 2];
                let mut line_placement = None;
                let explicit_group = if point_edit.is_some() {
                    slide.grouping.placement(number)?
                } else {
                    None
                };
                let projected_edit = explicit_group
                    .map(|frame| {
                        let original_rotation =
                            line.straight_frame.map_or(line.rotation, |saved| {
                                f64::from(saved.rotation) / document::UNITS_PER_DEGREE
                            });
                        Ok::<_, anyhow::Error>((
                            frame.project_connector(original, original_rotation)?,
                            frame.project_connector(points, line.rotation)?,
                        ))
                    })
                    .transpose()?;
                for (end, connection) in links.into_iter().enumerate() {
                    let Some(Connection { target, site }) = connection else {
                        continue;
                    };
                    let i = end * 2;
                    let new_binding = connection != line.connections[end];
                    if !new_binding && point_edit.is_some() {
                        let (before, after) = projected_edit.unwrap_or((original, points));
                        let tolerance = if projected_edit.is_some() {
                            0.001
                        } else {
                            0.0002
                        };
                        ensure!(
                            (after[i] - before[i]).abs() <= tolerance
                                && (after[i + 1] - before[i + 1]).abs() <= tolerance,
                            "请先解除该端的绑定，再移动已连接端点"
                        );
                        if projected_edit.is_none() {
                            points[i..i + 2].copy_from_slice(&original[i..i + 2]);
                        }
                    }
                    let shape = targets
                        .get_or_insert_with(|| {
                            slide
                                .connection_targets()
                                .filter_map(|target| {
                                    Some((document::object_number(target.id())?, target))
                                })
                                .collect::<BTreeMap<_, _>>()
                        })
                        .get(&target);
                    let target_bounds = shape.and_then(|s| bounds.get(s.id()));
                    let target_guides = shape.and_then(|s| guides.get(s.id().as_str()));
                    let target_preset = shape.and_then(|s| presets.get(s.id().as_str()));
                    let target_endpoints = moved_lines.get(&target).copied();
                    if !new_binding
                        && target_bounds.is_none()
                        && target_guides.is_none()
                        && target_preset.is_none()
                        && target_endpoints.is_none()
                    {
                        continue;
                    }
                    let shape = shape.context("找不到本页的连接对象")?;
                    line_placement = slide.grouping.placement(number)?;
                    let target_placement = slide.grouping.placement(target)?;
                    let same_frame = explicit_group.is_none() && line_placement == target_placement;
                    let frame = target_placement.filter(|_| !same_frame);
                    let start = shape.bounds();
                    let here = shape
                        .projected_site(site, start, None, frame)
                        .context("此对象不支持指定连接点")?;
                    let next_shape =
                        target_preset.map_or(*shape, document::ConnectionTarget::Shape);
                    let next = match (next_shape, target_endpoints) {
                        (document::ConnectionTarget::Shape(shape), Some(points)) => {
                            shape.line_connection_site(site, Some(points), frame)
                        }
                        _ => next_shape.projected_site(
                            site,
                            *target_bounds.unwrap_or(&start),
                            target_guides.map(Vec::as_slice),
                            frame,
                        ),
                    }
                    .context("连接点已失效")?;
                    if !same_frame {
                        cross[end] = Some((here, next, new_binding));
                    } else {
                        for axis in 0..2 {
                            points[i + axis] = if new_binding {
                                next[axis]
                            } else {
                                original[i + axis] + next[axis] - here[axis]
                            };
                        }
                    }
                }
                let points = grouping::move_cross_frame_ports(
                    line,
                    points,
                    line_placement,
                    line_placement,
                    cross,
                )?;
                if point_edit.is_some() || points != original {
                    let before = Field::Endpoints.value(line).0;
                    let mut next = normalized_endpoints(points, line.rotation)?;
                    let mut frame = serde_json::from_str(&next)?;
                    if before != next && line.rotation == 0. && slide.grouping.placement(number)?.is_none()
                        && let Some(geometry) = &line.geometry
                        && matches!(geometry.kind, GeometryKind::Elbow3 | GeometryKind::Elbow5)
                        && routing::automatic(slide, line, geometry)
                        && !values.iter().any(|(id, field, _, _)| id == &line.id && *field == Field::Route)
                        && let Some(route) = routing::plan(slide, &mut frame, links, geometry.kind, false, bounds)
                    {
                        next = normalized_endpoints(frame, line.rotation)?;
                        let after = serde_json::to_string(&route)?;
                        derived.push((line.id.clone(), Field::Route, Field::Route.value(line).0, after));
                    }
                    if before != next && line.is_line_connection_target() {
                        moved_lines.insert(number, serde_json::from_str::<[f64; 4]>(&next)?);
                    } else if point_edit.is_some() {
                        moved_lines.remove(&number);
                    }
                    if let Some(index) = point_edit {
                        values[index].3 = next;
                    } else if before != next {
                        derived.push((line.id.clone(), Field::Endpoints, before, next));
                    }
                }
            }
        }
        values.extend(derived);
        values.retain(|(_, _, before, after)| before != after);
        self.reset_straight_frames(values);
        Ok(())
    }
    fn table_reflow_bounds(
        &self,
        values: &[(String, Field, String, String)],
    ) -> Result<BTreeMap<&String, [f64; 5]>> {
        let mut changed = BTreeMap::<&String, Table>::new();
        let changes_binding = values
            .iter()
            .any(|(_, field, _, _)| *field == Field::Connections);
        for (id, field, _, after) in values {
            let Some((table_id, _)) = id.split_once("/cell[") else {
                continue;
            };
            if !matches!(field, Field::TextFlow | Field::TextBodyLayout) {
                continue;
            }
            let number = document::object_number(table_id);
            let page = table_id.split_once('#').context("无效表格标识")?.0;
            if !changes_binding
                && !self
                    .deck
                    .slides
                    .iter()
                    .filter(|slide| slide.id == page)
                    .flat_map(|slide| &slide.shapes)
                    .any(|line| {
                        line.connections
                            .iter()
                            .flatten()
                            .any(|binding| Some(binding.target) == number)
                    })
            {
                continue;
            }
            let table = self.table(table_id)?;
            let next = changed.entry(&table.id).or_insert_with(|| table.clone());
            let cell = next
                .rows
                .iter_mut()
                .flatten()
                .find(|cell| cell.id == *id)
                .context("找不到单元格")?;
            if *field == Field::TextBodyLayout {
                cell.set_text_body_layout(serde_json::from_str(after)?, self.rev + 1);
            } else {
                cell.write_text(*field, after.clone(), self.rev + 1);
            }
        }
        Ok(changed
            .into_iter()
            .filter_map(|(id, mut table)| {
                let before = table.bounds;
                crate::pptx::reflow_table(&mut table);
                let [x, y, w, h] = table.bounds;
                (before != table.bounds).then_some((id, [x, y, w, h, table.rotation]))
            })
            .collect())
    }

    fn apply_values(
        &mut self,
        actor: &str,
        mut values: Vec<(String, Field, String, String)>,
    ) -> Result<()> {
        if !values.is_empty() {
            let bounds = self.table_reflow_bounds(&values)?;
            if !bounds.is_empty() {
                self.plan_connections(&bounds, &mut values)?;
            }
            self.apply_object_batch(actor, values, None, vec![], vec![])?;
        }
        Ok(())
    }
    fn apply_object_batch(
        &mut self,
        actor: &str,
        values: Vec<(String, Field, String, String)>,
        grouping: Option<grouping::GroupBatch>,
        tables: Vec<(Table, TableLayout)>,
        notes: Vec<NotesEdit>,
    ) -> Result<()> {
        self.apply_object_batch_with_page_size(actor, values, grouping, tables, notes, None)
    }

    fn apply_object_batch_with_page_size(
        &mut self,
        actor: &str,
        values: Vec<(String, Field, String, String)>,
        grouping: Option<grouping::GroupBatch>,
        tables: Vec<(Table, TableLayout)>,
        mut notes: Vec<NotesEdit>,
        page_size: Option<page_size::Edit>,
    ) -> Result<()> {
        if values.is_empty()
            && grouping.is_none()
            && tables.is_empty()
            && notes.is_empty()
            && page_size.is_none()
        {
            return Ok(());
        }
        ensure!(
            !values.iter().any(|(id, field, _, _)| {
                field.is_frame_axis()
                    && self
                        .shape(id)
                        .is_ok_and(|shape| shape.placeholder.is_some())
            }),
            "请从画布或 CLI 单独调整占位符位置"
        );
        for (id, _, _, _) in &values {
            self.require_preserved_imports(Some(id))?;
        }
        for (table, _) in &tables {
            self.require_preserved_imports(Some(&table.id))?;
        }
        if let Some(grouping) = &grouping {
            self.require_preserved_imports(Some(&grouping.slide))?;
        }
        if page_size.is_some() {
            self.require_preserved_imports(None)?;
        }
        let mut note_updates = Vec::with_capacity(notes.len());
        for edit in &mut notes {
            let note = self.prepare_notes(&edit.slide, edit.after.clone(), self.rev + 1)?;
            if matches!(edit.after, NoteValue::Plain(_)) {
                edit.after = note.value();
            }
            note_updates.push(note);
        }
        self.rev += 1;
        self.apply_insertion_order(grouping.as_ref());
        let mut table_layout = Vec::with_capacity(tables.len());
        for (mut table, layout) in tables {
            table.structure_version = self.rev;
            for cell in table.rows.iter_mut().flatten() {
                cell.touch(self.rev);
            }
            if layout.after.is_none() {
                self.drop_table(&layout.id);
            } else {
                self.place_table(table)?;
            }
            table_layout.push(layout);
        }
        for (id, field, _, v) in &values {
            self.write(id, *field, v.clone())
        }
        for (edit, note) in notes.iter().zip(note_updates) {
            *self
                .speaker_notes_mut(&edit.slide)
                .expect("已校验备注所在页") = note;
        }
        if let Some(edit) = &page_size {
            self.apply_page_size(edit, true);
        }
        self.history.push(Batch {
            id: self.rev,
            actor: actor.into(),
            undone: false,
            undone_at: None,
            values,
            movement: None,
            deletion: None,
            insertion: None,
            object_removal: None,
            page_size,
            table_layout,
            grouping,
            notes,
            show_settings: None,
            print_fields: None,
            animation: None,
            transition: None,
            theme: None,
            layout: None,
        });
        Ok(())
    }
    pub fn replace_range(
        &mut self,
        id: &str,
        paragraph: usize,
        selected: Range<usize>,
        version: u64,
        replacement: &str,
        actor: &str,
    ) -> Result<()> {
        let shape = self.shape(id)?;
        if paragraph == 0
            && shape.cell.is_none()
            && shape.paragraphs.is_empty()
            && shape.plain_flow.is_some()
        {
            return self.replace_text_flow(id, selected, version, replacement, actor);
        }
        let paragraph_model = shape.paragraphs.get(paragraph).context("段落不存在")?;
        ensure!(
            version == paragraph_model.version(),
            "段落已变化，请重新选择文字"
        );
        let mut offset = 0;
        let runs = paragraph_model
            .runs
            .iter()
            .map(|r| {
                let start = offset;
                offset += r.text.encode_utf16().count();
                (r, start..offset)
            })
            .collect::<Vec<_>>();
        ensure!(
            selected.start <= selected.end && selected.end <= offset,
            "选区越界"
        );
        let mut changes = Vec::new();
        for (run, (text, bounds)) in runs.into_iter().enumerate() {
            // At a caret the preceding run supplies the formatting when both sides are editable.
            let overlaps = if selected.is_empty() {
                changes.is_empty()
                    && text.editable
                    && bounds.start <= selected.start
                    && selected.start <= bounds.end
            } else {
                selected.start < bounds.end && bounds.start < selected.end && !bounds.is_empty()
            };
            if !overlaps {
                continue;
            }
            ensure!(text.editable, "选区包含换行或自动字段，请缩小选区");
            let start = byte_at_utf16(&text.text, selected.start.max(bounds.start) - bounds.start)?;
            let end = byte_at_utf16(&text.text, selected.end.min(bounds.end) - bounds.start)?;
            let inserted = if changes.is_empty() { replacement } else { "" };
            changes.push(Change {
                object: id.into(),
                property: Field::RunText { paragraph, run },
                version: text.version,
                text: format!("{}{inserted}{}", &text.text[..start], &text.text[end..]),
            });
        }
        ensure!(!changes.is_empty(), "选区附近没有可编辑文字");
        self.set(actor, &changes)
    }
    pub fn move_slide(&mut self, id: &str, to: usize, version: u64, actor: &str) -> Result<()> {
        ensure!(version == self.order_version, "页面顺序已更改，请重新读取");
        let from = self
            .deck
            .slides
            .iter()
            .position(|s| s.id == id)
            .context("页面不存在")?;
        ensure!(to < self.deck.slides.len(), "目标页号越界");
        if from != to {
            self.relocate(from, to);
            self.history.push(Batch {
                id: self.rev,
                actor: actor.into(),
                undone: false,
                undone_at: None,
                values: vec![],
                deletion: None,
                insertion: None,
                object_removal: None,
                table_layout: vec![],
                grouping: None,
                notes: vec![],
                show_settings: None,
                print_fields: None,
                animation: None,
                transition: None,
                theme: None,
                layout: None,
                movement: Some(SlideMove {
                    id: id.into(),
                    from,
                    to,
                }),
                page_size: None,
            });
        }
        Ok(())
    }
    fn clone_slide(
        mut page: Slide,
        spec: &SlideTemplate,
        version: u64,
        include_contents: bool,
    ) -> Result<Slide> {
        let source_id = std::mem::replace(&mut page.id, spec.id.clone());
        if page.layout_version > 0 {
            page.layout_version = version;
        }
        if page.notes.version > 0 {
            page.notes.version = version;
        }
        page.transition_version = version;
        page.visibility_version = version;
        page.name_version = version;
        page.animation_version = version;
        page.appearance.version = version;
        if !include_contents {
            page.transition = Default::default();
            page.appearance = document::TemplateAppearance::blank_slide();
            page.appearance.version = version;
            page.transition_sound = None;
            page.hidden_in_show = false;
            page.name.clear();
            page.show_animations.clear();
            page.animation_native = None;
            page.notes = SpeakerNotes::default();
            page.shapes.clear();
            page.tables.clear();
            page.other_placeholder_indices.clear();
            page.graphic_slot_sources.clear();
            page.grouping = Grouping::default();
            page.grouping_version = 0;
            page.background = "#FFFFFF".into();
            page.background_gradient = None;
            page.background_picture = None;
            page.background_pattern = None;
            page.background_overlay = None;
            page.background_inner_shadow = None;
            page.background_glow = None;
            page.background_outer_shadow = None;
            page.background_reflection = None;
            page.background_opacity = None;
            page.background_edges = Default::default();
            page.show_master_shapes = false;
        } else {
            let renamed = |id: &str| -> Result<String> {
                let suffix = id.strip_prefix(&source_id).context("对象不属于源页")?;
                Ok(format!("{}{suffix}", spec.id))
            };
            for table in &mut page.tables {
                table.id = renamed(&table.id)?;
                if table.structure_version > 0 {
                    table.structure_version = version;
                }
            }
            for shape in page.all_objects_mut() {
                shape.id = renamed(&shape.id)?;
                shape.touch(version);
            }
        }
        Ok(page)
    }
    fn register_template(&mut self, spec: SlideTemplate, page: Slide, at: usize) -> Result<()> {
        ensure!(!self.source_order.contains(&spec.id), "新增页 ID 重复");
        let mut values = vec![];
        for table in &page.tables {
            if table.layout().is_some() {
                let id = table
                    .id
                    .strip_prefix(&spec.id)
                    .context("新增页表格标识错误")?;
                let source_key = format!("{}{id}:table-layout", spec.template);
                if let Some(source) = self.source_values.get(&source_key) {
                    values.push((table.layout_key(), source.clone()));
                }
            }
        }
        for shape in page.all_objects() {
            let suffix = shape
                .id
                .strip_prefix(&spec.id)
                .context("新增页对象标识错误")?;
            let source_id = format!("{}{suffix}", spec.template);
            for field in shape.fields() {
                if field == Field::TextFlow {
                    continue;
                }
                let value = self.source_values.get(&field.key(&source_id));
                if value.is_none()
                    && page
                        .tables
                        .iter()
                        .any(|table| table.structure_version > 0 && in_table(&shape.id, &table.id))
                {
                    continue;
                }
                let value = value.context("找不到源对象属性")?;
                values.push((field.key(&shape.id), value.clone()));
            }
        }
        let source_grouping = if spec.blank {
            serde_json::json!(Grouping::default()).to_string()
        } else {
            self.source_values
                .get(&format!("{}#group-layout", spec.template))
                .context("找不到源页组合")?
                .clone()
        };
        values.push((page.group_layout_key(), source_grouping));
        let notes = if spec.blank {
            SpeakerNotes::default().field()
        } else {
            self.source_values
                .get(&format!("{}#notes", spec.template))
                .context("找不到源页备注")?
                .clone()
        };
        values.push((page.notes_key(), notes));
        let source_transition = if spec.blank {
            String::new()
        } else {
            self.source_values
                .get(&crate::pptx::transition_key(&spec.template))
                .cloned()
                .unwrap_or_default()
        };
        values.push((crate::pptx::transition_key(&page.id), source_transition));
        let source_visibility = if spec.blank {
            false.to_string()
        } else {
            self.source_values
                .get(&crate::pptx::visibility_key(&spec.template))
                .context("找不到源页放映可见性")?
                .clone()
        };
        values.push((crate::pptx::visibility_key(&page.id), source_visibility));
        let source_name = if spec.blank {
            String::new()
        } else {
            self.source_values
                .get(&crate::pptx::slide_name_key(&spec.template))
                .context("找不到源幻灯片名称")?
                .clone()
        };
        values.push((crate::pptx::slide_name_key(&page.id), source_name));
        if !spec.blank {
            let key = crate::pptx::show_animation::key(&spec.template);
            if let Some(durations) = self.source_values.get(&key) {
                values.push((
                    crate::pptx::show_animation::key(&page.id),
                    durations.clone(),
                ));
            }
        }
        values.push((
            crate::pptx::show_animation::structure_key(&page.id),
            "null".into(),
        ));
        let source_appearance = if spec.blank {
            document::TemplateAppearance::blank_slide().value()
        } else {
            self.source_values
                .get(&layout::template_key(&spec.template))
                .context("找不到源页背景")?
                .clone()
        };
        values.push((layout::template_key(&page.id), source_appearance));
        if let Some(source_layout) = self.source_values.get(&layout::key(&spec.template)) {
            values.push((layout::key(&page.id), source_layout.clone()));
        }
        self.source_values.extend(values);
        self.source_order.push(spec.id.clone());
        self.additions.push(spec);
        self.deck.slides.insert(at, page);
        Ok(())
    }
    pub fn insert_slide(
        &mut self,
        source: usize,
        at: usize,
        blank: bool,
        version: u64,
        actor: &str,
    ) -> Result<()> {
        ensure!(version == self.order_version, "页序已更改，请重新读取");
        let slide = self.deck.slides.get(source).context("页号越界")?;
        if !blank { self.require_preserved_imports(Some(&slide.id))?; }
        ensure!(at <= self.deck.slides.len(), "插页位置越界");
        let base = self.additions.iter().find(|a| a.id == slide.id);
        let template = base.map_or(&slide.id, |s| &s.template).clone();
        let template_is_blank = blank || base.is_some_and(|s| s.blank);
        let dir = template.rsplit_once('/').context("无效的源页路径")?.0;
        let spec = SlideTemplate {
            id: format!("{dir}/slide-{}.xml", uuid::Uuid::new_v4().simple()),
            template,
            blank: template_is_blank,
        };
        let id = spec.id.clone();
        let mut template = slide.clone();
        let mut copied_objects = Vec::new();
        if !blank {
            for entry in self
                .insertions
                .iter()
                .filter(|object| object.slide == slide.id && !object.hidden)
            {
                let Some(at) = template
                    .shapes
                    .iter()
                    .position(|shape| shape.id == entry.id())
                else {
                    continue;
                };
                let mut cloned = entry.clone();
                cloned.slide = id.clone();
                cloned.connections = [None; 2];
                let mut current = template.shapes.remove(at);
                current.id = cloned.id();
                current.name = cloned.name();
                current.touch(self.rev + 1);
                copied_objects.push((cloned, current));
            }
        }
        let visible = template.shapes.len();
        if !blank {
            let prefix = format!("{}#", slide.id);
            for shape in self.removed_objects.values() {
                if shape.id.starts_with(&prefix)
                    && !self.insertions.iter().any(|entry| entry.id() == shape.id)
                {
                    template.shapes.push(shape.clone());
                }
            }
        }
        let page = Self::clone_slide(template, &spec, self.rev + 1, !blank)?;
        let hidden: Vec<_> = page
            .shapes
            .iter()
            .skip(visible)
            .map(|shape| shape.id.clone())
            .collect();
        self.register_template(spec, page, at)?;
        for (template, current) in copied_objects {
            self.register_object(template, self.rev + 1, &[])?;
            *self.deck.slides[at].shapes.last_mut().unwrap() = current;
        }
        for id in hidden {
            self.hide_object(&id)?;
        }
        self.rev += 1;
        self.update_page_order();
        self.history.push(Batch {
            id: self.rev,
            actor: actor.into(),
            undone: false,
            undone_at: None,
            values: vec![],
            movement: None,
            insertion: None,
            object_removal: None,
            table_layout: vec![],
            grouping: None,
            notes: vec![],
            show_settings: None,
            print_fields: None,
            animation: None,
            transition: None,
            theme: None,
            layout: None,
            deletion: Some(SlideRemoval {
                id,
                at,
                insertion: true,
            }),
            page_size: None,
        });
        Ok(())
    }
    pub fn remove_slide(&mut self, at: usize, version: u64, actor: &str) -> Result<()> {
        ensure!(version == self.order_version, "页序已更改，请重新读取");
        ensure!(at < self.deck.slides.len(), "页号越界");
        ensure!(self.deck.slides.len() > 1, "请保留至少一页幻灯片");
        self.require_preserved_imports(Some(&self.deck.slides[at].id))?;
        let slide = self.deck.slides.remove(at);
        let id = slide.id.clone();
        self.removed.push(slide);
        self.rev += 1;
        self.update_page_order();
        self.history.push(Batch {
            id: self.rev,
            actor: actor.into(),
            undone: false,
            undone_at: None,
            values: vec![],
            movement: None,
            insertion: None,
            object_removal: None,
            table_layout: vec![],
            grouping: None,
            notes: vec![],
            show_settings: None,
            print_fields: None,
            animation: None,
            transition: None,
            theme: None,
            layout: None,
            deletion: Some(SlideRemoval {
                id,
                at,
                insertion: false,
            }),
            page_size: None,
        });
        Ok(())
    }
    fn relocate(&mut self, from: usize, to: usize) {
        let slide = self.deck.slides.remove(from);
        self.deck.slides.insert(to, slide);
        self.rev += 1;
        self.update_page_order();
    }
    fn update_page_order(&mut self) {
        self.order_version = self.rev;
        self.deck.refresh_slide_numbers(self.order_version);
    }
    fn hide_object(&mut self, id: &str) -> Result<()> {
        let page = id.split_once('#').context("无效的对象标识")?.0;
        let slide = self
            .deck
            .slides
            .iter_mut()
            .find(|slide| slide.id == page)
            .context("对象所在页已经删除")?;
        let index = slide
            .shapes
            .iter()
            .position(|s| s.id == id)
            .context("找不到可删除的形状或图片")?;
        self.removed_objects
            .insert(id.to_owned(), slide.shapes.remove(index));
        slide.update_content_slots();
        Ok(())
    }
    fn require_disconnected(&self, id: &str) -> Result<()> {
        let (page, _) = id.split_once('#').context("无效的对象标识")?;
        let Some(number) = document::object_number(id) else {
            return Ok(());
        };
        ensure!(
            !self
                .deck
                .slides
                .iter()
                .filter(|slide| slide.id == page)
                .flat_map(|slide| &slide.shapes)
                .any(|line| line
                    .connections
                    .iter()
                    .flatten()
                    .any(|end| end.target == number)),
            "此对象仍连接着连线，请先解除绑定"
        );
        Ok(())
    }
    pub(crate) fn remove_chart_series(
        &mut self,
        id: &str,
        index: usize,
        version: u64,
        actor: &str,
    ) -> Result<()> {
        ensure!(version == self.rev, "草稿版本已改变，请重新读取");
        let shape = self.shape(id)?;
        ensure!(shape.editable, "此图表只读");
        let chart = shape.chart.as_ref().context("需要图表对象")?;
        let mut next = chart.clone();
        next.remove_series(index)?;
        self.commit_chart_structure(id, &next, actor)
    }

    pub(crate) fn add_chart_series(
        &mut self,
        id: &str,
        series: document::ChartSeriesSeed,
        version: u64,
        actor: &str,
    ) -> Result<usize> {
        ensure!(version == self.rev, "草稿版本已改变，请重新读取");
        let shape = self.shape(id)?;
        ensure!(shape.editable, "此图表只读");
        let mut next = shape.chart.clone().context("需要图表对象")?;
        next.refresh_series_structure_capability();
        ensure!(
            next.can_edit_series_structure,
            "此图表类型或数据来源暂不支持新增系列"
        );
        ensure!(next.data.series.len() < 255, "图表最多支持 255 个系列");
        ensure!(
            next.style.combination.is_some() || series.group.is_none(),
            "系列分组仅适用于组合图"
        );
        ensure!(
            series.values.len() == next.data.categories.len(),
            "每个类别需要一个数值或空值"
        );
        let structure = self
            .source_values
            .get(&Field::ChartStructure.key(id))
            .map(|stored| serde_json::from_str::<document::ChartSeriesStructure>(stored))
            .transpose()?;
        let mut id_floor = next
            .series_ids
            .iter()
            .chain(structure.iter().flat_map(|state| state.ids.iter()))
            .filter_map(|id| *id)
            .max()
            .unwrap_or(0);
        for (_, _, _, after) in self
            .history
            .iter()
            .flat_map(|batch| &batch.values)
            .filter(|(object, field, _, _)| object == id && *field == Field::ChartStructure)
        {
            let previous: document::ChartSeriesStructure = serde_json::from_str(after)?;
            if let Some(max) = previous.ids.into_iter().flatten().max() {
                id_floor = id_floor.max(max);
            }
        }
        let number = id_floor
            .max(self.rev.try_into()?)
            .checked_add(1)
            .context("图表系列 ID 越界")?;
        ensure!(u32::try_from(number).is_ok(), "图表系列 ID 越界");
        next.added_series.insert(number, series.clone());
        next.series_ids.push(Some(number));
        ensure!(
            next.data.x_values.is_some() == series.x.is_some(),
            "散点图和气泡图需要 X 值"
        );
        ensure!(
            next.data.bubble_sizes.is_some() == series.bubble_size.is_some(),
            "气泡图需要尺寸值"
        );
        if let (Some(rows), Some(values)) = (&mut next.data.x_values, series.x) {
            rows.push(values);
        }
        if let (Some(rows), Some(values)) = (&mut next.data.bubble_sizes, series.bubble_size) {
            rows.push(values);
        }
        if let Some(scatter) = &mut next.style.scatter {
            scatter.x_groups.push(next.data.series.len());
            scatter.connect.push(matches!(
                scatter.preset.as_str(),
                "line" | "lineMarker" | "smooth" | "smoothMarker"
            ));
        }
        if let Some(radial) = &mut next.style.radial {
            radial.slice_colors.push(radial.slice_colors[0].clone());
        } else {
            next.style
                .colors
                .push(crate::pptx::chart::default_series_color(
                    next.data.series.len(),
                ));
        }
        if let Some(mut paints) = next.style.radar_colors.last().cloned() {
            paints[next.kind.radar_color_slot()] = next.style.colors.last().cloned();
            next.style.radar_colors.push(paints);
        }
        if let Some(combo) = &mut next.style.combination {
            use document::{ChartLineDash, ChartLineStyle, ChartSeriesGroup, LineDash};
            let index = next.data.series.len();
            let group = series.group.unwrap_or(ChartSeriesGroup::Column);
            if group == ChartSeriesGroup::Column {
                let mut columns: Vec<_> = (0..index)
                    .filter(|&slot| combo.column_index(slot).is_some())
                    .collect();
                columns.push(index);
                combo.set_columns(columns);
            } else {
                if combo.secondary_axis.is_some() && combo.secondary_lines.is_none() {
                    combo.secondary_lines = Some(document::ChartSecondaryLines {
                        indices: (0..index - combo.column_count).collect(),
                        labels: std::mem::take(&mut combo.line_labels),
                    });
                }
                if group == ChartSeriesGroup::SecondaryLine {
                    crate::pptx::chart::style::secondary::edit_line_assignments(
                        combo,
                        index + 1,
                        serde_json::json!({ (index + 1).to_string(): "secondary" }),
                    )?;
                }
            }
            let column = group == ChartSeriesGroup::Column;
            next.style.line_styles.push(ChartLineStyle {
                symbol: if column { "none" } else { "circle" }.into(),
                size: if column { 7 } else { 5 },
                color: None,
                marker_fill: None,
                marker_outline: None,
                smooth: false,
                width: Some(None),
                dash: Some(ChartLineDash::Preset(LineDash::Solid)),
            });
        } else if let Some(last) = next.style.line_styles.last().cloned() {
            next.style.line_styles.push(last);
        }
        next.data.series.push(document::ChartSeries {
            name: series.name,
            values: series.values,
        });
        crate::pptx::chart::validate_data(
            &next.data,
            next.data.categories.len(),
            next.data.series.len(),
        )?;
        self.commit_chart_structure(id, &next, actor)?;
        Ok(number)
    }

    fn commit_chart_structure(
        &mut self,
        id: &str,
        next: &document::Chart,
        actor: &str,
    ) -> Result<()> {
        if !self
            .insertions
            .iter()
            .any(|item| item.chart.is_some() && item.id() == id)
        {
            let (slide, number) = id.rsplit_once('#').context("图表标识无效")?;
            let structure = next.series_structure();
            crate::pptx::chart::validate_edit(
                &self.source,
                self.source_slide(slide),
                number,
                &next.data,
                Some(&structure),
            )?;
            crate::pptx::chart::validate_style(
                &self.source,
                self.source_slide(slide),
                number,
                &next.style,
                Some(&structure),
                None,
            )?;
        }
        let shape = self.shape(id)?;
        let updates = [
            (Field::ChartData, serde_json::json!(next.data).to_string()),
            (Field::ChartStyle, serde_json::json!(next.style).to_string()),
            (
                Field::ChartStructure,
                serde_json::json!(next.series_structure()).to_string(),
            ),
        ];
        let values = updates
            .into_iter()
            .map(|(field, after)| (id.into(), field, field.value(shape).0, after))
            .collect();
        self.apply_values(actor, values)
    }

    pub fn remove_object(&mut self, id: &str, version: u64, actor: &str) -> Result<()> {
        self.require_preserved_imports(Some(id))?;
        let page = id.split_once('#').context("无效的对象标识")?.0;
        self.require_preserved_imports(Some(page))?;
        ensure!(self.rev == version, "草稿已更改，请重新读取");
        let shape = self.shape(id)?;
        ensure!(shape.cell.is_none(), "请按形状或图片定位对象");
        let grouping = shape.placeholder_index().and_then(|index| {
            let (page, _) = id.split_once('#')?;
            let slide = self.deck.slides.iter().find(|slide| slide.id == page)?;
            let blank = slide
                .blank_content(index)
                .filter(|shape| shape.covered_content)?;
            Some(grouping::GroupBatch::for_slot_insertion(
                slide,
                document::object_number(id)?,
                document::object_number(&blank.id)?,
            ))
        });
        let slide = self.deck.slides.iter().find(|slide| slide.id == page).context("对象所在页已经删除")?;
        let values = document::object_number(id)
            .map(|number| slot_connection_edits(slide, number, None))
            .unwrap_or_default();
        if !self.insertions.iter().any(|entry| entry.id() == id) {
            let (page, local_id) = id.split_once('#').context("无效的对象标识")?;
            let spec = self.additions.iter().find(|entry| entry.id == page);
            let source = spec.map_or(page, |entry| entry.template.as_str());
            crate::pptx::check_deleted_object(&self.source, source, local_id)?;
        }
        self.hide_object(id)?;
        self.rev += 1;
        for (line, field, _, after) in &values {
            self.write(line, *field, after.clone());
        }
        self.apply_insertion_order(grouping.as_ref());
        self.history.push(Batch {
            id: self.rev,
            actor: actor.into(),
            undone: false,
            undone_at: None,
            values,
            movement: None,
            deletion: None,
            insertion: None,
            object_removal: Some(id.to_owned()),
            table_layout: vec![],
            grouping,
            notes: vec![],
            show_settings: None,
            print_fields: None,
            animation: None,
            transition: None,
            theme: None,
            layout: None,
            page_size: None,
        });
        Ok(())
    }
    fn restore_media_playback(&self, id: &str, value: &mut String) -> Result<()> {
        let mut playback = document::MediaPlayback::decode(value)?;
        // Drafts from before click-delay editing inherit the delay from their source.
        playback.click_delay_ms = playback
            .click_delay_ms
            .or_else(|| self.shape(id).ok()?.media.as_ref()?.playback.click_delay_ms);
        *value = serde_json::to_value(playback)?.to_string();
        Ok(())
    }

    fn restore_chart_style(&self, id: &str, value: &mut String) -> Result<()> {
        let saved: serde_json::Value = serde_json::from_str(value)?;
        let reload_labels = saved.get("dataLabels").is_none();
        let reload_lines = saved.get("lineStyles").is_none();
        let missing_marker_fills: Vec<_> = saved["lineStyles"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
            .filter_map(|(index, line)| line.get("markerFill").is_none().then_some(index))
            .collect();
        let reload_axes = saved.get("axes").is_none();
        let reload_display_unit = saved["axes"].get("displayUnit").is_none();
        let reload_display_unit_label = saved["axes"].get("displayUnitLabel").is_none();
        let secondary_axis = &saved["combination"]["secondaryAxis"];
        let reload_secondary_label_position =
            secondary_axis.is_object() && secondary_axis.get("valueLabelPosition").is_none();
        let secondary_axes = &secondary_axis["axes"];
        let reload_secondary_category_skip =
            secondary_axes.is_object() && secondary_axes.get("categoryLabelSkip").is_none();
        let font_missing = |axes: &serde_json::Value| {
            ["categoryFont", "valueFont"].map(|field| axes.is_object() && axes.get(field).is_none())
        };
        let [reload_category_font, reload_value_font] = font_missing(&saved["axes"]);
        let [reload_secondary_category_font, reload_secondary_value_font] =
            font_missing(secondary_axes);
        let line_missing = |axes: &serde_json::Value| {
            ["categoryLine", "valueLine"].map(|field| axes.is_object() && axes.get(field).is_none())
        };
        let [reload_category_line, reload_value_line] = line_missing(&saved["axes"]);
        let [reload_category_hidden, reload_value_hidden] =
            ["categoryHidden", "valueHidden"].map(|key| saved["axes"].get(key).is_none());
        let [reload_secondary_category_line, reload_secondary_value_line] =
            line_missing(secondary_axes);
        let reload_secondary_display_unit =
            secondary_axes.is_object() && secondary_axes.get("displayUnit").is_none();
        let reload_secondary_display_unit_label =
            secondary_axes.is_object() && secondary_axes.get("displayUnitLabel").is_none();
        let reload_category_format = saved
            .get("axes")
            .is_some_and(|axes| axes.get("categoryFormat").is_none());
        let reload_category_rotation = saved
            .get("axes")
            .is_some_and(|axes| axes.get("categoryLabelRotation").is_none());
        let reload_category_tick = saved
            .get("axes")
            .is_some_and(|axes| axes.get("categoryTickMark").is_none());
        let reload_value_ticks = saved
            .get("axes")
            .is_some_and(|axes| axes.get("valueTickMarks").is_none());
        let reload_value_labels = saved
            .get("axes")
            .is_some_and(|axes| axes.get("valueLabelsHidden").is_none());
        let reload_category_offset = saved
            .get("axes")
            .is_some_and(|axes| axes.get("categoryLabelOffset").is_none());
        let reload_category_skip = saved
            .get("axes")
            .is_some_and(|axes| axes.get("categoryLabelSkip").is_none());
        let reload_gridlines = saved.get("valueGridlines").is_none();
        let reload_legend_entries = saved.get("hiddenLegendEntries").is_none();
        let reload_legend_overlay = saved.get("legendOverlay").is_none();
        let reload_legend_layout = saved.get("legendLayout").is_none();
        let reload_legend_font = saved.get("legendFont").is_none();
        let reload_title_font = saved.get("titleFont").is_none();
        let reload_title_overlay = saved.get("titleOverlay").is_none();
        let reload_title_layout = saved.get("titleLayout").is_none();
        let reload_title_runs = saved
            .get("titleRuns")
            .and_then(serde_json::Value::as_array)
            .is_none_or(|lines| {
                lines.is_empty()
                    || lines
                        .iter()
                        .filter_map(serde_json::Value::as_array)
                        .flatten()
                        .any(|run| run.get("effects").is_none() || run.get("isField").is_none())
            });
        let reload_title_effects = saved.get("titleEffects").is_none();
        let reload_plot_layout = saved.get("plotLayout").is_none();
        let reload_plot_fill = saved.get("plotFill").is_none();
        let reload_series_fills = saved.get("areaSeriesFills").is_none();
        let reload_bar_point_fills = saved.get("barPointFills").is_none();
        let reload_bar_borders = saved.get("barBorders").is_none();
        let reload_bar_inversion = saved.get("barInverted").is_none();
        let reload_error_bars = saved.get("errorBars").is_none();
        let reload_x_error_bars = saved.get("xErrorBars").is_none();
        let reload_trendlines = saved.get("trendlines").is_none();
        let reload_reference_lines = saved.get("referenceLines").is_none();
        let reload_data_table = saved.get("dataTable").is_none();
        let reload_bar_negative_colors = saved.get("barNegativeColors").is_none();
        let reload_bar_point_inversion = saved.get("barPointInverted").is_none();
        let reload_chart_fill = saved.get("chartFill").is_none();
        let reload_rounded_corners = saved.get("roundedCorners").is_none();
        let reload_chart_border = saved.get("chartBorder").is_none();
        let legacy_plot_fill = saved
            .get("plotFill")
            .is_some_and(serde_json::Value::is_string);
        let reload_plot_border = saved.get("plotBorder").is_none();
        let reload_line_guides = saved.get("lineGuides").is_none();
        let reload_series_lines = saved.get("seriesLines").is_none();
        let reload_point_markers = saved.get("pointMarkers").is_none();
        let reload_up_down_bars = saved.get("upDownBars").is_none();
        let reload_date_scale = saved.get("categoryDateScale").is_none();
        let reload_date_minor = saved
            .get("categoryDateScale")
            .and_then(serde_json::Value::as_object)
            .is_some_and(|date| !date.contains_key("minorTickMark"));
        let reload_date_grids = saved
            .get("categoryDateScale")
            .and_then(serde_json::Value::as_object)
            .is_some_and(|date| !date.contains_key("gridlinesEnabled"));
        let reload_layout = saved
            .get("axisLayout")
            .or_else(|| saved.get("area"))
            .is_none();
        let reload_radial = saved
            .get("radial")
            .is_some_and(|radial| radial.get("explosions").is_none());
        let reload_radial_outlines = saved
            .get("radial")
            .is_some_and(|radial| radial.get("outlines").is_none());
        let reload_radial_fills = saved
            .get("radial")
            .is_some_and(|radial| radial.get("pointFills").is_none());
        let reload_pie_surfaces = saved.get("radial").is_some_and(|radial| {
            radial
                .get("pieProjection")
                .is_some_and(|projection| !projection.is_null())
                && radial.get("pieSurfaces").is_none()
        });
        let reload_overlap = saved.get("overlap").is_none();
        if !reload_category_format
            && !reload_labels
            && !reload_lines
            && missing_marker_fills.is_empty()
            && !reload_axes
            && !reload_category_font
            && !reload_value_font
            && !reload_secondary_category_font
            && !reload_secondary_value_font
            && !reload_category_line
            && !reload_value_line
            && !reload_category_hidden
            && !reload_value_hidden
            && !reload_secondary_category_line
            && !reload_secondary_value_line
            && !reload_display_unit
            && !reload_display_unit_label
            && !reload_secondary_display_unit
            && !reload_secondary_display_unit_label
            && !reload_secondary_label_position
            && !reload_secondary_category_skip
            && !reload_category_rotation
            && !reload_category_tick
            && !reload_value_ticks
            && !reload_value_labels
            && !reload_category_offset
            && !reload_category_skip
            && !reload_radial
            && !reload_radial_outlines
            && !reload_radial_fills
            && !reload_pie_surfaces
            && !reload_overlap
            && !reload_layout
            && !reload_gridlines
            && !reload_legend_entries
            && !reload_legend_overlay
            && !reload_legend_layout
            && !reload_legend_font
            && !reload_title_font
            && !reload_title_overlay
            && !reload_title_layout
            && !reload_title_runs
            && !reload_title_effects
            && !reload_plot_layout
            && !reload_plot_fill
            && !reload_series_fills
            && !reload_bar_point_fills
            && !reload_bar_borders
            && !reload_bar_inversion
            && !reload_error_bars
            && !reload_x_error_bars
            && !reload_trendlines
            && !reload_reference_lines
            && !reload_data_table
            && !reload_bar_negative_colors
            && !reload_bar_point_inversion
            && !reload_chart_fill
            && !reload_rounded_corners
            && !reload_chart_border
            && !legacy_plot_fill
            && !reload_plot_border
            && !reload_line_guides
            && !reload_series_lines
            && !reload_point_markers
            && !reload_up_down_bars
            && !reload_date_scale
            && !reload_date_minor
            && !reload_date_grids
        {
            return Ok(());
        }
        let chart = self
            .shape(id)
            .ok()
            .and_then(|shape| shape.chart.as_ref())
            .or_else(|| {
                self.insertions
                    .iter()
                    .find(|spec| spec.id() == id)
                    .and_then(|spec| spec.chart.as_ref())
                    .map(|chart| &chart.model)
            });
        let mut style: document::ChartStyle = serde_json::from_value(saved)?;
        if let Some(chart) = chart {
            if reload_title_overlay && style.title == chart.style.title {
                style.title_overlay = chart.style.title_overlay;
            }
            if reload_title_layout && style.title == chart.style.title {
                style.title_layout.clone_from(&chart.style.title_layout);
            }
            if reload_error_bars {
                style.error_bars.clone_from(&chart.style.error_bars);
            }
            if reload_x_error_bars {
                style.x_error_bars.clone_from(&chart.style.x_error_bars);
            }
            if reload_trendlines {
                style.trendlines.clone_from(&chart.style.trendlines);
            }
            if reload_reference_lines {
                style
                    .reference_lines
                    .clone_from(&chart.style.reference_lines);
            }
            if reload_data_table {
                style.data_table.clone_from(&chart.style.data_table);
            }
            if reload_bar_inversion {
                style.bar_inverted.clone_from(&chart.style.bar_inverted);
            }
            if reload_bar_negative_colors {
                style
                    .bar_negative_colors
                    .clone_from(&chart.style.bar_negative_colors);
            }
            if reload_bar_point_inversion {
                style
                    .bar_point_inverted
                    .clone_from(&chart.style.bar_point_inverted);
            }
            if reload_bar_borders {
                style.bar_borders.clone_from(&chart.style.bar_borders);
            }
            if reload_bar_point_fills {
                style
                    .bar_point_fills
                    .clone_from(&chart.style.bar_point_fills);
            }
            if reload_overlap {
                style.overlap = chart.style.overlap;
            }
            if reload_category_font {
                style
                    .axes
                    .category_font
                    .clone_from(&chart.style.axes.category_font);
            }
            if reload_value_font {
                style
                    .axes
                    .value_font
                    .clone_from(&chart.style.axes.value_font);
            }
            if reload_category_hidden {
                style.axes.category_hidden = chart.style.axes.category_hidden;
            }
            if reload_value_hidden {
                style.axes.value_hidden = chart.style.axes.value_hidden;
            }
            if reload_category_line {
                style
                    .axes
                    .category_line
                    .clone_from(&chart.style.axes.category_line);
            }
            if reload_value_line {
                style
                    .axes
                    .value_line
                    .clone_from(&chart.style.axes.value_line);
            }
            if reload_display_unit {
                style
                    .axes
                    .display_unit
                    .clone_from(&chart.style.axes.display_unit);
            }
            if reload_display_unit_label {
                style
                    .axes
                    .display_unit_label
                    .clone_from(&chart.style.axes.display_unit_label);
            }
            if (reload_secondary_display_unit
                || reload_secondary_display_unit_label
                || reload_secondary_label_position
                || reload_secondary_category_skip
                || reload_secondary_category_font
                || reload_secondary_value_font
                || reload_secondary_category_line
                || reload_secondary_value_line)
                && let Some(saved_axis) = style
                    .combination
                    .as_mut()
                    .and_then(|combo| combo.secondary_axis.as_mut())
                && let Some(native_axis) = chart
                    .style
                    .combination
                    .as_ref()
                    .and_then(|combo| combo.secondary_axis.as_ref())
            {
                if reload_secondary_label_position {
                    saved_axis
                        .value_label_position
                        .clone_from(&native_axis.value_label_position);
                }
                if reload_secondary_category_skip {
                    saved_axis.axes.category_label_skip = native_axis.axes.category_label_skip;
                }
                if reload_secondary_category_font {
                    saved_axis
                        .axes
                        .category_font
                        .clone_from(&native_axis.axes.category_font);
                }
                if reload_secondary_value_font {
                    saved_axis
                        .axes
                        .value_font
                        .clone_from(&native_axis.axes.value_font);
                }
                if reload_secondary_category_line {
                    saved_axis
                        .axes
                        .category_line
                        .clone_from(&native_axis.axes.category_line);
                }
                if reload_secondary_value_line {
                    saved_axis
                        .axes
                        .value_line
                        .clone_from(&native_axis.axes.value_line);
                }
                if reload_secondary_display_unit {
                    saved_axis
                        .axes
                        .display_unit
                        .clone_from(&native_axis.axes.display_unit);
                }
                if reload_secondary_display_unit_label {
                    saved_axis
                        .axes
                        .display_unit_label
                        .clone_from(&native_axis.axes.display_unit_label);
                }
            }
            if reload_legend_overlay {
                style.legend_overlay = chart.style.legend_overlay;
            }
            if reload_legend_layout {
                style.legend_layout.clone_from(&chart.style.legend_layout);
            }
            if reload_legend_font && style.legend.is_some() {
                style.legend_font.clone_from(&chart.style.legend_font);
            }
            if reload_title_font && !style.title.is_empty() {
                style.title_font.clone_from(&chart.style.title_font);
            }
            if reload_title_effects && !style.title.is_empty() {
                style.title_effects.clone_from(&chart.style.title_effects);
            }
            if reload_category_tick {
                style.axes.category_tick_mark = chart.style.axes.category_tick_mark;
            }
            if reload_value_ticks {
                style.axes.value_tick_marks = chart.style.axes.value_tick_marks;
            }
            if reload_value_labels {
                style.axes.value_labels_hidden = chart.style.axes.value_labels_hidden;
            }
            if reload_category_rotation {
                style.axes.category_label_rotation = chart.style.axes.category_label_rotation;
            }
            if reload_category_offset {
                style.axes.category_label_offset = chart.style.axes.category_label_offset;
            }
            if reload_category_skip {
                style.axes.category_label_skip = chart.style.axes.category_label_skip;
            }
            if reload_plot_layout {
                style.plot_layout.clone_from(&chart.style.plot_layout);
            }
            if reload_plot_fill {
                style.plot_fill.clone_from(&chart.style.plot_fill);
            }
            if reload_series_fills {
                for (index, fill) in &chart.style.series_fills {
                    if style.colors.get(*index) == chart.style.colors.get(*index) {
                        style.series_fills.insert(*index, fill.clone());
                    }
                }
            }
            if reload_chart_fill {
                style.chart_fill.clone_from(&chart.style.chart_fill);
            }
            if reload_rounded_corners {
                style.rounded_corners = chart.style.rounded_corners;
            }
            if reload_chart_border {
                style.chart_border.clone_from(&chart.style.chart_border);
            }
            if reload_plot_border {
                style.plot_border.clone_from(&chart.style.plot_border);
            }
            if reload_line_guides {
                style.line_guides.clone_from(&chart.style.line_guides);
            }
            if reload_series_lines {
                style.series_lines.clone_from(&chart.style.series_lines);
            }
            if reload_point_markers {
                style.point_markers.clone_from(&chart.style.point_markers);
            }
            if reload_up_down_bars {
                style.up_down_bars.clone_from(&chart.style.up_down_bars);
            }
            if reload_date_scale {
                style
                    .category_date_scale
                    .clone_from(&chart.style.category_date_scale);
            } else if let (Some(draft), Some(source)) = (
                &mut style.category_date_scale,
                &chart.style.category_date_scale,
            ) {
                if reload_date_minor {
                    draft.minor_unit = source.minor_unit;
                    draft.minor_time_unit = source.minor_time_unit;
                    draft.minor_tick_mark = source.minor_tick_mark;
                }
                if reload_date_grids {
                    draft.gridlines_enabled = source.gridlines_enabled;
                    draft.gridlines.clone_from(&source.gridlines);
                }
            }
            if reload_legend_entries && style.legend.is_some() {
                style
                    .hidden_legend_entries
                    .clone_from(&chart.style.hidden_legend_entries);
            }
            if reload_gridlines {
                for (index, enabled) in [style.gridlines, style.minor_gridlines]
                    .into_iter()
                    .enumerate()
                {
                    if enabled {
                        style.value_gridlines[index]
                            .clone_from(&chart.style.value_gridlines[index]);
                    }
                }
            }
            if reload_axes {
                style.axes = chart.style.axes.clone();
            } else if reload_category_format {
                style
                    .axes
                    .category_format
                    .clone_from(&chart.style.axes.category_format);
            }
            if reload_layout {
                style.axis_layout = chart
                    .style
                    .axis_layout
                    .clone()
                    .or_else(|| document::ChartAxisLayout::for_kind(chart.kind));
            }
            if reload_labels {
                style.data_labels = chart.style.data_labels.clone();
            }
            if reload_radial_outlines
                && let (Some(saved), Some(source)) = (&mut style.radial, &chart.style.radial)
            {
                saved.outlines.clone_from(&source.outlines);
            }
            if reload_radial_fills
                && let (Some(saved), Some(source)) = (&mut style.radial, &chart.style.radial)
            {
                saved.point_fills.clone_from(&source.point_fills);
                for (ring, fills) in saved.point_fills.iter().enumerate() {
                    for &point in fills.points.keys() {
                        saved.slice_colors[ring][point]
                            .clone_from(&source.slice_colors[ring][point]);
                    }
                }
            }
            if reload_pie_surfaces
                && let (Some(saved), Some(source)) = (&mut style.radial, &chart.style.radial)
            {
                saved.pie_surfaces.clone_from(&source.pie_surfaces);
            }
            if reload_radial
                && let (Some(saved), Some(source)) = (&mut style.radial, &chart.style.radial)
            {
                saved.explosions.clone_from(&source.explosions);
                let saved = &mut style.data_labels;
                let source = &chart.style.data_labels;
                saved.chart.leader_lines = source.chart.leader_lines;
                saved
                    .chart
                    .leader_stroke
                    .clone_from(&source.chart.leader_stroke);
                for (series, source) in &source.series {
                    if source.leader_lines.is_some() || source.leader_stroke.is_some() {
                        let group = saved.series.entry(*series).or_default();
                        group.leader_lines = source.leader_lines;
                        group.leader_stroke.clone_from(&source.leader_stroke);
                    }
                }
            }
            if reload_lines && chart.kind.uses_series_stroke() {
                style.line_styles = chart.style.line_styles.clone();
                // 旧草稿中，与系列同色的显式标记会随系列颜色改变。
                for (index, line) in style.line_styles.iter_mut().enumerate() {
                    if line.marker_fill.is_none()
                        && line.color.as_ref() == chart.style.colors.get(index)
                    {
                        line.color = style.colors.get(index).cloned();
                    }
                }
            } else {
                for index in missing_marker_fills {
                    if let Some(original) = chart.style.line_styles.get(index)
                        && let Some(line) = style.line_styles.get_mut(index)
                        && line.color == original.color
                    {
                        line.marker_fill.clone_from(&original.marker_fill);
                    }
                }
            }
            if reload_title_runs && !chart.style.title_runs.is_empty() && !style.title.is_empty() {
                if style.title == chart.style.title
                    && style.title_font == chart.style.title_font
                    && style.title_effects == chart.style.title_effects
                {
                    style.title_runs.clone_from(&chart.style.title_runs);
                } else if !self
                    .insertions
                    .iter()
                    .any(|entry| entry.chart.is_some() && entry.id() == id)
                {
                    let (slide, number) = id.rsplit_once('#').context("图表标识无效")?;
                    crate::pptx::chart::validate_style(
                        &self.source,
                        self.source_slide(slide),
                        number,
                        &style,
                        (chart.series_version > 0)
                            .then(|| chart.series_structure())
                            .as_ref(),
                        chart.kind.is_hierarchical().then_some(&chart.data),
                    )?
                    .apply(&mut style);
                }
            }
        }
        *value = serde_json::json!(style).to_string();
        Ok(())
    }

    fn register_object(
        &mut self,
        mut spec: InsertedObject,
        version: u64,
        history: &[Batch],
    ) -> Result<()> {
        if let Some(chart) = &mut spec.chart {
            chart.model.initialize_line_styles();
            if chart.model.style.axis_layout.is_none() {
                chart.model.style.axis_layout =
                    document::ChartAxisLayout::for_kind(chart.model.kind);
            }
        }
        let mut shape = self.inserted_model(&spec, version, history)?;
        if let Some(slot) = spec
            .placeholder
            .as_mut()
            .and_then(|slot| slot.picture.as_mut())
            && slot.crop.is_none()
        {
            let ratio = (spec.bounds[2] / spec.bounds[3]) / (shape.w / shape.h);
            let horizontal = ((1. - (1. / ratio).min(1.)) * 50_000.).round() as i32;
            let vertical = ((1. - ratio.min(1.)) * 50_000.).round() as i32;
            let crop = [
                horizontal.min(49_999),
                vertical.min(49_999),
                horizontal.min(49_999),
                vertical.min(49_999),
            ];
            slot.crop = Some(crop);
            shape.picture.as_mut().context("缺少占位符图片")?.crop = crop;
        }
        ensure!(
            !contains_object(&self.source_values, &shape.id),
            "新增对象 ID 重复"
        );
        let slide = self
            .deck
            .slides
            .iter_mut()
            .find(|slide| slide.id == spec.slide)
            .context("新增对象所在页不存在")?;
        for field in shape.fields() {
            self.source_values
                .insert(field.key(&shape.id), field.value(&shape).0);
        }
        if !spec.hidden {
            slide.shapes.push(shape);
        }
        self.insertions.push(spec);
        Ok(())
    }
    fn inserted_model(
        &self,
        spec: &InsertedObject,
        version: u64,
        history: &[Batch],
    ) -> Result<Shape> {
        if let Some(placeholder) = &spec.placeholder
            && spec.chart.is_none()
        {
            let template_source = self.staged_placeholder_source(placeholder, history)?;
            let mut shape = crate::pptx::inserted_placeholder_shape(
                template_source.as_deref().unwrap_or(&self.source),
                self.source_slide(&spec.slide),
                spec,
                version,
            )?;
            if let Some(index) = self
                .deck
                .slides
                .iter()
                .position(|slide| slide.id == spec.slide)
            {
                shape.refresh_slide_number(&self.deck.slide_number(index), version);
            }
            shape.refresh_dates(&self.date_clock);
            Ok(shape)
        } else if spec.image.is_none() && spec.geometry.is_none() && spec.chart.is_none() {
            crate::pptx::inserted_textbox(
                &self.source,
                self.source_slide(&spec.slide),
                spec,
                version,
            )
        } else {
            Ok(spec.model(version))
        }
    }

    pub fn insert_placeholder(
        &mut self,
        page: usize,
        version: u64,
        request: PlaceholderRequest,
        actor: &str,
    ) -> Result<String> {
        self.validate_insertion(version, None)?;
        let slide = self.deck.slides.get(page).context("页号越界")?;
        ensure!(
            request
                .layout_version
                .is_none_or(|version| version == slide.layout_version),
            "幻灯片版式已更改，请重新读取"
        );
        let selector = request.selector.trim().to_ascii_lowercase();
        let index = selector.parse::<u32>().ok();
        let (layout, slot) = self.with_display_deck(|deck| -> Result<_> {
            let layout = deck
                .layouts
                .iter()
                .find(|layout| Some(&layout.id) == slide.layout.as_ref())
                .context("当前幻灯片没有可用版式")?;
            let mut slots = layout.text_slots.iter().filter(|slot| {
                index.map_or_else(
                    || {
                        slot.kind.eq_ignore_ascii_case(&selector)
                            || matches!(
                                (selector.as_str(), slot.kind.as_str()),
                                ("title", "ctrTitle")
                                    | ("body" | "object", "obj")
                                    | ("date", "dt")
                                    | ("footer", "ftr")
                                    | ("slidenumber", "sldNum")
                            )
                    },
                    |index| slot.index == index,
                )
            });
            let slot = slots.next().context("当前版式没有对应的文本占位符槽位")?;
            ensure!(slots.next().is_none(), "存在同类占位符，请指定原生编号");
            Ok((layout.id.clone(), slot.clone()))
        })??;
        ensure!(!slide.has_placeholder(slot.index), "此占位符槽位已使用");
        let mut text = request.text.replace("\r\n", "\n").replace('\r', "\n");
        ensure!(
            slot.kind != "sldNum" || text.is_empty(),
            "幻灯片页码会按位置自动更新"
        );
        ensure!(
            request.date_format.is_some() || request.date_language.is_none(),
            "日期语言需要与自动日期格式一起设置"
        );
        let date = if let Some(format) = request.date_format {
            ensure!(
                slot.kind == "dt" && text.is_empty(),
                "自动格式只用于日期占位符，且不能同时指定固定文字"
            );
            let (date, value) = self.automatic_date(format, request.date_language.as_deref())?;
            text = value;
            Some(date)
        } else {
            None
        };
        ensure!(
            text.len() <= 4096
                && text
                    .chars()
                    .all(|ch| ch == '\n' || (ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}'))),
            "占位符文字无效或超过 4096 字节"
        );
        let name = request
            .name
            .map(|name| name.trim().to_owned())
            .filter(|name| !name.is_empty());
        ensure!(
            name.as_ref().is_none_or(|name| name.len() <= 255
                && name
                    .chars()
                    .all(|ch| !ch.is_control() && !matches!(ch, '\u{fffe}' | '\u{ffff}'))),
            "占位符名称无效或过长"
        );
        let placeholder = document::InsertedPlaceholder {
            layout,
            slot,
            name,
            picture: None,
            date,
        };
        self.insert_object(
            page,
            version,
            actor,
            ObjectContent::Placeholder(placeholder, text),
            None,
        )
    }

    fn automatic_date(
        &self,
        format: u8,
        language: Option<&str>,
    ) -> Result<(crate::date_field::DateField, String)> {
        ensure!(
            crate::date_field::DateField::FORMATS.contains(&format),
            "日期格式应为 1 到 21"
        );
        let language = language
            .filter(|language| !language.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(crate::date_field::DateClock::locale);
        ensure!(
            language.len() <= 85
                && language
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-'),
            "日期语言应为有效语言标记"
        );
        let field = crate::date_field::DateField { format, language };
        let text = self
            .date_clock
            .render(&field)
            .context("此语言和日期格式暂不可预览")?;
        Ok((field, text))
    }

    pub(crate) fn date_settings(&self, id: &str) -> Result<serde_json::Value> {
        let shape = self.shape(id)?;
        let paragraph = date_paragraph(shape)?;
        let date = paragraph.runs[0].date();
        Ok(serde_json::json!({
            "format": date.map(|field| field.format),
            "language": date.map(|field| field.language.as_str()),
            "text": shape.text,
            "version": shape.version,
        }))
    }

    pub(crate) fn set_date(
        &mut self,
        id: &str,
        version: u64,
        format: Option<u8>,
        language: Option<&str>,
        text: &str,
        actor: &str,
    ) -> Result<()> {
        let shape = self.shape(id)?;
        ensure!(shape.version == version, "日期内容已改变，请重新读取");
        let mut paragraph = date_paragraph(shape)?;
        let run = &mut paragraph.runs[0];
        if let Some(format) = format {
            ensure!(text.is_empty(), "自动日期不能同时指定固定文字");
            let language = language.or_else(|| run.date().map(|old| old.language.as_str()));
            if run.date().is_some_and(|old| {
                old.format == format
                    && language.is_some_and(|next| old.language.eq_ignore_ascii_case(next))
            }) {
                return Ok(());
            }
            let (field, cache) = self.automatic_date(format, language)?;
            let field_id = match &run.date_override {
                Some(document::DateOverride::Automatic { id, .. }) => *id,
                _ => *uuid::Uuid::new_v4().as_bytes(),
            };
            run.text.clone_from(&cache);
            run.editable = false;
            run.date_override = Some(document::DateOverride::Automatic {
                field,
                cache,
                id: field_id,
            });
        } else {
            ensure!(language.is_none(), "固定日期不需要指定格式语言");
            ensure!(
                text.len() <= 4096
                    && text
                        .chars()
                        .all(|ch| ch >= ' ' && !matches!(ch, '\u{fffe}' | '\u{ffff}')),
                "日期文字须为不超过 4096 字节的单行文字"
            );
            if run.editable && text == shape.text {
                return Ok(());
            }
            run.text = text.into();
            run.editable = true;
            run.date_override = Some(document::DateOverride::Fixed);
        }
        let before = shape.text_flow().encode();
        let after = TextFlow {
            active: true,
            plain_text: None,
            paragraphs: vec![paragraph],
        }
        .encode();
        self.apply_values(actor, vec![(id.into(), Field::TextFlow, before, after)])
    }
    pub fn insert_text_box(
        &mut self,
        page: usize,
        version: u64,
        placement: Option<StackOrder>,
        text: String,
        actor: &str,
    ) -> Result<String> {
        self.insert_text_box_with_frame(page, version, placement, text, ([None; 4], false), actor)
    }

    pub(crate) fn insert_text_box_with_frame(
        &mut self,
        page: usize,
        version: u64,
        placement: Option<StackOrder>,
        text: String,
        (frame, vertical): ([Option<f64>; 4], bool),
        actor: &str,
    ) -> Result<String> {
        let text = text.replace("\r\n", "\n");
        ensure!(
            text.chars()
                .all(|c| matches!(c, '\n' | '\t')
                    || (c >= ' ' && c != '\u{fffe}' && c != '\u{ffff}'))
                && text.len() <= 4096,
            "请输入不超过 4096 字节的文字"
        );
        ensure!(
            frame
                .iter()
                .flatten()
                .all(|value| value.is_finite() && value.abs() < 1e8)
                && frame[2..]
                    .iter()
                    .flatten()
                    .all(|value| *value >= 1. / 9525.),
            "文本框位置或大小无效"
        );
        self.insert_object(
            page,
            version,
            actor,
            ObjectContent::Text(text, frame, vertical),
            placement,
        )
    }
    pub fn insert_shape(
        &mut self,
        page: usize,
        version: u64,
        placement: Option<StackOrder>,
        mut geometry: InsertGeometry,
        actor: &str,
    ) -> Result<String> {
        ensure!(
            geometry.kind != document::GeometryKind::Custom,
            "新建自定义形状需要原生路径"
        );
        ensure!(
            geometry.kind.is_connector()
                || (geometry.arrows.is_none() && geometry.connections == [None; 2]),
            "绑定和箭头需要连线"
        );
        if let Some(fill) = &mut geometry.fill {
            ensure!(!geometry.kind.is_connector(), "连线没有填充");
            fill.normalize()?;
        }
        if let Some(points) = geometry.drag {
            let normalized = serde_json::from_str(&normalized_endpoints(points, 0.)?)?;
            let bounds = document::line_bounds(normalized);
            ensure!(geometry.kind.is_connector() || (bounds[2] > 0. && bounds[3] > 0.), "形状需要宽度和高度");
            geometry.drag = Some(normalized);
        }
        self.insert_object(
            page,
            version,
            actor,
            ObjectContent::Geometry(geometry),
            placement,
        )
    }
    pub(crate) fn insert_freeform(
        &mut self,
        page: usize,
        version: u64,
        placement: Option<StackOrder>,
        path: crate::pptx::FreeformPath,
        actor: &str,
    ) -> Result<String> {
        self.insert_object(
            page,
            version,
            actor,
            ObjectContent::Freeform(path),
            placement,
        )
    }
    pub fn insert_picture(
        &mut self,
        page: usize,
        version: u64,
        placement: Option<StackOrder>,
        data: Vec<u8>,
        actor: &str,
    ) -> Result<String> {
        self.insert_picture_with_slot(page, version, placement, None, data, actor)
    }

    pub fn fill_picture_slot(
        &mut self,
        page: usize,
        version: u64,
        request: PictureSlotRequest,
        data: Vec<u8>,
        actor: &str,
    ) -> Result<String> {
        self.validate_insertion(version, None)?;
        let (slide, layout, slot) =
            self.graphic_slot(page, "pic", &request.selector, request.layout_version)?;
        let frame = if let Some(blank) = slide.blank_content(slot.index) {
            blank
                .placeholder
                .as_ref()
                .and_then(|placeholder| placeholder.frame)
        } else if slide.graphic_slot_sources.contains_key(&slot.index) {
            crate::pptx::picture_slot_frame(&self.source, self.source_slide(&slide.id), slot.index)?
        } else {
            None
        };
        let name = request
            .name
            .map(|name| name.trim().to_owned())
            .filter(|name| !name.is_empty());
        ensure!(
            name.as_ref().is_none_or(|name| name.len() <= 255
                && name
                    .chars()
                    .all(|ch| !ch.is_control() && !matches!(ch, '\u{fffe}' | '\u{ffff}'))),
            "占位符名称无效或过长"
        );
        let placeholder = document::InsertedPlaceholder {
            layout,
            slot,
            name,
            picture: Some(document::InsertedPictureSlot { crop: None, frame }),
            date: None,
        };
        self.insert_picture_with_slot(page, version, None, Some(placeholder), data, actor)
    }

    fn insert_picture_with_slot(
        &mut self,
        page: usize,
        version: u64,
        placement: Option<StackOrder>,
        mut slot: Option<document::InsertedPlaceholder>,
        data: Vec<u8>,
        actor: &str,
    ) -> Result<String> {
        let (format, dimensions) = crate::pptx::inspect_upload(&data)?;
        let dimensions = if format == document::ImageFormat::Bmp
            || slot.as_ref().is_some_and(|slot| slot.slot.kind == "obj")
        {
            crate::pptx::physical_picture_size(format, &data, dimensions)
        } else {
            dimensions
        };
        if let Some(slot) = slot.as_mut().filter(|slot| slot.slot.kind == "obj") {
            let slide = self.deck.slides.get(page).context("页号越界")?;
            let layout = self
                .deck
                .layouts
                .iter()
                .find(|layout| layout.id == slot.layout)
                .context("找不到通用内容槽位的版式")?;
            let [x, y, w, h] = self.graphic_slot_bounds(slide, &layout.id, slot.slot.index)?;
            let [width, height] = dimensions;
            let scale = (w / width).min(h / height).min(1.);
            let [width, height] = [width * scale, height * scale];
            let picture = slot.picture.as_mut().context("缺少占位符图片配置")?;
            let units = |value: f64| (value * document::EMU_PER_PIXEL).round() as i64;
            picture.frame = Some(document::PlaceholderFrame {
                origin: Some([units(x + (w - width) / 2.), units(y + (h - height) / 2.)]),
                extent: Some([units(width).max(1), units(height).max(1)]),
                ..picture.frame.unwrap_or_default()
            });
            picture.crop = Some([0; 4]);
        }
        let digest = fingerprint(&data);
        let image = InsertedImage {
            digest: digest.clone(),
            format,
        };
        let id = self.insert_object(
            page,
            version,
            actor,
            ObjectContent::Picture(image, dimensions, slot),
            placement,
        )?;
        self.images.entry(digest).or_insert(data);
        Ok(id)
    }
    pub fn insert_chart(
        &mut self,
        page: usize,
        version: u64,
        placement: Option<StackOrder>,
        request: crate::pptx::chart::ChartRequest,
        actor: &str,
    ) -> Result<String> {
        let mut frame = request.frame;
        let placeholder = if let Some(selector) = request.placeholder.as_deref() {
            ensure!(placement.is_none(), "占位符图表沿用槽位的叠放顺序");
            self.validate_insertion(version, None)?;
            let version = request
                .layout_version
                .context("缺少版式版本 --layout-version")?;
            let (slide, layout, slot) = self.graphic_slot(page, "chart", selector, version)?;
            let bounds = self.graphic_slot_bounds(slide, &layout, slot.index)?;
            for (value, default) in frame.iter_mut().zip(bounds) {
                value.get_or_insert(default);
            }
            Some(document::InsertedPlaceholder {
                layout,
                slot,
                name: request.name.clone(),
                picture: None,
                date: None,
            })
        } else {
            None
        };
        let mut chart = request.model()?;
        if let Some(color) = self
            .deck
            .slides
            .get(page)
            .and_then(|slide| slide.theme.as_ref())
            .and_then(|theme| self.deck.themes.get(theme))
            .and_then(|theme| theme.colors.get("dk1"))
        {
            chart.model.default_axis_color = Some(color.clone());
        }
        self.insert_object(
            page,
            version,
            actor,
            ObjectContent::Chart(chart, frame, placeholder),
            placement,
        )
    }

    fn graphic_slot(
        &self,
        page: usize,
        kind: &str,
        selector: &str,
        layout_version: u64,
    ) -> Result<(&Slide, String, document::LayoutTextSlot)> {
        let slide = self.deck.slides.get(page).context("页号越界")?;
        ensure!(
            layout_version == slide.layout_version,
            "幻灯片版式已更改，请重新读取"
        );
        let selector = selector.trim();
        let number = selector.parse::<u32>().ok();
        let matches_contents = matches!(
            selector.to_ascii_lowercase().as_str(),
            "obj" | "object" | "content"
        );
        let (layout, slot) = self.with_display_deck(|deck| -> Result<_> {
            let layout = deck
                .layouts
                .iter()
                .find(|layout| Some(&layout.id) == slide.layout.as_ref())
                .context("当前幻灯片没有可用版式")?;
            let (dedicated, alias) = match kind {
                "pic" => (&layout.picture_slots, "picture"),
                "tbl" => (&layout.table_slots, "table"),
                "chart" => (&layout.chart_slots, "chart"),
                _ => anyhow::bail!("未知的图形占位符类型"),
            };
            let matches_role =
                selector.eq_ignore_ascii_case(kind) || selector.eq_ignore_ascii_case(alias);
            let mut slots = dedicated
                .iter()
                .filter(|slot| matches_role || number == Some(slot.index))
                .chain(layout.text_slots.iter().filter(|slot| {
                    slot.kind == "obj"
                        && (matches_contents
                            || (matches_role && dedicated.is_empty())
                            || number == Some(slot.index))
                }));
            let slot = slots.next().context("当前版式没有对应的图形占位符槽位")?;
            ensure!(slots.next().is_none(), "存在多个同类槽位，请指定原生编号");
            Ok((layout.id.clone(), slot.clone()))
        })??;
        ensure!(
            slide.can_fill_graphic_slot(slot.index),
            "此占位符槽位已使用"
        );
        Ok((slide, layout, slot))
    }

    fn graphic_slot_bounds(&self, slide: &Slide, layout: &str, index: u32) -> Result<[f64; 4]> {
        if slide.blank_content(index).is_some() {
            return self
                .with_display_deck(|deck| {
                    deck.slides
                        .iter()
                        .find(|page| page.id == slide.id)
                        .and_then(|page| page.blank_content(index))
                        .map(|shape| [shape.x, shape.y, shape.w, shape.h])
                })?
                .context("找不到通用内容槽位的位置");
        }
        let staged = crate::pptx::layout::apply_appearances(
            &self.source,
            self.template_updates(),
            &self.images,
        )?;
        crate::pptx::graphic_slot_bounds(
            staged.as_deref().unwrap_or(&self.source),
            self.source_slide(&slide.id),
            layout,
            index,
            slide.graphic_slot_sources.contains_key(&index),
        )
    }

    pub fn insert_media(
        &mut self,
        page: usize,
        version: u64,
        placement: Option<StackOrder>,
        request: MediaInsertion,
        actor: &str,
    ) -> Result<String> {
        let info = crate::pptx::inspect_media_upload(request.format, &request.data)?;
        if let Some(name) = &request.name {
            ensure!(
                !name.trim().is_empty()
                    && name.len() <= 512
                    && name
                        .chars()
                        .all(|c| c >= ' ' && c != '\u{fffe}' && c != '\u{ffff}'),
                "媒体名称须为不超过 512 字节的单行文字"
            );
        }
        let poster = request
            .poster
            .unwrap_or_else(|| crate::pptx::DEFAULT_MEDIA_POSTER.to_vec());
        let (poster_format, _) = crate::pptx::inspect_upload(&poster)?;
        let poster_digest = fingerprint(&poster);
        let digest = fingerprint(&request.data);
        let id = self.insert_object(
            page,
            version,
            actor,
            ObjectContent::Media(
                InsertedMedia {
                    digest: digest.clone(),
                    format: request.format,
                    name: request.name,
                    duration_ms: info.duration_ms,
                },
                InsertedImage {
                    digest: poster_digest.clone(),
                    format: poster_format,
                },
                info.dimensions,
                request.frame,
            ),
            placement,
        )?;
        self.images.entry(poster_digest).or_insert(poster);
        self.media_assets
            .entry(digest)
            .or_insert_with(|| Arc::new(request.data));
        Ok(id)
    }

    fn restore_bullet_images(&mut self, checkpoint: &Path, flow: &str) -> Result<()> {
        let flow: TextFlow = serde_json::from_str(flow)?;
        for marker in flow
            .paragraphs
            .into_iter()
            .filter_map(|paragraph| paragraph.marker_image_override)
        {
            self.restore_image_asset(checkpoint, &marker.image)?;
            self.bullet_assets.insert(marker.relation_id(), marker);
        }
        Ok(())
    }

    fn restore_image_asset(&mut self, checkpoint: &Path, image: &InsertedImage) -> Result<()> {
        ensure!(
            image.digest.len() == 64 && image.digest.bytes().all(|b| b.is_ascii_hexdigit()),
            "草稿图片摘要无效"
        );
        if !self.images.contains_key(&image.digest) {
            let bytes = fs::read(checkpoint.with_extension(format!("{}.image", image.digest)))
                .context("缺少草稿图片文件")?;
            let (format, _) = crate::pptx::inspect_upload(&bytes)?;
            ensure!(
                format == image.format && fingerprint(&bytes) == image.digest,
                "草稿图片文件已改变"
            );
            self.images.insert(image.digest.clone(), bytes);
        }
        Ok(())
    }

    fn restore_media_asset(&mut self, checkpoint: &Path, part: &str) -> Result<()> {
        let (format, digest) = MediaFormat::from_part(part).context("草稿媒体摘要无效")?;
        if !self.media_assets.contains_key(digest) {
            let bytes = fs::read(checkpoint.with_extension(format!("{digest}.media")))
                .context("缺少草稿媒体文件")?;
            crate::pptx::inspect_media_upload(format, &bytes)?;
            ensure!(fingerprint(&bytes) == digest, "草稿媒体文件已改变");
            self.media_assets.insert(digest.to_owned(), Arc::new(bytes));
        }
        Ok(())
    }

    fn restore_media_source(&mut self, checkpoint: &Path, object: &str, part: &str) -> Result<()> {
        if self
            .source_values
            .get(&Field::MediaSource.key(object))
            .is_none_or(|base| base != part)
        {
            self.restore_media_asset(checkpoint, part)?;
        }
        Ok(())
    }

    pub fn replace_media(
        &mut self,
        id: &str,
        version: u64,
        format: MediaFormat,
        data: Vec<u8>,
        actor: &str,
    ) -> Result<()> {
        let shape = self.shape(id)?;
        ensure!(
            shape.editable && editable_value(shape, Field::MediaSource),
            "此对象没有可替换的内嵌媒体"
        );
        let clip = shape.media.as_ref().expect("已校验媒体");
        ensure!(clip.version == version, "媒体已更改，请重新读取版本");
        ensure!(clip.kind == format.kind(), "应替换为同一类型的音频或视频");
        crate::pptx::inspect_media_upload(format, &data)?;
        let digest = fingerprint(&data);
        let part = format.part(&digest);
        let original = clip.part.clone().expect("已校验内嵌媒体");
        if original == part {
            return Ok(());
        }
        let mut next = clip.playback.clone();
        next.trim_start_ms = 0;
        next.trim_from_end_ms = 0;
        let mut changes = vec![(id.into(), Field::MediaSource, original, part)];
        if next != clip.playback {
            changes.push((
                id.into(),
                Field::MediaPlayback,
                Field::MediaPlayback.value(shape).0,
                serde_json::json!(next).to_string(),
            ));
        }
        self.apply_values(actor, changes)?;
        self.media_assets
            .entry(digest)
            .or_insert_with(|| Arc::new(data));
        Ok(())
    }

    fn insert_object(
        &mut self,
        page: usize,
        version: u64,
        actor: &str,
        content: ObjectContent,
        placement: Option<StackOrder>,
    ) -> Result<String> {
        let mut freeform = None;
        let mut vertical_text = false;
        let (text, image, style, chart, media, frame, placeholder) = match content {
            ObjectContent::Placeholder(slot, text) => {
                (text, None, None, None, None, [None; 4], Some(slot))
            }
            ObjectContent::Text(text, frame, vertical) => {
                vertical_text = vertical;
                (text, None, None, None, None, frame, None)
            }
            ObjectContent::Picture(image, size, slot) => (
                String::new(),
                Some((image, size)),
                None,
                None,
                None,
                [None; 4],
                slot,
            ),
            ObjectContent::Geometry(style) => {
                let frame = style.drag.map_or([None; 4], |points| document::line_bounds(points).map(Some));
                (String::new(), None, Some(style), None, None, frame, None)
            }
            ObjectContent::Freeform(path) => {
                let frame = path.bounds([self.deck.width, self.deck.height])?.map(Some);
                freeform = Some(path);
                (String::new(), None, None, None, None, frame, None)
            }
            ObjectContent::Chart(chart, frame, slot) => {
                (String::new(), None, None, Some(chart), None, frame, slot)
            }
            ObjectContent::Media(media, poster, size, frame) => (
                String::new(),
                Some((poster, size)),
                None,
                None,
                Some(media),
                frame,
                None,
            ),
        };
        let geometry = if freeform.is_some() {
            Some(GeometryKind::Custom)
        } else {
            style.as_ref().map(|style| style.kind)
        };
        let connections = style
            .as_ref()
            .map(|style| style.connections)
            .unwrap_or_default();
        self.validate_insertion(version, placement)?;
        let slide = self.deck.slides.get(page).context("页号越界")?;
        self.require_preserved_imports(Some(&slide.id))?;
        let prefix = format!("{}#", slide.id);
        let hidden = self
            .removed_objects
            .values()
            .filter(|s| s.id.starts_with(&prefix));
        let mut number = self
            .reserved_structure_number(slide)
            .max(self.reserved_table_number(&slide.id));
        for id in slide
            .objects()
            .chain(hidden.clone())
            .map(|s| s.id.as_str())
            .chain(slide.tables.iter().map(|t| t.id.as_str()))
        {
            if let Some(value) = id
                .split_once('#')
                .and_then(|(_, suffix)| suffix.split('/').next())
                .and_then(|n| n.parse::<u32>().ok())
            {
                number = number.max(value);
            }
        }
        let mut layer = slide
            .objects()
            .chain(hidden)
            .map(|s| s.layer)
            .max()
            .unwrap_or(1);
        let mut visible = 0;
        for box_entry in self.insertions.iter().filter(|b| b.slide == slide.id) {
            number = number.max(box_entry.number);
            layer = layer.max(box_entry.layer);
            visible += usize::from(
                !box_entry.hidden
                    && box_entry.placeholder.is_none()
                    && box_entry.image.is_none()
                    && box_entry.chart.is_some() == chart.is_some()
                    && box_entry.geometry.is_some() == geometry.is_some(),
            );
        }
        let (image, bounds) = if let Some((image, [w, h])) = image {
            let scale = (self.deck.width * 0.65 / w)
                .min(self.deck.height * 0.65 / h)
                .min(1.);
            let (w, h) = match (frame[2], frame[3]) {
                (None, None) => (w * scale, h * scale),
                (Some(width), None) => (width, width * h / w),
                (None, Some(height)) => (height * w / h, height),
                (Some(width), Some(height)) => (width, height),
            };
            (
                Some(image),
                [
                    frame[0].unwrap_or((self.deck.width - w) / 2.),
                    frame[1].unwrap_or((self.deck.height - h) / 2.),
                    w,
                    h,
                ],
            )
        } else if chart.is_some() {
            let offset = (visible % 5) as f64 * 0.025;
            let defaults = [
                self.deck.width * (0.15 + offset),
                self.deck.height * (0.18 + offset),
                self.deck.width * 0.7,
                self.deck.height * 0.6,
            ];
            (
                None,
                std::array::from_fn(|axis| frame[axis].unwrap_or(defaults[axis])),
            )
        } else if geometry.is_some() {
            let size = self.deck.width.min(self.deck.height) * 0.25;
            let offset = (visible % 5) as f64 * size * 0.15;
            (
                None,
                [
                    frame[0].unwrap_or((self.deck.width - size) / 2. + offset),
                    frame[1].unwrap_or((self.deck.height - size) / 2. + offset),
                    frame[2].unwrap_or(size),
                    frame[3].unwrap_or(size),
                ],
            )
        } else {
            let defaults = [
                self.deck.width * 0.12,
                self.deck.height * (0.16 + 0.13 * (visible % 6) as f64),
                self.deck.width * 0.45,
                self.deck.height * 0.10,
            ];
            (
                None,
                std::array::from_fn(|axis| frame[axis].unwrap_or(defaults[axis])),
            )
        };
        let precision = 9525.;
        let mut bounds = bounds.map(|value| (value * precision).round() / precision);
        if chart.is_some() || media.is_some() {
            ensure!(
                bounds
                    .iter()
                    .all(|value| value.is_finite() && value.abs() < 1e8)
                    && bounds[2] > 0.
                    && bounds[3] > 0.,
                "对象位置或大小无效"
            );
        }
        let mut endpoints = geometry.is_some_and(GeometryKind::is_connector).then(|| {
            style.as_ref().and_then(|style| style.drag).unwrap_or([
                bounds[0], bounds[1], bounds[0] + bounds[2], bounds[1] + bounds[3],
            ])
        });
        if let Some(points) = &mut endpoints
            && connections.iter().any(Option::is_some)
        {
            for (end, connection) in connections.into_iter().enumerate() {
                let Some(Connection { target, site }) = connection else {
                    continue;
                };
                let frame = slide.grouping.placement(target)?;
                let target = slide
                    .connection_targets()
                    .find(|shape| document::object_number(shape.id()) == Some(target))
                    .context("找不到本页的连接对象")?;
                let point = target
                    .projected_site(site, target.bounds(), None, frame)
                    .context("此对象不支持指定连接点")?;
                points[end * 2..end * 2 + 2].copy_from_slice(&point);
            }
            *points = serde_json::from_str(&normalized_endpoints(*points, 0.)?)?;
            bounds = document::line_bounds(*points);
        }
        let mut geometry = geometry;
        let mut connector_route = None;
        if geometry == Some(GeometryKind::Elbow3) && connections.iter().any(Option::is_some)
            && let Some(points) = &mut endpoints
        {
            if let Some(route) = routing::plan(slide, points, connections, GeometryKind::Elbow3, true, &BTreeMap::new()) {
                if route.len() == 3 {
                    geometry = Some(GeometryKind::Elbow5);
                }
                bounds = document::line_bounds(*points);
                connector_route = Some(route);
            }
        }
        let spec = InsertedObject {
            connector_route,
            slide: slide.id.clone(),
            number: number.checked_add(1).context("已用尽对象 ID")?,
            layer: layer + 1,
            text,
            hidden: false,
            bounds,
            vertical_text,
            placeholder,
            font: None,
            image,
            media,
            chart,
            geometry,
            freeform,
            gradient: None,
            fill: style.as_ref().and_then(|style| style.fill.clone()),
            arrows: style.and_then(|style| style.arrows),
            endpoints,
            connections,
        };
        let id = spec.id();
        let existing_slot = spec
            .placeholder
            .as_ref()
            .filter(|_| spec.image.is_some() || spec.chart.is_some())
            .and_then(|slot| slide.replaced_slot_number(slot.slot.index));
        let inserted_number = spec.number;
        // PowerPoint 连接图片，但填入图表和表格时解除对空槽位的绑定。
        let values = existing_slot.map_or_else(Vec::new, |blank| {
            slot_connection_edits(
                slide,
                blank,
                spec.image.is_some().then_some(inserted_number),
            )
        });
        let grouping = if let Some(slot) = existing_slot {
            Some(grouping::GroupBatch::for_slot_insertion(
                slide,
                slot,
                inserted_number,
            ))
        } else {
            placement.map(|order| grouping::GroupBatch::for_insertion(slide, spec.number, order))
        };
        self.register_object(spec, self.rev + 1, &[])?;
        self.deck.slides[page].update_content_slots();
        self.rev += 1;
        for (id, field, _, after) in &values {
            self.write(id, *field, after.clone());
        }
        self.apply_insertion_order(grouping.as_ref());
        self.history.push(Batch {
            id: self.rev,
            actor: actor.into(),
            undone: false,
            undone_at: None,
            values,
            movement: None,
            deletion: None,
            insertion: Some(id.clone()),
            object_removal: None,
            table_layout: vec![],
            grouping,
            notes: vec![],
            show_settings: None,
            print_fields: None,
            animation: None,
            transition: None,
            theme: None,
            layout: None,
            page_size: None,
        });
        Ok(id)
    }
    fn validate_insertion(&self, version: u64, placement: Option<StackOrder>) -> Result<()> {
        if placement.is_some() {
            ensure!(version == self.rev, "草稿已更改，请重新读取");
        } else {
            ensure!(version == self.order_version, "页序已更改，请重新读取");
        }
        Ok(())
    }
    pub fn order_changed(&self) -> bool {
        !self.deck.slides.iter().map(|s| &s.id).eq(&self.saved_order)
    }
    fn source_slide<'a>(&'a self, slide: &'a str) -> &'a str {
        self.additions
            .iter()
            .find(|addition| addition.id == slide)
            .map_or(slide, |addition| addition.template.as_str())
    }

    fn prepare_notes(&self, slide: &str, value: NoteValue, version: u64) -> Result<SpeakerNotes> {
        let previous = self.speaker_notes(slide)?;
        crate::pptx::notes::restore(
            &self.source,
            self.source_slide(slide),
            previous,
            value,
            version,
        )
    }

    fn speaker_notes(&self, slide: &str) -> Result<&SpeakerNotes> {
        self.deck
            .slides
            .iter()
            .find(|page| page.id == slide)
            .map(|page| &page.notes)
            .context("备注所在的页面不存在")
    }

    fn speaker_notes_mut(&mut self, slide: &str) -> Result<&mut SpeakerNotes> {
        self.deck
            .slides
            .iter_mut()
            .find(|page| page.id == slide)
            .map(|page| &mut page.notes)
            .context("备注所在的页面不存在")
    }

    pub fn set_notes(&mut self, actor: &str, slide: &str, version: u64, text: &str) -> Result<()> {
        let text = normalize_notes_text(text)?;
        let note = self.speaker_notes(slide)?;
        ensure!(note.version == version, "备注已更新，请重新读取后再编辑");
        if note.text == text {
            return Ok(());
        }
        let after = if note
            .paragraphs
            .iter()
            .flat_map(|p| &p.runs)
            .any(|run| run.editable)
        {
            let prefix = note
                .text
                .chars()
                .zip(text.chars())
                .take_while(|(first, second)| first == second)
                .map(|(ch, _)| ch.len_utf8())
                .sum::<usize>();
            let suffix = note.text[prefix..]
                .chars()
                .rev()
                .zip(text[prefix..].chars().rev())
                .take_while(|(first, second)| first == second)
                .map(|(ch, _)| ch.len_utf8())
                .sum::<usize>();
            let start = note.text[..prefix].encode_utf16().count();
            let end = note.text[..note.text.len() - suffix].encode_utf16().count();
            let paragraphs = text_flow::splice_paragraphs(
                note.paragraphs.clone(),
                start..end,
                &text[prefix..text.len() - suffix],
            )?;
            let page = self.source_slide(slide);
            crate::pptx::notes::patch(&self.source, page, note, paragraphs)?
        } else {
            NoteValue::Plain(text)
        };
        let edit = NotesEdit {
            slide: slide.into(),
            before: note.value(),
            after,
        };
        self.apply_object_batch(actor, vec![], None, vec![], vec![edit])
    }

    pub fn dirty(&self) -> bool {
        self.is_new
            || self.order_changed()
            || self.deck.slides.iter().flat_map(|s| &s.tables).any(|table| {
                table.layout().is_some_and(|layout| {
                    self.original.get(&table.layout_key()).map(String::as_str) != Some(layout)
                })
            })
            || !self.edits().is_empty()
            || self
                .removed_objects
                .keys()
                .any(|id| contains_object(&self.original, id))
            || self
                .insertions
                .iter()
                .any(|b| b.hidden && contains_object(&self.original, &b.id()))
            || self
                .history
                .iter()
                .flat_map(|entry| &entry.table_layout)
                .filter(|layout| layout.before.is_none() || layout.after.is_none())
                .any(|layout| {
                    self.original
                        .contains_key(&format!("{}:table-layout", layout.id))
                        && self.table(&layout.id).is_err()
                })
    }
    // 只根据实际落入历史的变更生成增量。联动连线、组合、表格等仍返回完整文稿。
    pub(crate) fn single_shape_update(&self, since: u64, target: &str) -> Option<&Shape> {
        let batch = self.history.last()?;
        if since.checked_add(1) != Some(self.rev)
            || batch.id != self.rev || batch.undone || batch.values.is_empty()
            || batch.values.iter().any(|(id, ..)| id != target)
            || batch.grouping.is_some() || !batch.table_layout.is_empty()
            || !batch.notes.is_empty() || batch.page_size.is_some()
            || self.has_inheritance_updates()
        {
            return None;
        }
        self.deck.slides.iter().flat_map(|slide| &slide.shapes).find(|s| s.id == target)
    }

    pub fn human_undo_history(&self) -> impl Iterator<Item = &Batch> {
        self.history
            .iter()
            .filter(|batch| batch.id > self.undo_floor)
    }

    pub fn has_unsaved_human_edits(&self) -> bool {
        self.dirty() && (!self.is_new || !self.history.is_empty())
    }

    pub fn save_agent_edit(&mut self, checkpoint: &Path) -> Result<()> {
        Self::forget_checkpoint(checkpoint)?;
        self.save()?;
        // The original package still uses the earlier batches for serialization.
        // Their undo boundary is independent of that internal representation.
        self.undo_floor = self.rev;
        Ok(())
    }

    fn forget_checkpoint(path: &Path) -> Result<()> {
        match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error).context("无法清理旧的恢复记录"),
        }
    }

    pub fn discard(&mut self, checkpoint: &Path) -> Result<()> {
        let mut clean = if self.is_new {
            Self::create(&self.path)?
        } else {
            Self::open(&self.path)?
        };
        clean.rev = self.rev + 1;
        clean.order_version = self.order_version + 1;
        Self::forget_checkpoint(checkpoint)?;
        *self = clean;
        Ok(())
    }

    pub fn undo(&mut self, id: u64, redo: bool) -> Result<()> {
        ensure!(id > self.undo_floor, "该修改已由 Agent 写回原件");
        let idx = self
            .history
            .iter()
            .position(|b| b.id == id)
            .context("找不到修改批次")?;
        self.apply_undo(idx, redo)?;
        self.history[idx].undone_at = (!redo).then_some(self.rev);
        Ok(())
    }

    fn validated_custom_points(&self, id: &str, text: &str) -> Result<Vec<[String; 2]>> {
        let shape = self.shape(id)?;
        let geometry = shape
            .geometry
            .as_ref()
            .and_then(|geometry| geometry.custom.as_ref())
            .context("目标没有自定义轮廓")?;
        let points = serde_json::from_str::<Vec<[String; 2]>>(text)?;
        geometry.validate_points(&points, shape.w, shape.h)?;
        Ok(points)
    }

    fn validated_custom_arcs(&self, id: &str, text: &str) -> Result<Vec<[String; 4]>> {
        let shape = self.shape(id)?;
        let geometry = shape
            .geometry
            .as_ref()
            .and_then(|geometry| geometry.custom.as_ref())
            .context("目标没有自定义轮廓")?;
        let arcs = serde_json::from_str::<Vec<[String; 4]>>(text)?;
        geometry.validate_arcs(&arcs, shape.w, shape.h)?;
        Ok(arcs)
    }

    fn validated_custom_commands(&self, id: &str, text: &str) -> Result<()> {
        let shape = self.shape(id)?;
        let geometry = shape
            .geometry
            .as_ref()
            .and_then(|geometry| geometry.custom.as_ref())
            .context("目标没有自定义轮廓")?;
        let paths = serde_json::from_str::<crate::pptx::CustomCommands>(text)?;
        geometry.validate_commands(&paths, shape.w, shape.h)
    }

    pub fn redo_target(&self) -> Option<u64> {
        let newest_edit = self.history.last()?.id;
        self.human_undo_history()
            .filter_map(|batch| {
                let stamp = batch.undone_at?;
                (batch.undone && stamp > newest_edit).then_some((stamp, batch.id))
            })
            .max()
            .map(|(_, id)| id)
    }

    fn apply_undo(&mut self, idx: usize, redo: bool) -> Result<()> {
        let b = &self.history[idx];
        ensure!(b.undone == redo, "批次状态已改变");
        let page_size = b.page_size.clone();
        if let Some(edit) = &page_size {
            self.validate_page_size_undo(idx, edit, redo)?;
        }
        if b.theme.is_some() {
            return self.undo_theme(idx, redo);
        }
        if b.layout.is_some() {
            return self.undo_layout(idx, redo);
        }
        if b.transition.is_some() {
            return self.undo_transition(idx, redo);
        }
        if b.animation.is_some() {
            return self.undo_animation(idx, redo);
        }
        if b.print_fields.is_some() {
            return self.undo_print_fields(idx, redo);
        }
        if b.show_settings.is_some() {
            return self.undo_show_settings(idx, redo);
        }
        let mut notes = Vec::with_capacity(b.notes.len());
        for edit in &b.notes {
            ensure!(
                !self.history[idx + 1..].iter().any(|entry| {
                    !entry.undone && entry.notes.iter().any(|note| note.slide == edit.slide)
                }),
                "请先撤销此页的后续备注编辑"
            );
            let (expected, value) = if redo {
                (&edit.before, &edit.after)
            } else {
                (&edit.after, &edit.before)
            };
            let note = self.speaker_notes(&edit.slide)?;
            ensure!(note.matches(expected), "备注已改变");
            notes.push((
                edit.slide.clone(),
                self.prepare_notes(&edit.slide, value.clone(), self.rev + 1)?,
            ));
        }
        if b.grouping.is_some() {
            self.validate_grouping_undo(idx, redo)?;
        }
        let mut table_updates = Vec::with_capacity(b.table_layout.len());
        for layout in &b.table_layout {
            ensure!(
                !self.history[idx + 1..].iter().any(|entry| !entry.undone
                    && (entry.table_layout.iter().any(|next| next.id == layout.id)
                        || entry
                            .values
                            .iter()
                            .any(|(cell, _, _, _)| layout.contains_cell(cell)))),
                "请先撤销对此表格的后续编辑"
            );
            let restored = if redo {
                layout.after.as_ref()
            } else {
                layout.before.as_ref()
            };
            let rev = self.rev + 1;
            if let Some(restored) = restored {
                let mut next = self.restore_table_model(&layout.id, &restored.xml)?;
                if redo
                    && layout.before.is_none()
                    && let Some(slot) = &next.placeholder
                {
                    let page = layout.id.rsplit_once('#').context("表格标识无效")?.0;
                    let slide = self
                        .deck
                        .slides
                        .iter()
                        .find(|slide| slide.id == page)
                        .context("表格所在页不存在")?;
                    ensure!(
                        slide.can_fill_graphic_slot(slot.index),
                        "此占位符槽位已使用"
                    );
                    ensure!(
                        self.with_display_deck(|deck| {
                            deck.layouts
                                .iter()
                                .find(|layout| Some(&layout.id) == slide.layout.as_ref())
                                .is_some_and(|layout| layout.has_table_slot(slot))
                        })?,
                        "当前版式没有此表格占位符槽位"
                    );
                }
                let texts: BTreeMap<_, _> = restored
                    .text
                    .iter()
                    .map(|(id, text)| (id.as_str(), text))
                    .collect();
                next.structure_version = rev;
                for cell in next.rows.iter_mut().flatten() {
                    if let Some(anchor) = texts.get(Field::TextAnchor.key(&cell.id).as_str()) {
                        cell.set_text_anchor(Some(document::TextBodyAnchor::parse(anchor)?), rev);
                    }
                    if let Some(orientation) =
                        texts.get(Field::TextOrientation.key(&cell.id).as_str())
                    {
                        cell.set_text_orientation(
                            Some(document::TextBodyOrientation::parse(orientation)?),
                            rev,
                        );
                    }
                    if let Some(layout) = texts.get(Field::TextBodyLayout.key(&cell.id).as_str()) {
                        cell.set_text_body_layout(serde_json::from_str(layout)?, rev);
                    }
                    if let Some(flow) = texts.get(Field::TextFlow.key(&cell.id).as_str()) {
                        cell.write_text(Field::TextFlow, (*flow).clone(), rev);
                    } else {
                        let fields = cell
                            .fields()
                            .filter(|field| {
                                !matches!(
                                    field,
                                    Field::TextAnchor
                                        | Field::TextOrientation
                                        | Field::TextBodyLayout
                                )
                            })
                            .collect::<Vec<_>>();
                        for field in fields {
                            if let Some(text) = texts.get(field.key(&cell.id).as_str()) {
                                cell.write_text(field, (*text).clone(), rev);
                            }
                        }
                    }
                    cell.touch(rev);
                }
                crate::pptx::reflow_table(&mut next);
                table_updates.push((layout.id.clone(), Some(next)));
            } else {
                self.table(&layout.id)?;
                self.require_disconnected(&layout.id)?;
                table_updates.push((layout.id.clone(), None));
            }
        }
        if let Some(id) = b.object_removal.clone() {
            ensure!(
                !self.history[idx + 1..].iter().any(|n| !n.undone
                    && (n.object_removal.as_ref() == Some(&id)
                        || n.values.iter().any(|(object, _, _, _)| *object == id))),
                "后续编辑修改了同一对象"
            );
            let detached = b.values.clone();
            for (line, field, before, after) in &detached {
                ensure!(field.value(self.shape(line)?).0 == *(if redo { before } else { after }),
                    "连线已更改，请先撤销后续编辑");
            }
            if redo {
                let (page, _) = id.split_once('#').context("无效对象")?;
                if let Some(number) = document::object_number(&id) {
                    let slide = self.deck.slides.iter().find(|s| s.id == page).context("找不到页面")?;
                    ensure!(slot_connection_edits(slide, number, None).len() == detached.len(), "存在新增连接，请先解除绑定");
                }
                self.hide_object(&id)?;
            } else {
                let page = id.split_once('#').context("无效的对象标识")?.0;
                let index = self
                    .deck
                    .slides
                    .iter()
                    .position(|s| s.id == page)
                    .context("对象所在页已经删除")?;
                let number = self.deck.slide_number(index);
                let slide = &self.deck.slides[index];
                if let Some(shape) = self.removed_objects.get(&id)
                    && let Some(slot) = shape.placeholder_index()
                {
                    let available = if shape.picture.is_some() || shape.chart.is_some() {
                        slide.can_fill_graphic_slot(slot)
                    } else {
                        !slide.has_placeholder(slot)
                    };
                    ensure!(available, "此占位符槽位已使用");
                    self.require_template_slots(slide, |index| index == slot)?;
                }
                let mut shape = self
                    .removed_objects
                    .remove(&id)
                    .context("找不到已删除对象")?;
                shape.touch(self.rev + 1);
                shape.refresh_slide_number(&number, self.rev + 1);
                let slide = &mut self.deck.slides[index];
                slide.shapes.push(shape);
                slide.shapes.sort_by_key(|shape| shape.layer);
                slide.update_content_slots();
            }
            self.rev += 1;
            for (line, field, before, after) in detached {
                self.write(&line, field, if redo { after } else { before });
            }
            self.restore_grouping_undo(idx, redo);
            self.history[idx].undone = !redo;
            return Ok(());
        }
        if let Some(id) = &b.insertion {
            for (object, field, before, after) in &b.values {
                ensure!(
                    field.value(self.shape(object)?).0 == *(if redo { before } else { after }),
                    "占位符连线已更改，请先撤销后续编辑"
                );
            }
            let slot_values = b.values.clone();
            let entry_index = self
                .insertions
                .iter()
                .position(|b| b.id() == *id)
                .context("找不到新增对象")?;
            let entry = &self.insertions[entry_index];
            let previous = entry
                .placeholder
                .as_ref()
                .filter(|_| entry.image.is_some() || entry.chart.is_some())
                .and_then(|slot| {
                    self.deck
                        .slides
                        .iter()
                        .find(|slide| slide.id == entry.slide)?
                        .replaced_slot_number(slot.slot.index)
                });
            if !redo && previous.is_none() {
                self.require_disconnected(id)?;
            }
            let restored = redo
                .then(|| self.inserted_model(entry, self.rev + 1, &[]))
                .transpose()?;
            if redo && let Some(slot) = &entry.placeholder {
                ensure!(
                    self.with_display_deck(|deck| {
                        let layout = deck
                            .slides
                            .iter()
                            .find(|page| page.id == entry.slide)
                            .and_then(|page| page.layout.as_deref());
                        deck.layouts.iter().any(|candidate| {
                            Some(candidate.id.as_str()) == layout
                                && candidate.contains_slot(&slot.slot)
                        })
                    })?,
                    "当前版式没有此占位符槽位"
                );
            }
            let slide = self
                .deck
                .slides
                .iter_mut()
                .find(|p| p.id == entry.slide)
                .context("对象所在页已经删除")?;
            if redo {
                let shape = restored.context("缺少重做对象")?;
                if let Some(slot) = &entry.placeholder {
                    ensure!(
                        if entry.image.is_some() || entry.chart.is_some() {
                            slide.can_fill_graphic_slot(slot.slot.index)
                        } else {
                            !slide.has_placeholder(slot.slot.index)
                        },
                        "此占位符槽位已使用"
                    );
                }
                slide.shapes.push(shape);
                slide.shapes.sort_by_key(|s| s.layer);
            } else {
                ensure!(!self.history[idx+1..].iter().any(|b| !b.undone && b.values.iter().any(|(object, _, _, _)| object == id)), "请先撤销对此对象的后续编辑");
                let index = slide
                    .shapes
                    .iter()
                    .position(|s| s.id == *id)
                    .context("请先撤销对该对象的删除")?;
                ensure!(
                    !slide.shapes[index].covered_content,
                    "请先撤销通用内容槽位的填充"
                );
                slide.shapes.remove(index);
            }
            slide.update_content_slots();
            if let Some(blank) = previous
                && slot_values.is_empty()
            {
                let (from, to) = if redo {
                    (blank, entry.number)
                } else {
                    (entry.number, blank)
                };
                slide.retarget_connectors(from, to, self.rev + 1);
            }
            self.insertions[entry_index].hidden = !redo;
            self.rev += 1;
            for (object, field, before, after) in slot_values {
                self.write(&object, field, if redo { after } else { before });
            }
            self.restore_grouping_undo(idx, redo);
            self.history[idx].undone = !redo;
            return Ok(());
        }
        if b.movement.is_some() || b.deletion.is_some() {
            ensure!(
                !self.history[idx + 1..]
                    .iter()
                    .any(|n| !n.undone && (n.movement.is_some() || n.deletion.is_some())),
                "后续编辑改变了页序"
            );
            if let Some(d) = &b.deletion {
                if redo != d.insertion {
                    ensure!(
                        self.deck.slides.len() > 1
                            && self.deck.slides.get(d.at).is_some_and(|s| s.id == d.id),
                        "页面位置已经改变"
                    );
                    self.removed.push(self.deck.slides.remove(d.at));
                } else {
                    let at = self
                        .removed
                        .iter()
                        .position(|s| s.id == d.id)
                        .context("原页不存在")?;
                    ensure!(d.at <= self.deck.slides.len(), "页面位置已经改变");
                    let slide = &self.removed[at];
                    self.require_template_slots(slide, |index| slide.has_placeholder(index))?;
                    self.deck.slides.insert(d.at, self.removed.remove(at));
                }
                self.rev += 1;
                self.update_page_order();
                self.history[idx].undone = !redo;
                return Ok(());
            }
            let m = b.movement.as_ref().unwrap();
            let (from, to) = if redo { (m.from, m.to) } else { (m.to, m.from) };
            ensure!(
                self.deck.slides.get(from).is_some_and(|s| s.id == m.id)
                    && to < self.deck.slides.len(),
                "页面位置已经改变"
            );
            self.relocate(from, to);
            self.history[idx].undone = !redo;
            return Ok(());
        }
        for (key, field, before, after) in &b.values {
            ensure!(
                !self.history[idx + 1..].iter().any(|entry| !entry.undone
                    && entry
                        .table_layout
                        .iter()
                        .any(|layout| layout.contains_cell(key))),
                "请先撤销对此表格的结构编辑"
            );
            ensure!(
                !self.history[idx + 1..].iter().any(|n| !n.undone
                    && n.values
                        .iter()
                        .any(|(k, f, _, _)| k == key && fields_overlap(*f, *field))),
                "后续编辑修改了同一对象"
            );
            let shape = self.shape(key)?;
            let expected = if redo { before } else { after };
            let unchanged = if *field == Field::Endpoints {
                let previous: [f64; 4] = serde_json::from_str(expected)?;
                shape.endpoints.is_some_and(|points| {
                    points
                        .into_iter()
                        .zip(previous)
                        .all(|(actual, expected)| (actual - expected).abs() < 1e-7)
                })
            } else if *field == Field::Fill {
                shape.geometry.as_ref().is_some_and(|geometry| {
                    serde_json::from_str::<FillStyle>(expected)
                        .is_ok_and(|paint| geometry.fill_style() == paint)
                })
            } else {
                field.value(shape).0 == *expected
            };
            ensure!(editable_value(shape, *field) && unchanged, "对象已更改");
            if *field == Field::CustomPoints {
                self.validated_custom_points(key, if redo { after } else { before })?;
            }
            if *field == Field::CustomArcs {
                self.validated_custom_arcs(key, if redo { after } else { before })?;
            }
            if *field == Field::CustomCommands {
                self.validated_custom_commands(key, if redo { after } else { before })?;
            }
            let later = &self.history[idx + 1..];
            let on_page = key.split_once('#').context("无效的对象标识")?.0;
            if *field == Field::Connections {
                let restoring: Connections =
                    serde_json::from_str(if redo { after } else { before })?;
                for end in restoring.into_iter().flatten() {
                    let target = format!("{on_page}#{}", end.target);
                    if self.shape(&target).is_err() {
                        let slide = self
                            .deck
                            .slides
                            .iter()
                            .find(|slide| slide.id == on_page)
                            .context("连接对象已删除")?;
                        let (&slot, _) = slide
                            .graphic_slot_sources
                            .iter()
                            .find(|(_, number)| **number == end.target)
                            .context("连接对象已删除")?;
                        let restores_empty_slot = table_updates
                            .iter()
                            .filter(|(_, next)| next.is_none())
                            .any(|(id, _)| {
                                slide
                                    .tables
                                    .iter()
                                    .find(|table| &table.id == id)
                                    .and_then(|table| table.placeholder.as_ref())
                                    .is_some_and(|placeholder| placeholder.index == slot)
                            });
                        ensure!(
                            slide.can_fill_graphic_slot(slot) || restores_empty_slot,
                            "连接对象已删除"
                        );
                    }
                    ensure!(
                        !later.iter().filter(|batch| !batch.undone).any(|batch| {
                            batch.values.iter().any(|(id, field, _, _)| {
                                id == &target
                                    && (field.axis().is_some() || *field == Field::Rotation)
                            })
                        }),
                        "连接对象随后移动，请先撤销后续编辑"
                    );
                }
            } else if field.axis().is_some() || *field == Field::Rotation {
                if let Some(target) = document::object_number(key) {
                    ensure!(
                        !self
                            .deck
                            .slides
                            .iter()
                            .filter(|slide| slide.id == on_page)
                            .flat_map(|slide| &slide.shapes)
                            .filter(|line| line
                                .connections
                                .iter()
                                .flatten()
                                .any(|end| end.target == target))
                            .any(
                                |line| later.iter().filter(|batch| !batch.undone).any(|batch| {
                                    batch.values.iter().any(|(id, field, _, _)| {
                                        id == &line.id && *field == Field::Connections
                                    })
                                })
                            ),
                        "对象随后连接到其他连线，请先撤销后续绑定"
                    );
                }
            }
        }
        let values = b.values.clone();
        let table_edits = !table_updates.is_empty();
        for (id, next) in table_updates {
            if let Some(next) = next {
                self.place_table(next)?;
            } else {
                for slide in &mut self.deck.slides {
                    slide.tables.retain(|table| table.id != id);
                }
            }
        }
        if table_edits {
            for slide in &mut self.deck.slides {
                slide.update_content_slots();
            }
        }
        self.rev += 1;
        for (key, field, before, after) in values {
            self.write(&key, field, if redo { after } else { before })
        }
        for (slide, value) in notes {
            *self.speaker_notes_mut(&slide).expect("已校验备注所在页") = value;
        }
        if let Some(edit) = &page_size {
            self.apply_page_size(edit, redo);
        }
        self.restore_grouping_undo(idx, redo);
        self.history[idx].undone = !redo;
        Ok(())
    }
    pub fn edits(&self) -> Edits {
        let mut edits: Edits = self
            .deck
            .slides
            .iter()
            .flat_map(|s| s.objects())
            .flat_map(|s| {
                let undo_flow = (!s.has_text_flow
                    && self.original.contains_key(&Field::TextFlow.key(&s.id)))
                .then_some(Field::TextFlow);
                s.fields()
                    .chain(undo_flow)
                    .filter(|field| !matches!(field, Field::CustomPoints | Field::CustomArcs))
                    .map(move |f| (f.key(&s.id), f.value(s).0))
            })
            .filter(|(k, v)| self.original.get(k) != Some(v))
            .map(|(k, v)| (k, v.to_owned()))
            .collect();
        for table in self.deck.slides.iter().flat_map(|slide| &slide.tables) {
            let key = table.layout_key();
            if let Some(layout) = table.layout()
                && self.original.get(&key).map(String::as_str) != Some(layout)
            {
                edits.insert(key, layout.to_owned());
            }
        }
        for (key, value) in self.grouping_edits() {
            if self.original.get(&key) != Some(&value) {
                edits.insert(key, value);
            }
        }
        for slide in &self.deck.slides {
            let key = slide.notes_key();
            let value = slide.notes.field();
            if !same_note_value(self.original.get(&key), &value) {
                edits.insert(key, value);
            }
        }
        edits.extend(
            theme::values(&self.deck.themes)
                .filter(|(key, value)| self.original.get(key) != Some(value)),
        );
        edits.extend(
            layout::template_values(&self.deck)
                .filter(|(key, value)| self.original.get(key) != Some(value)),
        );
        edits.extend(
            print_fields::values(&self.deck)
                .filter(|(key, value)| self.original.get(key) != Some(value)),
        );
        for (key, value) in [
            show_settings::value(&self.deck),
            crate::pptx::page_size_value(&self.deck),
        ] {
            if self.original.get(&key) != Some(&value) {
                edits.insert(key, value);
            }
        }
        edits.extend(self.deck.slides.iter().filter_map(|page| {
            let value = page.layout.as_ref()?;
            let key = layout::key(&page.id);
            (self.original.get(&key) != Some(value)).then(|| (key, value.clone()))
        }));
        edits.extend(
            self.deck
                .slides
                .iter()
                .map(transition::value)
                .filter(|(key, value)| self.original.get(key) != Some(value)),
        );
        edits.extend(
            self.deck
                .slides
                .iter()
                .map(layout::visibility_value)
                .filter(|(key, value)| self.original.get(key) != Some(value)),
        );
        edits.extend(
            self.deck
                .slides
                .iter()
                .map(layout::name_value)
                .filter(|(key, value)| self.original.get(key) != Some(value)),
        );
        edits.extend(
            self.deck
                .slides
                .iter()
                .filter_map(animation::value)
                .filter(|(key, value)| self.original.get(key) != Some(value)),
        );
        edits.extend(
            self.deck
                .slides
                .iter()
                .map(animation::structure_value)
                .filter(|(key, value)| self.original.get(key) != Some(value)),
        );
        edits
    }
    pub(crate) fn auto_fit_targets(&self) -> BTreeMap<String, document::ShapeTextAutoFit> {
        self.deck
            .slides
            .iter()
            .flat_map(|slide| slide.shapes.iter())
            .filter_map(|shape| {
                let fit = shape.text_auto_fit()?;
                if !shape.editable || shape.text_orientation().is_none() {
                    return None;
                }
                shape
                    .fields()
                    .any(|field| {
                        (matches!(
                            field,
                            Field::Text
                                | Field::TextFlow
                                | Field::RunText { .. }
                                | Field::Width
                                | Field::Height
                                | Field::PlaceholderFrame
                                | Field::Route
                                | Field::ShapePreset
                                | Field::TextOrientation
                                | Field::TextUpright
                                | Field::TextEdgeParagraphSpacing
                                | Field::TextColumns
                                | Field::TextBodyLayout
                        ) || field == Field::Rotation && shape.text_upright() == Some(true))
                            && self.source_values.get(&field.key(&shape.id))
                                != Some(&field.value(shape).0)
                    })
                    .then(|| (shape.id.clone(), fit))
            })
            .collect()
    }

    fn render_package(&self) -> Result<std::borrow::Cow<'_, [u8]>> {
        self.render_package_with_fit(&Edits::new())
    }

    fn render_package_with_fit(&self, fit: &Edits) -> Result<std::borrow::Cow<'_, [u8]>> {
        let order = (!self.additions.is_empty()
            || self.insertions.iter().any(|spec| {
                !spec.hidden
                    && spec
                        .placeholder
                        .as_ref()
                        .is_some_and(|slot| slot.slot.kind == "sldNum")
            })
            || !self
                .deck
                .slides
                .iter()
                .map(|s| &s.id)
                .eq(&self.source_order))
        .then(|| {
            let positions: std::collections::BTreeMap<_, _> = self
                .source_order
                .iter()
                .enumerate()
                .map(|(i, id)| (id, i))
                .collect();
            self.deck
                .slides
                .iter()
                .map(|s| positions[&s.id])
                .collect::<Vec<_>>()
        });
        let mut source_edits = Self::values(&self.deck);
        source_edits.retain(|k, v| {
            !k.ends_with("#group-layout")
                && !k.ends_with(":custom-points")
                && !k.ends_with(":custom-arcs")
                && !theme::is_key(k)
                && !layout::is_key(k)
                && if k.ends_with("#notes") {
                    !same_note_value(self.source_values.get(k), v)
                } else {
                    self.source_values.get(k) != Some(v)
                }
        });
        source_edits.extend(
            self.grouping_edits()
                .filter(|(key, value)| self.source_values.get(key) != Some(value)),
        );
        source_edits.extend(fit.iter().map(|(key, value)| (key.clone(), value.clone())));
        for table in self.deck.slides.iter().flat_map(|slide| &slide.tables) {
            if source_edits.contains_key(&table.layout_key()) {
                source_edits.extend(table.text_values());
            }
        }
        let insertions: Vec<_> = self
            .insertions
            .iter()
            .filter(|b| {
                !b.hidden
                    && !self.removed_objects.contains_key(&b.id())
                    && self.deck.slides.iter().any(|s| {
                        s.id == b.slide
                            && !s.shapes.iter().any(|shape| {
                                shape.covered_content
                                    && document::object_number(&shape.id) == Some(b.number)
                            })
                    })
            })
            .collect();
        let removed_tables: BTreeSet<_> = self.history.iter()
            .filter(|entry| !entry.undone)
            .flat_map(|entry| &entry.table_layout)
            .filter(|layout| layout.after.is_none()
                && self.source_values.contains_key(&format!("{}:table-layout", layout.id)))
            .map(|layout| layout.id.clone()).collect();
        if source_edits.is_empty()
            && removed_tables.is_empty()
            && order.is_none()
            && self.removed_objects.is_empty()
            && self.additions.is_empty()
            && insertions.is_empty()
        {
            return Ok(std::borrow::Cow::Borrowed(&self.source));
        }
        let expanded;
        let with_objects;
        let pages = if self.additions.is_empty() {
            self.source.as_slice()
        } else {
            expanded = crate::pptx::append_slides(&self.source, &self.additions)?;
            &expanded
        };
        let timing = crate::pptx::show_animation::apply_structure(pages, &mut source_edits)?;
        let pages = timing.as_deref().unwrap_or(pages);
        let source = if insertions.is_empty() {
            pages
        } else {
            with_objects =
                crate::pptx::append_objects(pages, &insertions, &self.images, &self.media_assets)?;
            &with_objects
        };
        let edit_images = crate::pptx::append_edit_images(
            source,
            &source_edits,
            &self.images,
            &self.bullet_assets,
            &self.cell_pictures,
        )?;
        let source = edit_images.as_deref().unwrap_or(source);
        let replaced_sources: BTreeSet<_> = self
            .deck
            .slides
            .iter()
            .flat_map(|slide| {
                slide.filled_graphic_slots().filter_map(|slot| {
                    let number = slide.graphic_slot_sources.get(&slot)?;
                    Some(format!("{}#{number}", slide.id))
                })
            })
            .collect();
        let deleted_objects = self
            .removed_objects
            .keys()
            .filter(|id| {
                !replaced_sources.contains(*id)
                    && !self.insertions.iter().any(|spec| spec.id() == **id)
            })
            .cloned()
            .chain(removed_tables)
            .collect();
        let media =
            crate::pptx::replace_media_parts(source, &mut source_edits, &self.media_assets)?;
        let source = media.as_deref().unwrap_or(source);
        let transition_audio =
            crate::pptx::append_transition_audio(source, &self.deck.slides, &self.media_assets)?;
        let source = transition_audio.as_deref().unwrap_or(source);
        let notes = crate::pptx::notes::apply(source, &mut source_edits)?;
        let source = notes.as_deref().unwrap_or(source);
        let new_pages: Vec<_> = self
            .additions
            .iter()
            .filter(|page| self.deck.slides.iter().any(|slide| slide.id == page.id))
            .map(|page| page.id.as_str())
            .collect();
        let print = crate::pptx::print_fields::apply(source, &mut source_edits, &new_pages)?;
        let source = print.as_deref().unwrap_or(source);
        let charts = crate::pptx::chart::apply(source, &mut source_edits)?;
        let source = charts.as_deref().unwrap_or(source);
        let actions =
            crate::pptx::show_action::apply(source, &mut source_edits, &self.deck.slides)?;
        let source = actions.as_deref().unwrap_or(source);
        let settings = crate::pptx::show_settings::apply(source, &mut source_edits)?;
        let source = settings.as_deref().unwrap_or(source);
        document::render(source, &source_edits, order.as_deref(), &deleted_objects)
            .map(std::borrow::Cow::Owned)
    }

    pub fn save(&mut self) -> Result<()> {
        self.save_with_auto_fit(&BTreeMap::new())
    }

    pub(crate) fn save_with_auto_fit(&mut self, scales: &BTreeMap<String, u32>) -> Result<()> {
        self.save_to(scales, None)
    }

    pub(crate) fn save_copy(&mut self, path: &Path, scales: &BTreeMap<String, u32>) -> Result<()> {
        ensure!(
            path.is_absolute()
                && path
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("pptx")),
            "另存目标须是本机 PPTX 路径"
        );
        self.save_to(scales, Some(path))
    }

    fn save_to(&mut self, scales: &BTreeMap<String, u32>, copy: Option<&Path>) -> Result<()> {
        if copy.is_none() && !self.dirty() {
            return Ok(());
        }
        if copy.is_none() && !self.is_new {
            ensure!(
                !fs::metadata(&self.path)?.permissions().readonly(),
                "原件为只读，草稿仍保留"
            );
        }
        let mut fits = Edits::new();
        if !scales.is_empty() {
            let targets = self.auto_fit_targets();
            for (id, &scale) in scales {
                let mut fit = *targets.get(id).context("文字适配目标已更改")?;
                ensure!((1..=fit.font_scale).contains(&scale), "字号缩放超出范围");
                if scale != fit.font_scale {
                    fit.font_scale = scale;
                    fits.insert(
                        document::ShapeTextAutoFit::key(id),
                        serde_json::to_string(&fit)?,
                    );
                }
            }
        }
        let bytes = self.render_package_with_fit(&fits)?;
        let text_flows = self.text_flow_ids();
        let round = self.read_rendered(&bytes, &text_flows)?;
        let layout_pages: BTreeSet<_> = self.layout_updates().map(|(id, _)| id).collect();
        let patched = self.apply_inheritance(&bytes)?;
        let inherited = patched
            .as_ref()
            .map(|patched| self.read_rendered(patched, &text_flows))
            .transpose()?;
        let output = inherited.as_ref().unwrap_or(&round);
        ensure!(
            [output.width, output.height] == [self.deck.width, self.deck.height],
            "保存后的页面尺寸不匹配"
        );
        for shape in output.slides.iter().flat_map(|slide| &slide.shapes) {
            if let Some(fit) = fits.get(&document::ShapeTextAutoFit::key(&shape.id)) {
                ensure!(
                    shape.text_auto_fit() == Some(serde_json::from_str(fit)?),
                    "保存后的字号缩放不匹配"
                );
            }
        }
        layout::check_saved_templates(&self.deck, output)?;
        ensure!(
            self.deck
                .slides
                .iter()
                .map(layout::visibility_value)
                .eq(output.slides.iter().map(layout::visibility_value)),
            "保存后的幻灯片放映可见性不匹配"
        );
        ensure!(
            self.deck
                .slides
                .iter()
                .map(layout::name_value)
                .eq(output.slides.iter().map(layout::name_value)),
            "保存后的幻灯片名称不匹配"
        );
        ensure!(
            print_fields::values(&self.deck).eq(print_fields::values(output)),
            "保存后的页眉页脚不匹配"
        );
        ensure!(
            show_settings::retained_settings(&self.deck) == output.show_properties.settings,
            "保存后的放映设置不匹配"
        );
        ensure!(
            round.slides.len() == self.deck.slides.len()
                && output.slides.len() == self.deck.slides.len(),
            "保存后页数异常"
        );
        ensure!(
            round
                .slides
                .iter()
                .zip(&output.slides)
                .zip(&self.deck.slides)
                .all(|((a, output), b)| a.id == b.id
                    && output.id == b.id
                    && output.layout == b.layout
                    && output.transition.native == b.transition.native
                    && output.transition.settings == b.transition.settings
                    && output.transition_sound == b.transition_sound
                    && output.show_animations == b.show_animations
                    && a.notes.text == b.notes.text
                    && a.notes.matches(&b.notes.value())
                    && output.objects().count() == b.objects().count()
                    && (b.grouping_version == 0
                        || crate::pptx::object_effects::saved_grouping(b.visible_grouping(), output.visible_grouping()))
                    && a.tables.len() == b.tables.len()
                    && a.tables.iter().all(|table| {
                        b.tables
                            .iter()
                            .find(|other| table.id == other.id)
                            .is_some_and(|other| {
                                table.placeholder == other.placeholder && table.same_borders(other)
                            })
                    })),
            "保存后页面或对象不匹配"
        );
        for (page, output) in self
            .deck
            .slides
            .iter()
            .zip(&output.slides)
            .filter(|(slide, _)| layout_pages.contains(&slide.id))
        {
            for expected in page
                .shapes
                .iter()
                .filter(|shape| shape.placeholder.is_some())
            {
                let saved = output
                    .shapes
                    .iter()
                    .find(|shape| shape.id == expected.id)
                    .context("保存后占位符丢失")?;
                let expected_slot = expected.placeholder.as_ref().unwrap();
                ensure!(
                    saved
                        .placeholder
                        .as_ref()
                        .is_some_and(|slot| slot.kind == expected_slot.kind
                            && slot.index == expected_slot.index
                            && slot.frame == expected_slot.frame
                            && slot.local_text_anchor == expected_slot.local_text_anchor
                            && slot.local_text_orientation == expected_slot.local_text_orientation)
                        && saved.text == expected.text
                        && saved.name == expected.name,
                    "保存后的占位符内容或继承关系不匹配"
                );
            }
        }
        for s in round.slides.iter().flat_map(|p| p.objects()) {
            let shape = self.shape(&s.id)?;
            let mut adjusted;
            let expected = if let Some(fit) = fits.get(&document::ShapeTextAutoFit::key(&s.id)) {
                adjusted = shape.clone();
                adjusted.set_text_auto_fit(serde_json::from_str(fit)?);
                &adjusted
            } else {
                shape
            };
            let verified = expected.effects.verified_shape(expected, s)?;
            let expected = verified.as_ref();
            if expected.placeholder.is_some()
                && s.id
                    .split_once('#')
                    .is_some_and(|(id, _)| layout_pages.contains(id))
            {
                continue;
            }
            ensure!(
                [s.w - expected.w, s.h - expected.h]
                    .iter()
                    .all(|v| v.abs() < 0.00001)
                    && [s.x - expected.x, s.y - expected.y]
                        .into_iter()
                        .all(|v| v.abs() <= 0.00001),
                "保存后几何不匹配"
            );
            ensure!(
                expected.text == s.text
                    && expected.paragraphs.len() == s.paragraphs.len()
                    && expected
                        .plain_flow
                        .as_ref()
                        .and_then(|p| p.rtl)
                        .unwrap_or_default()
                        == s.plain_flow
                            .as_ref()
                            .and_then(|p| p.rtl)
                            .unwrap_or_default()
                    && expected
                        .paragraphs
                        .iter()
                        .zip(&s.paragraphs)
                        .all(|(a, b)| a.same_styled_text(b))
                    && (expected.has_text_flow
                        || expected.chart.is_some()
                        || expected.geometry.as_ref().is_some_and(|g| {
                            !g.has_text || (g.has_text_region() && !expected.paragraphs.is_empty())
                        })
                        || expected.color.eq_ignore_ascii_case(&s.color))
                    && expected.geometry == s.geometry
                    && expected.show_action.as_ref().filter(|action| {
                        !matches!(action, document::ShowAction::Slide { target }
                            if !self.deck.slides.iter().any(|slide| &slide.id == target))
                    }) == s.show_action.as_ref()
                    && expected.show_hover_action.as_ref().filter(|action| {
                        !matches!(action, document::ShowAction::Slide { target }
                            if !self.deck.slides.iter().any(|slide| &slide.id == target))
                    }) == s.show_hover_action.as_ref()
                    && match (&expected.media, &s.media) {
                        (Some(expected), Some(saved)) => expected.same_content(saved),
                        (None, None) => true,
                        _ => false,
                    }
                    && expected.straight_frame == s.straight_frame
                    && expected.flips() == s.flips()
                    && expected.cell == s.cell
                    && expected.textbox_body == s.textbox_body
                    && expected.text_columns().unwrap_or_default()
                        == s.text_columns().unwrap_or_default()
                    && expected
                        .text_body_layout
                        .is_none_or(|layout| s.text_body_layout == Some(layout))
                    && expected.text_anchor().is_none_or(|_| s
                        .text_anchor()
                        .is_some_and(|_| expected.text_anchor_value() == s.text_anchor_value()))
                    && expected.text_orientation().is_none_or(|_| s
                        .text_orientation()
                        .is_some_and(
                            |_| expected.text_orientation_value() == s.text_orientation_value()
                        ))
                    && expected.text_anchor_center().unwrap_or(false)
                        == s.text_anchor_center().unwrap_or(false)
                    && expected.text_edge_paragraph_spacing().unwrap_or(false)
                        == s.text_edge_paragraph_spacing().unwrap_or(false)
                    && expected.text_overflow().unwrap_or_default()
                        == s.text_overflow().unwrap_or_default()
                    && expected.connections == s.connections
                    && match (&expected.chart, &s.chart) {
                        (Some(expected), Some(saved)) => expected.same_content(saved),
                        (None, None) => true,
                        _ => false,
                    }
                    && match (expected.endpoints, s.endpoints) {
                        (Some(a), Some(b)) =>
                            a.into_iter().zip(b).all(|(a, b)| (a - b).abs() < 1e-5),
                        (None, None) => true,
                        _ => false,
                    }
                    && expected.picture.as_ref().map(|p| (
                        &p.asset,
                        p.crop,
                        p.appearance.clone(),
                        &p.mask,
                        p.flip_h,
                        p.flip_v
                    )) == s.picture.as_ref().map(|p| (
                        &p.asset,
                        p.crop,
                        p.appearance.clone(),
                        &p.mask,
                        p.flip_h,
                        p.flip_v
                    ))
                    && (s.rotation - expected.rotation).abs() < 0.00001,
                "保存后对象内容异常"
            )
        }
        // 草稿恢复时用继承样式解析前的值作比较。
        let theme_affected = if let Some(recolored) = inherited {
            let recolored = Self::values(&recolored);
            Self::values(&self.deck)
                .into_iter()
                .filter_map(|(key, value)| {
                    (!theme::is_key(&key)
                        && !layout::is_key(&key)
                        && recolored.get(&key) != Some(&value))
                    .then_some(key)
                })
                .collect::<Vec<_>>()
        } else {
            vec![]
        };
        let bytes = patched.as_deref().unwrap_or(&bytes);
        crate::pptx::verify_imported_content(&self.source, bytes, &self.deck.import_restrictions)?;
        let destination = copy.unwrap_or(&self.path);
        let mut tmp =
            tempfile::NamedTempFile::new_in(destination.parent().context("文件缺少目录")?)?;
        tmp.write_all(bytes)?;
        tmp.as_file().sync_all()?;
        if let Some(path) = copy {
            tmp.persist_noclobber(path)
                .context("另存目标已存在或不可写，草稿仍保留")?;
            return Ok(());
        }
        let saved_fingerprint = fingerprint(bytes);
        let saved_source = Arc::new(bytes.to_vec());
        if self.is_new {
            tmp.persist_noclobber(&self.path)
                .context("新建目标已存在或不可写，草稿仍保留")?;
            self.is_new = false;
        } else {
            ensure!(
                fingerprint(&fs::read(&self.path)?) == self.file_fingerprint(),
                "原件已被其他程序修改，草稿仍保留"
            );
            tmp.persist(&self.path)?;
        }
        self.fingerprint = Arc::new(OnceLock::from(saved_fingerprint));
        self.saved_source = saved_source;
        // Styled cell runs still refer to the source XML when restoring an earlier edit.
        for (draft_page, saved_page) in self.deck.slides.iter_mut().zip(round.slides) {
            for table in draft_page.tables.iter_mut().filter(|table| {
                table.structure_version > 0
                    && !table.rows.iter().flatten().any(|cell| cell.has_text_flow)
            }) {
                if let Some(saved) = saved_page.tables.iter().find(|saved| saved.id == table.id) {
                    table.native.clone_from(&saved.native);
                }
            }
        }
        self.original = Self::values(&self.deck);
        self.theme_saved_values = theme_affected
            .into_iter()
            .filter_map(|key| {
                let value = self.original.get(&key)?.clone();
                Some((key, value))
            })
            .collect();
        self.saved_order = self.deck.slides.iter().map(|s| s.id.clone()).collect();
        self.rev += 1;
        Ok(())
    }
}

#[test]
fn recovered_table_reuses_validated_json_until_undo() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("表格.pptx");
    let file = temp.path().join("表格.json");
    let mut draft = Draft::create(&path)?;
    draft.insert_table(0, draft.order_version, None, crate::pptx::TableSpec {
        data: vec![vec!["进度".into(); 3]; 2],
        ..Default::default()
    }, "用户")?;
    draft.save()?;
    let original = fs::read(&path)?;
    let reopen = || -> Result<Draft> {
        let mut draft = Draft::open(&path)?;
        draft.recover(&file)?;
        Ok(draft)
    };
    let mut draft = Draft::open(&path)?;
    let id = draft.deck.slides[0].tables[0].id.clone();
    let before = draft.table(&id)?.rows[0][0].w;
    draft.change_table(
        &id, draft.table(&id)?.structure_version,
        crate::pptx::TableOp::ResizeColumn { col: 1, width: 952500 }, "用户",
    )?;
    let after = draft.table(&id)?.rows[0][0].w;
    assert_ne!(before, after);
    draft.checkpoint(&file)?;
    // 用无语义的空格区分原始 JSON 和重新编码的结果。
    let snapshot = fs::read_to_string(&file)?.replacen("\"history\":[{", "\"history\":[{  ", 1);
    fs::write(&file, &snapshot)?;
    let mut draft = reopen()?;
    assert!(Arc::ptr_eq(&draft.source, &draft.saved_source));
    assert!(draft.encoded_history.borrow()[0].json.get().starts_with("{  "));
    draft.undo(1, false)?;
    draft.checkpoint(&file)?;
    let mut draft = reopen()?;
    assert_eq!(draft.table(&id)?.rows[0][0].w, before);
    assert_eq!(draft.redo_target(), Some(1));
    draft.undo(1, true)?;
    draft.checkpoint(&file)?;
    assert_eq!(reopen()?.table(&id)?.rows[0][0].w, after);
    let mut invalid: serde_json::Value = serde_json::from_str(&snapshot)?;
    let base = file.with_extension(format!("{}.base", invalid["base_hash"].as_str().unwrap()));
    fs::write(&base, b"damaged")?;
    assert!(reopen().is_err());
    fs::write(&base, &original)?;
    invalid["history"][0]["id"] = serde_json::json!("invalid");
    fs::write(&file, serde_json::to_vec(&invalid)?)?;
    assert!(reopen().is_err());
    assert_eq!(original, fs::read(&path)?);
    Ok(())
}

#[test]
fn checkpoint_reuses_unchanged_batches_and_recovers_undo_and_redo() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("历史.pptx");
    let file = temp.path().join("历史.json");
    let mut draft = Draft::create(&path)?;
    let id = draft.insert_text_box(0, 0, None, "初始".into(), "用户")?;
    draft.save()?;
    let source = fs::read(&path)?;
    let mut draft = Draft::open(&path)?;
    let append = |draft: &mut Draft, value: &str| -> Result<()> {
        draft.set("用户", &[Change {
            object: id.clone(),
            property: Field::Width,
            text: value.to_owned(),
            version: Field::Width.value(draft.shape(&id)?).1,
        }])?;
        draft.checkpoint(&file)
    };
    let reopen = || -> Result<Draft> {
        let mut restored = Draft::open(&path)?;
        restored.recover(&file)?;
        Ok(restored)
    };
    append(&mut draft, "123")?;
    let mut draft = reopen()?;
    let first = Arc::clone(&draft.encoded_history.borrow()[0].json);
    append(&mut draft, "234")?;
    assert!(Arc::ptr_eq(&first, &draft.encoded_history.borrow()[0].json));
    let second = Arc::clone(&draft.encoded_history.borrow()[1].json);
    draft.undo(2, false)?;
    draft.checkpoint(&file)?;
    assert!(Arc::ptr_eq(&first, &draft.encoded_history.borrow()[0].json));
    assert!(!Arc::ptr_eq(&second, &draft.encoded_history.borrow()[1].json));
    let mut draft = reopen()?;
    assert_eq!(draft.shape(&id)?.w, 123.);
    assert_eq!(draft.redo_target(), Some(2));
    draft.undo(2, true)?;
    draft.checkpoint(&file)?;
    let mut draft = reopen()?;
    assert_eq!(draft.shape(&id)?.w, 234.);
    assert_eq!(draft.redo_target(), None);
    draft.undo(2, false)?;
    assert_eq!(draft.shape(&id)?.w, 123.);
    assert_eq!(source, fs::read(&path)?);
    Ok(())
}

pub(crate) struct MediaDurationQuery {
    value: Arc<OnceLock<Option<u64>>>,
    source: Option<crate::playback::Clip>,
}

impl MediaDurationQuery {
    pub fn resolve(self) -> Option<u64> {
        *self.value.get_or_init(|| self.source?.duration_ms())
    }
}
