use super::*;
use serde::Deserialize;
use std::{collections::BTreeMap, fmt::Write as _, ops::Range, sync::Arc};

#[cfg(test)]
mod gallery_tests;

#[derive(Debug, Clone)]
pub(crate) struct NativeTable {
    bullet_links: std::collections::BTreeMap<String, String>,
    picture_links: Arc<BTreeMap<String, String>>,
    pub(crate) xml: String,
    theme: Arc<table_theme::SlideTheme>,
    grid: Arc<TableGrid>,
}

#[derive(Debug)]
struct TableGrid {
    heights: Vec<f64>,
    last_width: f64,
    borders: Vec<Vec<[Option<TableBorderStyle>; 6]>>,
    inherited_pictures: BTreeMap<[usize; 2], BackgroundPicture>,
}

fn scoped_frame(frame: Node<'_, '_>) -> String {
    let mut xml = String::from("<scope");
    for namespace in frame.namespaces() {
        if namespace.name() == Some("xml") {
            continue;
        }
        let name = namespace
            .name()
            .map(|name| format!(":{name}"))
            .unwrap_or_default();
        xml.push_str(&format!(
            r#" xmlns{name}="{}""#,
            escape(namespace.uri()).replace('"', "&quot;")
        ));
    }
    xml.push('>');
    xml.push_str(&frame.document().input_text()[frame.range()]);
    xml.push_str("</scope>");
    xml
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn children<'a, 'b>(n: Node<'a, 'b>, name: &'static str) -> impl Iterator<Item = Node<'a, 'b>> {
    n.children()
        .filter(move |c| c.is_element() && c.tag_name().name() == name)
}
fn span(n: Node<'_, '_>, key: &str, left: usize) -> Result<usize> {
    let count = n.attribute(key).unwrap_or("1").parse()?;
    ensure!(count > 0 && count <= left, "合并范围越界");
    Ok(count)
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub(crate) enum TableOp {
    Batch { edits: Vec<TableOp> },
    DeleteTable,
    Style { id: String },
    ClearStyleOverrides,
    ThemeRows { color: String },
    Move { dx: i32, dy: i32 },
    Margins { row: usize, col: usize, rows: usize, cols: usize, padding: [Option<u32>; 4] },
    ResizeColumn { col: usize, width: u32 },
    Divide { row: usize, col: usize, rows: usize, cols: usize },
    StyleFlags {
        #[serde(rename = "firstRow")]
        first_row: bool,
        #[serde(rename = "lastRow")]
        last_row: bool,
        #[serde(rename = "firstCol")]
        first_col: bool,
        #[serde(rename = "lastCol")]
        last_col: bool,
        #[serde(rename = "bandRow")]
        band_row: bool,
        #[serde(rename = "bandCol")]
        band_col: bool,
    },
    Paste {
        row: usize, col: usize, values: Vec<Vec<String>>,
        #[serde(default)]
        styles: Vec<Vec<crate::document::RunStyle>>,
        #[serde(default)]
        fills: Vec<Vec<Option<String>>>,
    },
    Rename {
        name: String,
    },
    ResizeRow { row: usize, height: u32 },
    InsertRow {
        at: usize,
        size: Option<u32>,
        #[serde(default)]
        values: Vec<String>,
    },
    InsertColumn {
        at: usize,
        size: Option<u32>,
    },
    DeleteRow {
        at: usize,
    },
    DeleteColumn {
        at: usize,
    },
    Merge {
        row: usize,
        col: usize,
        rows: usize,
        cols: usize,
    },
    Split {
        row: usize,
        col: usize,
    },
    SetBorders {
        area: [usize; 4],
        range: BorderRange,
        #[serde(default)]
        mode: BorderMode,
        #[serde(default)]
        erase: bool,
        color: Option<String>,
        #[serde(rename = "widthPt")]
        width_pt: Option<f64>,
        dash: Option<LineDash>,
    },
    SetBorderGradient {
        row: usize,
        col: usize,
        side: TableBorderSide,
        gradient: Gradient,
    },
    SetBorderPaint {
        row: usize,
        col: usize,
        side: TableBorderSide,
        paint: Option<Paint>,
    },
    SetBorderStroke {
        row: usize,
        col: usize,
        side: TableBorderSide,
        stroke: BorderStrokeEdit,
    },
    SetCellFill {
        row: usize,
        col: usize,
        fill: Option<FillStyle>,
    },
    #[serde(skip_deserializing)]
    SetCellPicture {
        area: [usize; 4],
        picture: BackgroundPicture,
    },
    SetCellPictureLayout {
        row: usize,
        col: usize,
        crop: Option<[i32; 4]>,
        inset: Option<[i32; 4]>,
    },
    SetCellPictureLuminance {
        row: usize,
        col: usize,
        brightness: Option<i32>,
        contrast: Option<i32>,
    },
}

#[derive(Clone, Deserialize)]
pub(crate) struct BorderStrokeEdit {
    width: Option<f64>,
    dash: Option<LineDash>,
    cap: Option<LineCap>,
    compound: Option<LineCompound>,
}

enum BorderEdit {
    Paint(Option<Paint>),
    Stroke(BorderStrokeEdit),
}

fn scoped_node<'a, 'b>(doc: &'a Document<'b>) -> Result<Node<'a, 'b>> {
    let root = doc.root_element();
    ensure!(root.has_tag_name("scope"), "缺少表格命名空间");
    let mut children = root.children().filter(Node::is_element);
    let frame = children.next().context("表格结构不存在")?;
    ensure!(
        frame.has_tag_name("graphicFrame") && children.next().is_none(),
        "表格结构无效"
    );
    Ok(frame)
}

fn apply_spans(xml: &mut String, mut spans: Vec<(Range<usize>, String)>) {
    spans.sort_by_key(|(range, _)| range.start);
    for (range, value) in spans.into_iter().rev() {
        xml.replace_range(range, &value);
    }
}

fn merge_bullet_links(
    root: Node<'_, '_>,
    links: &mut std::collections::BTreeMap<String, String>,
    assets: &std::collections::BTreeMap<String, MarkerImage>,
) {
    for id in super::picture::bullet_references(root) {
        if let Some(marker) = assets.get(id) {
            links.entry(id.to_owned()).or_insert_with(|| marker.asset());
        }
    }
}

pub(crate) fn cell_picture_relation(image: &InsertedImage) -> String {
    format!("rId-aaw-cell-{}.{}", image.digest, image.format.extension())
}

const CELL_PICTURE_PART_PREFIX: &str = "rId-aaw-cell-part-";

fn existing_cell_picture_relation(part: &str) -> Result<String> {
    let mut id = String::from(CELL_PICTURE_PART_PREFIX);
    for byte in part.bytes() {
        write!(id, "{byte:02x}")?;
    }
    Ok(id)
}

pub(super) fn cell_picture_source_part(id: &str) -> Option<String> {
    let encoded = id.strip_prefix(CELL_PICTURE_PART_PREFIX)?;
    if encoded.len() % 2 != 0 || !encoded.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    let bytes = (0..encoded.len())
        .step_by(2)
        .map(|start| u8::from_str_radix(&encoded[start..start + 2], 16))
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    let part = String::from_utf8(bytes).ok()?;
    if part.contains(['\\', '#'])
        || part.chars().any(char::is_control)
        || part
            .split('/')
            .any(|segment| matches!(segment, "" | "." | ".."))
        || super::picture::mime(&part).is_none()
    {
        return None;
    }
    Some(part)
}

pub(super) fn cell_picture_references<'a, 'i: 'a>(
    root: Node<'a, 'i>,
) -> impl Iterator<Item = &'a str> {
    root.descendants()
        .filter(|node| node.has_tag_name((DRAWING_NS, "tcPr")))
        .filter_map(geometry::paint_node)
        .filter(|fill| fill.has_tag_name((DRAWING_NS, "blipFill")))
        .filter_map(|fill| {
            children(fill, "blip")
                .next()?
                .descendants()
                .find_map(|node| {
                    node.attribute((R, "embed"))
                        .filter(|id| id.starts_with("rId-aaw-cell-"))
                })
        })
}

fn staged_picture_links(
    root: Node<'_, '_>,
    base: &Arc<BTreeMap<String, String>>,
) -> Arc<BTreeMap<String, String>> {
    let mut links = Arc::clone(base);
    for id in cell_picture_references(root) {
        if links.contains_key(id) {
            continue;
        }
        let source = cell_picture_source_part(id).or_else(|| {
            let file = id.strip_prefix("rId-aaw-cell-")?;
            InsertedImage::from_part(&format!("ppt/media/aaw-{file}")).map(|image| image.part())
        });
        if let Some(part) = source {
            Arc::make_mut(&mut links).insert(id.to_owned(), part);
        }
    }
    links
}

pub(crate) fn restore_table(
    table: &Table,
    xml: &str,
    bullet_assets: &std::collections::BTreeMap<String, MarkerImage>,
) -> Result<Table> {
    let native = table.native.as_ref().context("此格式不支持表格结构编辑")?;
    let slide = table.id.rsplit_once('#').context("表格标识无效")?.0;
    let doc = Document::parse(xml)?;
    let mut links = native.bullet_links.clone();
    merge_bullet_links(doc.root(), &mut links, bullet_assets);
    let mut next = read(
        slide,
        scoped_node(&doc)?,
        table.rows[0][0].layer,
        &native.theme,
        &Default::default(),
        &[(doc.root(), links)],
        &staged_picture_links(doc.root(), &native.picture_links),
    )?;
    ensure!(next.id == table.id, "表格标识已改变");
    next.native.as_mut().unwrap().xml = xml.to_owned();
    Ok(next)
}

pub(crate) fn translate_table(table: &Table, axis: usize, delta: i64) -> Result<Table> {
    let xml = table.layout().context("此表格不支持结构编辑")?;
    let doc = Document::parse(xml)?;
    let frame = scoped_node(&doc)?;
    let off = children(frame, "xfrm")
        .next()
        .and_then(|transform| children(transform, "off").next())
        .context("缺少表格位置")?;
    let attribute = off
        .attribute_node(["x", "y"][axis])
        .context("缺少表格坐标")?;
    let position = attribute.value().parse::<i64>()? + delta;
    let mut next = table.clone();
    next.native
        .as_mut()
        .unwrap()
        .xml
        .replace_range(attribute.range_value(), &position.to_string());
    let delta = delta as f64 / crate::document::EMU_PER_PIXEL;
    next.bounds[axis] += delta;
    for cell in next.rows.iter_mut().flatten() {
        if axis == 0 {
            cell.x += delta;
        } else {
            cell.y += delta;
        }
    }
    for border in &mut next.borders {
        border.points[axis] += delta;
        border.points[axis + 2] += delta;
    }
    Ok(next)
}

pub(super) fn patch_template_frame(
    frame: Node<'_, '_>,
    xml: &str,
    before: PlaceholderFrame,
    after: PlaceholderFrame,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    let transform = children(frame, "xfrm").next().context("缺少表格变换")?;
    if before.origin != after.origin {
        let [x, y] = after.origin.context("缺少表格位置")?;
        let off = children(transform, "off").next().context("缺少表格位置")?;
        patch_attributes(
            off,
            xml,
            [("x", Some(x.to_string())), ("y", Some(y.to_string()))],
            spans,
        )?;
    }
    let previous = before.extent.context("缺少表格尺寸")?;
    let desired = after.extent.context("缺少表格尺寸")?;
    if previous == desired {
        return Ok(());
    }
    let ext = children(transform, "ext").next().context("缺少表格尺寸")?;
    let tbl = named(frame, "tbl").context("缺少表格")?;
    let grid = children(tbl, "tblGrid").next().context("缺少表格列宽")?;
    for (axis, (attr, elements, size_attr)) in [
        ("cx", children(grid, "gridCol").collect::<Vec<_>>(), "w"),
        ("cy", children(tbl, "tr").collect::<Vec<_>>(), "h"),
    ]
    .into_iter()
    .enumerate()
    {
        let extent = desired[axis];
        if extent == previous[axis] {
            continue;
        }
        let mut widths = Vec::new();
        let mut total = 0_i128;
        for item in elements {
            let attr = item.attribute_node(size_attr).context("缺少行列尺寸")?;
            let size = axis_size(size_attr, attr.value().parse()?);
            let size = if size == 0 { AUTO_ROW_EMU } else { size };
            ensure!(size > 0, "无效表格行列尺寸");
            total += i128::from(size);
            widths.push((attr.range_value(), total));
        }
        ensure!(total > 0, "缺少表格行列");
        let mut previous_edge = 0_i128;
        for (range, edge) in widths {
            let scaled_edge = (edge * i128::from(extent) + total / 2) / total;
            let size = scaled_edge - previous_edge;
            ensure!(size > 0, "表格行列缩得太小");
            spans.push((range, size.to_string()));
            previous_edge = scaled_edge;
        }
        patch_attributes(ext, xml, [(attr, Some(extent.to_string()))], spans)?;
    }
    Ok(())
}

pub(crate) fn reposition_table(
    table: &Table,
    [x, y, width, height]: [f64; 4],
    rotation: f64,
    flips: [bool; 2],
) -> Result<Table> {
    use crate::document::{EMU_PER_PIXEL, UNITS_PER_DEGREE};
    let dx = ((x - table.bounds[0]) * EMU_PER_PIXEL).round() as i64;
    let dy = ((y - table.bounds[1]) * EMU_PER_PIXEL).round() as i64;
    let mut next = translate_table(&translate_table(table, 0, dx)?, 1, dy)?;
    if next.rotation != rotation || next.frame_extent != [width, height] || next.flips != flips {
        let xml = &mut next.native.as_mut().unwrap().xml;
        let doc = Document::parse(xml)?;
        let transform = children(scoped_node(&doc)?, "xfrm")
            .next()
            .context("缺少表格变换")?;
        let mut spans = Vec::new();
        let mut additions = String::new();
        let units = (rotation * UNITS_PER_DEGREE).round() as i32;
        for (key, value, changed) in [
            ("rot", units, next.rotation != rotation),
            ("flipH", i32::from(flips[0]), next.flips[0] != flips[0]),
            ("flipV", i32::from(flips[1]), next.flips[1] != flips[1]),
        ] {
            if !changed {
                continue;
            }
            if let Some(attr) = transform.attribute_node(key) {
                spans.push((attr.range_value(), value.to_string()));
            } else {
                write!(additions, r#" {key}="{value}""#)?;
            }
        }
        if !additions.is_empty() {
            let at = children(transform, "off")
                .next()
                .context("缺少表格位置")?
                .range()
                .start;
            let end = xml[..at].rfind('>').context("表格变换标签损坏")?;
            spans.push((end..end, additions));
        }
        let ext = children(transform, "ext").next().context("缺少表格大小")?;
        for (index, (key, value)) in [("cx", width), ("cy", height)].into_iter().enumerate() {
            if value != next.frame_extent[index] {
                let attr = ext.attribute_node(key).context("缺少表格尺寸")?;
                spans.push((
                    attr.range_value(),
                    ((value * EMU_PER_PIXEL).round() as i64).to_string(),
                ));
            }
        }
        apply_spans(xml, spans);
        next.rotation = rotation;
        next.frame_extent = [width, height];
        next.flips = flips;
    }
    Ok(next)
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum BorderRange {
    All,
    Inside,
    Horizontal,
    Vertical,
    Outside,
    Top,
    Right,
    Bottom,
    Left,
    DiagonalDown,
    DiagonalUp,
    None,
}

// 省略 mode 时保留 CLI 及手绘边框的完整画笔语义。
#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum BorderMode {
    #[default]
    Paint,
    Range,
    Color,
    Width,
    Dash,
}

// CLI 和画布共用同一份网格。相邻合并格只有整条边都落在选区时才可以同步。
fn range_borders(
    table: &Table,
    area: [usize; 4],
    range: BorderRange,
    erase: bool,
    color: Option<String>,
    width_pt: Option<f64>,
    dash: Option<LineDash>,
    mode: BorderMode,
) -> Result<(Vec<TableOp>, Vec<TableOp>)> {
    let existing = matches!(mode, BorderMode::Color | BorderMode::Width | BorderMode::Dash);
    ensure!(!existing || (!erase && range != BorderRange::None), "单项修改不能清除框线");
    ensure!(mode != BorderMode::Color || color.is_some(), "请指定 color");
    ensure!(mode != BorderMode::Width || width_pt.is_some(), "请指定 widthPt");
    ensure!(mode != BorderMode::Dash || dash.is_some(), "请指定 dash");
    let dash = dash.unwrap_or_default();
    let [row, col, rows, cols] = area;
    let h = table.rows.len();
    let w = table.rows[0].len();
    ensure!(
        row > 0
            && col > 0
            && rows > 0
            && cols > 0
            && rows <= h.saturating_sub(row - 1)
            && cols <= w.saturating_sub(col - 1),
        "表格边框选区越界"
    );
    let (r0, c0) = (row - 1, col - 1);
    let (r1, c1) = (r0 + rows, c0 + cols);
    let owners = cell_owners(&table.rows);
    let mut edges = std::collections::BTreeSet::new();
    for r in r0..r1 {
        for c in c0..c1 {
            let [y, x] = owners[r][c].context("表格单元格缺失")?;
            let cell = table.rows[y][x].cell.as_ref().unwrap();
            let (b, d) = (y + cell.row_span, x + cell.col_span);
            ensure!(
                y >= r0 && x >= c0 && b <= r1 && d <= c1,
                "请选择完整的合并单元格"
            );
            if [r, c] != [y, x] {
                continue;
            }
            // 属性编辑也覆盖已有斜线；添加“所有框线”不会新画斜线。
            if existing && range == BorderRange::All {
                edges.insert((4, y, x));
                edges.insert((5, y, x));
            }
            if matches!(range, BorderRange::DiagonalDown | BorderRange::None) {
                edges.insert((4, y, x));
            }
            if matches!(range, BorderRange::DiagonalUp | BorderRange::None) {
                edges.insert((5, y, x));
            }
            if matches!(range, BorderRange::DiagonalDown | BorderRange::DiagonalUp) {
                continue;
            }
            for (i, outer) in [y == r0, d == c1, b == r1, x == c0].into_iter().enumerate() {
                let horizontal = i % 2 == 0;
                if !match range {
                    BorderRange::All | BorderRange::None => true,
                    BorderRange::Inside => !outer,
                    BorderRange::Horizontal => !outer && horizontal,
                    BorderRange::Vertical => !outer && !horizontal,
                    BorderRange::Outside => outer,
                    _ => {
                        outer
                            && range
                                == [
                                    BorderRange::Top,
                                    BorderRange::Right,
                                    BorderRange::Bottom,
                                    BorderRange::Left,
                                ][i]
                    }
                } {
                    continue;
                }
                edges.insert((i, y, x));
                if !outer {
                    continue;
                }
                for k in if horizontal { x..d } else { y..b } {
                    let (a, z) = [
                        (y.wrapping_sub(1), k),
                        (k, d),
                        (b, k),
                        (k, x.wrapping_sub(1)),
                    ][i];
                    let Some(&Some([nr, nc])) = owners.get(a).and_then(|line| line.get(z)) else {
                        continue;
                    };
                    let neighbor = table.rows[nr][nc].cell.as_ref().unwrap();
                    let covered = if horizontal {
                        nc >= c0 && nc + neighbor.col_span <= c1
                    } else {
                        nr >= r0 && nr + neighbor.row_span <= r1
                    };
                    if covered {
                        edges.insert(((i + 2) % 4, nr, nc));
                    }
                }
            }
        }
    }
    ensure!(!edges.is_empty(), "选区内没有对应的边框");
    let erase = erase || range == BorderRange::None;
    let theme = table.native.as_ref().and_then(|n| n.theme.palette.as_ref());
    let color = color
        .or_else(|| theme.and_then(|(_, p)| p.colors.get("dk1").cloned()))
        .unwrap_or_else(|| "#000000".into());
    let paint = Paint {
        color: (!erase).then_some(color),
        opacity: 1.,
        ..Default::default()
    };
    let grid = &table.native.as_ref().context("缺少表格边框")?.grid.borders;
    let mut edits = Vec::new();
    let mut strokes = Vec::new();
    for (i, y, x) in edges {
        let (row, col, side) = (y + 1, x + 1, TableBorderSide::ALL[i]);
        let old = grid[y][x][i].as_ref().filter(|s| visible_border(s));
        if existing {
            let Some(style) = old else { continue };
            if i < 4 {
                let cell = table.rows[y][x].cell.as_ref().unwrap();
                let (axis, segments) = match i {
                    0 => (y, x..x + cell.col_span),
                    1 => (x + cell.col_span, y..y + cell.row_span),
                    2 => (y + cell.row_span, x..x + cell.col_span),
                    _ => (x, y..y + cell.row_span),
                };
                if !segments.into_iter().any(|k| {
                    shared_border_style(&table.rows, grid, &owners, i % 2 == 0, axis, k)
                        .is_some_and(|shown| same_border_appearance(shown, style))
                }) {
                    continue;
                }
            }
        }
        if erase || mode == BorderMode::Paint || mode == BorderMode::Color || old.is_none() {
            let mut paint = paint.clone();
            if mode == BorderMode::Color {
                let style = old.unwrap();
                if style.color == paint.color && style.gradient.is_none() {
                    continue;
                }
                paint.opacity = style.opacity;
            }
            edits.push(TableOp::SetBorderPaint { row, col, side, paint: Some(paint) });
        }
        if erase || mode == BorderMode::Color {
            continue;
        }
        let change_dash = mode != BorderMode::Width;
        let stroke = BorderStrokeEdit {
            width: (mode != BorderMode::Dash).then(|| width_pt.unwrap_or(0.75) / 0.75),
            dash: change_dash.then_some(dash),
            cap: change_dash.then_some(if dash == LineDash::SysDot { LineCap::Round } else { LineCap::Flat }),
            compound: (mode == BorderMode::Paint || old.is_none()).then_some(LineCompound::Single),
        };
        strokes.push(TableOp::SetBorderStroke { row, col, side, stroke });
    }
    Ok((edits, strokes))
}

pub(crate) fn edit_table(
    table: &Table,
    operation: TableOp,
    bullet_assets: &std::collections::BTreeMap<String, MarkerImage>,
    format: &impl Fn(&mut TextRun, crate::document::RunStyle) -> Result<()>,
) -> Result<Table> {
    if let TableOp::SetBorders {area, range, erase, color, width_pt, dash, mode} = operation {
        let (paints, strokes) = range_borders(table, area, range, erase, color, width_pt, dash, mode)?;
        // 一个阶段内每条边只出现一次。新增边必须先写颜色，下一阶段才能读取它的线宽。
        let mut next = None;
        for edits in [paints, strokes] {
            if !edits.is_empty() {
                next = Some(edit_table_grid(
                    next.as_ref().unwrap_or(table), TableOp::Batch { edits }, bullet_assets, format,
                )?);
            }
        }
        return Ok(next.unwrap_or_else(|| table.clone()));
    }
    // 各格属性可以共用 XML 坐标，同一格再次修改或结构变化时重新取坐标。
    if let TableOp::Batch { edits } = operation {
        ensure!(!edits.is_empty(), "表格批量操作为空");
        let mut current = table.clone();
        let mut pending = edits.into_iter().peekable();
        while let Some(edit) = pending.next() {
            ensure!(!matches!(edit, TableOp::Batch { .. }), "不支持嵌套表格操作");
            if matches!(edit, TableOp::SetBorders { .. }) {
                current = edit_table(&current, edit, bullet_assets, format)?;
                continue;
            }
            let operation = if is_track_size(&edit) {
                let mut group = vec![edit];
                while let Some(next) = pending.next_if(is_track_size) {
                    group.push(next);
                }
                TableOp::Batch { edits: group }
            } else if let Some(target) = independent_cell(&edit) {
                let mut seen = std::collections::BTreeSet::from([target]);
                let mut group = vec![edit];
                while let Some(next) = pending.next_if(|op| independent_cell(op).is_some_and(|key| seen.insert(key))) {
                    group.push(next);
                }
                TableOp::Batch { edits: group }
            } else {
                edit
            };
            current = edit_table_grid(&current, operation, bullet_assets, format)?;
        }
        return Ok(current);
    }
    edit_table_grid(table, operation, bullet_assets, format)
}

fn independent_cell(op: &TableOp) -> Option<(usize, usize)> {
    match op {
        TableOp::SetCellFill { row, col, .. }
        | TableOp::SetBorderPaint { row, col, .. }
        | TableOp::SetBorderStroke { row, col, .. }
        | TableOp::SetBorderGradient { row, col, .. } => Some((*row, *col)),
        _ => None,
    }
}

fn edit_table_grid(
    table: &Table,
    operation: TableOp,
    bullet_assets: &BTreeMap<String, MarkerImage>,
    format: &impl Fn(&mut TextRun, crate::document::RunStyle) -> Result<()>,
) -> Result<Table> {
    if let TableOp::Move { dx, dy } = operation {
        return translate_table(&translate_table(table, 0, i64::from(dx))?, 1, i64::from(dy));
    }
    let native = table.native.as_ref().context("此格式不支持表格结构编辑")?;
    let path = table.id.rsplit_once('#').context("表格标识无效")?.0;
    let mut xml = native.xml.clone();
    let doc = Document::parse(&xml)?;
    let frame = scoped_node(&doc)?;
    let tbl = named(frame, "tbl").context("缺少表格")?;
    let mut visible_text: Edits = table.text_values().collect();
    if let TableOp::Paste { row, col, values, styles, .. } = &operation {
        let top = row.checked_sub(1).context("行号从 1 开始")?;
        let left = col.checked_sub(1).context("列号从 1 开始")?;
        for (r, line) in values.iter().enumerate() {
            for (c, text) in line.iter().enumerate() {
                let cell = table.rows.get(top.saturating_add(r))
                    .and_then(|cells| cells.get(left.saturating_add(c))).context("粘贴区域越界")?;
                if cell.cell.as_ref().is_some_and(|tc| tc.covered) && text.is_empty() {
                    continue;
                }
                ensure!(cell.editable && !cell.cell.as_ref().is_some_and(|tc| tc.covered), "粘贴区域包含不可编辑单元格");
                let mut flow = replacement_paragraphs(cell, text)?;
                if let Some(style) = styles.get(r).and_then(|line| line.get(c)) {
                    for run in flow.paragraphs.iter_mut().flat_map(|p| &mut p.runs) {
                        format(run, style.clone())?;
                    }
                }
                visible_text.insert(Field::TextFlow.key(&cell.id), flow.encode());
            }
        }
    }
    let mut spans = Vec::new();
    patch(path, frame, tbl, &xml, &visible_text, &mut spans)?;
    apply_spans(&mut xml, spans);
    let doc = Document::parse(&xml)?;
    let frame = scoped_node(&doc)?;
    let spans = change_grid(frame, &xml, operation, &native.grid)?;
    apply_spans(&mut xml, spans);
    restore_table(table, &xml, bullet_assets)
}

const DRAWING_NS: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PRESENTATION_NS: &str = "http://schemas.openxmlformats.org/presentationml/2006/main";
pub(super) const TABLE_URI: &str = "http://schemas.openxmlformats.org/drawingml/2006/table";
const MERGE_ATTRIBUTES: [&str; 4] = ["rowSpan", "gridSpan", "vMerge", "hMerge"];
const CELL_MARGINS: [&str; 4] = ["marL", "marT", "marR", "marB"];

fn cell_text_layout(cell: Node<'_, '_>, props: Option<Node<'_, '_>>) -> Option<TextBodyLayout> {
    let mut layout = super::geometry::text_layout(super::geometry::text_body_node(cell)?)?;
    for (value, name) in layout.insets.iter_mut().zip(CELL_MARGINS) {
        *value = props
            .and_then(|props| props.attribute(name))
            .map(str::parse)
            .transpose()
            .ok()?;
    }
    Some(layout)
}

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct TableSpec {
    pub placeholder: Option<String>,
    pub layout_version: Option<u64>,
    pub rows: Option<usize>,
    pub cols: Option<usize>,
    pub data: Vec<Vec<String>>,
    pub name: Option<String>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub col_widths: Vec<f64>,
    pub style_id: Option<String>,
    pub header_fill: Option<String>,
    pub body_fill: Option<String>,
    pub styles: Vec<Vec<crate::document::RunStyle>>,
    pub fills: Vec<Vec<Option<String>>>,
    pub merges: Vec<[usize; 4]>,
}

pub(crate) struct TableBlueprint {
    pub x: i64,
    pub y: i64,
    pub widths: Vec<i64>,
    pub heights: Vec<i64>,
    pub fills: [Option<String>; 2],
    style_id: Option<String>,
    style_flags: [bool; 6],
    pub name: String,
    data: Vec<Vec<String>>,
}

impl TableBlueprint {
    pub fn value(&self, row: usize, col: usize) -> &str {
        self.data
            .get(row)
            .and_then(|cells| cells.get(col))
            .map_or("", String::as_str)
    }
}

pub(crate) fn plan_table(
    number: u32,
    deck_size: [f64; 2],
    spec: TableSpec,
) -> Result<TableBlueprint> {
    let rows = spec.rows.unwrap_or(if spec.data.is_empty() {
        3
    } else {
        spec.data.len()
    });
    let data_cols = spec.data.iter().map(Vec::len).max().unwrap_or(0);
    let cols = spec
        .cols
        .unwrap_or(data_cols.max(if spec.data.is_empty() { 3 } else { 1 }));
    ensure!(
        rows > 0 && cols > 0 && rows.checked_mul(cols).is_some_and(|count| count <= 65536),
        "表格行列数无效"
    );
    ensure!(
        spec.data.len() <= rows && data_cols <= cols,
        "初始文字超出表格范围"
    );
    let units = |px: f64| -> Result<i64> {
        let emu = (px * 9525.).round();
        ensure!(
            (i32::MIN as f64..=i32::MAX as f64).contains(&emu),
            "表格尺寸越界"
        );
        Ok(emu as i64)
    };
    let height = units(spec.height.unwrap_or(rows as f64 * 44.))?;
    let widths = if spec.col_widths.is_empty() {
        let width = units(spec.width.unwrap_or(deck_size[0] * 0.6))?;
        ensure!(width >= cols as i64, "表格宽度须大于零");
        (0..cols as i64)
            .map(|i| width / cols as i64 + i64::from(i < width % cols as i64))
            .collect::<Vec<_>>()
    } else {
        ensure!(spec.col_widths.len() == cols, "列宽数量须与列数一致");
        spec.col_widths
            .iter()
            .map(|width| units(*width))
            .collect::<Result<_>>()?
    };
    let width = widths.iter().sum::<i64>();
    ensure!(
        width <= i32::MAX as i64 && widths.iter().all(|v| *v > 0) && height >= rows as i64,
        "行列尺寸须大于零"
    );
    let x = units(spec.x.unwrap_or((deck_size[0] - width as f64 / 9525.) / 2.))?;
    let y = units(
        spec.y
            .unwrap_or((deck_size[1] - height as f64 / 9525.) / 2.),
    )?;
    if let Some(id) = &spec.style_id {
        ensure!(builtin_styles().contains_key(id.as_str()), "未知表格样式");
    }
    let color = |value: Option<&str>, default: &str| -> Result<Option<String>> {
        if spec.style_id.is_some() && value.is_none() {
            return Ok(None);
        }
        let hex = value.unwrap_or(default).trim_start_matches('#');
        ensure!(
            hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()),
            "表格颜色须为六位 RGB"
        );
        Ok(Some(hex.to_ascii_uppercase()))
    };
    let heights = (0..rows as i64)
        .map(|r| height / rows as i64 + i64::from(r < height % rows as i64))
        .collect();
    Ok(TableBlueprint {
        x,
        y,
        widths,
        heights,
        fills: [
            color(spec.header_fill.as_deref(), "DCE8F6")?,
            color(spec.body_fill.as_deref(), "FFFFFF")?,
        ],
        style_id: spec.style_id,
        style_flags: DEFAULT_STYLE_FLAGS,
        name: spec.name.unwrap_or_else(|| format!("表格 {number}")),
        data: spec.data,
    })
}

const DEFAULT_STYLE_FLAGS: [bool; 6] = [true, false, false, false, true, false];
const STYLE_FLAGS: [&str; 6] = ["firstRow", "lastRow", "firstCol", "lastCol", "bandRow", "bandCol"];

pub(super) fn table_frame(
    number: u32,
    plan: &TableBlueprint,
    slot: Option<&LayoutTextSlot>,
) -> Result<String> {
    let x = plan.x;
    let y = plan.y;
    let width: i64 = plan.widths.iter().sum();
    let height: i64 = plan.heights.iter().sum();
    let name = escape(&plan.name).replace('"', "&quot;");
    let props = plan.style_id.as_ref().map_or_else(
        || "<a:tblPr/>".to_owned(),
        |id| {
            let attrs = STYLE_FLAGS.into_iter().zip(plan.style_flags).filter(|(_, on)| *on)
                .map(|(key, _)| format!(r#" {key}="1""#)).collect::<String>();
            format!(r#"<a:tblPr{attrs}><a:tableStyleId>{id}</a:tableStyleId></a:tblPr>"#)
        },
    );
    let text_color = if plan.style_id.is_some() { "" } else {
        r#"<a:solidFill><a:srgbClr val="26384C"/></a:solidFill>"#
    };
    let (marker, locks) = if let Some(slot) = slot {
        (
            super::placeholder::slot_markup(slot),
            r#"<a:graphicFrameLocks noGrp="1"/>"#,
        )
    } else {
        (String::new(), "")
    };
    let mut xml = format!(
        r#"<p:graphicFrame xmlns:p="{PRESENTATION_NS}" xmlns:a="{DRAWING_NS}"><p:nvGraphicFramePr><p:cNvPr id="{number}" name="{name}"/><p:cNvGraphicFramePr>{locks}</p:cNvGraphicFramePr><p:nvPr>{marker}</p:nvPr></p:nvGraphicFramePr><p:xfrm><a:off x="{x}" y="{y}"/><a:ext cx="{width}" cy="{height}"/></p:xfrm><a:graphic><a:graphicData uri="{TABLE_URI}"><a:tbl>{props}<a:tblGrid>"#
    );
    for width in &plan.widths {
        write!(xml, r#"<a:gridCol w="{width}"/>"#)?;
    }
    xml.push_str("</a:tblGrid>");
    for (r, row_height) in plan.heights.iter().enumerate() {
        let fill = &plan.fills[usize::from(r > 0)];
        write!(xml, r#"<a:tr h="{row_height}">"#)?;
        for c in 0..plan.widths.len() {
            let value = plan.value(r, c);
            if value.is_empty() {
                write!(xml, r#"<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr sz="1800">{text_color}</a:endParaRPr></a:p></a:txBody><a:tcPr>"#)?;
            } else {
                xml.push_str("<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>");
                for line in value.split('\n') {
                    write!(
                        xml,
                        r#"<a:p><a:r><a:rPr sz="1800">{text_color}</a:rPr><a:t>{}</a:t></a:r></a:p>"#,
                        escape(line.trim_end_matches('\r'))
                    )?;
                }
                xml.push_str("</a:txBody><a:tcPr>");
            }
            if plan.style_id.is_none() {
                for edge in ["lnL", "lnR", "lnT", "lnB"] {
                    write!(xml, r#"<a:{edge} w="9525"><a:solidFill><a:srgbClr val="B7C6D8"/></a:solidFill></a:{edge}>"#)?;
                }
            }
            if let Some(fill) = fill {
                write!(xml, r#"<a:solidFill><a:srgbClr val="{fill}"/></a:solidFill>"#)?;
            }
            xml.push_str("</a:tcPr></a:tc>");
        }
        xml.push_str("</a:tr>");
    }
    xml.push_str("</a:tbl></a:graphicData></a:graphic></p:graphicFrame>");
    Ok(xml)
}

pub(crate) fn new_table(
    slide: &str,
    number: u32,
    layer: usize,
    deck_size: [f64; 2],
    spec: TableSpec,
    source: (&[u8], &str),
    slot: Option<&LayoutTextSlot>,
) -> Result<Table> {
    let plan = plan_table(number, deck_size, spec)?;
    let xml = format!("<scope>{}</scope>", table_frame(number, &plan, slot)?);
    read_new_table(
        &format!("{slide}#{number}"),
        layer,
        &xml,
        source,
        &Default::default(),
    )
}

pub(crate) fn read_new_table(
    id: &str,
    layer: usize,
    xml: &str,
    source: (&[u8], &str),
    bullet_assets: &std::collections::BTreeMap<String, MarkerImage>,
) -> Result<Table> {
    let slide = id.rsplit_once('#').context("表格标识无效")?.0;
    let doc = Document::parse(xml)?;
    let mut links = std::collections::BTreeMap::new();
    merge_bullet_links(doc.root(), &mut links, bullet_assets);
    // Newly inserted tables need the same fill and line reference matrix as existing ones.
    let mut archive = ZipArchive::new(Cursor::new(source.0))?;
    let page = part(&mut archive, source.1)?;
    let theme = table_theme::SlideTheme::load(&mut archive, source.1, Document::parse(&page)?.root_element(), true)?;
    let mut table = read(
        slide,
        scoped_node(&doc)?,
        layer,
        &Arc::new(theme),
        &Default::default(),
        &[(doc.root(), links)],
        &staged_picture_links(doc.root(), &Default::default()),
    )?;
    ensure!(table.id == id, "表格标识已改变");
    table.native.as_mut().unwrap().xml = xml.to_owned();
    Ok(table)
}

fn blank_cell(template: Node<'_, '_>, xml: &str, text: &str) -> String {
    let props = children(template, "tcPr")
        .next()
        .map(|props| {
            let mut clean = xml[props.range()].to_owned();
            if let Some(ext) = children(props, "extLst").next() {
                clean.replace_range(
                    ext.range().start - props.range().start..ext.range().end - props.range().start,
                    "",
                );
            }
            clean
        })
        .unwrap_or_else(|| "<a:tcPr/>".into());
    let paragraph = if text.is_empty() {
        "<a:p/>".into()
    } else {
        format!("<a:p><a:r><a:t>{}</a:t></a:r></a:p>", escape(text))
    };
    format!(
        r#"<a:tc xmlns:a="{DRAWING_NS}"><a:txBody><a:bodyPr/><a:lstStyle/>{paragraph}</a:txBody>{props}</a:tc>"#
    )
}

fn cell_xml(cell: Node<'_, '_>, xml: &str) -> String {
    rewrite_cell(cell, xml, Vec::new())
}

fn rewrite_cell(cell: Node<'_, '_>, xml: &str, mut spans: Vec<(Range<usize>, String)>) -> String {
    for a in cell
        .attributes()
        .filter(|a| a.namespace().is_none() && MERGE_ATTRIBUTES.contains(&a.name()))
    {
        let start = xml[..a.range().start]
            .trim_end_matches(char::is_whitespace)
            .len();
        spans.push((start..a.range().end, String::new()));
    }
    let mut value = xml[cell.range()].to_owned();
    let start = cell.range().start;
    for (range, _) in &mut spans {
        *range = range.start - start..range.end - start;
    }
    apply_spans(&mut value, spans);
    value
}

fn mark_cell(cell: &mut String, [rows, cols, row, col]: [usize; 4]) {
    let mut attributes = String::new();
    if row == 0 && rows > 1 {
        attributes.push_str(&format!(r#" rowSpan="{rows}""#));
    }
    if col == 0 && cols > 1 {
        attributes.push_str(&format!(r#" gridSpan="{cols}""#));
    }
    if row > 0 {
        attributes.push_str(r#" vMerge="1""#);
    }
    if col > 0 {
        attributes.push_str(r#" hMerge="1""#);
    }
    let end = cell
        .find(|ch: char| ch.is_whitespace() || ch == '>' || ch == '/')
        .unwrap();
    cell.insert_str(end, &attributes);
}

type Regions = Vec<([usize; 2], [usize; 2])>;

fn covered_cell(cell: Node<'_, '_>) -> bool {
    ["hMerge", "vMerge"]
        .iter()
        .any(|key| matches!(cell.attribute(*key), Some("1" | "true" | "on")))
}

fn regions(nodes: &[Vec<Node<'_, '_>>]) -> Result<Regions> {
    let dims = [nodes.len(), nodes[0].len()];
    let mut boxes = Vec::new();
    let mut covered = vec![vec![false; dims[1]]; dims[0]];
    for (r, row) in nodes.iter().enumerate() {
        for (c, cell) in row.iter().enumerate() {
            let is_merged = covered_cell(*cell);
            ensure!(is_merged == covered[r][c], "表格的合并区域无效");
            if is_merged {
                continue;
            }
            let height = span(*cell, "rowSpan", dims[0] - r)?;
            let width = span(*cell, "gridSpan", dims[1] - c)?;
            for (i, group) in covered.iter_mut().enumerate().skip(r).take(height) {
                for (j, seen) in group.iter_mut().enumerate().skip(c).take(width) {
                    ensure!(!*seen, "合并单元格有重叠");
                    *seen = (i, j) != (r, c);
                }
            }
            if height > 1 || width > 1 {
                boxes.push(([r, c], [height, width]));
            }
        }
    }
    Ok(boxes)
}

fn change_merge(
    nodes: &[Vec<Node<'_, '_>>],
    xml: &str,
    boxes: &Regions,
    row: usize,
    col: usize,
    join: Option<[usize; 2]>,
) -> Result<Vec<(Range<usize>, String)>> {
    let start = [
        row.checked_sub(1).context("行号从 1 开始")?,
        col.checked_sub(1).context("列号从 1 开始")?,
    ];
    ensure!(
        start[0] < nodes.len() && start[1] < nodes[0].len(),
        "表格位置越界"
    );
    let Some(count) = join else {
        let &([r, c], [h, w]) = boxes
            .iter()
            .find(|(origin, size)| {
                (0..2).all(|axis| (origin[axis]..origin[axis] + size[axis]).contains(&start[axis]))
            })
            .context("所选单元格未合并")?;
        return Ok(nodes[r..r + h]
            .iter()
            .flat_map(|row| &row[c..c + w])
            .map(|cell| (cell.range(), cell_xml(*cell, xml)))
            .collect());
    };
    ensure!(
        count != [1, 1] && count[0] > 0 && count[1] > 0,
        "请选择多个单元格"
    );
    ensure!(
        count[0] <= nodes.len() - start[0] && count[1] <= nodes[0].len() - start[1],
        "合并范围越界"
    );
    let end = [start[0] + count[0], start[1] + count[1]];
    for (origin, size) in boxes {
        let overlaps = (0..2).all(|a| start[a] < origin[a] + size[a] && origin[a] < end[a]);
        ensure!(
            !overlaps || (0..2).all(|a| start[a] <= origin[a] && origin[a] + size[a] <= end[a]),
            "请选择完整的已有合并区域"
        );
    }
    let mut cells = Vec::new();
    let mut joined = String::new();
    for row in &nodes[start[0]..end[0]] {
        for cell in &row[start[1]..end[1]] {
            let body = children(*cell, "txBody").next().context("单元格缺少文字")?;
            let paragraphs: Vec<_> = children(body, "p").collect();
            let first = paragraphs.first().context("单元格缺少段落")?;
            let last = paragraphs.last().unwrap();
            let range = first.range().start..last.range().end;
            if paragraphs.iter().any(|p| {
                p.descendants().any(|n| {
                    n.has_tag_name("fld")
                        || n.has_tag_name("br")
                        || (n.has_tag_name("t") && n.text().is_some_and(|text| !text.is_empty()))
                })
            }) {
                joined.push_str(&xml[range.clone()]);
            }
            let empty = first
                .children()
                .filter(|n| n.has_tag_name("pPr") || n.has_tag_name("endParaRPr"))
                .map(|n| &xml[n.range()])
                .collect::<String>();
            cells.push((
                *cell,
                range,
                format!(r#"<a:p xmlns:a="{DRAWING_NS}">{empty}</a:p>"#),
            ));
        }
    }
    Ok(cells
        .into_iter()
        .enumerate()
        .map(|(i, (cell, range, empty))| {
            let paragraphs = if i == 0 && !joined.is_empty() {
                std::mem::take(&mut joined)
            } else {
                empty
            };
            let mut markup = rewrite_cell(cell, xml, vec![(range, paragraphs)]);
            mark_cell(
                &mut markup,
                [count[0], count[1], i / count[1], i % count[1]],
            );
            (cell.range(), markup)
        })
        .collect())
}

fn insert_cell_child(
    parent: Node<'_, '_>,
    xml: &str,
    before: Option<Node<'_, '_>>,
    child: String,
) -> Result<(Range<usize>, String)> {
    let start = parent.range().start;
    let opening = super::opening_end(parent, xml)?;
    if xml.as_bytes()[opening - 1] == b'/' {
        let name = xml[start + 1..opening - 1]
            .split_whitespace()
            .next()
            .context("单元格标签无效")?;
        return Ok((opening - 1..opening + 1, format!(">{child}</{name}>")));
    }
    let at = before
        .map(|node| node.range().start)
        .or_else(|| xml[parent.range()].rfind("</").map(|offset| start + offset))
        .context("缺少单元格结束标签")?;
    Ok((at..at, child))
}

fn native_cap(cap: LineCap) -> &'static str {
    match cap {
        LineCap::Flat => "flat",
        LineCap::Round => "rnd",
        LineCap::Square => "sq",
    }
}

fn set_cell_fill(
    cell: Node<'_, '_>,
    xml: &str,
    fill: Option<FillStyle>,
) -> Result<(Range<usize>, String)> {
    let Some(mut fill) = fill else {
        let direct = children(cell, "tcPr").next().and_then(geometry::paint_node);
        return Ok((
            direct.context("该单元格没有局部填充")?.range(),
            String::new(),
        ));
    };
    match &mut fill {
        FillStyle::Paint(Paint {
            gradient: Some(gradient),
            ..
        }) => {
            gradient.normalize_with_linear_tile(true)?;
        }
        _ => fill.normalize()?,
    }
    let namespace = format!(r#" xmlns:a="{DRAWING_NS}""#);
    replace_cell_fill(cell, xml, geometry::fill_xml(&fill, &namespace))
}

fn replace_cell_fill(
    cell: Node<'_, '_>,
    xml: &str,
    markup: String,
) -> Result<(Range<usize>, String)> {
    let props = children(cell, "tcPr").next();
    if let Some(props) = props {
        if let Some(current) = geometry::paint_node(props) {
            return Ok((current.range(), markup));
        }
        let before = props
            .children()
            .find(|child| matches!(child.tag_name().name(), "headers" | "extLst"));
        return insert_cell_child(props, xml, before, markup);
    }
    insert_cell_child(
        cell,
        xml,
        None,
        format!(r#"<a:tcPr xmlns:a="{DRAWING_NS}">{markup}</a:tcPr>"#),
    )
}

fn set_cell_picture_layout(
    cell: Node<'_, '_>,
    xml: &str,
    crop: Option<[i32; 4]>,
    inset: Option<[i32; 4]>,
    inherited: Option<&BackgroundPicture>,
) -> Result<Vec<(Range<usize>, String)>> {
    ensure!(crop.is_some() || inset.is_some(), "没有图片布局变更");
    if let Some(inherited) = inherited {
        let mut picture = inherited.clone();
        if let Some(crop) = crop {
            picture.crop = Picture::validate_crop(crop)?;
        }
        if let Some(inset) = inset {
            ensure!(picture.tile.is_none(), "平铺图片没有拉伸留白");
            picture.inset = Picture::validate_crop(inset)?;
        }
        let relation = existing_cell_picture_relation(&picture.part)?;
        return Ok(vec![replace_cell_picture(cell, xml, &picture, &relation)?]);
    }
    let fill = children(cell, "tcPr")
        .next()
        .and_then(geometry::paint_node)
        .filter(|fill| fill.has_tag_name((DRAWING_NS, "blipFill")))
        .context("请选择带有本地图片填充的单元格")?;
    let tile = children(fill, "tile").next();
    let stretch = children(fill, "stretch").next();
    let mut spans = Vec::new();
    let markup = |name, [l, t, r, b]: [i32; 4]| {
        format!(r#"<a:{name} xmlns:a="{DRAWING_NS}" l="{l}" t="{t}" r="{r}" b="{b}"/>"#)
    };
    let attrs = |values: [i32; 4]| {
        ["l", "t", "r", "b"]
            .into_iter()
            .zip(values.map(|value| Some(value.to_string())))
    };
    if let Some(crop) = crop {
        let crop = Picture::validate_crop(crop)?;
        if let Some(rect) = children(fill, "srcRect").next() {
            patch_attributes(rect, xml, attrs(crop), &mut spans)?;
        } else {
            spans.push(insert_cell_child(
                fill,
                xml,
                tile.or(stretch),
                markup("srcRect", crop),
            )?);
        }
    }
    if let Some(inset) = inset {
        ensure!(tile.is_none(), "平铺图片没有拉伸留白");
        let inset = Picture::validate_crop(inset)?;
        if let Some(stretch) = stretch {
            if let Some(rect) = children(stretch, "fillRect").next() {
                patch_attributes(rect, xml, attrs(inset), &mut spans)?;
            } else {
                spans.push(insert_cell_child(
                    stretch,
                    xml,
                    None,
                    markup("fillRect", inset),
                )?);
            }
        } else {
            let inner = markup("fillRect", inset);
            spans.push(insert_cell_child(
                fill,
                xml,
                None,
                format!(r#"<a:stretch xmlns:a="{DRAWING_NS}">{inner}</a:stretch>"#),
            )?);
        }
    }
    Ok(spans)
}

fn set_cell_picture_luminance(
    cell: Node<'_, '_>,
    xml: &str,
    edit: [Option<i32>; 2],
    inherited: Option<&BackgroundPicture>,
) -> Result<Vec<(Range<usize>, String)>> {
    ensure!(edit.iter().any(Option::is_some), "没有图片亮度或对比度变更");
    ensure!(
        edit.iter()
            .flatten()
            .all(|value| (-100000..=100000).contains(value)),
        "图片亮度和对比度须在 -100% 到 100% 之间",
    );
    if let Some(inherited) = inherited {
        let mut picture = inherited.clone();
        picture.brightness = edit[0].unwrap_or(picture.brightness);
        picture.contrast = edit[1].unwrap_or(picture.contrast);
        let relation = existing_cell_picture_relation(&picture.part)?;
        return Ok(vec![replace_cell_picture(cell, xml, &picture, &relation)?]);
    }
    let blip = children(cell, "tcPr")
        .next()
        .and_then(geometry::paint_node)
        .filter(|fill| fill.has_tag_name((DRAWING_NS, "blipFill")))
        .and_then(|fill| children(fill, "blip").next())
        .context("请选择带有本地图片填充的单元格")?;
    let before = super::picture::luminance(blip)?;
    let after = [edit[0].unwrap_or(before[0]), edit[1].unwrap_or(before[1])];
    let mut spans = Vec::new();
    let markup = super::picture::patch_luminance(blip, xml, before, after, &mut spans)?;
    if !markup.is_empty() {
        spans.push(insert_cell_child(
            blip,
            xml,
            children(blip, "extLst").next(),
            markup,
        )?);
    }
    Ok(spans)
}

fn replace_cell_picture(
    cell: Node<'_, '_>,
    xml: &str,
    picture: &BackgroundPicture,
    relation: &str,
) -> Result<(Range<usize>, String)> {
    let markup = super::picture::background_xml(picture, relation).replacen(
        "<a:blipFill ",
        &format!(r#"<a:blipFill xmlns:a="{DRAWING_NS}" "#),
        1,
    );
    replace_cell_fill(cell, xml, markup)
}

#[test]
fn cell_picture_layout_inserts_crop_before_stretch_without_replacing_the_blip() -> Result<()> {
    let blip = r#"<a:blip r:embed="rIdExisting"><a:alphaModFix amt="80000"/></a:blip>"#;
    let mut xml = format!(
        r#"<a:tc xmlns:a="{DRAWING_NS}" xmlns:r="{R}"><a:tcPr><a:blipFill>{blip}</a:blipFill></a:tcPr></a:tc>"#,
    );
    let doc = Document::parse(&xml)?;
    let changes = set_cell_picture_layout(
        doc.root_element(),
        &xml,
        Some([25000, 0, 10000, 0]),
        Some([5000, 0, 0, 0]),
        None,
    )?;
    apply_spans(&mut xml, changes);
    assert!(xml.contains(blip));
    let doc = Document::parse(&xml)?;
    let fill = named(doc.root(), "blipFill").context("缺少图片填充")?;
    assert_eq!(
        fill.children()
            .filter(Node::is_element)
            .map(|child| child.tag_name().name())
            .collect::<Vec<_>>(),
        ["blip", "srcRect", "stretch"],
    );
    assert_eq!(
        named(fill, "srcRect").and_then(|rect| rect.attribute("l")),
        Some("25000")
    );
    assert_eq!(
        named(fill, "fillRect").and_then(|rect| rect.attribute("l")),
        Some("5000")
    );
    Ok(())
}

fn border_edit(edit: TableOp) -> (TableBorderSide, BorderEdit) {
    match edit {
        TableOp::SetBorderGradient { side, gradient, .. } => (
            side,
            BorderEdit::Paint(Some(Paint { gradient: Some(gradient), ..Default::default() })),
        ),
        TableOp::SetBorderPaint { side, paint, .. } => (side, BorderEdit::Paint(paint)),
        TableOp::SetBorderStroke { side, stroke, .. } => (side, BorderEdit::Stroke(stroke)),
        _ => unreachable!(),
    }
}

fn set_border(
    cell: Node<'_, '_>,
    xml: &str,
    side: TableBorderSide,
    style: Option<&TableBorderStyle>,
    edit: BorderEdit,
) -> Result<Vec<(Range<usize>, String)>> {
    let mut lines = Vec::new();
    let mut spans = patch_border(cell, xml, side, style, edit, &mut lines)?;
    insert_border_lines(cell, xml, lines, &mut spans)?;
    Ok(spans)
}

fn patch_border(
    cell: Node<'_, '_>,
    xml: &str,
    side: TableBorderSide,
    style: Option<&TableBorderStyle>,
    edit: BorderEdit,
    lines: &mut Vec<(TableBorderSide, String)>,
) -> Result<Vec<(Range<usize>, String)>> {
    let props = children(cell, "tcPr").next();
    let tag = side.xml();
    let direct = props.and_then(|props| children(props, tag).next());
    let namespace = format!(r#" xmlns:a="{DRAWING_NS}""#);
    let (paint, stroke_edit) = match edit {
        BorderEdit::Paint(None) => {
            return Ok(vec![(
                direct.context("该边线没有局部覆盖")?.range(),
                String::new(),
            )]);
        }
        BorderEdit::Paint(Some(mut paint)) => {
            if let Some(gradient) = &mut paint.gradient {
                gradient.normalize_with_linear_tile(true)?;
            } else {
                paint.normalize()?;
            }
            (paint, None)
        }
        BorderEdit::Stroke(stroke) => {
            let style = style
                .filter(|style| visible_border(style))
                .context("请先添加可见边线")?;
            let BorderStrokeEdit {
                width,
                dash,
                cap,
                compound,
            } = stroke;
            ensure!(
                width.is_some() || dash.is_some() || cap.is_some() || compound.is_some(),
                "没有边线样式变更"
            );
            ensure!(
                width.is_none_or(|width| (1. / 9525. ..=2112.).contains(&width)),
                "边线宽度超出范围"
            );
            if let Some(line) = direct {
                let mut spans = Vec::new();
                let attrs = [
                    (
                        "w",
                        width.map(|width| ((width * 9525.).round() as u32).to_string()),
                    ),
                    ("cap", cap.map(|cap| native_cap(cap).into())),
                    (
                        "cmpd",
                        compound.map(|compound| compound.native_name().into()),
                    ),
                ];
                patch_attributes(
                    line,
                    xml,
                    attrs.into_iter().filter(|(_, value)| value.is_some()),
                    &mut spans,
                )?;
                if let Some(dash) = dash {
                    let xmlns = if line.lookup_namespace_uri(Some("a")) == Some(DRAWING_NS) {
                        ""
                    } else {
                        &namespace
                    };
                    let markup =
                        format!("<a:prstDash{xmlns} val={}/>", serde_json::to_value(dash)?);
                    let span = if let Some(child) = geometry::dash_child(line) {
                        (child.range(), markup)
                    } else {
                        let before = line
                            .children()
                            .filter(Node::is_element)
                            .find(|node| Some(*node) != geometry::paint_node(line));
                        insert_cell_child(line, xml, before, markup)?
                    };
                    spans.push(span);
                }
                return Ok(spans);
            }
            (
                Paint {
                    color: style.color.clone(),
                    opacity: style.opacity,
                    binding: style.binding.clone(),
                    gradient: style.gradient.clone(),
                },
                Some(stroke),
            )
        }
    };
    if let Some(line) = direct {
        let xmlns = if line.lookup_namespace_uri(Some("a")) == Some(DRAWING_NS) {
            ""
        } else {
            &namespace
        };
        let markup = geometry::paint_xml(&paint, xmlns);
        let mut spans = vec![match geometry::paint_node(line) {
            Some(fill) => (fill.range(), markup),
            None => insert_cell_child(line, xml, line.first_element_child(), markup)?,
        }];
        if (paint.color.is_some() || paint.gradient.is_some())
            && line
                .attribute("w")
                .and_then(|width| width.parse::<u32>().ok())
                == Some(0)
        {
            patch_attributes(line, xml, [("w", Some("9525".into()))], &mut spans)?;
        }
        return Ok(spans);
    }
    let dash_override = stroke_edit.as_ref().and_then(|edit| edit.dash);
    let stroke = Stroke {
        paint,
        width: stroke_edit
            .as_ref()
            .and_then(|edit| edit.width)
            .unwrap_or_else(|| {
                style
                    .filter(|style| style.width > 0.)
                    .map_or(1., |style| style.width)
            }),
        dash: dash_override.unwrap_or_else(|| style.map_or(LineDash::Solid, |style| style.dash)),
        dash_pattern: if dash_override.is_some() {
            None
        } else {
            style.and_then(|style| style.dash_pattern.clone())
        },
        cap: stroke_edit
            .as_ref()
            .and_then(|edit| edit.cap)
            .unwrap_or_else(|| style.map_or(LineCap::Flat, |style| style.cap)),
        compound: stroke_edit
            .as_ref()
            .and_then(|edit| edit.compound)
            .unwrap_or_else(|| style.map_or(LineCompound::Single, |style| style.compound)),
        join: LineJoin::default(),
        alignment: LineAlignment::default(),
        miter_limit: None,
    };
    let cap = native_cap(stroke.cap);
    let width = (stroke.width * 9525.).round() as u32;
    let compound = stroke.compound.native_name();
    let paint = geometry::paint_xml(&stroke.paint, "");
    let dash = geometry::dash_xml(&stroke, "")?;
    let line = format!(
        r#"<a:{tag}{namespace} w="{width}" cap="{cap}" cmpd="{compound}">{paint}{dash}</a:{tag}>"#
    );
    lines.push((side, line));
    Ok(Vec::new())
}

// 多条边可能共用一个自闭合 tcPr，或同时插入在填充之前。按 OOXML 顺序合并同位置插入。
fn insert_border_lines(
    cell: Node<'_, '_>,
    xml: &str,
    mut lines: Vec<(TableBorderSide, String)>,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<()> {
    if lines.is_empty() {
        return Ok(());
    }
    let order = ["lnL", "lnR", "lnT", "lnB", "lnTlToBr", "lnBlToTr"];
    let slot = |name: &str| order.iter().position(|tag| *tag == name).unwrap_or(order.len());
    lines.sort_by_key(|(side, _)| slot(side.xml()));
    if let Some(props) = children(cell, "tcPr").next() {
        let mut chunks = BTreeMap::new();
        for (side, line) in lines {
            let before = props.children().filter(Node::is_element)
                .find(|node| slot(node.tag_name().name()) > slot(side.xml()));
            let (_, chunk) = chunks.entry(before.map(|n| n.range().start))
                .or_insert((before, String::new()));
            chunk.push_str(&line);
        }
        for (before, chunk) in chunks.into_values() {
            spans.push(insert_cell_child(props, xml, before, chunk)?);
        }
    } else {
        let body: String = lines.into_iter().map(|(_, line)| line).collect();
        let props = format!(r#"<a:tcPr xmlns:a="{DRAWING_NS}">{body}</a:tcPr>"#);
        spans.push(insert_cell_child(cell, xml, children(cell, "extLst").next(), props)?);
    }
    Ok(())
}

// Built-in style IDs and regional formatting exported from Windows PowerPoint
// by applying each style to a separate table. A document's own definition wins.
fn builtin_styles() -> &'static BTreeMap<&'static str, &'static str> {
    static INDEX: std::sync::OnceLock<BTreeMap<&str, &str>> = std::sync::OnceLock::new();
    INDEX.get_or_init(|| include_str!("table-styles.xml").lines().filter_map(|line| {
        let id = line.split_once("styleId=\"")?.1.split_once('"')?.0;
        Some((id, line))
    }).collect())
}

pub(crate) fn style_gallery() -> &'static str {
    static GALLERY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    GALLERY.get_or_init(|| {
        let doc = Document::parse(include_str!("table-styles.xml")).unwrap();
        let entries: Vec<_> = children(doc.root_element(), "tblStyle").map(|node| {
            let name = node.attribute("styleName").unwrap();
            let group = name.split_once(" - ").map_or(name, |(group, _)| group);
            (node.attribute("styleId").unwrap(), name, group)
        }).collect();
        serde_json::to_string(&entries).unwrap()
    })
}

impl Table {
    // 预览使用与写回相同的选区和共享边规则。只在副本上计算线段，不触碰 XML、版本或历史。
    pub(crate) fn preview_borders(&self, operation: TableOp) -> Result<Vec<TableBorder>> {
        let TableOp::SetBorders { area, range, erase, color, width_pt, dash, mode } = operation else {
            anyhow::bail!("需要边框操作")
        };
        let (paints, strokes) = range_borders(self, area, range, erase, color, width_pt, dash, mode)?;
        let mut grid = self.native.as_ref().context("缺少表格边框")?.grid.borders.clone();
        for edit in paints.into_iter().chain(strokes) {
            let (row, col) = independent_cell(&edit).context("无效的边框位置")?;
            let (side, change) = border_edit(edit);
            let line = grid[row - 1][col - 1][side as usize].get_or_insert_with(|| TableBorderStyle {
                priority: u8::MAX, color: None, opacity: 1., width: 1., gradient: None, binding: None,
                dash: LineDash::Solid, dash_pattern: None, cap: LineCap::Flat, compound: LineCompound::Single,
            });
            line.priority = u8::MAX;
            match change {
                BorderEdit::Paint(Some(mut paint)) => {
                    paint.normalize()?;
                    line.color = paint.color;
                    line.opacity = paint.opacity;
                    line.gradient = None;
                    line.binding = None;
                }
                BorderEdit::Stroke(stroke) => {
                    if let Some(width) = stroke.width {
                        ensure!((1. / 9525. ..=2112.).contains(&width), "边线宽度超出范围");
                        line.width = (width * 9525.).round() / 9525.;
                    }
                    if let Some(dash) = stroke.dash {
                        line.dash = dash;
                        line.dash_pattern = None;
                    }
                    line.cap = stroke.cap.unwrap_or(line.cap);
                    line.compound = stroke.compound.unwrap_or(line.compound);
                }
                BorderEdit::Paint(None) => anyhow::bail!("不能预览清除局部覆盖"),
            }
        }
        let [x, y, w, h] = self.bounds;
        let mut xs: Vec<_> = self.rows[0].iter().map(|cell| cell.x).collect();
        let mut ys: Vec<_> = self.rows.iter().map(|row| row[0].y).collect();
        xs.push(x + w);
        ys.push(y + h);
        Ok(shared_borders(&self.rows, &grid, &xs, &ys))
    }

    // 只对四行四列的样表求值，复用当前文档中的样式定义、主题、共享边线和文字继承。
    pub(crate) fn style_thumbnails(&self) -> Result<serde_json::Value> {
        let theme = &self.native.as_ref().context("当前表格无法预览")?.theme;
        let flags = self.style_flags;
        let mut output = serde_json::Map::new();
        for id in builtin_styles().keys() {
            let mut plan = plan_table(1, [320., 176.], TableSpec {
                rows: Some(4), cols: Some(4), width: Some(320.), height: Some(176.),
                style_id: Some((*id).to_owned()), ..Default::default()
            })?;
            plan.style_flags = flags;
            let xml = table_frame(1, &plan, None)?;
            let doc = Document::parse(&xml)?;
            let sample = read("sample", doc.root_element(), 0, theme,
                &Default::default(), &[], &Default::default())?;
            let cells = sample.rows.iter().flatten().map(|shape| {
                let cell = shape.cell.as_ref().unwrap();
                (&cell.fill_style, &shape.color, cell.bold)
            }).collect::<Vec<_>>();
            output.insert((*id).into(), serde_json::json!({
                "background": sample.style_background,
                "cells": cells, "borders": sample.borders, "bounds": sample.bounds,
            }));
        }
        Ok(output.into())
    }
}

fn is_track_size(op: &TableOp) -> bool {
    matches!(op, TableOp::ResizeColumn { .. } | TableOp::ResizeRow { .. })
}

// 同一次整表缩放只解析一次 XML。列宽共享 xfrm.ext.cx，按顺序校验并合并写回。
fn size_tracks(
    frame: Node<'_, '_>,
    rows: &[Node<'_, '_>],
    columns: &[Node<'_, '_>],
    edits: impl IntoIterator<Item = TableOp>,
) -> Result<Vec<(Range<usize>, String)>> {
    let mut values = BTreeMap::new();
    for edit in edits {
        let (attr, size, horizontal) = match edit {
            TableOp::ResizeColumn { col, width } => {
                let column = col.checked_sub(1).and_then(|c| columns.get(c)).context("找不到表格列")?;
                ensure!((1..=i32::MAX as u32).contains(&width), "列宽越界");
                (column.attribute_node("w").context("缺少列宽")?, width, true)
            }
            TableOp::ResizeRow { row, height } => {
                let row = row.checked_sub(1).and_then(|r| rows.get(r)).context("找不到表格行")?;
                ensure!((1..=i32::MAX as u32).contains(&height), "行高越界");
                (row.attribute_node("h").context("缺少行高")?, height, false)
            }
            _ => anyhow::bail!("调整表格尺寸时不能改变结构"),
        };
        let span = attr.range_value();
        let previous = values.insert(span.start, (span, i64::from(size)));
        if horizontal {
            let ext = named(frame, "xfrm").and_then(|n| named(n, "ext")).context("缺少表格大小")?;
            let cx = ext.attribute_node("cx").context("缺少表格宽度")?;
            let span = cx.range_value();
            let (_, total) = values.entry(span.start).or_insert((span, cx.value().parse::<i64>()?));
            let old = previous.map(|(_, n)| n).unwrap_or(attr.value().parse::<i64>()?);
            *total += i64::from(size) - old;
            ensure!((1..=i64::from(i32::MAX)).contains(total), "列宽越界");
        }
    }
    Ok(values.into_values().map(|(span, n)| (span, n.to_string())).collect())
}

fn change_grid(
    frame: Node<'_, '_>,
    xml: &str,
    operation: TableOp,
    native: &TableGrid,
) -> Result<Vec<(Range<usize>, String)>> {
    let tbl = named(frame, "tbl").context("缺少表格")?;
    let grid = children(tbl, "tblGrid").next().context("缺少表格列宽")?;
    let rows: Vec<_> = children(tbl, "tr").collect();
    let columns: Vec<_> = children(grid, "gridCol").collect();
    let nodes: Vec<Vec<_>> = rows
        .iter()
        .map(|row| children(*row, "tc").collect())
        .collect();
    ensure!(
        !rows.is_empty()
            && !columns.is_empty()
            && nodes.iter().all(|row| row.len() == columns.len()),
        "无效表格网格"
    );
    let mut boxes = regions(&nodes)?;
    let select_cell = |row: usize, col: usize| {
        let row = row.checked_sub(1).context("找不到表格单元格")?;
        let col = col.checked_sub(1).context("找不到表格单元格")?;
        let cell = nodes
            .get(row)
            .and_then(|cells| cells.get(col))
            .copied()
            .context("找不到表格单元格")?;
        ensure!(!covered_cell(cell), "请选择合并单元格的起始格");
        Ok((row, col, cell))
    };
    let (axis, at, adding, size, text) = match operation {
        TableOp::DeleteTable => anyhow::bail!("删除表格须单独执行"),
        TableOp::Move { .. } | TableOp::SetBorders { .. } => unreachable!(),
        TableOp::Batch { edits } if edits.first().is_some_and(is_track_size) => {
            return size_tracks(frame, &rows, &columns, edits);
        }
        TableOp::Batch { edits } => {
            let mut result = Vec::new();
            let mut pending = BTreeMap::new();
            for edit in edits {
                let (row, col) = independent_cell(&edit).context("批处理只支持各格独立的属性")?;
                let (r, c, cell) = select_cell(row, col)?;
                if let TableOp::SetCellFill { fill, .. } = edit {
                    result.push(set_cell_fill(cell, xml, fill)?);
                } else {
                    let (side, value) = border_edit(edit);
                    let lines = pending.entry((r, c)).or_default();
                    let style = native.borders[r][c][side as usize].as_ref();
                    result.extend(patch_border(cell, xml, side, style, value, lines)?);
                }
            }
            for ((r, c), lines) in pending {
                insert_border_lines(nodes[r][c], xml, lines, &mut result)?;
            }
            return Ok(result);
        }
        TableOp::Divide { row, col, rows: nr, cols: nc } => {
            let (r, c, _) = select_cell(row, col)?;
            ensure!(nr > 0 && nc > 0 && nr <= 256 && nc <= 256 && nr * nc > 1
                && (rows.len()+nr-1)*(columns.len()+nc-1) <= 65536, "拆分行列数无效");
            ensure!(!boxes.iter().any(|(origin, _)| *origin == [r,c]), "请先取消合并");
            // Subdivide the grid axes, then stretch every unaffected cell across
            // its new tracks. Keep original XML (including extensions) on anchors.
            let split = |n: Node<'_, '_>, key: &str, count: usize| -> Result<(String,i64)> {
                let attr = n.attribute_node(key).context("缺少行列尺寸")?;
                let total = axis_size(key, attr.value().parse()?);
                let total = if total == 0 { AUTO_ROW_EMU } else { total };
                let step = total / count as i64;
                ensure!(step > 0, "拆分后尺寸过小");
                Ok(((total - step * (count-1) as i64).to_string(), step))
            };
            let mut result = vec![];
            if nc > 1 {
                let column = columns[c];
                let (first, step) = split(column, "w", nc)?;
                let mut value = xml[column.range()].to_string();
                let range = column.attribute_node("w").unwrap().range_value();
                value.replace_range(range.start-column.range().start..range.end-column.range().start, &first);
                value.push_str(&format!(r#"<a:gridCol xmlns:a="{DRAWING_NS}" w="{step}"/>"#).repeat(nc-1));
                result.push((column.range(),value));
            }
            let mut matrix = Vec::new();
            for (y, line) in nodes.iter().enumerate() {
                let mut current = Vec::new();
                let mut extra = Vec::new();
                for (x, cell) in line.iter().enumerate() {
                    current.push(cell_xml(*cell, xml));
                    if y==r { extra.push(blank_cell(*cell, xml, "")); }
                    if x==c {
                        for _ in 1..nc {
                            current.push(blank_cell(*cell,xml,""));
                            if y==r { extra.push(blank_cell(*cell,xml,"")); }
                        }
                    }
                    if (x==c || y==r) && !["hMerge","vMerge"].iter().any(|key| matches!(cell.attribute(*key),Some("true"|"1")))
                        && cell.attribute("gridSpan").unwrap_or("1")=="1" && cell.attribute("rowSpan").unwrap_or("1")=="1"
                        && [y,x]!=[r,c] {
                        boxes.push(([y,x],[1,1]));
                    }
                }
                matrix.push(current);
                if y==r { matrix.extend(std::iter::repeat_n(extra,nr-1)); }
            }
            for ([y,x],[h,w]) in boxes {
                let height = h + if y<=r && r<y+h { nr-1 } else { 0 };
                let width = w + if x<=c && c<x+w { nc-1 } else { 0 };
                let top = y + if y>r { nr-1 } else { 0 };
                let left = x + if x>c { nc-1 } else { 0 };
                for (dy,line) in matrix.iter_mut().skip(top).take(height).enumerate() {
                    for (dx,tc) in line.iter_mut().skip(left).take(width).enumerate() {
                        mark_cell(tc,[height,width,dy,dx]);
                    }
                }
            }
            for (y,line) in nodes.iter().enumerate() {
                let index = if y>r { y+nr-1 } else { y };
                result.push((line[0].range().start..line.last().unwrap().range().end,matrix[index].concat()));
            }
            if nr>1 {
                let (first,step) = split(rows[r],"h",nr)?;
                result.push((rows[r].attribute_node("h").unwrap().range_value(),first));
                let mut added=String::new();
                for line in &matrix[r+1..r+nr] {
                    write!(added,r#"<a:tr xmlns:a="{DRAWING_NS}" h="{step}">{}</a:tr>"#,line.concat())?;
                }
                let pos=rows[r].range().end;
                result.push((pos..pos,added));
            }
            return Ok(result);
        }
        TableOp::Paste { row, col, fills, values, .. } => {
            let mut spans = Vec::new();
            for (y, line) in values.iter().enumerate() {
                for x in 0..line.len() {
                    if let Some(Some(color)) = fills.get(y).and_then(|r| r.get(x)) {
                        let paint = Paint { color: Some(color.clone()), opacity: 1., binding: None, gradient: None };
                        spans.push(set_cell_fill(nodes[row-1+y][col-1+x], xml, Some(FillStyle::Paint(paint)))?);
                    }
                }
            }
            return Ok(spans);
        }
        TableOp::Margins { row, col, rows: height, cols: width, padding } => {
            let (r, c, _) = select_cell(row, col)?;
            ensure!(height > 0 && width > 0 && height <= rows.len()-r && width <= columns.len()-c, "边距选区越界");
            ensure!(padding.iter().any(Option::is_some) && padding.iter().flatten().all(|&v| v <= 51206400), "单元格边距越界");
            let [t, right, b, l] = padding;
            let mut spans = Vec::new();
            for line in &nodes[r..r+height] {
                for cell in &line[c..c+width] {
                    let attrs = CELL_MARGINS.into_iter().zip([l,t,right,b])
                        .filter_map(|(key, value)| value.map(|n| (key, Some(n.to_string()))));
                    if let Some(props) = children(*cell, "tcPr").next() {
                        patch_attributes(props, xml, attrs, &mut spans)?;
                    } else {
                        let attrs = attrs.map(|(key, value)| format!(r#" {key}="{}""#, value.unwrap())).collect::<String>();
                        let props = format!(r#"<a:tcPr xmlns:a="{DRAWING_NS}"{attrs}/>"#);
                        spans.push(insert_cell_child(*cell,xml,children(*cell,"extLst").next(),props)?);
                    }
                }
            }
            return Ok(spans);
        }
        edit @ (TableOp::Style { .. } | TableOp::ClearStyleOverrides) => {
            // 与 PowerPoint 一致，重选同款也重置各格的填充和线条，保留文字、边距、合并及扩展。
            let mut spans = Vec::new();
            for cell in nodes.iter().flatten() {
                if let Some(props)=children(*cell,"tcPr").next() {
                    for n in props.children().filter(|n| n.tag_name().namespace()==Some(DRAWING_NS) &&
                        matches!(n.tag_name().name(),"solidFill"|"gradFill"|"pattFill"|"noFill"|"blipFill"|"grpFill"|"lnL"|"lnR"|"lnT"|"lnB"|"lnTlToBr"|"lnBlToTr")) {
                        spans.push((n.range(),String::new()));
                    }
                }
            }
            let TableOp::Style { id } = edit else { return Ok(spans) };
            ensure!(builtin_styles().contains_key(id.as_str()), "未知表格样式");
            let markup = format!(r#"<a:tableStyleId xmlns:a="{DRAWING_NS}">{id}</a:tableStyleId>"#);
            if let Some(props) = children(tbl, "tblPr").next() {
                if let Some(old) = props.children().find(|n| matches!(n.tag_name().name(),"tableStyleId"|"tableStyle")) {
                    spans.push((old.range(),markup));
                } else {
                    spans.push(insert_cell_child(props,xml,children(props,"extLst").next(),markup)?);
                }
            } else {
                let at=columns[0].parent().unwrap().range().start;
                spans.push((at..at,format!(r#"<a:tblPr xmlns:a="{DRAWING_NS}">{markup}</a:tblPr>"#)));
            }
            return Ok(spans);
        }
        TableOp::ThemeRows { color } => {
            let mut spans = vec![];
            for (r, line) in nodes.iter().enumerate() {
                let opacity = if r == 0 { 0.6 } else if r % 2 == 1 { 0.25 } else { 0.095 };
                let paint = Paint { color: Some(color.clone()), opacity, binding: None, gradient: None };
                for cell in line {
                    spans.push(set_cell_fill(*cell, xml, Some(FillStyle::Paint(paint.clone())))?);
                }
            }
            return Ok(spans);
        }
        TableOp::StyleFlags { first_row, last_row, first_col, last_col, band_row, band_col } => {
            let props = children(tbl, "tblPr").next().context("缺少表格属性")?;
            let mut spans = Vec::new();
            patch_attributes(props, xml, [
                ("firstRow", first_row), ("lastRow", last_row), ("firstCol", first_col),
                ("lastCol", last_col), ("bandRow", band_row), ("bandCol", band_col),
            ].map(|(key, value)| (key, Some(u8::from(value).to_string()))), &mut spans)?;
            return Ok(spans);
        }
        edit @ (TableOp::ResizeColumn { .. } | TableOp::ResizeRow { .. }) => {
            return size_tracks(frame, &rows, &columns, [edit]);
        }
        TableOp::Rename { name } => {
            let props = named(frame, "cNvPr").context("缺少表格的非可视属性")?;
            let mut spans = vec![];
            patch_attributes(
                props,
                xml,
                [("name", Some(insert::escape(&name).replace('\'', "&apos;")))],
                &mut spans,
            )?;
            return Ok(spans);
        }
        TableOp::Merge {
            row,
            col,
            rows,
            cols,
        } => return change_merge(&nodes, xml, &boxes, row, col, Some([rows, cols])),
        TableOp::Split { row, col } => return change_merge(&nodes, xml, &boxes, row, col, None),
        TableOp::SetCellFill { row, col, fill } => {
            let (_, _, cell) = select_cell(row, col)?;
            return Ok(vec![set_cell_fill(cell, xml, fill)?]);
        }
        TableOp::SetCellPicture { area: [row, col, height, width], picture } => {
            let (r, c, _) = select_cell(row, col)?;
            ensure!(
                (1..=nodes.len() - r).contains(&height) && (1..=nodes[0].len() - c).contains(&width),
                "图片填充范围越界"
            );
            let image = InsertedImage::from_part(&picture.part).context("缺少单元格草稿图片")?;
            let relation = cell_picture_relation(&image);
            // 每个可见单元格独立铺满同一图片，合并区域只写入起始格。
            return nodes[r..r + height]
                .iter()
                .flat_map(|line| &line[c..c + width])
                .filter(|cell| !covered_cell(**cell))
                .map(|cell| replace_cell_picture(*cell, xml, &picture, &relation))
                .collect();
        }
        TableOp::SetCellPictureLayout {
            row,
            col,
            crop,
            inset,
        } => {
            let (row, col, cell) = select_cell(row, col)?;
            return set_cell_picture_layout(
                cell,
                xml,
                crop,
                inset,
                native.inherited_pictures.get(&[row, col]),
            );
        }
        TableOp::SetCellPictureLuminance {
            row,
            col,
            brightness,
            contrast,
        } => {
            let (row, col, cell) = select_cell(row, col)?;
            return set_cell_picture_luminance(
                cell,
                xml,
                [brightness, contrast],
                native.inherited_pictures.get(&[row, col]),
            );
        }
        op @ (TableOp::SetBorderGradient { .. }
        | TableOp::SetBorderPaint { .. }
        | TableOp::SetBorderStroke { .. }) => {
            let (row, col) = independent_cell(&op).context("缺少边线位置")?;
            let (side, edit) = border_edit(op);
            let (row, col, cell) = select_cell(row, col)?;
            let style = native.borders[row][col][side as usize].as_ref();
            return set_border(cell, xml, side, style, edit);
        }
        TableOp::InsertRow { at, size, values } => (0, at, true, size, values),
        TableOp::InsertColumn { at, size } => (1, at, true, size, Vec::new()),
        TableOp::DeleteRow { at } => (0, at, false, None, Vec::new()),
        TableOp::DeleteColumn { at } => (1, at, false, None, Vec::new()),
    };
    let mut matrix: Vec<Vec<String>> = nodes
        .iter()
        .map(|row| row.iter().map(|node| cell_xml(*node, xml)).collect())
        .collect();

    let dimensions = |items: &[Node<'_, '_>], key| -> Result<Vec<i64>> {
        items
            .iter()
            .map(|node| Ok(axis_size(key, node.attribute(key).context("缺少行列尺寸")?.parse()?)))
            .collect()
    };
    let mut row_sizes = dimensions(&rows, "h")?;
    let mut col_sizes = dimensions(&columns, "w")?;
    // 结构调整按可见高度计算比例，原有自动行仍写回零。
    let row_extent = |sizes: &[i64]| sizes.iter().map(|&h| if h == 0 { AUTO_ROW_EMU } else { h }).sum::<i64>();
    let old_size = [row_extent(&row_sizes), col_sizes.iter().sum::<i64>()];
    let mut spans = Vec::new();
    let [mut row_xml, mut col_xml] = [
        rows.iter().map(|row| Some(*row)).collect::<Vec<_>>(),
        columns.iter().map(|column| Some(*column)).collect(),
    ];
    let at = at.checked_sub(1).context("行号与列号从 1 开始")?;
    let dims = [rows.len(), columns.len()];
    ensure!(
        at < dims[axis] || (adding && at == dims[axis]),
        "表格行列位置越界"
    );
    ensure!(adding || dims[axis] > 1, "表格至少保留一行一列");
    ensure!(
        text.len() <= dims[1] && text.iter().all(|s| !s.contains(['\r', '\n', '\u{b}'])),
        "行内容超出列数或含换行"
    );
    for (origin, count) in &mut boxes {
        let start = &mut origin[axis];
        let length = &mut count[axis];
        if adding {
            if at <= *start {
                *start += 1;
            } else if at < *start + *length {
                *length += 1;
            }
        } else if at < *start {
            *start -= 1;
        } else if at < *start + *length {
            if at == *start && *length > 1 {
                let [r, c] = *origin;
                let target = if axis == 0 { [r + 1, c] } else { [r, c + 1] };
                ensure!(
                    named(nodes[target[0]][target[1]], "t")
                        .and_then(|t| t.text())
                        .is_none_or(str::is_empty),
                    "合并区有隐藏文字，无法移动合并起点"
                );
                matrix[target[0]][target[1]] = matrix[r][c].clone();
            }
            *length -= 1;
        }
    }
    if adding {
        let adjacent = at.saturating_sub(1).min(dims[axis] - 1);
        if axis == 0 {
            let row = nodes[adjacent]
                .iter()
                .enumerate()
                .map(|(col, cell)| blank_cell(*cell, xml, text.get(col).map_or("", String::as_str)))
                .collect();
            matrix.insert(at, row);
            row_xml.insert(at, None);
            row_sizes.insert(at, size.map(i64::from).unwrap_or(row_sizes[adjacent]));
        } else {
            for (row, source) in matrix.iter_mut().zip(&nodes) {
                row.insert(at, blank_cell(source[adjacent], xml, ""));
            }
            col_xml.insert(at, None);
            col_sizes.insert(at, size.map(i64::from).unwrap_or(col_sizes[adjacent]));
        }
    } else if axis == 0 {
        matrix.remove(at);
        row_xml.remove(at);
        row_sizes.remove(at);
    } else {
        matrix.iter_mut().for_each(|row| {
            row.remove(at);
        });
        col_xml.remove(at);
        col_sizes.remove(at);
    }
    for ([r, c], [height, width]) in boxes {
        for (dr, row) in matrix.iter_mut().skip(r).take(height).enumerate() {
            for (dc, cell) in row.iter_mut().skip(c).take(width).enumerate() {
                if adding
                    && axis == 0
                    && r + dr == at
                    && !text.get(c + dc).is_none_or(String::is_empty)
                {
                    anyhow::bail!("新增行的内容落在合并覆盖格");
                }
                mark_cell(cell, [height, width, dr, dc]);
            }
        }
    }
    ensure!(
        row_sizes.iter().all(|size| *size >= 0) && col_sizes.iter().all(|size| *size > 0) && size != Some(0),
        "行列尺寸须大于零"
    );
    let new_cols = col_xml
        .iter()
        .zip(&col_sizes)
        .map(|(column, size)| {
            if let Some(node) = column {
                let range = node.range();
                let mut value = xml[range.clone()].to_owned();
                let width = node.attribute_node("w").unwrap().range_value();
                value.replace_range(
                    width.start - range.start..width.end - range.start,
                    &size.to_string(),
                );
                value
            } else {
                format!(r#"<a:gridCol xmlns:a="{DRAWING_NS}" w="{size}"/>"#)
            }
        })
        .collect::<String>();
    spans.push((
        columns.first().unwrap().range().start..columns.last().unwrap().range().end,
        new_cols,
    ));
    let mut new_rows = String::new();
    for ((row, size), cells) in row_xml.into_iter().zip(&row_sizes).zip(matrix) {
        if let Some(row) = row {
            let ordered: Vec<_> = children(row, "tc").collect();
            new_rows.push_str(&xml[row.range().start..ordered.first().unwrap().range().start]);
            cells.iter().for_each(|cell| new_rows.push_str(cell));
            new_rows.push_str(&xml[ordered.last().unwrap().range().end..row.range().end]);
        } else {
            new_rows.push_str(&format!(
                r#"<a:tr xmlns:a="{DRAWING_NS}" h="{size}">{}</a:tr>"#,
                cells.concat()
            ));
        }
    }
    spans.push((
        rows.first().unwrap().range().start..rows.last().unwrap().range().end,
        new_rows,
    ));
    let ext = children(frame, "xfrm")
        .next()
        .and_then(|xf| children(xf, "ext").next())
        .context("缺少表格大小")?;
    for (axis, (key, size)) in [
        ("cy", row_extent(&row_sizes)),
        ("cx", col_sizes.iter().sum::<i64>()),
    ]
    .into_iter()
    .enumerate()
    {
        let attribute = ext.attribute_node(key).context("缺少表格边长")?;
        let before = attribute.value().parse::<i64>()?;
        let next = (before as f64 * size as f64 / old_size[axis] as f64).round();
        ensure!(next > 0. && next <= i32::MAX as f64, "表格尺寸越界");
        spans.push((attribute.range_value(), (next as i64).to_string()));
    }
    Ok(spans)
}

fn fit_rows(rows: &mut [Vec<Shape>], heights: &mut [f64], minimums: &[(usize, usize, f64)]) {
    // PowerPoint grows the final row of a span when its cell needs extra height.
    for &(start, end, minimum) in minimums {
        let actual = heights[start..=end].iter().sum::<f64>();
        heights[end] += (minimum - actual).max(0.);
    }
    for (i, row) in rows.iter_mut().enumerate() {
        for cell in row {
            let end = i + cell.cell.as_ref().unwrap().row_span;
            cell.h = heights[i..end].iter().sum();
        }
    }
    let mut y = rows[0][0].y;
    for (row, height) in rows.iter_mut().zip(heights) {
        for cell in row {
            cell.y = y;
        }
        y += *height;
    }
}

fn cell_owners(rows: &[Vec<Shape>]) -> Vec<Vec<Option<[usize; 2]>>> {
    let mut owners = vec![vec![None; rows[0].len()]; rows.len()];
    for (r, row) in rows.iter().enumerate() {
        for (c, shape) in row.iter().enumerate() {
            let cell = shape.cell.as_ref().unwrap();
            if !cell.covered {
                for slots in &mut owners[r..r + cell.row_span] {
                    slots[c..c + cell.col_span].fill(Some([r, c]));
                }
            }
        }
    }
    owners
}

// 读写共用同一条共享边的优先级，避免改色把对侧明确隐藏的线重新画出来。
fn shared_border_style<'a>(
    rows: &[Vec<Shape>],
    styles: &'a [Vec<[Option<TableBorderStyle>; 6]>],
    owners: &[Vec<Option<[usize; 2]>>],
    horizontal: bool,
    axis: usize,
    along: usize,
) -> Option<&'a TableBorderStyle> {
    let sides = if horizontal { [2, 0] } else { [1, 3] };
    let cell_at = |index| {
        let (r, c) = if horizontal {
            (index, along)
        } else {
            (along, index)
        };
        owners.get(r)?.get(c).copied().flatten()
    };
    let left = axis.checked_sub(1).and_then(cell_at);
    let right = cell_at(axis);
    if left == right {
        return None;
    }
    // 同优先级选更短的局部边，等长时合并延伸段让给对侧的起始格。
    let segment_axis = usize::from(horizontal);
    let left_continues = left.is_some_and(|p| p[segment_axis] < along);
    let right_starts = right.is_some_and(|p| p[segment_axis] == along);
    let mut candidates = [(left, sides[0]), (right, sides[1])];
    let span = |[r,c]: [usize; 2]| {
        let cell = rows[r][c].cell.as_ref().unwrap();
        if horizontal { cell.col_span } else { cell.row_span }
    };
    if left.zip(right).is_some_and(|(l, r)| span(l) > span(r)
        || (span(l) == span(r) && left_continues && right_starts)) {
        candidates.swap(0, 1);
    }
    // 先按直接格式、区域样式、整表样式选择，再判定可见性，保留显式 noFill。
    candidates
        .into_iter()
        .filter_map(|(cell, side)| {
            let [r, c] = cell?;
            styles[r][c][side].as_ref()
        })
        .min_by_key(|style| std::cmp::Reverse(style.priority))
}

fn shared_borders(
    rows: &[Vec<Shape>],
    styles: &[Vec<[Option<TableBorderStyle>; 6]>],
    xs: &[f64],
    ys: &[f64],
) -> Vec<TableBorder> {
    let owners = cell_owners(rows);
    let mut borders: Vec<TableBorder> = Vec::new();
    for (horizontal, axes, stops) in [(true, ys, xs), (false, xs, ys)] {
        for (axis, &at) in axes.iter().enumerate() {
            let mut previous = None::<usize>;
            for (along, pair) in stops.windows(2).enumerate() {
                let Some(style) = shared_border_style(rows, styles, &owners, horizontal, axis, along)
                    .filter(|style| visible_border(style))
                else {
                    continue;
                };
                let points = if horizontal {
                    [pair[0], at, pair[1], at]
                } else {
                    [at, pair[0], at, pair[1]]
                };
                if let Some(index) = previous {
                    let line = &mut borders[index];
                    if same_border_appearance(&line.style, style) && line.points[2..] == points[..2]
                    {
                        line.points[2..].copy_from_slice(&points[2..]);
                        continue;
                    }
                }
                previous = Some(borders.len());
                borders.push(TableBorder {
                    points,
                    style: style.clone(),
                });
            }
        }
    }
    for (row, styles) in rows.iter().zip(styles) {
        for (shape, styles) in row.iter().zip(styles) {
            if shape.cell.as_ref().unwrap().covered {
                continue;
            }
            let (x, y, w, h) = (shape.x, shape.y, shape.w, shape.h);
            for (style, points) in styles[4..]
                .iter()
                .zip([[x, y, x + w, y + h], [x + w, y, x, y + h]])
            {
                if let Some(style) = style.as_ref().filter(|s| visible_border(s)) {
                    borders.push(TableBorder {
                        points,
                        style: style.clone(),
                    });
                }
            }
        }
    }
    borders
}

fn visible_border(style: &TableBorderStyle) -> bool {
    (style.color.is_some() || style.gradient.is_some()) && style.width > 0. && style.opacity > 0.
}

fn same_border_appearance(left: &TableBorderStyle, right: &TableBorderStyle) -> bool {
    left.width == right.width
        && left.color == right.color
        && left.opacity == right.opacity
        && left.gradient == right.gradient
        && left.dash == right.dash
        && left.dash_pattern == right.dash_pattern
        && left.cap == right.cap
        && left.compound == right.compound
}

#[cfg(test)]
#[test]
fn stroke_edit_adds_width_and_dash_to_empty_native_line() -> Result<()> {
    let mut xml = format!(r#"<a:tc xmlns:a="{DRAWING_NS}"><a:tcPr><a:lnT/></a:tcPr></a:tc>"#);
    let style = TableBorderStyle {
        priority: u8::MAX,
        width: 1.,
        color: Some("#999999".into()),
        opacity: 1.,
        binding: None,
        gradient: None,
        dash: LineDash::Solid,
        dash_pattern: None,
        cap: LineCap::Flat,
        compound: LineCompound::Single,
    };
    let doc = Document::parse(&xml)?;
    let edits = set_border(
        doc.root_element(),
        &xml,
        TableBorderSide::Top,
        Some(&style),
        BorderEdit::Stroke(BorderStrokeEdit {
            width: Some(4.),
            dash: Some(LineDash::Dot),
            cap: None,
            compound: None,
        }),
    )?;
    apply_spans(&mut xml, edits);
    let doc = Document::parse(&xml)?;
    let line = named(doc.root(), "lnT").context("未写入单元格边线")?;
    assert_eq!(line.attribute("w"), Some("38100"));
    assert_eq!(
        named(line, "prstDash").and_then(|dash| dash.attribute("val")),
        Some("dot")
    );
    Ok(())
}

fn read_border(
    line: Node<'_, '_>,
    theme: &table_theme::SlideTheme,
    reference: Option<Node<'_, '_>>,
) -> TableBorderStyle {
    let width = line
        .attribute("w")
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(9525);
    let paint = geometry::paint_node(line)
        .and_then(|fill| geometry::read_paint(Some(fill), theme, reference, true).ok());
    let dash_node = geometry::dash_child(line);
    TableBorderStyle {
        priority: u8::MAX,
        width: f64::from(width) / 9525.,
        color: paint
            .as_ref()
            .map_or_else(|| Some("#999999".into()), |paint| paint.color.clone()),
        opacity: paint.as_ref().map_or(1., |paint| paint.opacity),
        binding: paint.as_ref().and_then(|paint| paint.binding.clone()),
        gradient: paint.and_then(|paint| paint.gradient),
        dash: dash_node
            .filter(|n| n.has_tag_name("prstDash"))
            .and_then(|n| n.attribute("val"))
            .and_then(|v| LineDash::parse(v).ok())
            .unwrap_or_default(),
        dash_pattern: dash_node
            .filter(|n| n.has_tag_name("custDash"))
            .and_then(|n| geometry::read_dash_pattern(n).ok()),
        cap: match line.attribute("cap") {
            Some("rnd") => LineCap::Round,
            Some("sq") => LineCap::Square,
            _ => LineCap::Flat,
        },
        compound: line
            .attribute("cmpd")
            .and_then(|v| LineCompound::parse(v).ok())
            .unwrap_or_default(),
    }
}

fn read_border_style(
    edge: Node<'_, '_>,
    theme: &table_theme::SlideTheme,
    matrix: Option<Node<'_, '_>>,
) -> Option<TableBorderStyle> {
    if let Some(line) = children(edge, "ln").next() {
        return Some(read_border(line, theme, None));
    }
    let reference = children(edge, "lnRef").next()?;
    match geometry::matrix_style(matrix, Some(reference), "lnStyleLst").ok()? {
        Some(line) => Some(read_border(line, theme, Some(reference))),
        None => Some(TableBorderStyle {
            priority: 0,
            width: 0.,
            color: None,
            opacity: 0.,
            binding: None,
            gradient: None,
            dash: LineDash::Solid,
            dash_pattern: None,
            cap: LineCap::Flat,
            compound: LineCompound::Single,
        }),
    }
}

// PowerPoint 默认单元格水平边距各 7.2 pt，内容区最小 2 pt。
const MIN_COL_EMU: i64 = 208_280;
const AUTO_ROW_EMU: i64 = 365_760;

fn axis_size(key: &str, value: i64) -> i64 {
    if key == "w" && value == 0 { MIN_COL_EMU } else if key == "h" { value.max(0) } else { value }
}

pub(super) fn read(
    path: &str,
    frame: Node<'_, '_>,
    layer: usize,
    theme: &Arc<table_theme::SlideTheme>,
    text_flows: &std::collections::BTreeSet<&str>,
    pictures: &super::picture::BulletPictures<'_, '_>,
    picture_links: &Arc<BTreeMap<String, String>>,
) -> Result<Table> {
    let tbl = named(frame, "tbl").context("缺少表格")?;
    let styles = theme.styles()?;
    let format = theme.format()?;
    let matrix = format
        .as_ref()
        .and_then(|doc| named(doc.root(), "fmtScheme"));
    let tbl_props = children(tbl, "tblPr").next();
    let style_id = tbl_props
        .and_then(|p| named(p, "tableStyleId"))
        .and_then(|n| n.text());
    let table_style = tbl_props
        .and_then(|p| children(p, "tableStyle").next())
        .or_else(|| {
            let id = style_id?;
            let doc = styles.as_ref()?;
            children(doc.root_element(), "tblStyle").find(|n| n.attribute("styleId") == Some(id))
        });
    let builtin = style_id.filter(|_| table_style.is_none())
        .and_then(|id| builtin_styles().get(id))
        .map(|xml| Document::parse(xml)).transpose()?;
    let table_style = table_style.or_else(|| builtin.as_ref().map(Document::root_element));
    let default_grid = style_id.is_none() && table_style.is_none();
    let grid = children(tbl, "tblGrid").next().context("缺少列宽")?;
    let dimension = |node: Node<'_, '_>, key| -> Result<f64> {
        let raw = node.attribute(key).context("缺少表格行列尺寸")?.parse::<i64>()?;
        Ok(axis_size(key, raw) as f64)
    };
    let cols = children(grid, "gridCol").map(|n| dimension(n, "w")).collect::<Result<Vec<_>>>()?;
    let trs: Vec<_> = children(tbl, "tr").collect();
    let heights = trs.iter().map(|r| dimension(*r, "h")).collect::<Result<Vec<_>>>()?;
    ensure!(!cols.is_empty() && cols.iter().all(|v| *v > 0.), "无效表格尺寸");
    // 只补缺少的尾格。合并关系不明确时交给对象级保护，避免错位。
    let mut gaps = Vec::new();
    for (r, tr) in trs.iter().enumerate() {
        let cells = children(*tr, "tc").count();
        if cells < cols.len() {
            ensure!(cells > 0 && cols.len() - cells == 1, "无法安全推断缺失单元格");
            gaps.push(r);
        }
    }
    if trs.is_empty() || !gaps.is_empty() {
        ensure!(!tbl.descendants().any(|n| MERGE_ATTRIBUTES.iter().any(|&key| n.has_attribute(key))), "无法安全推断合并表格的缺失单元格");
        let mut xml = scoped_frame(frame);
        let doc = Document::parse(&xml)?;
        let scoped = scoped_node(&doc)?;
        let table = named(scoped, "tbl").context("缺少表格")?;
        let mut insertions = Vec::new();
        let blank = format!(r#"<tc xmlns="{DRAWING_NS}"><txBody><bodyPr/><lstStyle/><p/></txBody><tcPr/></tc>"#);
        if trs.is_empty() {
            ensure!(cols.len() <= 256 && named(tbl, "tc").is_none(), "无法安全还原空表格");
            let at = children(table, "tblGrid").next().context("缺少列定义")?.range().end;
            insertions.push((at..at, format!(r#"<tr xmlns="{DRAWING_NS}" h="0">{}</tr>"#, blank.repeat(cols.len()))));
        }
        for (r, row) in children(table, "tr").enumerate() {
            if gaps.binary_search(&r).is_ok() {
                let at = children(row, "tc").last().unwrap().range().end;
                insertions.push((at..at, blank.clone()));
            }
        }
        apply_spans(&mut xml, insertions);
        let repaired = Document::parse(&xml)?;
        let links = pictures.iter().find(|(root, _)| *root == frame.document().root())
            .map(|(_, links)| links.clone()).unwrap_or_default();
        let mut model = read(path, scoped_node(&repaired)?, layer, theme, text_flows,
            &[(repaired.root(), links)], picture_links)?;
        if trs.is_empty() {
            for cell in &mut model.rows[0] { cell.editable = false; }
        }
        for r in gaps {
            model.rows[r].last_mut().unwrap().editable = false;
        }
        return Ok(model);
    }
    let transform = children(frame, "xfrm").next().context("缺少表格变换")?;
    let off = children(transform, "off").next().context("缺少表格位置")?;
    let ext = children(transform, "ext").next().context("缺少表格大小")?;
    // PowerPoint 绘制表格时以网格为准，外框用于组合坐标。
    let frame_extent = [attr(ext, "cx")?, attr(ext, "cy")?].map(|value| value / 9525.);
    let cols: Vec<_> = cols.into_iter().map(|value| value / 9525.).collect();
    let heights: Vec<_> = heights.into_iter().map(|value| value / 9525.).collect();
    let table_id = id(path, frame)?;
    let name = named(frame, "cNvPr")
        .and_then(|n| n.attribute("name"))
        .unwrap_or("")
        .into();
    let mut rows = vec![];
    let mut border_styles = Vec::with_capacity(trs.len());
    let mut inherited_pictures = BTreeMap::new();
    let mut y = attr(off, "y")? / 9525.;
    for (r, tr) in trs.iter().enumerate() {
        let mut x = attr(off, "x")? / 9525.;
        let tcs: Vec<_> = children(*tr, "tc").collect();
        ensure!(tcs.len() == cols.len(), "列宽和单元格数不一致");
        let mut row = vec![];
        let mut row_styles = Vec::with_capacity(cols.len());
        for (c, tc) in tcs.into_iter().enumerate() {
            let w = span(tc, "gridSpan", cols.len() - c)?;
            let h = span(tc, "rowSpan", trs.len() - r)?;
            let covered = ["hMerge", "vMerge"]
                .iter()
                .any(|k| matches!(tc.attribute(*k), Some("1" | "true")));
            let body = children(tc, "txBody").next().context("单元格缺少文字")?;
            let paras: Vec<_> = children(body, "p").collect();
            let text = paras
                .iter()
                .map(|p| {
                    p.descendants()
                        .filter_map(|n| match n.tag_name().name() {
                            "t" => n.text(),
                            "br" => Some("\n"),
                            _ => None,
                        })
                        .collect::<String>()
                })
                .collect::<Vec<_>>()
                .join("\n");
            let cell_id = format!("{table_id}/cell[{},{}]", r + 1, c + 1);
            let single_run_cell = !covered
                && paras.len() == 1
                && children(paras[0], "r").count() <= 1
                && paras[0]
                    .children()
                    .filter(Node::is_element)
                    .all(|n| matches!(n.tag_name().name(), "r" | "pPr" | "endParaRPr"));
            let plain = single_run_cell && !text_flows.contains(cell_id.as_str());
            let props = children(tc, "tcPr").next();
            let style = named(body, "rPr")
                .or_else(|| named(body, "defRPr"))
                .or_else(|| named(body, "endParaRPr"));
            let regions = table_theme::regions(table_style, tbl_props, r, c, trs.len(), cols.len());
            let text_styles: Vec<_> = regions
                .iter()
                .filter_map(|p| children(*p, "tcTxStyle").next())
                .collect();
            let borders = [
                ("lnT", "top", "insideH", r > 0),
                ("lnR", "right", "insideV", c + w < cols.len()),
                ("lnB", "bottom", "insideH", r + h < trs.len()),
                ("lnL", "left", "insideV", c > 0),
                ("lnTlToBr", "tl2br", "", false),
                ("lnBlToTr", "tr2bl", "", false),
            ]
            .map(|(tag, side, inside, inner)| {
                props
                    .and_then(|p| children(p, tag).next())
                    .map(|line| read_border(line, theme, None))
                    .or_else(|| {
                        regions.iter().find_map(|p| {
                            let b = named(*p, "tcBdr")?;
                            let style = |name| {
                                children(b, name)
                                    .next()
                                    .and_then(|edge| read_border_style(edge, theme, matrix))
                            };
                            let region = p.tag_name().name();
                            let within = match region {
                                "wholeTbl" => true,
                                "firstRow" | "lastRow" | "band1H" | "band2H" => inside == "insideV",
                                "firstCol" | "lastCol" | "band1V" | "band2V" => inside == "insideH",
                                _ => false,
                            };
                            let mut edge = if inner && within {
                                style(inside)
                            } else {
                                style(side)
                            }?;
                            edge.priority = match region {
                                "wholeTbl" => 0,
                                "band1H" | "band2H" | "band1V" | "band2V" => 1,
                                "firstCol" | "lastCol" => 2,
                                "firstRow" | "lastRow" => 3,
                                _ => 4,
                            };
                            Some(edge)
                        })
                    })
                    .or_else(|| {
                        (default_grid && !inside.is_empty()).then(|| TableBorderStyle {
                            // 未指定样式时 PowerPoint 的默认网格仍按段首规则解决冲突。
                            priority: u8::MAX,
                            width: 4. / 3.,
                            color: Some("#000000".into()),
                            opacity: 1.,
                            binding: None,
                            gradient: None,
                            dash: LineDash::Solid,
                            dash_pattern: None,
                            cap: LineCap::Flat,
                            compound: LineCompound::Single,
                        })
                    })
            });
            let mut border_gradients = BTreeMap::new();
            let mut border_colors = BTreeMap::new();
            let mut direct_borders = Vec::new();
            let mut border_strokes = BTreeMap::new();
            if !covered {
                for (side, border) in TableBorderSide::ALL.into_iter().zip(&borders) {
                    if props.is_some_and(|props| children(props, side.xml()).next().is_some()) {
                        direct_borders.push(side);
                    }
                    if let Some(style) = border.as_ref().filter(|style| visible_border(style)) {
                        border_strokes.insert(
                            side,
                            TableBorderStroke {
                                width: style.width,
                                dash: style.dash,
                                custom_dash: style.dash_pattern.is_some(),
                                cap: style.cap,
                                compound: style.compound,
                            },
                        );
                        if let Some(gradient) = &style.gradient {
                            border_gradients.insert(side, gradient.clone());
                        } else if let Some(color) = &style.color {
                            border_colors.insert(side, (color.clone(), style.opacity));
                        }
                    }
                }
            }
            row_styles.push(borders);
            let padding = ["marT", "marR", "marB", "marL"].map(|k| {
                props
                    .and_then(|p| p.attribute(k))
                    .and_then(|v| v.parse::<f64>().ok())
                    .map(|v| v / 9525.)
                    .unwrap_or(if k == "marT" || k == "marB" { 4.8 } else { 9.6 })
            });
            let anchor = props
                .and_then(|p| p.attribute("anchor"))
                .unwrap_or("t")
                .into();
            let orientation = props
                .and_then(|node| node.attribute("vert"))
                .and_then(|value| TextBodyOrientation::parse(value).ok())
                .unwrap_or_default();
            let direct_fill = props.and_then(geometry::paint_node);
            let read_fill = |node: Node<'_, '_>, reference, links: &BTreeMap<String, String>| {
                if node.has_tag_name("blipFill") {
                    return super::picture::fill_picture(node, links, Some(theme), reference)
                        .ok()
                        .map(|picture| (None, Some(picture)));
                }
                if node.has_tag_name("pattFill") {
                    return super::pattern::read(node, theme, reference)
                        .ok()
                        .map(|pattern| (Some(FillStyle::Pattern(pattern)), None));
                }
                geometry::read_paint(Some(node), theme, reference, true)
                    .ok()
                    .map(|paint| (Some(FillStyle::Paint(paint)), None))
            };
            let (fill_style, fill_picture) = if let Some(node) = direct_fill {
                read_fill(node, None, picture_links)
            } else {
                regions.iter().find_map(|region| {
                    let style = children(*region, "tcStyle").next()?;
                    if let Some(fill) = children(style, "fill")
                        .next()
                        .and_then(geometry::paint_node)
                    {
                        return read_fill(fill, None, &theme.style_images);
                    }
                    let reference = children(style, "fillRef").next()?;
                    match geometry::matrix_style(matrix, Some(reference), "fillStyleLst").ok()? {
                        Some(fill) => read_fill(fill, Some(reference), &theme.matrix_images),
                        None => Some((Some(FillStyle::Paint(Paint::default())), None)),
                    }
                })
            }
            .unwrap_or_default();
            let fill = match &fill_style {
                Some(FillStyle::Paint(paint)) => {
                    paint.color.clone().unwrap_or_else(|| "transparent".into())
                }
                _ => "transparent".into(),
            };
            let font_role = text_styles
                .iter()
                .find_map(|node| named(*node, "fontRef").and_then(|n| n.attribute("idx")));
            let base_font = font_role
                .and_then(|idx| match idx {
                    "major" => theme.latin_font("+mj-lt"),
                    "minor" => theme.latin_font("+mn-lt"),
                    _ => None,
                })
                .unwrap_or("Microsoft YaHei");
            let base_color = text_styles
                .iter()
                .find_map(|node| theme.color(*node))
                .unwrap_or_else(|| "#000000".into());
            let base_bold = matches!(
                text_styles.iter().find_map(|s| s.attribute("b")),
                Some("1" | "true" | "on")
            );
            let mut paragraphs = if covered {
                Vec::new()
            } else {
                rich_text::read_paragraphs(
                    paras.iter().copied(),
                    None,
                    theme,
                    Some(rich_text::CellTextStyle {
                        font: base_font,
                        size: 24.,
                        color: &base_color,
                        bold: base_bold,
                    }),
                    true,
                    font_role,
                    None,
                    pictures,
                )
            };
            let first_paragraph = paragraphs.first();
            let first_run = first_paragraph.and_then(|p| p.runs.first());
            let size = first_run
                .and_then(|r| r.size)
                .or_else(|| first_paragraph.and_then(|p| p.end_size))
                .unwrap_or(24.);
            let font = first_run
                .and_then(|run| run.font.clone())
                .or_else(|| {
                    style
                        .and_then(|n| named(n, "latin"))
                        .and_then(|n| n.attribute("typeface"))
                        .and_then(|name| theme.latin_font(name))
                        .map(str::to_owned)
                })
                .unwrap_or_else(|| base_font.to_owned());
            let color = first_run
                .and_then(|run| run.color.clone())
                .or_else(|| {
                    style
                        .and_then(|n| named(n, "solidFill"))
                        .and_then(|f| theme.color(f))
                })
                .unwrap_or(base_color);
            let bold = first_run.map_or_else(
                || {
                    style
                        .and_then(|s| s.attribute("b"))
                        .map_or(base_bold, |value| matches!(value, "1" | "true" | "on"))
                },
                |r| r.bold,
            );
            let align = first_paragraph
                .map(|p| p.align.clone())
                .unwrap_or_else(|| "l".into());
            let plain_layout = first_paragraph.filter(|_| plain).and_then(|p| p.layout);
            let editable = plain
                || paragraphs
                    .iter()
                    .flat_map(|p| &p.runs)
                    .any(|run| run.editable);
            let plain_flow = plain.then(|| paragraphs.pop().unwrap());
            row.push(Shape {
                covered_content: false,
                chart: None,
                placeholder: None,
                id: cell_id,
                show_action: None,
                can_edit_show_action: false,
                show_action_version: 0,
                show_hover_action: None,
                can_edit_show_hover_action: false,
                show_hover_action_version: 0,
                name: String::new(),
                name_version: 0,
                effects: Default::default(),
                effects_version: 0,
                textbox: false,
                textbox_body: None,
                text_anchor_version: 0,
                text_orientation_version: 0,
                text_rotation_version: 0,
                text_upright_version: 0,
                text_anchor_center_version: 0,
                text_edge_paragraph_spacing_version: 0,
                text_overflow_version: 0,
                text_columns_version: 0,
                text_body_layout: (!covered).then(|| cell_text_layout(tc, props)).flatten(),
                text_body_layout_version: 0,
                has_geometry_text_anchor: false,
                picture: None,
                media: None,
                geometry: None,
                endpoints: None,
                endpoints_version: 0,
                straight_frame: None,
                connections: [None; 2],
                connections_version: 0,
                ports: Vec::new(),
                route_version: 0,
                fill_version: 0,
                stroke_version: 0,
                arrow_versions: [0; 2],
                paragraphs,
                has_text_flow: false,
                plain_flow,
                text,
                x,
                y,
                w: cols[c..c + w].iter().sum::<f64>(),
                h: heights[r..r + h].iter().sum::<f64>(),
                font,
                size,
                color,
                cell: Some(CellStyle {
                    covered,
                    row_span: h,
                    col_span: w,
                    fill,
                    fill_style,
                    fill_picture: fill_picture.as_ref().map(BackgroundPicture::view),
                    direct_fill: direct_fill.is_some(),
                    padding,
                    border_gradients,
                    border_colors,
                    direct_borders,
                    border_strokes,
                    clip_horizontal: props.and_then(|props| props.attribute("horzOverflow"))
                        != Some("overflow"),
                    plain_layout,
                    align,
                    anchor,
                    orientation,
                    bold,
                }),
                layer,
                editable,
                version: 0,
                color_version: 0,
                can_color: false,
                geometry_versions: [0; 4],
                rotation: 0.,
                rotation_version: 0,
                text_flips: [false; 2],
            });
            if direct_fill.is_none()
                && !covered
                && let Some(picture) = fill_picture
            {
                inherited_pictures.insert([r, c], picture);
            }
            x += cols[c];
        }
        y += heights[r];
        rows.push(row);
        border_styles.push(row_styles);
    }
    let mut table = Table {
        placeholder: super::placeholder::graphic_placeholder(frame),
        id: table_id,
        name,
        bounds: [0.; 4],
        frame_extent,
        flips: ["flipH", "flipV"].map(|key| matches!(transform.attribute(key), Some("1" | "true"))),
        rotation: f64::from(transform.attribute("rot").unwrap_or("0").parse::<i32>()?)
            .rem_euclid(360. * crate::document::UNITS_PER_DEGREE)
            / crate::document::UNITS_PER_DEGREE,
        ports: RECTANGLE_PORTS,
        rows,
        borders: Vec::new(),
        structure_version: 0,
        style_id: style_id.map(str::to_owned),
        style_background: theme.table_background(tbl_props, table_style, matrix),
        style_flags: STYLE_FLAGS
            .map(|key| matches!(tbl_props.and_then(|p| p.attribute(key)), Some("1" | "true"))),
        can_edit_structure: true,
        can_resize_grid: true,
        native: Some(NativeTable {
            bullet_links: pictures
                .iter()
                .find(|(root, _)| *root == frame.document().root())
                .map(|(_, links)| links.clone())
                .unwrap_or_default(),
            picture_links: Arc::clone(picture_links),
            xml: scoped_frame(frame),
            theme: Arc::clone(theme),
            grid: Arc::new(TableGrid {
                last_width: *cols.last().unwrap(),
                heights,
                borders: border_styles,
                inherited_pictures,
            }),
        }),
    };
    reflow_table(&mut table);
    Ok(table)
}

pub(crate) fn reflow_table(table: &mut Table) {
    let Some(native) = &table.native else { return };
    let grid = &native.grid;
    let mut heights = grid.heights.clone();
    let mut minimums = Vec::new();
    for (row, cells) in table.rows.iter_mut().enumerate() {
        for cell in cells {
            let style = cell.cell.as_mut().expect("已读取表格单元格");
            if style.covered {
                continue;
            }
            let plain = cell.paragraphs.is_empty();
            let paragraphs = if plain {
                cell.plain_flow.as_slice()
            } else {
                &cell.paragraphs
            };
            if let Some(first) = paragraphs.first() {
                style.align.clone_from(&first.align);
                style.plain_layout = if plain { first.layout } else { None };
                if let Some(run) = first.runs.first() {
                    cell.size = run.size.unwrap_or(cell.size);
                    if let Some(font) = &run.font {
                        cell.font.clone_from(font);
                    }
                    if let Some(color) = &run.color {
                        cell.color.clone_from(color);
                    }
                    style.bold = run.bold;
                }
            }
            let automatic = grid.heights[row] == 0.;
            if automatic && style.row_span == 1 {
                heights[row] = heights[row].max(style.padding[0] + style.padding[2] + cell.size * 1.2);
            }
            if style.orientation != TextBodyOrientation::Horizontal {
                continue;
            }
            let minimum = style.padding[0]
                + style.padding[2]
                + paragraphs
                    .iter()
                    .filter_map(|p| {
                        let layout = p.layout?;
                        let wrap = automatic && cell.text_body_layout.and_then(|l| l.wrap) != Some(false);
                        let width = cell.w - style.padding[1] - style.padding[3];
                        let mut breaks = 0;
                        let mut used = 0.;
                        for run in &p.runs {
                            if !wrap {
                                breaks += usize::from(!run.editable && run.text == "\n");
                                continue;
                            }
                            let size = run.size.unwrap_or(layout.font_size);
                            for ch in run.text.chars() {
                                if ch == '\n' {
                                    used = 0.;
                                    breaks += 1;
                                } else {
                                    // 中文全角按一个字号，拉丁字符按半角估算。
                                    let advance = if ch.is_ascii() { size / 2. } else { size };
                                    if used > 0. && used + advance > width {
                                        used = 0.;
                                        breaks += 1;
                                    }
                                    used += advance;
                                }
                            }
                        }
                        Some(
                            layout.line_height * (1 + breaks) as f64
                                + layout.space_before
                                + layout.space_after,
                        )
                    })
                    .sum::<f64>();
            if style.row_span == 1 {
                heights[row] = heights[row].max(minimum);
            } else {
                minimums.push((row, row + style.row_span - 1, minimum));
            }
        }
    }
    // 整行只有合并覆盖格时，没有独立文字可供测量。
    for height in &mut heights {
        if *height == 0. { *height = AUTO_ROW_EMU as f64 / EMU_PER_PIXEL; }
    }
    minimums.sort_by_key(|&(start, end, _)| (end, start));
    fit_rows(&mut table.rows, &mut heights, &minimums);
    let mut xs: Vec<_> = table.rows[0].iter().map(|cell| cell.x).collect();
    xs.push(xs.last().unwrap() + grid.last_width);
    let mut ys: Vec<_> = table.rows.iter().map(|row| row[0].y).collect();
    ys.push(ys.last().unwrap() + heights.last().unwrap());
    table.bounds = [
        xs[0],
        ys[0],
        xs.last().unwrap() - xs[0],
        ys.last().unwrap() - ys[0],
    ];
    table.borders = shared_borders(&table.rows, &grid.borders, &xs, &ys);
}
pub(super) fn replacement_flow(cell: &Shape, text: &str) -> Result<String> {
    Ok(replacement_paragraphs(cell, text)?.encode())
}

fn replacement_paragraphs(cell: &Shape, text: &str) -> Result<TextFlow> {
    let flow = cell.flow_paragraphs();
    let (paragraph, run) = flow
        .iter()
        .find_map(|paragraph| {
            paragraph
                .runs
                .iter()
                .find(|run| run.editable)
                .map(|run| (paragraph, run))
        })
        .context("找不到可编辑的单元格文字样式")?;
    ensure!(
        flow.iter()
            .flat_map(|paragraph| &paragraph.runs)
            .all(|run| run.automatic_field.is_none()),
        "不可覆盖单元格内的自动字段"
    );
    let paragraphs = text
        .split('\n')
        .map(|text| {
            let mut paragraph = paragraph.clone();
            paragraph.runs = vec![TextRun {
                text: text.into(),
                ..run.clone()
            }];
            paragraph
        })
        .collect();
    Ok(TextFlow {
        active: true,
        plain_text: None,
        paragraphs,
    })
}

pub(super) fn patch(
    path: &str,
    frame: Node<'_, '_>,
    tbl: Node<'_, '_>,
    xml: &str,
    edits: &Edits,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<usize> {
    let table_id = id(path, frame)?;
    let mut applied = 0;
    for (r, tr) in children(tbl, "tr").enumerate() {
        for (c, tc) in children(tr, "tc").enumerate() {
            let key = format!("{table_id}/cell[{},{}]", r + 1, c + 1);
            let anchor = edits.get(&Field::TextAnchor.key(&key));
            let orientation = edits.get(&Field::TextOrientation.key(&key));
            let layout: Option<TextBodyLayout> = edits
                .get(&Field::TextBodyLayout.key(&key))
                .map(|value| serde_json::from_str(value))
                .transpose()?;
            if anchor.is_some() || orientation.is_some() || layout.is_some() {
                let props = children(tc, "tcPr").next();
                let mut attributes = Vec::new();
                if let Some(anchor) = anchor {
                    let native = TextBodyAnchor::parse(anchor)?.native();
                    if props
                        .and_then(|node| node.attribute("anchor"))
                        .unwrap_or("t")
                        != native
                    {
                        attributes.push(("anchor", Some(native.to_owned())));
                    }
                }
                if let Some(orientation) = orientation {
                    let native = TextBodyOrientation::parse(orientation)?.native();
                    if props
                        .and_then(|node| node.attribute("vert"))
                        .unwrap_or("horz")
                        != native
                    {
                        attributes.push(("vert", Some(native.to_owned())));
                    }
                }
                if let Some(layout) = layout {
                    attributes.extend(
                        CELL_MARGINS
                            .into_iter()
                            .zip(layout.insets)
                            .map(|(key, value)| (key, value.map(|value| value.to_string())))
                            .filter(|(key, value)| {
                                props.and_then(|node| node.attribute(*key)) != value.as_deref()
                            }),
                    );
                    let body = super::geometry::text_body_node(tc).context("缺少单元格文字体")?;
                    let wrap = layout.native_wrap();
                    if body.attribute("wrap") != wrap {
                        super::patch_attributes(
                            body,
                            xml,
                            [("wrap", wrap.map(str::to_owned))],
                            spans,
                        )?;
                    }
                }
                if let Some(props) = props {
                    super::patch_attributes(props, xml, attributes, spans)?;
                } else {
                    let attributes = attributes
                        .into_iter()
                        .filter_map(|(key, value)| {
                            value.map(|value| format!(r#" {key}="{value}""#))
                        })
                        .collect::<String>();
                    if !attributes.is_empty() {
                        let at = if let Some(extension) = children(tc, "extLst").next() {
                            extension.range().start
                        } else {
                            tc.range().start
                                + xml[tc.range()].rfind("</").context("单元格缺少结束标签")?
                        };
                        spans.push((
                            at..at,
                            format!(r#"<a:tcPr xmlns:a="{DRAWING_NS}"{attributes}/>"#),
                        ));
                    }
                }
                applied += usize::from(anchor.is_some())
                    + usize::from(orientation.is_some())
                    + usize::from(layout.is_some());
            }
            let alignment = edits.get(&crate::document::TemplateCellEdit::paragraph_alignment_key(
                &key,
            ));
            if let Some(flow) = edits.get(&Field::TextFlow.key(&key)) {
                let mut flow: TextFlow = serde_json::from_str(flow)?;
                if let Some(alignment) = alignment {
                    let alignment = crate::document::ParagraphAlign::parse(alignment)?;
                    for paragraph in &mut flow.paragraphs {
                        paragraph.align_override = Some(alignment);
                    }
                    applied += 1;
                }
                rich_text::patch_flow(tc, xml, None, flow, None, spans)?;
                applied += 1;
                continue;
            }
            if let Some(alignment) = alignment {
                let body = children(tc, "txBody").next().context("缺少单元格文字")?;
                let alignment = Some(alignment.clone());
                for paragraph in children(body, "p") {
                    rich_text::patch_template_paragraph(
                        paragraph,
                        xml,
                        Some(&alignment),
                        None,
                        None,
                        None,
                        None,
                        spans,
                    )?;
                }
                applied += 1;
            }
            let text = edits.get(&key);
            if text.is_none() {
                let prefix = format!("{key}:p");
                if !edits
                    .range(prefix.clone()..)
                    .next()
                    .is_some_and(|(key, _)| key.starts_with(&prefix))
                {
                    continue;
                }
            }
            let body = children(tc, "txBody").next().context("缺少单元格文字")?;
            let Some(text) = text else {
                applied +=
                    rich_text::patch_runs(children(body, "p"), &key, xml, edits, spans, true)?;
                continue;
            };
            let p = children(body, "p").next().context("缺少单元格段落")?;
            applied += 1;
            if named(p, "t")
                .and_then(|node| node.text())
                .unwrap_or_default()
                == text
            {
                continue;
            }
            let escaped = escape(text);
            if let Some(t) = named(p, "t") {
                spans.push(text_span(t, xml, escaped)?);
            } else {
                let end = children(p, "endParaRPr").next();
                let run_style = end
                    .map(|n| {
                        let original = &xml[n.range()];
                        let mut props = original.replacen("endParaRPr", "rPr", 1);
                        if let Some(closing) = props.rfind("</") {
                            props.replace_range(
                                closing..,
                                &props[closing..].replacen("endParaRPr", "rPr", 1),
                            );
                        }
                        props
                    })
                    .unwrap_or_default();
                let run = format!(
                    r#"<a:r xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">{run_style}<a:t xml:space="preserve">{escaped}</a:t></a:r>"#
                );
                if let Some(end) = end {
                    spans.push((end.range().start..end.range().start, run));
                } else {
                    spans.push(text_span(p, xml, run)?);
                }
            }
        }
    }
    if applied > 0 {
        // 只规范正在编辑的表格，避免改写同页受保护的原始对象。
        for (node, key) in children(tbl, "tr").map(|n| (n, "h")).chain(
            children(tbl, "tblGrid").flat_map(|grid| children(grid, "gridCol")).map(|n| (n, "w"))
        ) {
            if let Some(attr) = node.attribute_node(key) {
                let raw = attr.value().parse::<i64>()?;
                let normalized = axis_size(key, raw);
                if raw != normalized { spans.push((attr.range_value(), normalized.to_string())); }
            }
        }
    }
    Ok(applied)
}

pub(super) fn patch_frame(
    path: &str,
    frame: Node<'_, '_>,
    tbl: Node<'_, '_>,
    xml: &str,
    edits: &Edits,
    spans: &mut Vec<(Range<usize>, String)>,
) -> Result<usize> {
    let table_id = id(path, frame)?;
    let Some(layout) = edits.get(&format!("{table_id}:table-layout")) else {
        return patch(path, frame, tbl, xml, edits, spans);
    };
    let (markup, applied, _) = render_frame(path, &table_id, layout, edits)?;
    spans.push((frame.range(), markup));
    Ok(applied)
}

pub(super) fn render_frame(
    path: &str,
    table_id: &str,
    layout: &str,
    edits: &Edits,
) -> Result<(String, usize, Option<GraphicPlaceholder>)> {
    let mut replacement = layout.to_owned();
    let doc = Document::parse(&replacement)?;
    let frame_after = scoped_node(&doc)?;
    ensure!(id(path, frame_after)? == table_id, "表格标识已改变");
    let tbl_after = named(frame_after, "tbl").context("缺少表格")?;
    let mut updates = Vec::new();
    let applied = patch(
        path,
        frame_after,
        tbl_after,
        &replacement,
        edits,
        &mut updates,
    )?;
    apply_spans(&mut replacement, updates);
    let doc = Document::parse(&replacement)?;
    let frame = scoped_node(&doc)?;
    Ok((
        replacement[frame.range()].to_owned(),
        applied + 1,
        super::placeholder::graphic_placeholder(frame),
    ))
}
