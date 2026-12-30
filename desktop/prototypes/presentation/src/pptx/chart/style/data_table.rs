use super::{C, ChartXmlEdits, child, plot, scalar};
use crate::{
    document::{ChartDataTable, ChartKind},
    pptx::{Document, Node, chart::chart_bool, table_theme::SlideTheme},
};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Map, Value, json};

const FIELDS: [&str; 7] = [
    "showHorzBorder",
    "showVertBorder",
    "showOutline",
    "showKeys",
    "spPr",
    "txPr",
    "extLst",
];

pub(in crate::pptx::chart) fn read(
    area: Node<'_, '_>,
    theme: &SlideTheme,
) -> Option<ChartDataTable> {
    let node = child(area, "dTable")?;
    let mut font = super::typography::read(Some(node), theme);
    font.face = theme
        .latin_font(font.face.as_deref().unwrap_or("+mn-lt"))
        .map(str::to_owned);
    let flag = |name| child(node, name).is_none_or(chart_bool);
    Some(ChartDataTable {
        horizontal: flag(FIELDS[0]),
        vertical: flag(FIELDS[1]),
        outline: flag(FIELDS[2]),
        keys: flag(FIELDS[3]),
        font,
        fill: super::area_fill(node, theme),
        stroke: super::area_border(node, theme),
    })
}

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let key = match key.to_ascii_lowercase().as_str() {
        "datatable" => "visible",
        "datatablekeys" => "keys",
        "datatablehorizontalborder" => "horizontal",
        "datatableverticalborder" => "vertical",
        "datatableoutline" => "outline",
        _ => return Ok(false),
    };
    let options = patch
        .entry("dataTableEdits")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .context("无效的图表数据表设置")?;
    ensure!(
        options
            .insert(key.into(), json!(value.parse::<bool>()?))
            .is_none(),
        "重复的图表数据表设置"
    );
    Ok(true)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Options {
    visible: Option<bool>,
    horizontal: Option<bool>,
    vertical: Option<bool>,
    outline: Option<bool>,
    keys: Option<bool>,
}

pub(in crate::pptx::chart) fn edit(
    table: &mut Option<ChartDataTable>,
    kind: ChartKind,
    input: Value,
) -> Result<()> {
    let options: Options = serde_json::from_value(input)?;
    if options.visible == Some(false) {
        *table = None;
        return Ok(());
    }
    ensure!(
        kind.is_bar() || kind.is_line() || kind.is_area() || kind == ChartKind::Stock,
        "此图表不支持数据表"
    );
    if options.visible == Some(true) {
        table.get_or_insert_with(ChartDataTable::default);
    }
    let table = table.as_mut().context("请先显示图表数据表")?;
    if let Some(value) = options.horizontal {
        table.horizontal = value;
    }
    if let Some(value) = options.vertical {
        table.vertical = value;
    }
    if let Some(value) = options.outline {
        table.outline = value;
    }
    if let Some(value) = options.keys {
        table.keys = value;
    }
    Ok(())
}

fn flags(table: &ChartDataTable) -> [bool; 4] {
    [table.horizontal, table.vertical, table.outline, table.keys]
}

pub(in crate::pptx::chart) fn markup(table: &ChartDataTable) -> String {
    let options: String = flags(table)
        .into_iter()
        .zip(FIELDS)
        .map(|(flag, field)| scalar(field, if flag { "1" } else { "0" }))
        .collect();
    format!(r#"<c:dTable xmlns:c="{C}">{options}</c:dTable>"#)
}

pub(in crate::pptx::chart) fn write(
    xml: String,
    before: Option<&ChartDataTable>,
    after: Option<&ChartDataTable>,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (_, area, _) = plot(doc.root())?;
    let node = child(area, "dTable");
    let mut edits = ChartXmlEdits::default();
    if let (Some(node), Some(before), Some(after)) = (node, before, after) {
        for (index, (original, next)) in flags(before).into_iter().zip(flags(after)).enumerate() {
            if original != next {
                edits.scalar(
                    &xml,
                    node,
                    FIELDS[index],
                    &FIELDS[index + 1..],
                    Some(u8::from(next).to_string()),
                )?;
            }
        }
    } else {
        edits.node(&xml, area, node, &["spPr", "extLst"], after.map(markup))?;
    }
    Ok(edits.write(xml))
}
