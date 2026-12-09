use super::{Package, XmlEdits, numeric_cell, related};
use crate::{
    document::{ChartData, ChartSourceNumberFormat},
    pptx::{Document, Node, R, insert, part, text_span},
};
use anyhow::{Context, Result, ensure};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{Cursor, Write as _},
};
use zip::{ZipArchive, ZipWriter, write::SimpleFileOptions};

const S: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const MAX_ROW: usize = 1_048_576;
const MAX_COLUMN: usize = 16_384;

#[derive(Debug, Clone, PartialEq)]
pub(super) enum CellValue {
    Text(String),
    Number(Option<f64>),
}

pub(super) type Assignments = BTreeMap<String, BTreeMap<String, (CellValue, CellValue)>>;
pub(super) type StyleSources = BTreeMap<String, BTreeMap<String, String>>;

fn child<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|node| node.has_tag_name((S, name)))
}

fn coordinates(address: &str) -> Result<(usize, usize)> {
    let address = address.strip_prefix('$').unwrap_or(address);
    let split = address.bytes().take_while(u8::is_ascii_alphabetic).count();
    ensure!((1..=3).contains(&split), "单元格列地址无效");
    let col = address[..split].bytes().fold(0, |col, letter| {
        col * 26 + usize::from(letter.to_ascii_uppercase() - b'A' + 1)
    });
    let row = &address[split..];
    let row = row.strip_prefix('$').unwrap_or(row);
    ensure!(
        !row.is_empty() && row.bytes().all(|byte| byte.is_ascii_digit()),
        "单元格行地址无效"
    );
    let row = row.parse::<usize>()?;
    ensure!(
        (1..=MAX_COLUMN).contains(&col) && (1..=MAX_ROW).contains(&row),
        "单元格地址越界"
    );
    Ok((col, row))
}

pub(super) fn column_label(mut col: usize) -> String {
    let mut letters = Vec::with_capacity(3);
    while col > 0 {
        col -= 1;
        letters.push(char::from(b'A' + (col % 26) as u8));
        col /= 26;
    }
    letters.into_iter().rev().collect()
}

pub(super) fn series_columns(data: &ChartData, index: usize) -> (Option<usize>, usize) {
    if data.bubble_sizes.is_some() {
        (Some(index * 3 + 1), index * 3 + 2)
    } else if data.x_values.is_some() {
        (Some(index * 2 + 1), index * 2 + 2)
    } else if let Some(paths) = &data.hierarchy_paths {
        (None, super::hierarchy::max_depth(paths) + index + 1)
    } else {
        (None, index + 2)
    }
}

fn address(col: usize, row: usize) -> String {
    format!("{}{row}", column_label(col))
}

pub(super) fn assign(
    changes: &mut Assignments,
    formula: &str,
    values: Vec<(CellValue, CellValue)>,
) -> Result<()> {
    let (sheet, addresses) = sheet_range(formula)?;
    ensure!(
        addresses.len() == values.len(),
        "工作表范围与图表缓存长度不符"
    );
    let cells = changes.entry(sheet.to_lowercase()).or_default();
    for (key, update) in addresses.zip(values) {
        if let Some(existing) = cells.get(&key) {
            ensure!(
                existing == &update,
                "多个图表字段同时引用同一单元格且目标值不一致"
            );
        } else {
            cells.insert(key, update);
        }
    }
    Ok(())
}

pub(super) fn resize_range(formula: &str, old_count: usize, new_count: usize) -> Result<String> {
    let (_, addresses) = sheet_range(formula)?;
    ensure!(
        addresses.len() == old_count && new_count > 0,
        "工作表范围与图表缓存长度不符"
    );
    if old_count == new_count {
        return Ok(formula.to_owned());
    }
    let (sheet, cells) = formula.rsplit_once('!').context("图表数据缺少工作表范围")?;
    let (first, last) = cells.split_once(':').unwrap_or((cells, cells));
    let (col, row) = coordinates(first)?;
    let (last_col, _) = coordinates(last)?;
    let extent = new_count - 1;
    let end = if col == last_col {
        (col, row + extent)
    } else {
        (col + extent, row)
    };
    ensure!(
        end.0 <= MAX_COLUMN && end.1 <= MAX_ROW,
        "新增类别超出工作表范围"
    );
    let column = column_label(end.0);
    Ok(format!("{sheet}!{first}:${column}${}", end.1))
}

pub(super) fn inherit_extended_styles(
    sources: &mut StyleSources,
    original: &str,
    extended: &str,
) -> Result<()> {
    let (sheet, mut old) = sheet_range(original)?;
    let count = old.len();
    let (_, new) = sheet_range(extended)?;
    let anchor = old.next_back().context("缺少原类别末尾单元格")?;
    let cells = sources.entry(sheet.to_lowercase()).or_default();
    for address in new.skip(count) {
        if let Some(previous) = cells.insert(address, anchor.clone()) {
            ensure!(previous == anchor, "新类别单元格引用的原格式不一致");
        }
    }
    Ok(())
}

fn sheet_range(
    formula: &str,
) -> Result<(
    String,
    impl ExactSizeIterator<Item = String> + DoubleEndedIterator,
)> {
    let (sheet, cells) = formula.rsplit_once('!').context("图表数据缺少工作表范围")?;
    let sheet = sheet
        .strip_prefix('\'')
        .and_then(|sheet| sheet.strip_suffix('\''))
        .map_or_else(|| sheet.to_owned(), |name| name.replace("''", "'"));
    ensure!(
        !sheet.is_empty() && !sheet.contains(['[', ']', ':']),
        "图表引用外部或多个工作表"
    );
    let (first, last) = cells.split_once(':').unwrap_or((cells, cells));
    let (col, row) = coordinates(first)?;
    let (last_col, last_row) = coordinates(last)?;
    ensure!(
        col <= last_col && row <= last_row && (col == last_col || row == last_row),
        "图表数据须引用连续的一行或一列"
    );
    let count = last_col - col + last_row - row + 1;
    Ok((
        sheet,
        (0..count).map(move |offset| {
            if col == last_col {
                address(col, row + offset)
            } else {
                address(col + offset, row)
            }
        }),
    ))
}

pub(super) fn hierarchy_columns(
    formula: &str,
    levels: usize,
    points: usize,
    across: bool,
) -> Result<Vec<String>> {
    let (sheet, cells) = formula
        .rsplit_once('!')
        .context("图表层级数据缺少工作表范围")?;
    let (first, last) = cells.split_once(':').unwrap_or((cells, cells));
    let (column, row) = coordinates(first)?;
    let (end_column, end_row) = coordinates(last)?;
    let (width, height) = (end_column.checked_sub(column), end_row.checked_sub(row));
    let wanted = if across {
        (points - 1, levels - 1)
    } else {
        (levels - 1, points - 1)
    };
    ensure!(
        width.zip(height) == Some(wanted),
        "层级图缓存与工作表维度不符"
    );
    Ok((0..levels)
        .map(|level| {
            let (start, end) = if across {
                (
                    address(column, row + level),
                    address(end_column, row + level),
                )
            } else {
                (
                    address(column + level, row),
                    address(column + level, end_row),
                )
            };
            format!("{sheet}!{start}:{end}")
        })
        .collect())
}

pub(super) fn category_formats(
    bytes: &[u8],
    formula: &str,
    count: usize,
) -> Result<ChartSourceNumberFormat> {
    let (sheet, addresses) = sheet_range(formula)?;
    ensure!(addresses.len() == count, "工作表范围与图表缓存长度不符");
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let workbook = related(&mut zip, "", None, "officeDocument")?.context("缺少内嵌工作簿入口")?;
    let xml = part(&mut zip, &workbook)?;
    let doc = Document::parse(&xml)?;
    let target = sheet.to_lowercase();
    let sheet = child(doc.root_element(), "sheets")
        .and_then(|sheets| {
            sheets.children().find(|node| {
                node.attribute("name")
                    .is_some_and(|name| name.to_lowercase() == target)
            })
        })
        .and_then(|sheet| sheet.attribute((R, "id")))
        .context("类别源工作表缺少关系")?;
    let sheet =
        related(&mut zip, &workbook, Some(sheet), "worksheet")?.context("类别源工作表不存在")?;
    let Some(styles) = related(&mut zip, &workbook, None, "styles")? else {
        return Ok(ChartSourceNumberFormat::default());
    };
    let styles = part(&mut zip, &styles)?;
    let styles = Document::parse(&styles)?;
    let root = styles.root_element();
    let styles_xf: Vec<_> = child(root, "cellXfs")
        .into_iter()
        .flat_map(|xfs| xfs.children().filter(|node| node.has_tag_name((S, "xf"))))
        .map(|xf| {
            xf.attribute("numFmtId")
                .and_then(|id| id.parse::<u16>().ok())
        })
        .collect();
    let custom: BTreeMap<u16, &str> = child(root, "numFmts")
        .into_iter()
        .flat_map(|formats| formats.children())
        .filter_map(|node| {
            Some((
                node.attribute("numFmtId")?.parse().ok()?,
                node.attribute("formatCode")?,
            ))
        })
        .collect();
    let sheet = part(&mut zip, &sheet)?;
    let sheet = Document::parse(&sheet)?;
    let positions: BTreeMap<_, _> = addresses
        .enumerate()
        .map(|(index, address)| (address, index))
        .collect();
    let short_date = crate::date_field::DateClock::short_date_pattern();
    let mut formats = ChartSourceNumberFormat::default();
    for cell in sheet
        .descendants()
        .filter(|node| node.has_tag_name((S, "c")))
    {
        let Some((&index, id)) = cell
            .attribute("r")
            .and_then(|address| positions.get(address))
            .zip(
                cell.attribute("s")
                    .and_then(|index| index.parse::<usize>().ok())
                    .and_then(|index| styles_xf.get(index).copied().flatten()),
            )
        else {
            continue;
        };
        if let Some(code) = custom
            .get(&id)
            .copied()
            .or_else(|| (id == 14).then_some(short_date.as_deref()).flatten())
        {
            formats.points.insert(index, code.into());
        } else if id > 0 && id < 164 {
            formats.builtin_points.insert(index, id);
        }
    }
    Ok(formats)
}

fn plain_string<'a, 'i>(cell: Node<'a, 'i>) -> Result<&'a str> {
    let text = child(cell, "t").context("暂未支持拆分格式的工作表文本")?;
    ensure!(
        cell.children()
            .filter(|node| node.is_element() && !node.has_tag_name((S, "phoneticPr")))
            .count()
            == 1,
        "暂未支持带格式的工作表文本"
    );
    Ok(text.text().unwrap_or(""))
}

fn read_cell(cell: Node<'_, '_>, shared: &[Node<'_, '_>]) -> Result<CellValue> {
    let kind = cell.attribute("t").unwrap_or("n");
    let value = || child(cell, "v").context("图表引用的工作表单元格缺少值");
    match kind {
        "inlineStr" => Ok(CellValue::Text(
            plain_string(child(cell, "is").context("图表引用的工作表单元格缺少文本")?)?.into(),
        )),
        "s" => {
            let index = value()?
                .text()
                .context("缺少共享文本索引")?
                .parse::<usize>()?;
            Ok(CellValue::Text(
                plain_string(*shared.get(index).context("共享文本索引越界")?)?.into(),
            ))
        }
        "str" => Ok(CellValue::Text(value()?.text().unwrap_or("").into())),
        "n" => Ok(CellValue::Number(numeric_cell(child(cell, "v"))?)),
        _ => anyhow::bail!("暂未支持图表单元格类型 {kind}"),
    }
}

pub(super) fn read_ranges<'a>(
    bytes: &[u8],
    formulas: impl IntoIterator<Item = &'a str>,
) -> Result<BTreeMap<&'a str, Vec<CellValue>>> {
    let mut requests = BTreeMap::<String, Vec<(&str, Vec<String>)>>::new();
    let mut total = 0;
    for formula in formulas {
        let (sheet, addresses) = sheet_range(formula)?;
        total += addresses.len();
        ensure!(
            addresses.len() <= 10000 && total <= 100_000,
            "图表缓存点数超出范围"
        );
        requests
            .entry(sheet.to_lowercase())
            .or_default()
            .push((formula, addresses.collect()));
    }
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let workbook = related(&mut zip, "", None, "officeDocument")?.context("缺少嵌入工作簿入口")?;
    let xml = part(&mut zip, &workbook)?;
    let doc = Document::parse(&xml)?;
    let shared_xml = related(&mut zip, &workbook, None, "sharedStrings")?
        .map(|path| part(&mut zip, &path))
        .transpose()?;
    let shared_doc = shared_xml.as_deref().map(Document::parse).transpose()?;
    let shared: Vec<_> = shared_doc
        .iter()
        .flat_map(|doc| doc.root_element().children())
        .filter(|node| node.has_tag_name((S, "si")))
        .collect();
    let sheets = child(doc.root_element(), "sheets").context("嵌入工作簿缺少工作表")?;
    let mut ranges = BTreeMap::new();
    for (name, requests) in requests {
        let rid = sheets
            .children()
            .find(|node| {
                node.has_tag_name((S, "sheet"))
                    && node
                        .attribute("name")
                        .is_some_and(|sheet| sheet.to_lowercase() == name)
            })
            .and_then(|node| node.attribute((R, "id")))
            .context("图表源工作表缺少关系")?;
        let path =
            related(&mut zip, &workbook, Some(rid), "worksheet")?.context("图表源工作表不存在")?;
        let source = part(&mut zip, &path)?;
        let sheet = Document::parse(&source)?;
        let data = child(sheet.root_element(), "sheetData").context("嵌入工作表缺少数据区")?;
        let cells: BTreeMap<_, _> = data
            .descendants()
            .filter(|node| node.has_tag_name((S, "c")))
            .filter_map(|node| node.attribute("r").map(|address| (address, node)))
            .collect();
        for (formula, addresses) in requests {
            let points = addresses
                .iter()
                .map(|address| {
                    cells
                        .get(address.as_str())
                        .map_or(Ok(CellValue::Number(None)), |&cell| {
                            read_cell(cell, &shared)
                        })
                })
                .collect::<Result<_>>()?;
            ranges.insert(formula, points);
        }
    }
    Ok(ranges)
}

fn sheet_xml(
    xml: String,
    changes: &BTreeMap<String, (CellValue, CellValue)>,
    shared: &[Node<'_, '_>],
) -> Result<(Option<String>, usize)> {
    let doc = Document::parse(&xml)?;
    let data = child(doc.root_element(), "sheetData").context("嵌入工作表缺少数据区")?;
    let cells: BTreeMap<_, _> = data
        .children()
        .filter(|row| row.has_tag_name((S, "row")))
        .flat_map(|row| row.children().filter(|cell| cell.has_tag_name((S, "c"))))
        .filter_map(|cell| cell.attribute("r").map(|address| (address, cell)))
        .collect();
    let mut edits = XmlEdits::default();
    let mut missing = BTreeMap::<usize, BTreeMap<usize, CellValue>>::new();
    let mut converted = 0;
    for (address, (before, after)) in changes {
        let Some(&cell) = cells.get(address.as_str()) else {
            ensure!(
                *before == CellValue::Number(None)
                    || matches!(before, CellValue::Text(text) if text.is_empty()),
                "内嵌工作表缺少单元格 {address}"
            );
            if before == after {
                continue;
            }
            match after {
                CellValue::Number(Some(_)) | CellValue::Text(_) => {
                    let (column, row) = coordinates(address)?;
                    missing
                        .entry(row)
                        .or_default()
                        .insert(column, after.clone());
                }
                CellValue::Number(None) => {}
            }
            continue;
        };
        ensure!(child(cell, "f").is_none(), "图表引用了公式单元格 {address}");
        let kind = cell.attribute("t").unwrap_or("n");
        let value = if kind == "inlineStr" {
            child(cell, "is")
        } else {
            child(cell, "v")
        };
        let text_value = || value.context("图表引用的工作表单元格缺少值");
        let actual = read_cell(cell, shared)?;
        let blank_text = actual == CellValue::Number(None)
            && matches!(before, CellValue::Text(text) if text.is_empty());
        ensure!(
            &actual == before || blank_text,
            "图表缓存与内嵌工作表的 {address} 不一致"
        );
        if before == after {
            continue;
        }
        match (before, after) {
            (CellValue::Number(_), CellValue::Number(number)) => match (value, number) {
                (Some(node), Some(number)) => {
                    edits.spans.push(text_span(node, &xml, number.to_string())?)
                }
                (Some(node), None) => edits.spans.push((node.range(), String::new())),
                (None, Some(number)) => edits.insert_before(
                    &xml,
                    cell,
                    child(cell, "extLst"),
                    format!(r#"<v xmlns="{S}">{number}</v>"#),
                )?,
                (None, None) => {}
            },
            (CellValue::Text(_), CellValue::Text(text)) => {
                let escaped = insert::escape(text).replace('>', "&gt;");
                let inline =
                    format!(r#"<is xmlns="{S}"><t xml:space="preserve">{escaped}</t></is>"#);
                if blank_text
                    && value.is_none()
                    && let Some(open) = xml[cell.range()].strip_suffix("/>")
                {
                    let name = open[1..]
                        .split_whitespace()
                        .next()
                        .context("缺少工作表单元格标签")?;
                    let mut open = open.to_owned();
                    if let Some(attr) = cell.attribute_node("t") {
                        let offset = cell.range().start;
                        let range = attr.range_value();
                        open.replace_range(range.start - offset..range.end - offset, "inlineStr");
                    } else {
                        open.push_str(r#" t="inlineStr""#);
                    }
                    edits
                        .spans
                        .push((cell.range(), format!("{open}>{inline}</{name}>")));
                    continue;
                }
                if blank_text && value.is_none() {
                    edits.insert_before(&xml, cell, child(cell, "extLst"), inline)?;
                } else {
                    edits.spans.push((text_value()?.range(), inline));
                }
                if kind != "inlineStr" {
                    crate::pptx::patch_attributes(
                        cell,
                        &xml,
                        [("t", Some("inlineStr".into()))],
                        &mut edits.spans,
                    )?;
                }
                converted += usize::from(kind == "s");
            }
            _ => anyhow::bail!("图表不能改变单元格的原生数据类型"),
        }
    }
    if edits.is_empty() && missing.is_empty() {
        return Ok((None, 0));
    }
    if !missing.is_empty() {
        insert_missing_cells(&xml, data, missing, &mut edits)?;
    }
    Ok((Some(edits.write(xml)), converted))
}

fn insert_missing_cells(
    xml: &str,
    data: Node<'_, '_>,
    missing: BTreeMap<usize, BTreeMap<usize, CellValue>>,
    edits: &mut XmlEdits,
) -> Result<()> {
    let mut rows = BTreeMap::new();
    let mut previous = 0;
    for row in data.children().filter(|row| row.has_tag_name((S, "row"))) {
        let index = row
            .attribute("r")
            .map(str::parse::<usize>)
            .transpose()?
            .unwrap_or(previous + 1);
        ensure!(index > previous && index <= MAX_ROW, "内嵌工作表行号无效");
        rows.insert(index, row);
        previous = index;
    }
    let dimension = data
        .parent()
        .and_then(|sheet| child(sheet, "dimension"))
        .and_then(|dimension| dimension.attribute_node("ref"));
    if let Some(dimension) = dimension {
        let value = dimension.value();
        let (first, last) = value.split_once(':').unwrap_or((value, value));
        let (left, top) = coordinates(first)?;
        let (right, bottom) = coordinates(last)?;
        let min_col = missing
            .values()
            .filter_map(|cells| cells.keys().next().copied())
            .min()
            .unwrap();
        let max_col = missing
            .values()
            .filter_map(|cells| cells.keys().next_back().copied())
            .max()
            .unwrap();
        let min_row = *missing.keys().next().unwrap();
        let max_row = *missing.keys().next_back().unwrap();
        if min_col < left || max_col > right || min_row < top || max_row > bottom {
            let first = address(left.min(min_col), top.min(min_row));
            let last = address(right.max(max_col), bottom.max(max_row));
            edits
                .spans
                .push((dimension.range_value(), format!("{first}:{last}")));
        }
    }
    for (index, cells) in missing {
        if let Some(&row) = rows.get(&index) {
            let mut columns = BTreeMap::new();
            for cell in row.children().filter(|cell| cell.has_tag_name((S, "c"))) {
                let key = cell.attribute("r").context("内嵌工作表缺少单元格地址")?;
                let (col, _) = coordinates(key)?;
                columns.insert(col, cell);
            }
            for (col, value) in cells {
                ensure!(
                    !columns.contains_key(&col),
                    "内嵌工作表中已有同一坐标的单元格"
                );
                let following = columns
                    .range(col..)
                    .next()
                    .map(|(_, node)| *node)
                    .or_else(|| child(row, "extLst"));
                edits.insert_before(xml, row, following, cell_markup(col, index, &value))?;
            }
        } else {
            let following = rows.range(index..).next().map(|(_, node)| *node);
            let cells = cells
                .into_iter()
                .map(|(col, value)| cell_markup(col, index, &value))
                .collect::<String>();
            edits.insert_before(
                xml,
                data,
                following,
                format!(r#"<row xmlns="{S}" r="{index}">{cells}</row>"#),
            )?;
        }
    }
    Ok(())
}

fn numeric_markup(column: usize, row: usize, value: f64) -> String {
    format!(
        r#"<c xmlns="{S}" r="{}"><v>{value}</v></c>"#,
        address(column, row)
    )
}

fn cell_markup(column: usize, row: usize, value: &CellValue) -> String {
    match value {
        CellValue::Number(Some(value)) => numeric_markup(column, row, *value),
        CellValue::Number(None) => String::new(),
        CellValue::Text(text) => {
            let text = insert::escape(text).replace('>', "&gt;");
            format!(
                r#"<c xmlns="{S}" r="{}" t="inlineStr"><is><t xml:space="preserve">{text}</t></is></c>"#,
                address(column, row)
            )
        }
    }
}

pub(super) fn series_column_start(
    bytes: &[u8],
    template_formula: &str,
    count: usize,
) -> Result<(String, usize)> {
    let (name, addresses) = sheet_range(template_formula)?;
    ensure!(addresses.len() == count, "工作表范围与图表缓存长度不符");
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let workbook = related(&mut zip, "", None, "officeDocument")?.context("缺少嵌入工作簿入口")?;
    let xml = part(&mut zip, &workbook)?;
    let doc = Document::parse(&xml)?;
    let sheet = child(doc.root_element(), "sheets")
        .and_then(|sheets| {
            sheets
                .children()
                .find(|sheet| sheet.attribute("name") == Some(&name))
        })
        .context("缺少图表源工作表")?;
    let rid = sheet.attribute((R, "id")).context("工作表缺少关系标识")?;
    let path = related(&mut zip, &workbook, Some(rid), "worksheet")?.context("工作表关系无效")?;
    let xml = part(&mut zip, &path)?;
    let doc = Document::parse(&xml)?;
    let data = child(doc.root_element(), "sheetData").context("嵌入工作表缺少数据区")?;
    let mut max_column = 0;
    for address in data
        .descendants()
        .filter(|node| node.has_tag_name((S, "c")))
        .filter_map(|cell| cell.attribute("r"))
    {
        max_column = max_column.max(coordinates(address)?.0);
    }
    if let Some(extent) =
        child(doc.root_element(), "dimension").and_then(|node| node.attribute("ref"))
    {
        max_column = max_column.max(coordinates(extent.rsplit(':').next().unwrap())?.0);
    }
    Ok((name.replace('\'', "''"), max_column + 1))
}

pub(super) fn series_formulas(name: &str, column: usize, count: usize) -> Result<(String, String)> {
    ensure!(column <= MAX_COLUMN, "工作表没有可新增系列的列");
    let col = column_label(column);
    Ok((
        format!("'{name}'!${col}$1"),
        format!("'{name}'!${col}$2:${col}${}", count + 1),
    ))
}

fn table_headers(
    zip: &mut Package<'_>,
    sheet: &str,
    xml: &str,
    changes: &BTreeMap<String, (CellValue, CellValue)>,
    entries: &mut BTreeMap<String, Vec<u8>>,
) -> Result<bool> {
    let doc = Document::parse(xml)?;
    let mut renamed = false;
    for link in child(doc.root_element(), "tableParts")
        .into_iter()
        .flat_map(|node| node.children())
    {
        let Some(rid) = link.attribute((R, "id")) else {
            continue;
        };
        let path = related(zip, sheet, Some(rid), "table")?.context("嵌入工作簿数据表关系无效")?;
        let mut xml = part(zip, &path)?;
        let table_doc = Document::parse(&xml)?;
        let table = table_doc.root_element();
        if table.attribute("headerRowCount") == Some("0") {
            continue;
        }
        let reference = table.attribute("ref").context("嵌入工作簿数据表缺少范围")?;
        let first = reference.split(':').next().unwrap();
        let (left, row) = coordinates(first)?;
        let columns = child(table, "tableColumns").context("嵌入工作簿数据表缺少列")?;
        let mut seen = BTreeSet::new();
        let mut unique = true;
        let mut spans = Vec::new();
        for (index, column) in columns
            .children()
            .filter(|n| n.has_tag_name((S, "tableColumn")))
            .enumerate()
        {
            let name = column.attribute_node("name").context("数据表列缺少名称")?;
            let label = name.value();
            let next = match changes.get(&address(left + index, row)) {
                Some((CellValue::Text(before), CellValue::Text(after))) if before != after => {
                    ensure!(before == label, "工作表标题与数据表列名不一致");
                    ensure!(
                        !after.trim().is_empty() && after.encode_utf16().count() <= 255,
                        "数据表列名不能为空或超过 255 个字符"
                    );
                    let encoded = insert::escape(after)
                        .replace('\'', "&apos;")
                        .replace('\n', "&#10;")
                        .replace('\t', "&#9;");
                    spans.push((name.range_value(), encoded));
                    after
                }
                _ => label,
            };
            unique &= seen.insert(next.to_lowercase());
        }
        if !spans.is_empty() {
            ensure!(unique, "数据表列名不能重复");
            for (range, content) in spans.into_iter().rev() {
                xml.replace_range(range, &content);
            }
            entries.insert(path, xml.into_bytes());
            renamed = true;
        }
    }
    Ok(renamed)
}

fn has_structured_formulas(xml: &str) -> Result<bool> {
    let doc = Document::parse(xml)?;
    Ok(doc.descendants().any(|node| {
        matches!(
            node.tag_name().name(),
            "f" | "definedName" | "calculatedColumnFormula" | "totalsRowFormula"
        ) && node.text().is_some_and(|text| text.contains('['))
    }))
}

pub(super) fn patch(bytes: &[u8], changes: &Assignments, write: bool) -> Result<Option<Vec<u8>>> {
    patch_with_styles(bytes, changes, &StyleSources::new(), write)
}

pub(super) fn patch_with_styles(
    bytes: &[u8],
    changes: &Assignments,
    sources: &StyleSources,
    write: bool,
) -> Result<Option<Vec<u8>>> {
    let mut zip: Package<'_> = ZipArchive::new(Cursor::new(bytes))?;
    let workbook = related(&mut zip, "", None, "officeDocument")?.context("缺少嵌入工作簿入口")?;
    let xml = part(&mut zip, &workbook)?;
    let doc = Document::parse(&xml)?;
    let shared_path = related(&mut zip, &workbook, None, "sharedStrings")?;
    let shared_xml = shared_path
        .as_deref()
        .map(|path| part(&mut zip, path))
        .transpose()?;
    let shared_document = shared_xml.as_deref().map(Document::parse).transpose()?;
    let shared: Vec<_> = shared_document
        .iter()
        .flat_map(|doc| {
            doc.root_element()
                .children()
                .filter(|node| node.has_tag_name((S, "si")))
        })
        .collect();
    let sheets = child(doc.root_element(), "sheets").context("嵌入工作簿缺少工作表")?;
    let mut entries = BTreeMap::new();
    let mut converted = 0;
    let mut renamed = false;
    for (name, changes) in changes {
        let sheet = sheets
            .children()
            .find(|node| {
                node.has_tag_name((S, "sheet"))
                    && node
                        .attribute("name")
                        .is_some_and(|sheet| sheet.to_lowercase() == *name)
            })
            .with_context(|| format!("工作表 {name} 不存在"))?;
        let rid = sheet.attribute((R, "id")).context("工作表缺少关系 ID")?;
        let path =
            related(&mut zip, &workbook, Some(rid), "worksheet")?.context("工作表关系无效")?;
        let source = part(&mut zip, &path)?;
        let (xml, count) = sheet_xml(source.clone(), changes, &shared)?;
        if let Some(mut xml) = xml {
            if changes
                .values()
                .any(|(before, after)| before != after && matches!(before, CellValue::Text(_)))
            {
                renamed |= table_headers(&mut zip, &path, &source, changes, &mut entries)?;
            }
            if let Some(sources) = sources.get(name) {
                xml = inherit_cell_styles(xml, sources)?;
            }
            entries.insert(path, xml.into_bytes());
        }
        converted += count;
    }
    if renamed {
        ensure!(
            !has_structured_formulas(&xml)?,
            "工作簿有结构化引用，无法改写数据表列名"
        );
        let check: Vec<_> = zip
            .file_names()
            .filter(|name| {
                name.ends_with(".xml")
                    && (name.contains("/worksheets/") || name.contains("/tables/"))
            })
            .map(str::to_owned)
            .collect();
        for path in check {
            let source = part(&mut zip, &path)?;
            ensure!(
                !has_structured_formulas(&source)?,
                "工作表有结构化引用，无法改写数据表列名"
            );
        }
    }
    if converted > 0
        && let Some(count) = shared_document
            .as_ref()
            .and_then(|doc| doc.root_element().attribute_node("count"))
    {
        let total = count
            .value()
            .parse::<usize>()?
            .checked_sub(converted)
            .context("共享文本计数不一致")?;
        let range = count.range_value();
        let mut xml = shared_xml.as_ref().unwrap().clone();
        xml.replace_range(range, &total.to_string());
        entries.insert(shared_path.unwrap(), xml.into_bytes());
    }
    if entries.is_empty() || !write {
        Ok(None)
    } else {
        Ok(Some(insert::write_parts(zip, entries)?))
    }
}

fn inherit_cell_styles(xml: String, sources: &BTreeMap<String, String>) -> Result<String> {
    let doc = Document::parse(&xml)?;
    let cells: BTreeMap<_, _> = doc
        .descendants()
        .filter(|node| node.has_tag_name((S, "c")))
        .filter_map(|cell| cell.attribute("r").map(|address| (address, cell)))
        .collect();
    let mut edits = XmlEdits::default();
    for (address, source) in sources {
        let Some(cell) = cells
            .get(address.as_str())
            .filter(|cell| cell.attribute("s").is_none())
        else {
            continue;
        };
        let Some(style) = cells
            .get(source.as_str())
            .and_then(|cell| cell.attribute("s"))
        else {
            continue;
        };
        crate::pptx::patch_attributes(
            *cell,
            &xml,
            [("s", Some(style.to_owned()))],
            &mut edits.spans,
        )?;
    }
    Ok(edits.write(xml))
}

#[test]
fn inherited_category_cell_style_keeps_an_explicit_target_style() -> Result<()> {
    let xml = format!(
        r#"<worksheet xmlns="{S}"><sheetData><row r="2"><c r="A2" s="1"><v>45658</v></c></row><row r="3"><c r="A3"><v>45659</v></c></row><row r="4"><c r="A4" s="2"><v>45660</v></c></row></sheetData></worksheet>"#,
    );
    let sources = BTreeMap::from([("A3".into(), "A2".into()), ("A4".into(), "A2".into())]);
    let inherited = inherit_cell_styles(xml.clone(), &sources)?;
    assert_eq!(
        inherited,
        xml.replace(r#"<c r="A3">"#, r#"<c r="A3" s="1">"#)
    );
    Ok(())
}

pub(super) fn create(data: &ChartData, omit_categories: bool) -> Result<Vec<u8>> {
    use std::fmt::Write as _;
    let mut rows = String::new();
    let text_cell = |column, row, value: &str| {
        let value = insert::escape(value).replace('>', "&gt;");
        let address = address(column, row);
        format!(
            r#"<c r="{address}" t="inlineStr"><is><t xml:space="preserve">{value}</t></is></c>"#
        )
    };
    rows.push_str(r#"<row r="1">"#);
    let scatter = data.x_values.is_some();
    let columns = |index| {
        if omit_categories {
            (None, index + 1)
        } else {
            series_columns(data, index)
        }
    };
    if let Some(paths) = &data.hierarchy_paths {
        for level in 1..=super::hierarchy::max_depth(paths) {
            rows.push_str(&text_cell(level, 1, &format!("级别 {level}")));
        }
    } else if !scatter && !omit_categories {
        rows.push_str(&text_cell(1, 1, "类别"));
    }
    for (index, series) in data.series.iter().enumerate() {
        let (x, y) = columns(index);
        if let Some(x) = x {
            rows.push_str(&text_cell(x, 1, "X"));
        }
        rows.push_str(&text_cell(y, 1, &series.name));
        if data.bubble_sizes.is_some() {
            rows.push_str(&text_cell(y + 1, 1, "尺寸"));
        }
    }
    rows.push_str("</row>");
    for (index, name) in data.categories.iter().enumerate() {
        let row = index + 2;
        write!(rows, r#"<row r="{row}">"#)?;
        if let Some(paths) = &data.hierarchy_paths {
            for (column, value) in paths[index].iter().enumerate() {
                rows.push_str(&text_cell(column + 1, row, value));
            }
        } else if !scatter && !omit_categories {
            rows.push_str(&text_cell(1, row, name));
        }
        for (column, series) in data.series.iter().enumerate() {
            let (x, y) = columns(column);
            if let (Some(x), Some(values)) = (x, &data.x_values) {
                if let Some(value) = values[column][index] {
                    rows.push_str(&numeric_markup(x, row, value));
                }
            }
            if let Some(value) = series.values[index] {
                rows.push_str(&numeric_markup(y, row, value));
            }
            if let Some(value) = data
                .bubble_sizes
                .as_ref()
                .and_then(|sizes| sizes[column][index])
            {
                rows.push_str(&numeric_markup(y + 1, row, value));
            }
        }
        rows.push_str("</row>");
    }
    let rel = |kind: &str, path: &str| {
        format!(
            r#"<Relationships xmlns="{}"><Relationship Id="rId1" Type="{R}/{kind}" Target="{path}"/></Relationships>"#,
            insert::REL
        )
    };
    let types = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
        <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
        <Default Extension="xml" ContentType="application/xml"/>
        <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
        <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
        </Types>"#;
    let workbook = format!(
        r#"<workbook xmlns="{S}" xmlns:r="{R}">
        <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#
    );
    let (_, last_value_column) = columns(data.series.len() - 1);
    let last_column = last_value_column + usize::from(data.bubble_sizes.is_some());
    let last = address(last_column, data.categories.len() + 1);
    let worksheet = format!(
        r#"<worksheet xmlns="{S}"><dimension ref="A1:{last}"/><sheetData>{rows}</sheetData></worksheet>"#
    );
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (path, xml) in [
        ("[Content_Types].xml", types.to_owned()),
        ("_rels/.rels", rel("officeDocument", "xl/workbook.xml")),
        ("xl/workbook.xml", workbook),
        (
            "xl/_rels/workbook.xml.rels",
            rel("worksheet", "worksheets/sheet1.xml"),
        ),
        ("xl/worksheets/sheet1.xml", worksheet),
    ] {
        zip.start_file(path, options)?;
        zip.write_all(xml.as_bytes())?;
    }
    Ok(zip.finish()?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_assignments_deduplicate_shared_categories_and_reject_ambiguous_sources() -> Result<()>
    {
        let mut changes = Assignments::new();
        let values = vec![
            (
                CellValue::Text("开发".into()),
                CellValue::Text("验收".into()),
            ),
            (
                CellValue::Text("交付".into()),
                CellValue::Text("交付".into()),
            ),
        ];
        let formula = "'Data ! ''原始'''!$A$2:$A$3";
        assign(&mut changes, formula, values.clone())?;
        assign(&mut changes, "'data ! ''原始'''!A2:A3", values.clone())?;
        assert_eq!(changes["data ! '原始'"].len(), 2);
        assert!(
            assign(
                &mut changes,
                formula,
                vec![
                    (
                        CellValue::Text("开发".into()),
                        CellValue::Text("有冲突".into())
                    ),
                    values[1].clone()
                ]
            )
            .is_err()
        );
        for invalid in [
            "'[external.xlsx]Sheet'!A2:A3",
            "Sheet!A2:B3",
            "Sheet!XFE1:XFE2",
            "Sheet!A1:A100",
            "Sheet!A3:A2",
        ] {
            assert!(assign(&mut changes, invalid, values.clone()).is_err());
        }
        Ok(())
    }

    #[test]
    fn sheet_edits_preserve_cell_styles_other_shared_users_and_formulas() -> Result<()> {
        let shared_xml = format!(
            r#"<sst xmlns="{S}"><si><t>原始</t><phoneticPr fontId="1" type="noConversion"/></si></sst>"#
        );
        let shared = Document::parse(&shared_xml)?;
        let shared = [shared.root_element().first_element_child().unwrap()];
        let source = format!(
            r#"<worksheet xmlns="{S}"><sheetData><row r="1">
            <c r="A1" t="s" s="7"><v>0</v></c><c r="B1" t="s" s="3"><v>0</v></c>
            <c r="C1" s="9"><v>4.0</v></c><c r="D1"><f>C1*2</f><v>8</v></c>
            </row></sheetData><extLst><ext uri="untouched"/></extLst></worksheet>"#
        );
        let updates = BTreeMap::from([
            (
                "A1".into(),
                (
                    CellValue::Text("原始".into()),
                    CellValue::Text("新 & 标题".into()),
                ),
            ),
            (
                "C1".into(),
                (CellValue::Number(Some(4.)), CellValue::Number(Some(7.25))),
            ),
        ]);
        let (result, count) = sheet_xml(source.clone(), &updates, &shared)?;
        assert_eq!(count, 1);
        let result = result.unwrap();
        assert!(result.contains(r#"r="A1" t="inlineStr" s="7""#));
        assert!(result.contains("新 &amp; 标题"));
        assert!(result.contains(r#"<c r="B1" t="s" s="3"><v>0</v></c>"#));
        assert!(result.contains(r#"<c r="C1" s="9"><v>7.25</v></c>"#));
        assert!(result.contains(r#"<c r="D1"><f>C1*2</f><v>8</v></c>"#));
        assert!(result.contains(r#"<ext uri="untouched"/>"#));
        assert!(
            sheet_xml(
                source.clone(),
                &BTreeMap::from([(
                    "D1".into(),
                    (CellValue::Number(Some(8.)), CellValue::Number(Some(13.))),
                )]),
                &shared
            )
            .is_err()
        );
        assert!(
            sheet_xml(
                source,
                &BTreeMap::from([(
                    "C1".into(),
                    (CellValue::Number(Some(1.)), CellValue::Number(Some(9.))),
                )]),
                &shared
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn absent_and_styled_blank_cells_keep_their_coordinates_and_formatting() -> Result<()> {
        let source = format!(
            r#"<x:worksheet xmlns:x="{S}"><x:dimension ref="A2:D5"/>
            <x:sheetData><x:row r="2" ht="24"><x:c r="A2" s="9"><x:v>4</x:v></x:c>
            <x:c r="B2" s="7"/><x:c r="D2"><x:f>1+1</x:f><x:v>2</x:v></x:c></x:row>
            <x:row r="5"/></x:sheetData></x:worksheet>"#
        );
        let update = |before, after| (CellValue::Number(before), CellValue::Number(after));
        let changes = BTreeMap::from([
            ("A2".into(), update(Some(4.), None)),
            ("B2".into(), update(None, Some(0.))),
            ("C2".into(), update(None, Some(9.))),
            ("F2".into(), update(None, Some(15.))),
            ("C3".into(), update(None, Some(12.))),
            ("H3".into(), update(None, Some(22.))),
            ("C5".into(), update(None, Some(8.))),
            ("A6".into(), update(None, None)),
        ]);
        let (xml, count) = sheet_xml(source, &changes, &[])?;
        let xml = xml.unwrap();
        assert_eq!(count, 0);
        assert!(xml.contains(r#"ref="A2:H5""#));
        assert!(xml.contains(r#"<x:c r="A2" s="9"></x:c>"#));
        assert!(xml.contains(r#"<x:c r="B2" s="7">"#));
        assert!(xml.contains(r#"<x:c r="D2"><x:f>1+1</x:f><x:v>2</x:v></x:c>"#));
        let doc = Document::parse(&xml)?;
        let data = child(doc.root_element(), "sheetData").unwrap();
        assert_eq!(
            data.children()
                .filter_map(|row| row.attribute("r"))
                .collect::<Vec<_>>(),
            ["2", "3", "5"]
        );
        let row = child(data, "row").unwrap();
        assert_eq!(
            row.children()
                .filter_map(|cell| cell.attribute("r"))
                .collect::<Vec<_>>(),
            ["A2", "B2", "C2", "D2", "F2"]
        );
        let reversed = changes
            .into_iter()
            .map(|(key, (before, after))| (key, (after, before)))
            .collect();
        let (restored, _) = sheet_xml(xml, &reversed, &[])?;
        let restored = restored.unwrap();
        assert!(restored.contains(r#"<x:c r="A2" s="9">"#));
        assert!(restored.contains(r#"<x:c r="B2" s="7"></x:c>"#));
        assert!(
            sheet_xml(
                restored,
                &BTreeMap::from([("C5".into(), update(Some(0.), None))]),
                &[]
            )
            .is_err()
        );
        Ok(())
    }
}
