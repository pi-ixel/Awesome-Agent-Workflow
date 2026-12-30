use super::{
    C, ChartXmlEdits, child, number_format_markup, plain_text, read_number_format, scalar, text,
};
use crate::{
    document::{
        Chart, ChartAxes, ChartAxisCrossing, ChartAxisLayout, ChartBlankDisplay, ChartDateScale,
        ChartDateUnit, ChartDisplayUnit, ChartDisplayUnitLabel, ChartDisplayUnitTypography,
        ChartKind, ChartManualLayout, ChartNumberFormat, ChartScatter, ChartStyle, ChartTickMark,
    },
    pptx::Node,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

use super::typography as font;

pub(crate) fn cli_axis_role(chart: &Chart, selector: &str) -> Result<&'static str> {
    let role = selector
        .strip_prefix("axis[@role=")
        .and_then(|value| value.strip_suffix(']'));
    ensure!(!chart.kind.is_radial(), "饼图和圆环图没有坐标轴");
    match role {
        Some("category") => Ok("category"),
        Some("value") => Ok("value"),
        Some("category2")
            if chart
                .style
                .combination
                .as_ref()
                .and_then(|combo| combo.secondary_axis.as_ref())
                .is_some_and(|axis| !axis.shared_category_axis) =>
        {
            Ok("category2")
        }
        Some("value2")
            if chart
                .style
                .combination
                .as_ref()
                .is_some_and(|combo| combo.secondary_axis.is_some()) =>
        {
            Ok("value2")
        }
        _ => anyhow::bail!("找不到指定坐标轴"),
    }
}

pub(crate) fn cli_axis_view(chart: &Chart, object: &str, selector: &str) -> Result<Value> {
    let role = cli_axis_role(chart, selector)?;
    let style = &chart.style;
    let right_axis = style
        .combination
        .as_ref()
        .and_then(|combo| combo.secondary_axis.as_ref());
    let date = match role {
        "category" => style.category_date_scale.as_ref(),
        "category2" => right_axis.and_then(|axis| axis.category_date_scale.as_ref()),
        _ => None,
    };
    let details = match role {
        "category" => {
            let (bounds, step, reverse, log, gridlines) = if let Some(x) = &style.scatter {
                (
                    x.x_bounds,
                    x.x_major_unit,
                    x.x_reverse,
                    x.x_log_base,
                    Some(x.x_gridlines),
                )
            } else if let Some(date) = &style.category_date_scale {
                (
                    date.bounds,
                    date.major_unit,
                    date.reverse_categories,
                    None,
                    None,
                )
            } else {
                (
                    [None; 2],
                    None,
                    style
                        .axis_layout
                        .as_ref()
                        .is_some_and(|layout| layout.reverse_categories),
                    None,
                    None,
                )
            };
            json!({"title":style.axes.category_title,"min":bounds[0],"max":bounds[1],
                "minorUnit":style.scatter.as_ref().and_then(|x| x.x_minor_unit),
                "majorUnit":step,"axisOrientation":if reverse {"maxMin"} else {"minMax"},"logBase":log,
                "majorGridlines":gridlines,"format":style.axes.category_format.as_ref().map(|format| &format.code),
                "labelOffset":style.axes.category_label_offset,"labelRotation":style.axes.category_label_rotation,
                "tickLabelSkip":style.axes.category_label_skip,
                "majorTickMark":style.axes.category_tick_mark,"minorTickMark":style.axes.category_minor_tick_mark,
                "visible":!style.axes.category_hidden})
        }
        "category2" => {
            let axis = right_axis.context("找不到次坐标轴")?;
            let reverse = date
                .map(|date| date.reverse_categories)
                .or_else(|| axis.category.as_ref().map(|category| category.reverse))
                .unwrap_or_else(|| {
                    style
                        .axis_layout
                        .as_ref()
                        .is_some_and(|layout| layout.reverse_categories)
                });
            json!({"title":axis.axes.category_title,"min":date.and_then(|date| date.bounds[0]),
                "max":date.and_then(|date| date.bounds[1]),"majorUnit":date.and_then(|date| date.major_unit),
                "axisOrientation":if reverse { "maxMin" } else { "minMax" },
                "format":axis.axes.category_format.as_ref().map(|format| &format.code),
                "labelOffset":axis.axes.category_label_offset,"labelRotation":axis.axes.category_label_rotation,
                "tickLabelSkip":axis.axes.category_label_skip,
                "labelPosition":axis.category.as_ref().and_then(|category| category.label_position.as_deref()),
                "majorTickMark":axis.axes.category_tick_mark,"visible":axis.category.is_some()})
        }
        "value2" => {
            let axis = style
                .combination
                .as_ref()
                .and_then(|combo| combo.secondary_axis.as_ref())
                .context("找不到次坐标轴")?;
            json!({"title":axis.axes.value_title,"min":axis.bounds[0],"max":axis.bounds[1],
                "majorUnit":axis.major_unit,"minorUnit":axis.minor_unit,"axisOrientation":axis.axes.value_orientation(),
                "format":axis.axes.value_format.as_ref().map(|format| &format.code),"logBase":axis.axes.log_base,
                "dispUnits":axis.axes.display_unit, "displayUnitLabel":axis.axes.display_unit_label,
                "labelPosition":axis.value_label_position,"labelsHidden":axis.labels_hidden,
                "majorTickMark":axis.axes.value_tick_marks[0],"minorTickMark":axis.axes.value_tick_marks[1],
                "visible":!axis.hidden})
        }
        _ => json!({"title":style.axes.value_title,"min":style.bounds[0],"max":style.bounds[1],
            "majorUnit":style.major_unit,"minorUnit":style.minor_unit,
            "axisOrientation":style.axes.value_orientation(),"logBase":style.axes.log_base,
            "format":style.axes.value_format.as_ref().map(|format| &format.code),"dispUnits":style.axes.display_unit,
            "displayUnitLabel":style.axes.display_unit_label,
            "majorGridlines":style.gridlines,"minorGridlines":style.minor_gridlines,
            "labelsHidden":style.axes.value_labels_hidden,"visible":!style.axes.value_hidden,
            "majorTickMark":style.axes.value_tick_marks[0],"minorTickMark":style.axes.value_tick_marks[1]}),
    };
    let mut details = details;
    if let Some(layout) = &style.axis_layout {
        let position = match role {
            "category" => Some((&layout.category_label_position, layout.crossing)),
            "value" => Some((&layout.value_label_position, layout.category_crossing)),
            _ => None,
        };
        if let Some((position, crossing)) = position {
            details["labelPosition"] = json!(position);
            details["crossing"] = json!(crossing);
        }
    }
    details["font"] = match role {
        "category" => json!(style.axes.category_font),
        "category2" => json!(right_axis.map(|axis| &axis.axes.category_font)),
        "value2" => json!(
            style
                .combination
                .as_ref()
                .and_then(|combo| combo.secondary_axis.as_ref())
                .map(|axis| &axis.axes.value_font)
        ),
        _ => json!(style.axes.value_font),
    };
    details["titleFont"] = match role {
        "category" => json!(style.axes.category_title_font),
        "category2" => json!(right_axis.and_then(|axis| axis.axes.category_title_font.as_ref())),
        "value2" => json!(right_axis.and_then(|axis| axis.axes.value_title_font.as_ref())),
        _ => json!(style.axes.value_title_font),
    };
    details["titleRuns"] = match role {
        "category" => json!(style.axes.category_title_runs),
        "category2" => json!(right_axis.map(|axis| &axis.axes.category_title_runs)),
        "value2" => json!(right_axis.map(|axis| &axis.axes.value_title_runs)),
        _ => json!(style.axes.value_title_runs),
    };
    details["line"] = match role {
        "category" => json!(style.axes.category_line),
        "category2" => json!(right_axis.and_then(|axis| axis.axes.category_line.as_ref())),
        "value2" => json!(
            style
                .combination
                .as_ref()
                .and_then(|combo| combo.secondary_axis.as_ref())
                .and_then(|axis| axis.axes.value_line.as_ref())
        ),
        _ => json!(style.axes.value_line),
    };
    details["role"] = json!(role);
    if let Some(scatter) = style.scatter.as_ref().filter(|_| role == "category") {
        details["minorGridlines"] = json!(scatter.x_minor_gridlines);
        details["gridlineStyles"] = json!(scatter.x_gridline_styles);
    }
    if let Some(date) = date {
        details["baseTimeUnit"] = json!(date.base_unit);
        details["majorTimeUnit"] = json!(date.major_time_unit);
        details["minorTimeUnit"] = json!(date.minor_time_unit);
        details["minorUnit"] = json!(date.minor_unit);
        details["minorTickMark"] = json!(date.minor_tick_mark);
        details["majorGridlines"] = json!(date.gridlines_enabled[0]);
        details["minorGridlines"] = json!(date.gridlines_enabled[1]);
        details["gridlineStyles"] = json!(date.gridlines);
    }
    details["object"] = json!(object);
    details["version"] = json!(chart.style_version);
    Ok(details)
}

pub(crate) fn cli_axis_patch(
    chart: &Chart,
    selector: &str,
    properties: BTreeMap<String, String>,
) -> Result<Value> {
    let role = cli_axis_role(chart, selector)?;
    let mut patch = Map::new();
    for (property, value) in properties {
        let field = property.to_ascii_lowercase();
        let date = role == "category2"
            || (role == "category" && chart.style.category_date_scale.is_some());
        let gridline_keys = if date {
            Some(super::gridlines::DATE_EDIT_KEYS)
        } else if role == "category" && chart.kind.is_xy() {
            Some(super::gridlines::X_EDIT_KEYS)
        } else if role == "value" {
            Some(super::gridlines::EDIT_KEYS)
        } else {
            None
        };
        if let Some(keys) = gridline_keys
            && super::gridlines::cli_axis_property(&mut patch, &field, &value, keys)?
        {
            continue;
        }
        let key = match field.as_str() {
            "title" | "axistitle" => "title",
            "format" | "axisnumfmt" => "format",
            "min" | "axismin" => "min",
            "max" | "axismax" => "max",
            "axisorientation" | "reverse" => "reverse",
            "majorunit" => "majorUnit",
            "basetimeunit" => "baseTimeUnit",
            "majortimeunit" => "majorTimeUnit",
            "minortimeunit" => "minorTimeUnit",
            "minorunit" => "minorUnit",
            "majortickmark" => "majorTickMark",
            "minortickmark" => "minorTickMark",
            "logbase" => "logBase",
            "majorgridlines" => "majorGridlines",
            "minorgridlines" => "minorGridlines",
            "labelrotation" => "labelRotation",
            "labeloffset" => "labelOffset",
            "ticklabelskip" | "labelskip" => "categoryLabelSkip",
            "labelposition" => "labelPosition",
            "crossing" | "crossesat" => "crossing",
            "dispunits" | "displayunits" => "dispUnits",
            "showdisplayunitlabel" => "showDisplayUnitLabel",
            "displayunitlabeltext" => "displayUnitLabelText",
            "displayunitlabelposition" => "displayUnitLabelPosition",
            "axisfont" | "axis.font" | "font" => "font",
            "titlefont" | "title.font" => "titleFont",
            "line" | "axisline" | "axis.line" => "line",
            "visible" => "visible",
            _ => anyhow::bail!("不支持的坐标轴属性 {property}"),
        };
        let value = if key == "reverse" {
            match value.as_str() {
                "maxMin" | "true" => "true",
                "minMax" | "false" => "false",
                _ => anyhow::bail!("坐标轴方向应为 minMax 或 maxMin"),
            }
        } else {
            &value
        };
        let key = match (role, key) {
            ("category2", "title") => "secondaryCategoryTitle",
            ("category2", "line") => "secondaryCategoryAxisLine",
            ("category2", "format") => "categoryAxisFormat",
            ("category2", "font") => "categoryAxisFont",
            ("category2", "majorTickMark") => "categoryMajorTickMark",
            ("category2", "labelPosition") => "secondaryCategoryPosition",
            ("category2", key @ ("labelRotation" | "labelOffset")) => key,
            ("category2", "categoryLabelSkip") => "secondaryCategoryLabelSkip",
            ("category2", "visible") => "secondaryCategoryVisible",
            ("category2", "reverse") => "secondaryCategoryReverse",
            ("category2", "min") => "dateAxisMin",
            ("category2", "max") => "dateAxisMax",
            ("category2", "majorUnit") => "dateMajorUnit",
            ("category2", "minorUnit") => "dateMinorUnit",
            ("category2", "baseTimeUnit") => "dateBaseTimeUnit",
            ("category2", "majorTimeUnit") => "dateMajorTimeUnit",
            ("category2", "minorTimeUnit") => "dateMinorTimeUnit",
            ("category2", "minorTickMark") => "dateMinorTickMark",
            ("category2", "majorGridlines") => "dateMajorGridlines",
            ("category2", "minorGridlines") => "dateMinorGridlines",
            ("category", "title") => "catTitle",
            ("category" | "category2", "titleFont") => "categoryTitleFont",
            ("value" | "value2", "titleFont") => "valueTitleFont",
            ("category", "line") => "catAxisLine",
            ("category", "visible") => "catAxisVisible",
            ("value" | "value2", "visible") => "valAxisVisible",
            ("value" | "value2", "line") => "axisLine",
            ("category", "font") => "categoryAxisFont",
            ("value" | "value2", "font") => "valueAxisFont",
            ("category", "format") => "categoryAxisFormat",
            ("category", "majorTickMark") => "categoryMajorTickMark",
            ("category", "labelPosition") => "categoryLabelPosition",
            ("category", "crossing") => "categoryAxisCrossing",
            ("value", "crossing") => "valueAxisCrossing",
            ("value" | "value2", "labelPosition") => "valueLabelPosition",
            ("category", key @ ("labelRotation" | "labelOffset")) => key,
            ("category", "categoryLabelSkip") if chart.style.category_date_scale.is_none() => {
                "ticklabelskip"
            }
            ("category", "min") if chart.kind.is_xy() => "xAxisMin",
            ("category", "max") if chart.kind.is_xy() => "xAxisMax",
            ("category", "majorUnit") if chart.kind.is_xy() => "xMajorUnit",
            ("category", "minorUnit") if chart.kind.is_xy() => "xMinorUnit",
            ("category", "logBase") if chart.kind.is_xy() => "xLogBase",
            ("category", "majorGridlines") if chart.kind.is_xy() => "xGridlines",
            ("category", "minorGridlines") if chart.kind.is_xy() => "xMinorGridlines",
            ("category", "majorGridlines") if chart.style.category_date_scale.is_some() => {
                "dateMajorGridlines"
            }
            ("category", "minorGridlines") if chart.style.category_date_scale.is_some() => {
                "dateMinorGridlines"
            }
            ("category", "min") if chart.style.category_date_scale.is_some() => "dateAxisMin",
            ("category", "max") if chart.style.category_date_scale.is_some() => "dateAxisMax",
            ("category", "majorUnit") if chart.style.category_date_scale.is_some() => {
                "dateMajorUnit"
            }
            ("category", "baseTimeUnit") if chart.style.category_date_scale.is_some() => {
                "dateBaseTimeUnit"
            }
            ("category", "majorTimeUnit") if chart.style.category_date_scale.is_some() => {
                "dateMajorTimeUnit"
            }
            ("category", "minorTimeUnit") if chart.style.category_date_scale.is_some() => {
                "dateMinorTimeUnit"
            }
            ("category", "minorUnit") if chart.style.category_date_scale.is_some() => {
                "dateMinorUnit"
            }
            ("category", "minorTickMark") if chart.style.category_date_scale.is_some() => {
                "dateMinorTickMark"
            }
            ("category", "minorTickMark") => "categoryMinorTickMark",
            ("category", "reverse") if chart.kind.is_xy() => "xReverse",
            ("category", "reverse") => "reverseCategories",
            ("value" | "value2", "title") => "axisTitle",
            ("value" | "value2", "format") => "axisNumFmt",
            ("value" | "value2", "reverse") => "reverseValues",
            (
                "value" | "value2",
                key @ ("min"
                | "max"
                | "majorUnit"
                | "minorUnit"
                | "majorTickMark"
                | "minorTickMark"
                | "logBase"
                | "dispUnits"
                | "showDisplayUnitLabel"
                | "displayUnitLabelText"
                | "displayUnitLabelPosition"),
            ) => key,
            ("value", key @ ("majorGridlines" | "minorGridlines")) => key,
            _ => anyhow::bail!("此坐标轴不支持属性 {property}"),
        };
        let parsed = if role == "category2" {
            super::secondary::cli_property(&mut patch, key, value)?
                || cli_property(&mut patch, key, value)?
        } else {
            super::cli_property(&mut patch, key, value)?
        };
        ensure!(parsed, "无法识别坐标轴属性 {property}");
    }
    ensure!(!patch.is_empty(), "缺少坐标轴属性");
    Ok(if matches!(role, "value2" | "category2") {
        json!({"secondaryAxisEdits":patch})
    } else {
        Value::Object(patch)
    })
}

const TITLE_TAIL: &[&str] = &[
    "numFmt",
    "majorTickMark",
    "minorTickMark",
    "tickLblPos",
    "spPr",
    "txPr",
    "crossAx",
    "crosses",
    "crossesAt",
    "auto",
    "lblAlgn",
    "lblOffset",
    "baseTimeUnit",
    "crossBetween",
    "majorUnit",
    "minorUnit",
    "dispUnits",
    "extLst",
];

fn visibility(value: &str) -> Result<bool> {
    match value.to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" | "on" => Ok(true),
        "false" | "0" | "no" | "off" => Ok(false),
        _ => anyhow::bail!("坐标轴显隐需要布尔值"),
    }
}

fn axis_title_font_cli(value: &str) -> Result<Value> {
    let parts: Vec<_> = value.splitn(4, ':').collect();
    if let [size, color, face, bold] = parts.as_slice() {
        let mut patch = if [size, color, face]
            .iter()
            .all(|part| part.trim().is_empty())
        {
            json!({})
        } else {
            font::from_cli(&format!("{size}:{color}:{face}"))?
        };
        patch["bold"] = json!(bold.parse::<bool>()?);
        return Ok(patch);
    }
    font::from_cli(value)
}

pub(crate) fn cli_property(
    options: &mut Map<String, Value>,
    key: &str,
    value: &str,
) -> Result<bool> {
    let number = || -> Result<Value> {
        if matches!(value, "" | "auto" | "none" | "linear") {
            return Ok(Value::Null);
        }
        let value: f64 = value.parse()?;
        ensure!(value.is_finite(), "坐标轴需要有限数值");
        Ok(json!(value))
    };
    let (key, value) = match key.to_ascii_lowercase().as_str() {
        "cataxisline" | "cataxis.line" | "categoryaxisline" | "xaxis.line" => {
            ("categoryAxisLine", json!(value))
        }
        "axisline" | "axis.line" | "valueaxisline" | "valaxisline" | "yaxis.line" => {
            ("valueAxisLine", json!(value))
        }
        "axisvisible" | "axis.visible" => ("axesVisible", json!(visibility(value)?)),
        "axis.delete" => ("axesVisible", json!(!visibility(value)?)),
        "cataxisvisible" | "cataxis.visible" | "categoryaxisvisible" => {
            ("categoryAxisVisible", json!(visibility(value)?))
        }
        "valaxisvisible" | "valaxis.visible" | "valueaxisvisible" => {
            ("valueAxisVisible", json!(visibility(value)?))
        }
        "categorylabelposition" => ("categoryLabelPosition", json!(value)),
        "valuelabelposition" => ("valueLabelPosition", json!(value)),
        "categoryaxiscrossing" => ("categoryAxisCrossing", crossing_cli(value)?),
        "valueaxiscrossing" => ("valueAxisCrossing", crossing_cli(value)?),
        "axisfont" | "axis.font" => ("axisFont", font::from_cli(value)?),
        "categoryaxisfont" => ("categoryAxisFont", font::from_cli(value)?),
        "valueaxisfont" => ("valueAxisFont", font::from_cli(value)?),
        "categorytitlefont" => ("categoryTitleFont", axis_title_font_cli(value)?),
        "valuetitlefont" => ("valueTitleFont", axis_title_font_cli(value)?),
        "xaxismin" => ("xAxisMin", number()?),
        "xaxismax" => ("xAxisMax", number()?),
        "xmajorunit" => ("xMajorUnit", number()?),
        "xminorunit" => ("xMinorUnit", number()?),
        "categorymajortickmark" | "xaxis.majortickmark" => {
            ("categoryMajorTickMark", tick_mark_option(value)?)
        }
        "categoryminortickmark" | "xaxis.minortickmark" => {
            ("categoryMinorTickMark", tick_mark_option(value)?)
        }
        "majortickmark" | "valuemajortickmark" | "yaxis.majortickmark" => {
            ("valueMajorTickMark", tick_mark_option(value)?)
        }
        "minortickmark" | "valueminortickmark" | "yaxis.minortickmark" => {
            ("valueMinorTickMark", tick_mark_option(value)?)
        }
        "dateaxismin" => ("dateAxisMin", number()?),
        "dateaxismax" => ("dateAxisMax", number()?),
        "datemajorunit" => ("dateMajorUnit", number()?),
        "datebasetimeunit" => ("dateBaseTimeUnit", json!(value.to_ascii_lowercase())),
        "datemajortimeunit" => ("dateMajorTimeUnit", json!(value.to_ascii_lowercase())),
        "dateminorunit" => ("dateMinorUnit", number()?),
        "dateminortimeunit" => (
            "dateMinorTimeUnit",
            if value.eq_ignore_ascii_case("auto") {
                Value::Null
            } else {
                json!(value.to_ascii_lowercase())
            },
        ),
        "dateminortickmark" => ("dateMinorTickMark", tick_mark_option(value)?),
        "datemajorgridlines" => ("dateMajorGridlines", json!(value.parse::<bool>()?)),
        "dateminorgridlines" => ("dateMinorGridlines", json!(value.parse::<bool>()?)),
        "xlogbase" => ("xLogBase", number()?),
        "xgridlines" => ("xGridlines", json!(value.parse::<bool>()?)),
        "xminorgridlines" => ("xMinorGridlines", json!(value.parse::<bool>()?)),
        "xreverse" => ("xReverse", json!(value.parse::<bool>()?)),
        "cattitle" | "htitle" => ("categoryAxisTitle", json!(value)),
        "axistitle" | "vtitle" => ("valueAxisTitle", json!(value)),
        "dispunits" | "displayunits" => ("displayUnit", json!(parse_display_unit(value)?)),
        "showdisplayunitlabel" => ("showDisplayUnitLabel", json!(value.parse::<bool>()?)),
        "displayunitlabeltext" => ("displayUnitLabelText", json!(value)),
        "displayunitlabelposition" => {
            let coords = if value == "auto" {
                [None, None]
            } else {
                let (x, y) = value
                    .split_once(',')
                    .context("单位标签位置需要 x,y 两个比例")?;
                let ratio = |part: &str| -> Result<Option<f64>> {
                    let part = part.trim();
                    if part.is_empty() {
                        return Ok(None);
                    }
                    let parsed: f64 = part.parse()?;
                    ensure!((0. ..=1.).contains(&parsed), "单位标签位置须在 0 到 1 之间");
                    Ok(Some(parsed))
                };
                [ratio(x)?, ratio(y)?]
            };
            ("displayUnitLabelPosition", json!(coords))
        }
        "axisnumfmt" | "axisnumberformat" => (
            "axisNumberFormat",
            if value.is_empty() {
                Value::Null
            } else {
                json!(ChartNumberFormat {
                    code: value.into(),
                    source_linked: false
                })
            },
        ),
        "categoryaxisformat" => (
            "categoryAxisFormat",
            if matches!(value, "" | "source") {
                Value::Null
            } else {
                json!(ChartNumberFormat {
                    code: value.into(),
                    source_linked: false
                })
            },
        ),
        "categorylabelrotation" | "labelrotation" | "xaxis.labelrotation" => {
            ("categoryLabelRotation", number()?)
        }
        "categorylabeloffset" | "labeloffset" | "xaxis.labeloffset" => (
            "categoryLabelOffset",
            if value == "auto" {
                Value::Null
            } else {
                json!(value.trim_end_matches('%').parse::<u16>()?)
            },
        ),
        "ticklabelskip" | "categorylabelskip" | "xaxis.ticklabelskip" => (
            "categoryLabelSkip",
            if value == "auto" {
                Value::Null
            } else {
                json!(value.parse::<u32>()?)
            },
        ),
        "crossbetween" | "axisposition" | "axispos" => ("crossBetween", json!(value)),
        "reversecategories" => ("reverseCategories", json!(value.parse::<bool>()?)),
        "reversevalueaxis" | "reversevalues" => ("reverseValues", json!(value.parse::<bool>()?)),
        "logbase" | "axislogbase" => (
            "logBase",
            if matches!(value, "" | "none" | "linear") {
                Value::Null
            } else {
                let base: f64 = value.parse()?;
                ensure!((2. ..=1000.).contains(&base), "对数底数须在 2 到 1000 之间");
                json!(base)
            },
        ),
        "dispblanksas" | "blankdisplay" => ("blankDisplay", json!(value.to_ascii_lowercase())),
        _ => return Ok(false),
    };
    ensure!(
        options.insert(key.into(), value).is_none(),
        "坐标轴属性 {key} 重复"
    );
    Ok(true)
}

fn tick_mark_option(value: &str) -> Result<Value> {
    if value == "auto" {
        return Ok(Value::Null);
    }
    Ok(json!(
        ChartTickMark::parse(&value.to_ascii_lowercase()).context("无法识别刻度线样式")?
    ))
}

pub(super) fn edit_date_axis(
    scale: &mut Option<ChartDateScale>,
    options: &mut Map<String, Value>,
) -> Result<()> {
    let bounds = ["dateAxisMin", "dateAxisMax"].map(|key| options.remove(key));
    let major = options.remove("dateMajorUnit");
    let unit = options.remove("dateMajorTimeUnit");
    let base = options.remove("dateBaseTimeUnit");
    let minor = options.remove("dateMinorUnit");
    let minor_time = options.remove("dateMinorTimeUnit");
    let minor_mark = options.remove("dateMinorTickMark");
    let grids = ["dateMajorGridlines", "dateMinorGridlines"].map(|key| options.remove(key));
    let styles = super::gridlines::DATE_EDIT_KEYS.map(|key| options.remove(key));
    if bounds.iter().all(Option::is_none)
        && grids.iter().all(Option::is_none)
        && styles.iter().all(Option::is_none)
        && [&major, &unit, &base, &minor, &minor_time, &minor_mark]
            .into_iter()
            .all(Option::is_none)
    {
        return Ok(());
    }
    let scale = scale.as_mut().context("日期刻度设置需要原生日期轴")?;
    for (enabled, value) in scale.gridlines_enabled.iter_mut().zip(grids) {
        if let Some(value) = value {
            *enabled = serde_json::from_value(value)?;
        }
    }
    for (index, style) in styles.into_iter().enumerate() {
        if let Some(style) = style {
            ensure!(scale.gridlines_enabled[index], "请先启用对应的日期轴网格线");
            scale.gridlines[index] =
                super::gridlines::edit_outline(scale.gridlines[index].take(), style)?;
        }
    }
    for (index, value) in bounds.into_iter().enumerate() {
        if let Some(value) = value {
            scale.bounds[index] = serde_json::from_value(value)?;
        }
    }
    ensure!(
        scale
            .bounds
            .iter()
            .flatten()
            .all(|v| (0. ..=2958465.).contains(v)),
        "日期轴范围超出日期序列号边界"
    );
    if let [Some(min), Some(max)] = scale.bounds {
        ensure!(min < max, "日期轴起始日期须早于结束日期");
    }
    if let Some(major) = major {
        scale.major_unit = serde_json::from_value(major)?;
        ensure!(
            scale
                .major_unit
                .is_none_or(|v| (1. ..=2958465.).contains(&v)),
            "日期轴主刻度间隔超出范围"
        );
    }
    if let Some(base) = base {
        scale.base_unit = serde_json::from_value(base)?;
        scale.major_time_unit = scale.major_time_unit.max(scale.base_unit);
        scale.minor_time_unit = scale
            .minor_time_unit
            .map(|minor| minor.max(scale.base_unit));
    }
    if let Some(unit) = unit {
        scale.major_time_unit = serde_json::from_value(unit)?;
        ensure!(
            scale.major_time_unit >= scale.base_unit,
            "日期主刻度单位不能小于基础单位"
        );
    }
    if let Some(minor) = minor {
        scale.minor_unit = serde_json::from_value(minor)?;
        ensure!(
            scale
                .minor_unit
                .is_none_or(|v| (1. ..=2958465.).contains(&v)),
            "日期轴次刻度间隔超出范围"
        );
    }
    if let Some(unit) = minor_time {
        scale.minor_time_unit = serde_json::from_value(unit)?;
        ensure!(
            scale
                .minor_time_unit
                .is_none_or(|unit| unit >= scale.base_unit),
            "日期次刻度单位不能小于基础单位"
        );
    }
    if let Some(mark) = minor_mark {
        scale.minor_tick_mark = serde_json::from_value(mark)?;
    }
    Ok(())
}

pub(super) fn update_date_axis(
    edits: &mut ChartXmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    graph: Node<'_, '_>,
    before: &ChartDateScale,
    after: &ChartDateScale,
) -> Result<()> {
    let axis = axis(plot, graph, false).context("图表缺少日期轴")?;
    let scale = |date: &ChartDateScale| Scale {
        bounds: date.bounds,
        reverse: date.reverse_categories,
        log_base: None,
    };
    update_scale(edits, xml, axis, scale(before), scale(after))?;
    super::gridlines::update(
        edits,
        xml,
        axis,
        (before.gridlines_enabled, &before.gridlines),
        (after.gridlines_enabled, &after.gridlines),
    )?;
    let name = |unit| match unit {
        ChartDateUnit::Days => "days",
        ChartDateUnit::Months => "months",
        ChartDateUnit::Years => "years",
    };
    if before.base_unit != after.base_unit {
        edits.scalar(
            xml,
            axis,
            "baseTimeUnit",
            &[
                "majorUnit",
                "majorTimeUnit",
                "minorUnit",
                "minorTimeUnit",
                "extLst",
            ],
            Some(name(after.base_unit).into()),
        )?;
    }
    if before.major_unit != after.major_unit {
        edits.scalar(
            xml,
            axis,
            "majorUnit",
            &["majorTimeUnit", "minorUnit", "minorTimeUnit", "extLst"],
            after.major_unit.map(|unit| unit.to_string()),
        )?;
    }
    if before.major_time_unit != after.major_time_unit
        || (before.base_unit != after.base_unit
            && after.major_time_unit != after.base_unit
            && child(axis, "majorTimeUnit").is_none())
    {
        edits.scalar(
            xml,
            axis,
            "majorTimeUnit",
            &["minorUnit", "minorTimeUnit", "extLst"],
            Some(name(after.major_time_unit).into()),
        )?;
    }
    if before.minor_unit != after.minor_unit {
        edits.scalar(
            xml,
            axis,
            "minorUnit",
            &["minorTimeUnit", "extLst"],
            after.minor_unit.map(|unit| unit.to_string()),
        )?;
    }
    if before.minor_time_unit != after.minor_time_unit {
        edits.scalar(
            xml,
            axis,
            "minorTimeUnit",
            &["extLst"],
            after.minor_time_unit.map(|unit| name(unit).into()),
        )?;
    }
    if before.minor_tick_mark != after.minor_tick_mark {
        edits.scalar(
            xml,
            axis,
            "minorTickMark",
            &["tickLblPos", "spPr", "txPr", "crossAx", "extLst"],
            after.minor_tick_mark.map(|mark| mark.xml().into()),
        )?;
    }
    Ok(())
}

pub(crate) fn edit_scatter_axis(
    scatter: Option<&mut ChartScatter>,
    options: &mut Map<String, Value>,
) -> Result<()> {
    let keys = [
        "xAxisMin",
        "xAxisMax",
        "xMajorUnit",
        "xMinorUnit",
        "xLogBase",
        "xGridlines",
        "xMinorGridlines",
        "xReverse",
        super::gridlines::X_EDIT_KEYS[0],
        super::gridlines::X_EDIT_KEYS[1],
    ];
    if !keys.iter().any(|key| options.contains_key(*key)) {
        return Ok(());
    }
    let scatter = scatter.context("横轴数值设置仅适用于 XY 散点图")?;
    for (index, key) in ["xAxisMin", "xAxisMax"].into_iter().enumerate() {
        if let Some(value) = options.remove(key) {
            scatter.x_bounds[index] = serde_json::from_value(value)?;
        }
    }
    if let Some(value) = options.remove("xMajorUnit") {
        scatter.x_major_unit = serde_json::from_value(value)?;
    }
    if let Some(value) = options.remove("xMinorUnit") {
        scatter.x_minor_unit = serde_json::from_value(value)?;
    }
    if let Some(value) = options.remove("xLogBase") {
        scatter.x_log_base = serde_json::from_value(value)?;
    }
    if let Some(value) = options.remove("xGridlines") {
        scatter.x_gridlines = serde_json::from_value(value)?;
    }
    if let Some(value) = options.remove("xMinorGridlines") {
        scatter.x_minor_gridlines = serde_json::from_value(value)?;
    }
    for (index, enabled) in [scatter.x_gridlines, scatter.x_minor_gridlines]
        .into_iter()
        .enumerate()
    {
        if let Some(outline) = options.remove(super::gridlines::X_EDIT_KEYS[index]) {
            ensure!(enabled, "请先启用对应的横轴网格线");
            scatter.x_gridline_styles[index] =
                super::gridlines::edit_outline(scatter.x_gridline_styles[index].take(), outline)?;
        } else if !enabled {
            scatter.x_gridline_styles[index] = None;
        }
    }
    if let Some(value) = options.remove("xReverse") {
        scatter.x_reverse = serde_json::from_value(value)?;
    }
    if let [Some(min), Some(max)] = scatter.x_bounds {
        ensure!(min < max, "横轴上限须大于下限");
    }
    ensure!(
        scatter.x_major_unit.is_none_or(|step| step > 0.),
        "横轴主刻度须为正数"
    );
    ensure!(
        scatter
            .x_minor_unit
            .is_none_or(|step| step.is_finite() && step > 0.),
        "横轴次刻度须为正数"
    );
    ensure!(
        scatter
            .x_log_base
            .is_none_or(|base| (2. ..=1000.).contains(&base)),
        "横轴对数底数须在 2 到 1000 之间"
    );
    ensure!(
        scatter.x_log_base.is_none()
            || scatter
                .x_bounds
                .into_iter()
                .flatten()
                .all(|bound| bound > 0.),
        "对数横轴的上下限须为正数或自动"
    );
    Ok(())
}

#[derive(PartialEq)]
pub(in crate::pptx::chart) struct Scale {
    pub bounds: [Option<f64>; 2],
    pub reverse: bool,
    pub log_base: Option<f64>,
}

impl From<&ChartScatter> for Scale {
    fn from(value: &ChartScatter) -> Self {
        Self {
            bounds: value.x_bounds,
            reverse: value.x_reverse,
            log_base: value.x_log_base,
        }
    }
}

impl Scale {
    fn properties(&self) -> [Option<String>; 4] {
        [
            self.log_base.map(|value| value.to_string()),
            Some(if self.reverse { "maxMin" } else { "minMax" }.into()),
            self.bounds[1].map(|value| value.to_string()),
            self.bounds[0].map(|value| value.to_string()),
        ]
    }

    pub(in crate::pptx::chart) fn markup(&self) -> String {
        let body: String = ["logBase", "orientation", "max", "min"]
            .into_iter()
            .zip(self.properties())
            .filter_map(|(key, value)| value.map(|value| scalar(key, &value)))
            .collect();
        format!(r#"<c:scaling xmlns:c="{C}">{body}</c:scaling>"#)
    }
}

pub(super) fn update_scale(
    edits: &mut ChartXmlEdits,
    xml: &str,
    axis: Node<'_, '_>,
    before: Scale,
    after: Scale,
) -> Result<()> {
    if before == after {
        return Ok(());
    }
    if let Some(scale) = child(axis, "scaling") {
        let keys = ["logBase", "orientation", "max", "min", "extLst"];
        for (index, (old, value)) in before
            .properties()
            .into_iter()
            .zip(after.properties())
            .enumerate()
        {
            if old != value {
                edits.scalar(xml, scale, keys[index], &keys[index + 1..], value)?;
            }
        }
    } else {
        edits.insert(
            xml,
            axis,
            &["delete", "axPos", "majorGridlines", "title", "crossAx"],
            after.markup(),
        )?;
    }
    Ok(())
}

pub(crate) fn edit_layout(
    layout: Option<&mut ChartAxisLayout>,
    axes: &mut ChartAxes,
    scatter: Option<&mut ChartScatter>,
    kind: ChartKind,
    options: &mut Map<String, Value>,
) -> Result<()> {
    let position = options.remove("crossBetween");
    let reverse = options.remove("reverseCategories");
    let blanks = options.remove("blankDisplay");
    let category_labels = options.remove("categoryLabelPosition");
    let value_labels = options.remove("valueLabelPosition");
    let category_crossing = options.remove("categoryAxisCrossing");
    let value_crossing = options.remove("valueAxisCrossing");
    if position.is_none()
        && reverse.is_none()
        && blanks.is_none()
        && category_labels.is_none()
        && value_labels.is_none()
        && category_crossing.is_none()
        && value_crossing.is_none()
    {
        return Ok(());
    }
    let layout = layout.context("当前图表类型不支持类别轴布局与空值显示")?;
    for (change, target) in [
        (category_crossing, &mut layout.crossing),
        (value_crossing, &mut layout.category_crossing),
    ] {
        if let Some(change) = change {
            ensure!(
                kind.radar_style().is_none() && kind != ChartKind::Stock,
                "当前图表不支持设置轴交点"
            );
            *target = serde_json::from_value(change)?;
        }
    }
    for (is_value, change, target) in [
        (false, category_labels, &mut layout.category_label_position),
        (true, value_labels, &mut layout.value_label_position),
    ] {
        if let Some(change) = change {
            ensure!(
                kind.radar_style().is_none() && kind != ChartKind::Stock,
                "当前图表不支持设置轴标签位置"
            );
            *target = label_position_option(&change)?;
            if is_value {
                axes.value_labels_hidden = target.as_deref() == Some("none");
            }
        }
    }
    if let Some(position) = position {
        ensure!(
            kind.radar_style().is_none() && !kind.is_xy(),
            "当前图表不支持类别间距"
        );
        layout.between_categories = match position.as_str() {
            Some("between") => true,
            Some("midCat" | "midcat") => false,
            _ => anyhow::bail!("横轴位置需要 between 或 midCat"),
        };
    }
    if let Some(reverse) = reverse {
        ensure!(!kind.is_xy(), "数值横轴方向使用 xReverse");
        layout.reverse_categories = serde_json::from_value(reverse)?;
    }
    if let Some(blanks) = blanks {
        let display: ChartBlankDisplay = serde_json::from_value(blanks)?;
        ensure!(
            kind.grouping() == "standard"
                || kind.radar_style().is_some()
                || display == ChartBlankDisplay::Zero,
            "堆积图的空值按零显示"
        );
        ensure!(
            !kind.is_area() || display != ChartBlankDisplay::Span,
            "面积图的空值可留空或按零显示"
        );
        layout.blank_display = display;
    }
    if let Some(scatter) = scatter {
        scatter.x_labels_hidden = layout.category_label_position.as_deref() == Some("none");
    }
    Ok(())
}

pub(super) fn label_position_option(value: &Value) -> Result<Option<String>> {
    match value.as_str() {
        Some("auto") => Ok(None),
        Some(position @ ("nextTo" | "low" | "high" | "none")) => Ok(Some(position.into())),
        _ => anyhow::bail!("轴标签位置应为 auto、nextTo、low、high 或 none"),
    }
}

fn crossing_cli(value: &str) -> Result<Value> {
    let crossing = match value {
        "auto" | "autoZero" => ChartAxisCrossing::Auto,
        "min" => ChartAxisCrossing::Min,
        "max" => ChartAxisCrossing::Max,
        _ => {
            let value: f64 = value.parse().context("轴交点需要 auto、min、max 或数值")?;
            ensure!(value.is_finite(), "轴交点需要有限数值");
            ChartAxisCrossing::Value(value)
        }
    };
    Ok(json!(crossing))
}

fn crossing_properties(crossing: ChartAxisCrossing) -> (&'static str, String) {
    match crossing {
        ChartAxisCrossing::Auto => ("crosses", "autoZero".into()),
        ChartAxisCrossing::Min => ("crosses", "min".into()),
        ChartAxisCrossing::Max => ("crosses", "max".into()),
        ChartAxisCrossing::Value(value) => ("crossesAt", value.to_string()),
    }
}

pub(in crate::pptx::chart) fn crossing_markup(crossing: ChartAxisCrossing) -> String {
    let (tag, value) = crossing_properties(crossing);
    format!(r#"<c:{tag} val="{value}"/>"#)
}

pub(in crate::pptx::chart) fn label_position_markup(position: Option<&str>) -> String {
    position.map_or_else(String::new, |position| {
        format!(r#"<c:tickLblPos val="{position}"/>"#)
    })
}

pub(in crate::pptx::chart) fn read_layout(
    chart: Node<'_, '_>,
    plot: Node<'_, '_>,
    graph: Node<'_, '_>,
    kind: ChartKind,
) -> Option<ChartAxisLayout> {
    if !kind.has_axis_layout() {
        return None;
    }
    let category = axis(plot, graph, false);
    let value = axis(plot, graph, true);
    fn prop<'a>(axis: Option<Node<'a, '_>>, key: &str) -> Option<&'a str> {
        child(axis?, key)?.attribute("val")
    }
    let crossing = |axis| match prop(axis, "crosses") {
        Some("min") => ChartAxisCrossing::Min,
        Some("max") => ChartAxisCrossing::Max,
        _ => super::super::number(axis.and_then(|node| child(node, "crossesAt")))
            .map_or(ChartAxisCrossing::Auto, ChartAxisCrossing::Value),
    };
    Some(ChartAxisLayout {
        between_categories: prop(value, "crossBetween")
            .map_or(kind.is_line() || kind.is_bar(), |mode| mode == "between"),
        reverse_categories: !kind.is_xy()
            && prop(
                category.and_then(|axis| child(axis, "scaling")),
                "orientation",
            ) == Some("maxMin"),
        category_label_position: prop(category, "tickLblPos").map(str::to_owned),
        value_label_position: prop(value, "tickLblPos").map(str::to_owned),
        crossing: crossing(value),
        category_crossing: crossing(category),
        blank_display: match prop(Some(chart), "dispBlanksAs") {
            Some("zero") => ChartBlankDisplay::Zero,
            Some("span") => ChartBlankDisplay::Span,
            Some("gap") => ChartBlankDisplay::Gap,
            _ => kind.default_blank_display(),
        },
    })
}

pub(crate) fn validate_scale(axes: &ChartAxes, bounds: [Option<f64>; 2]) -> Result<()> {
    ensure!(
        axes.log_base.is_none() || bounds.into_iter().flatten().all(|bound| bound > 0.),
        "对数数值轴的上下限须为正数或自动"
    );
    Ok(())
}

pub(super) fn update_layout(
    edits: &mut ChartXmlEdits,
    xml: &str,
    chart: Node<'_, '_>,
    plot: Node<'_, '_>,
    graph: Node<'_, '_>,
    before: &ChartAxisLayout,
    after: &ChartAxisLayout,
) -> Result<()> {
    for (is_value, previous, position) in [
        (
            false,
            &before.category_label_position,
            &after.category_label_position,
        ),
        (
            true,
            &before.value_label_position,
            &after.value_label_position,
        ),
    ] {
        if previous != position {
            let axis = axis(plot, graph, is_value).context("图表缺少坐标轴")?;
            edits.scalar(
                xml,
                axis,
                "tickLblPos",
                &["spPr", "txPr", "crossAx"],
                position.clone(),
            )?;
        }
    }
    for (is_value, previous, crossing) in [
        (false, before.category_crossing, after.category_crossing),
        (true, before.crossing, after.crossing),
    ] {
        if previous != crossing {
            let axis = axis(plot, graph, is_value).context("图表缺少坐标轴")?;
            let (tag, value) = crossing_properties(crossing);
            let other = if tag == "crosses" {
                "crossesAt"
            } else {
                "crosses"
            };
            edits.scalar(xml, axis, other, &[], None)?;
            edits.scalar(
                xml,
                axis,
                tag,
                &[
                    "auto",
                    "lblAlgn",
                    "lblOffset",
                    "baseTimeUnit",
                    "noMultiLvlLbl",
                    "tickLblSkip",
                    "tickMarkSkip",
                    "majorTimeUnit",
                    "minorTimeUnit",
                    "crossBetween",
                    "majorUnit",
                    "minorUnit",
                    "dispUnits",
                    "extLst",
                ],
                Some(value),
            )?;
        }
    }
    if before.between_categories != after.between_categories {
        let axis = axis(plot, graph, true).context("图表缺少数值轴")?;
        edits.scalar(
            xml,
            axis,
            "crossBetween",
            &["majorUnit", "minorUnit", "dispUnits", "extLst"],
            Some(after.cross_between().into()),
        )?;
    }
    if before.reverse_categories != after.reverse_categories {
        let axis = axis(plot, graph, false).context("图表缺少类别轴")?;
        let orientation = after.orientation();
        if let Some(scale) = child(axis, "scaling") {
            edits.scalar(
                xml,
                scale,
                "orientation",
                &["max", "min", "extLst"],
                Some(orientation.into()),
            )?;
        } else {
            edits.insert(
                xml,
                axis,
                &["delete", "axPos"],
                format!(
                    r#"<c:scaling xmlns:c="{C}"><c:orientation val="{orientation}"/></c:scaling>"#
                ),
            )?;
        }
    }
    if before.blank_display != after.blank_display {
        edits.scalar(
            xml,
            chart,
            "dispBlanksAs",
            &["showDLblsOverMax", "extLst"],
            Some(after.blank_display.xml().into()),
        )?;
    }
    Ok(())
}

fn parse_display_unit(value: &str) -> Result<Option<ChartDisplayUnit>> {
    match value {
        "" | "none" => Ok(None),
        value => {
            if let Ok(custom) = value.parse::<f64>() {
                ensure!(custom.is_finite() && custom > 0., "自定义显示单位须为正数");
                return Ok(Some(ChartDisplayUnit::Custom(custom)));
            }
            Ok(Some(ChartDisplayUnit::BuiltIn(
                serde_json::from_value(json!(value)).context("无法识别坐标轴显示单位")?,
            )))
        }
    }
}

fn read_display_unit(value: Node<'_, '_>) -> Option<ChartDisplayUnit> {
    let units = child(value, "dispUnits")?;
    if let Some(unit) = child(units, "builtInUnit") {
        return parse_display_unit(unit.attribute("val")?).ok().flatten();
    }
    let custom = child(units, "custUnit")?
        .attribute("val")?
        .parse::<f64>()
        .ok()?;
    (custom.is_finite() && custom > 0.).then_some(ChartDisplayUnit::Custom(custom))
}

pub(in crate::pptx::chart) fn read_unit_typography(
    value: Node<'_, '_>,
) -> Option<ChartDisplayUnitTypography> {
    let label = child(child(value, "dispUnits")?, "dispUnitsLbl")?;
    let rich = child(label, "tx").and_then(|tx| child(tx, "rich"));
    let text_properties = child(label, "txPr");
    let rotation = [rich, text_properties]
        .into_iter()
        .flatten()
        .find_map(|body| {
            let properties = super::drawing(body, "bodyPr")?;
            properties
                .attribute("rot")
                .and_then(|angle| angle.parse::<i32>().ok())
                .map(|angle| f64::from(angle) / 60000.)
                .or_else(|| match properties.attribute("vert")? {
                    "vert270" => Some(-90.),
                    "vert" => Some(90.),
                    "horz" => Some(0.),
                    _ => None,
                })
        });
    Some(ChartDisplayUnitTypography {
        font_size: rich
            .and_then(super::super::chart_text_size)
            .or_else(|| text_properties.and_then(super::super::chart_text_size)),
        rotation,
    })
}

fn display_unit_value(unit: &ChartDisplayUnit) -> String {
    match unit {
        ChartDisplayUnit::BuiltIn(unit) => scalar("builtInUnit", json!(unit).as_str().unwrap()),
        ChartDisplayUnit::Custom(value) => scalar("custUnit", &value.to_string()),
    }
}

fn display_label_markup(label: &ChartDisplayUnitLabel) -> String {
    let layout = super::layout::element_markup(label.layout.as_ref());
    let text = label
        .text
        .as_deref()
        .map(|text| text::markup(text, false))
        .unwrap_or_default();
    format!(r#"<c:dispUnitsLbl xmlns:c="{C}">{layout}{text}</c:dispUnitsLbl>"#)
}

pub(in crate::pptx::chart) fn display_unit_markup(axes: &ChartAxes) -> String {
    axes.display_unit.as_ref().map_or_else(String::new, |unit| {
        let label = axes
            .display_unit_label
            .as_ref()
            .map(display_label_markup)
            .unwrap_or_default();
        format!(
            r#"<c:dispUnits xmlns:c="{C}">{}{label}</c:dispUnits>"#,
            display_unit_value(unit)
        )
    })
}

fn edit_display_label(axes: &mut ChartAxes, options: &mut Map<String, Value>) -> Result<()> {
    let show: Option<bool> = options
        .remove("showDisplayUnitLabel")
        .map(serde_json::from_value)
        .transpose()?;
    let text: Option<String> = options
        .remove("displayUnitLabelText")
        .map(serde_json::from_value)
        .transpose()?;
    let position: Option<[Option<f64>; 2]> = options
        .remove("displayUnitLabelPosition")
        .map(serde_json::from_value)
        .transpose()?;
    if axes.display_unit.is_none() || show == Some(false) {
        ensure!(
            show != Some(true) && text.is_none() && position.is_none(),
            "请先设置显示单位并显示标签"
        );
        axes.display_unit_label = None;
    } else if show == Some(true) || text.is_some() || position.is_some() {
        let label = axes.display_unit_label.get_or_insert_with(Default::default);
        if let Some(text) = text {
            ensure!(
                plain_text(&text) && text.encode_utf16().count() <= 255,
                "单位标签文字无效"
            );
            label.text = (!text.is_empty()).then_some(text);
        }
        if let Some([x, y]) = position {
            let mut layout = label.layout.take().unwrap_or(ChartManualLayout {
                bounds: [None; 4],
                edge: [false; 4],
                inner: false,
            });
            layout.bounds[..2].copy_from_slice(&[x, y]);
            layout.edge[..2].copy_from_slice(&[x.is_some(), y.is_some()]);
            let layout = layout.bounds.iter().any(Option::is_some).then_some(layout);
            super::layout::validate(&layout)?;
            label.layout = layout;
        }
    }
    Ok(())
}

pub(crate) fn edit(
    axes: &mut ChartAxes,
    kind: ChartKind,
    options: &mut Map<String, Value>,
) -> Result<()> {
    let common_visibility = options.remove("axesVisible");
    for (key, hidden) in [
        ("categoryAxisVisible", &mut axes.category_hidden),
        ("valueAxisVisible", &mut axes.value_hidden),
    ] {
        let specific = options.remove(key);
        if let Some(value) = specific.as_ref().or(common_visibility.as_ref()) {
            ensure!(!kind.is_radial(), "饼图和圆环图没有坐标轴");
            *hidden = !value.as_bool().context("坐标轴显隐需要布尔值")?;
        }
    }
    for (key, outline) in [
        ("categoryAxisLine", &mut axes.category_line),
        ("valueAxisLine", &mut axes.value_line),
    ] {
        if let Some(value) = options.remove(key) {
            ensure!(
                !kind.is_radial() && (key == "valueAxisLine" || kind.radar_style().is_none()),
                "雷达图可设置数值轴描边，饼图和圆环图没有坐标轴"
            );
            let properties = super::border_from_cli(value.as_str().context("坐标轴描边格式错误")?)?;
            *outline = if properties.is_null() {
                None
            } else {
                super::gridlines::edit_outline(outline.take(), properties)?
            };
        }
    }
    let common_font = options.remove("axisFont");
    for (key, target) in [
        ("categoryAxisFont", &mut axes.category_font),
        ("valueAxisFont", &mut axes.value_font),
    ] {
        let specific_font = options.remove(key);
        for change in common_font.iter().chain(specific_font.iter()) {
            ensure!(!kind.is_radial(), "饼图和圆环图没有坐标轴");
            font::merge(target, change)?;
        }
    }
    if let Some(value) = options.remove("displayUnit") {
        ensure!(!kind.is_radial(), "饼图和圆环图没有数值轴");
        let next: Option<ChartDisplayUnit> = serde_json::from_value(value)?;
        ensure!(
            !matches!(next, Some(ChartDisplayUnit::Custom(value)) if !value.is_finite() || value <= 0.),
            "自定义显示单位须为正数"
        );
        axes.display_unit = next;
    }
    edit_display_label(axes, options)?;
    if let Some(value) = options.remove("logBase") {
        ensure!(
            !kind.is_radial() && kind.radar_style().is_none(),
            "对数数值轴适用于直角坐标图表"
        );
        let base: Option<f64> = serde_json::from_value(value)?;
        ensure!(
            base.is_none_or(|base| (2. ..=1000.).contains(&base)),
            "对数底数须在 2 到 1000 之间"
        );
        axes.log_base = base;
    }
    if let Some(value) = options.remove("reverseValues") {
        ensure!(
            !kind.is_radial() && kind.radar_style().is_none(),
            "反向数值轴适用于直角坐标图表"
        );
        axes.reverse_values = serde_json::from_value(value)?;
    }
    ensure!(
        !kind.is_radial()
            || [
                "categoryAxisTitle",
                "valueAxisTitle",
                "categoryTitleFont",
                "valueTitleFont",
                "axisNumberFormat",
                "categoryAxisFormat"
            ]
            .iter()
            .all(|key| !options.contains_key(*key)),
        "饼图和圆环图没有坐标轴"
    );
    for (key, title, font, runs) in [
        (
            "categoryAxisTitle",
            &mut axes.category_title,
            &mut axes.category_title_font,
            &mut axes.category_title_runs,
        ),
        (
            "valueAxisTitle",
            &mut axes.value_title,
            &mut axes.value_title_font,
            &mut axes.value_title_runs,
        ),
    ] {
        if let Some(value) = options.remove(key) {
            let next: String = serde_json::from_value(value)?;
            ensure!(plain_text(&next), "坐标轴标题含无效字符");
            if next.is_empty() {
                *font = None;
            } else if title.is_empty() {
                *font = Some(text::default_title_font());
            }
            if next != *title {
                text::replace_title_run_text(runs, &next)?;
            }
            *title = next;
        }
    }
    for (key, title, style) in [
        (
            "categoryTitleFont",
            &axes.category_title,
            &mut axes.category_title_font,
        ),
        (
            "valueTitleFont",
            &axes.value_title,
            &mut axes.value_title_font,
        ),
    ] {
        if let Some(patch) = options.remove(key) {
            ensure!(!title.is_empty(), "请先添加坐标轴标题");
            let mut updated = style.clone().unwrap_or_default();
            font::merge(&mut updated, &patch)?;
            *style = (updated != Default::default()).then_some(updated);
        }
    }
    if let Some(format) = options.remove("axisNumberFormat") {
        let format: Option<ChartNumberFormat> = serde_json::from_value(format)?;
        ensure!(
            format.as_ref().is_none_or(|format| !format.code.is_empty()
                && plain_text(&format.code)
                && format.code.encode_utf16().count() <= 255),
            "数值轴格式代码无效"
        );
        axes.value_format = format.filter(|format| *format != default_format(kind));
    }
    if let Some(format) = options.remove("categoryAxisFormat") {
        let format: Option<ChartNumberFormat> = serde_json::from_value(format)?;
        ensure!(
            format.as_ref().is_none_or(|format| !format.code.is_empty()
                && plain_text(&format.code)
                && format.code.encode_utf16().count() <= 255),
            "类别轴格式代码无效"
        );
        axes.category_format = format;
    }
    if let Some(rotation) = options.remove("categoryLabelRotation") {
        ensure!(
            horizontal_category_labels(kind) || kind.is_horizontal() || kind.is_xy(),
            "标签旋转适用于柱形、条形、折线、面积、散点和气泡图"
        );
        let rotation: Option<f64> = serde_json::from_value(rotation)?;
        ensure!(
            rotation.is_none_or(|n| (-90. ..=90.).contains(&n)),
            "标签角度须在 -90 到 90 度之间"
        );
        axes.category_label_rotation = rotation.map(|n| (n * 60000.).round() / 60000.);
    }
    if let Some(offset) = options.remove("categoryLabelOffset") {
        ensure!(
            horizontal_category_labels(kind) || kind.is_bar(),
            "类别标签间距适用于柱形、条形、折线和面积图"
        );
        let offset: Option<u16> = serde_json::from_value(offset)?;
        ensure!(
            offset.is_none_or(|n| n <= 1000),
            "标签间距须在 0 到 1000% 之间"
        );
        axes.category_label_offset = offset;
    }
    if let Some(skip) = options.remove("categoryLabelSkip") {
        ensure!(
            !kind.is_xy() && !kind.is_radial(),
            "标签显示间隔仅适用于文本类别轴"
        );
        let skip: Option<u32> = serde_json::from_value(skip)?;
        ensure!(skip != Some(0), "标签显示间隔须为正整数");
        axes.category_label_skip = skip;
    }
    for (key, mark) in [
        ("categoryMajorTickMark", &mut axes.category_tick_mark),
        ("valueMajorTickMark", &mut axes.value_tick_marks[0]),
    ] {
        if let Some(value) = options.remove(key) {
            ensure!(
                !kind.is_radial() && kind.radar_style().is_none(),
                "刻度线适用于直角坐标图表"
            );
            *mark = serde_json::from_value(value)?;
        }
    }
    if let Some(value) = options.remove("categoryMinorTickMark") {
        ensure!(
            !kind.is_radial() && kind.radar_style().is_none(),
            "横轴次刻度线适用于直角坐标图表"
        );
        axes.category_minor_tick_mark = serde_json::from_value(value)?;
    }
    if let Some(value) = options.remove("valueMinorTickMark") {
        ensure!(
            !kind.is_radial() && kind.radar_style().is_none(),
            "刻度线适用于直角坐标图表"
        );
        axes.value_tick_marks[1] = serde_json::from_value(value)?;
    }
    Ok(())
}

fn horizontal_category_labels(kind: ChartKind) -> bool {
    (kind.is_bar() && !kind.is_horizontal()) || kind.is_line() || kind.is_area()
}

pub(in crate::pptx::chart) fn label_text_markup(category: bool, axes: &ChartAxes) -> String {
    if category {
        font::markup(axes.category_label_rotation, &axes.category_font)
    } else {
        font::markup(None, &axes.value_font)
    }
}

pub(super) fn default_format(kind: ChartKind) -> ChartNumberFormat {
    ChartNumberFormat {
        code: if kind.grouping() == "percentStacked" {
            "0%"
        } else {
            "General"
        }
        .into(),
        source_linked: false,
    }
}

pub(in crate::pptx::chart) fn axis<'a, 'i>(
    plot: Node<'a, 'i>,
    graph: Node<'a, 'i>,
    value: bool,
) -> Option<Node<'a, 'i>> {
    if graph.has_tag_name((C, "scatterChart")) || graph.has_tag_name((C, "bubbleChart")) {
        return plot.children().find(|node| {
            node.has_tag_name((C, "valAx"))
                && match child(*node, "axPos").and_then(|pos| pos.attribute("val")) {
                    Some("l" | "r") => value,
                    Some("b" | "t") => !value,
                    _ => false,
                }
        });
    }
    let candidates = plot.children().filter(|node| {
        node.tag_name().namespace() == Some(C)
            && if value {
                node.tag_name().name() == "valAx"
            } else {
                matches!(node.tag_name().name(), "catAx" | "dateAx")
            }
    });
    for axis in candidates.clone() {
        if let Some(id) = child(axis, "axId").and_then(|id| id.attribute("val"))
            && graph
                .children()
                .any(|node| node.has_tag_name((C, "axId")) && node.attribute("val") == Some(id))
        {
            return Some(axis);
        }
    }
    candidates.into_iter().next()
}

pub(in crate::pptx::chart) fn read(
    plot: Node<'_, '_>,
    graph: Node<'_, '_>,
    kind: ChartKind,
    theme: &crate::pptx::table_theme::SlideTheme,
) -> ChartAxes {
    let category = axis(plot, graph, false);
    let value = axis(plot, graph, true);
    let tick_mark = |axis: Option<Node<'_, '_>>, key| {
        ChartTickMark::parse(child(axis?, key)?.attribute("val")?)
    };
    let title = |axis: Option<Node<'_, '_>>| {
        axis.and_then(|axis| child(axis, "title"))
            .and_then(text::read)
            .unwrap_or_default()
    };
    let title_font = |axis: Option<Node<'_, '_>>| {
        let font = text::read_title_font(axis.and_then(|axis| child(axis, "title")), theme);
        (font != Default::default()).then_some(font)
    };
    let category_title_font = title_font(category);
    let value_title_font = title_font(value);
    let title_runs = |axis: Option<Node<'_, '_>>, font: &Option<crate::document::ChartTextFont>| {
        text::read_title_runs(
            axis.and_then(|axis| child(axis, "title")),
            font.as_ref().unwrap_or(&Default::default()),
            theme,
        )
    };
    ChartAxes {
        category_hidden: hidden(category),
        value_hidden: hidden(value),
        category_line: category.and_then(|node| super::area_border(node, theme)),
        value_line: value.and_then(|node| super::area_border(node, theme)),
        category_font: font::read(category, theme),
        value_font: font::read(value, theme),
        category_title: title(category),
        value_title: title(value),
        category_title_runs: title_runs(category, &category_title_font),
        value_title_runs: title_runs(value, &value_title_font),
        category_title_font,
        value_title_font,
        value_format: value
            .and_then(read_number_format)
            .filter(|format| *format != default_format(kind)),
        display_unit: value.and_then(read_display_unit),
        display_unit_label: value
            .and_then(|axis| child(child(axis, "dispUnits")?, "dispUnitsLbl"))
            .map(|label| ChartDisplayUnitLabel {
                text: text::read(label),
                layout: super::layout::read(label),
            }),
        category_format: category
            .filter(|axis| kind.is_xy() || axis.has_tag_name((C, "dateAx")))
            .and_then(read_number_format),
        category_label_rotation: category
            .filter(|_| horizontal_category_labels(kind) || kind.is_horizontal() || kind.is_xy())
            .and_then(|axis| {
                super::drawing(child(axis, "txPr")?, "bodyPr")?
                    .attribute("rot")?
                    .parse::<i32>()
                    .ok()
            })
            .map(|rotation| f64::from(rotation) / 60000.)
            .filter(|rotation| (-90. ..=90.).contains(rotation)),
        category_label_offset: category
            .filter(|_| horizontal_category_labels(kind) || kind.is_horizontal())
            .and_then(|axis| {
                child(axis, "lblOffset")?
                    .attribute("val")?
                    .parse::<u16>()
                    .ok()
            })
            .filter(|offset| *offset <= 1000),
        category_label_skip: category
            .filter(|axis| axis.has_tag_name((C, "catAx")))
            .and_then(|axis| child(axis, "tickLblSkip")?.attribute("val")?.parse().ok())
            .filter(|skip| *skip > 0),
        category_tick_mark: tick_mark(category, "majorTickMark"),
        category_minor_tick_mark: tick_mark(category, "minorTickMark"),
        value_tick_marks: ["majorTickMark", "minorTickMark"].map(|key| tick_mark(value, key)),
        value_labels_hidden: value
            .and_then(|axis| child(axis, "tickLblPos"))
            .and_then(|position| position.attribute("val"))
            == Some("none"),
        reverse_values: value
            .and_then(|axis| child(axis, "scaling"))
            .and_then(|scale| child(scale, "orientation"))
            .and_then(|node| node.attribute("val"))
            == Some("maxMin"),
        log_base: super::super::number(
            value.and_then(|axis| child(child(axis, "scaling")?, "logBase")),
        )
        .filter(|base| (2. ..=1000.).contains(base)),
    }
}

pub(super) fn update_bar_direction(
    edits: &mut ChartXmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    graph: Node<'_, '_>,
    horizontal: bool,
) -> Result<()> {
    for value in [false, true] {
        let axis = axis(plot, graph, value).context("柱条图缺少坐标轴")?;
        let far = child(axis, "axPos")
            .and_then(|position| position.attribute("val"))
            .is_some_and(|position| matches!(position, "t" | "r"));
        let side = match (horizontal == value, far) {
            (true, false) => "b",
            (true, true) => "t",
            (false, false) => "l",
            (false, true) => "r",
        };
        edits.scalar(
            xml,
            axis,
            "axPos",
            &[
                "majorGridlines",
                "minorGridlines",
                "title",
                "numFmt",
                "crossAx",
                "extLst",
            ],
            Some(side.into()),
        )?;
    }
    Ok(())
}

pub(super) fn hidden(axis: Option<Node<'_, '_>>) -> bool {
    axis.and_then(|axis| child(axis, "delete"))
        .is_some_and(super::super::chart_bool)
}

pub(super) fn write_hidden(
    edits: &mut ChartXmlEdits,
    xml: &str,
    axis: Node<'_, '_>,
    is_hidden: bool,
) -> Result<()> {
    edits.scalar(
        xml,
        axis,
        "delete",
        &[
            "axPos",
            "majorGridlines",
            "minorGridlines",
            "title",
            "numFmt",
            "crossAx",
            "extLst",
        ],
        Some(u8::from(is_hidden).to_string()),
    )
}

pub(in crate::pptx::chart) fn title_markup(
    title: &str,
    font: Option<&crate::document::ChartTextFont>,
) -> String {
    if title.is_empty() {
        return String::new();
    }
    format!(
        r#"<c:title xmlns:c="{C}">{}<c:overlay val="0"/></c:title>"#,
        text::title_markup(
            title,
            font.unwrap_or(&Default::default()),
            &Default::default()
        )
    )
}

pub(in crate::pptx::chart) fn write_title_fonts(
    xml: String,
    before: &ChartStyle,
    after: &ChartStyle,
    theme: &crate::pptx::table_theme::SlideTheme,
) -> Result<String> {
    let doc = crate::pptx::Document::parse(&xml)?;
    let (_, plot, graph) = super::plot(doc.root())?;
    let mut edits = ChartXmlEdits::default();
    update_title_fonts(
        &mut edits,
        &xml,
        plot,
        graph,
        &before.axes,
        &after.axes,
        theme,
    )?;
    if let (Some(old), Some(new)) = (before.secondary_axis(), after.secondary_axis()) {
        let line = super::super::line_groups(plot, graph)[1].context("缺少次坐标轴图表组")?;
        update_title_fonts(&mut edits, &xml, plot, line, &old.axes, &new.axes, theme)?;
    }
    Ok(edits.write(xml))
}

fn update_title_fonts(
    edits: &mut ChartXmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    graph: Node<'_, '_>,
    before: &ChartAxes,
    after: &ChartAxes,
    theme: &crate::pptx::table_theme::SlideTheme,
) -> Result<()> {
    for (value, title, old, new) in [
        (
            false,
            &after.category_title,
            &before.category_title_font,
            &after.category_title_font,
        ),
        (
            true,
            &after.value_title,
            &before.value_title_font,
            &after.value_title_font,
        ),
    ] {
        if title.is_empty() || old == new {
            continue;
        }
        let title = axis(plot, graph, value)
            .and_then(|axis| child(axis, "title"))
            .context("缺少坐标轴标题")?;
        text::update_axis_title_font(
            edits,
            xml,
            title,
            old.as_ref().unwrap_or(&Default::default()),
            new.as_ref().unwrap_or(&Default::default()),
            theme,
        )?;
    }
    Ok(())
}

pub(in crate::pptx::chart) fn format_markup(
    format: Option<&ChartNumberFormat>,
    kind: ChartKind,
) -> String {
    number_format_markup(format.unwrap_or(&default_format(kind)))
}

pub(in crate::pptx::chart) fn tick_markup(category: bool, axes: &ChartAxes) -> String {
    let marks = if category {
        [axes.category_tick_mark, axes.category_minor_tick_mark]
    } else {
        axes.value_tick_marks
    };
    ["majorTickMark", "minorTickMark"]
        .into_iter()
        .zip(marks)
        .filter_map(|(tag, mark)| mark.map(|mark| scalar(tag, mark.xml())))
        .collect()
}

pub(in crate::pptx::chart) fn line_markup(
    line: Option<&crate::document::RunOutline>,
) -> Result<String> {
    super::area_properties_markup(None, line)
}

pub(super) fn update(
    edits: &mut ChartXmlEdits,
    xml: &str,
    plot: Node<'_, '_>,
    graph: Node<'_, '_>,
    (source_kind, kind): (ChartKind, ChartKind),
    before: &ChartAxes,
    after: &ChartAxes,
) -> Result<()> {
    for (is_value, previous, next) in [
        (false, before.category_hidden, after.category_hidden),
        (true, before.value_hidden, after.value_hidden),
    ] {
        if previous != next {
            let node = axis(plot, graph, is_value).context("图表缺少坐标轴")?;
            write_hidden(edits, xml, node, next)?;
        }
    }
    for (is_value, previous, next) in [
        (
            false,
            before.category_line.as_ref(),
            after.category_line.as_ref(),
        ),
        (true, before.value_line.as_ref(), after.value_line.as_ref()),
    ] {
        if previous != next {
            let node = axis(plot, graph, is_value).context("图表缺少坐标轴")?;
            super::update_area_properties(
                edits,
                xml,
                node,
                &["txPr", "crossAx", "extLst"],
                (None, previous),
                (None, next),
            )?;
        }
    }
    if before.display_unit != after.display_unit
        || before.display_unit_label != after.display_unit_label
    {
        let axis = axis(plot, graph, true).context("图表缺少数值轴")?;
        let panel = child(axis, "dispUnits");
        if let (Some(panel), Some(unit)) = (panel, after.display_unit.as_ref()) {
            if before.display_unit != after.display_unit {
                edits.node(
                    xml,
                    panel,
                    child(panel, "builtInUnit").or_else(|| child(panel, "custUnit")),
                    &["dispUnitsLbl", "extLst"],
                    Some(display_unit_value(unit)),
                )?;
            }
            if before.display_unit_label != after.display_unit_label {
                let label = child(panel, "dispUnitsLbl");
                if let (Some(node), Some(next)) = (label, after.display_unit_label.as_ref()) {
                    let old = before.display_unit_label.as_ref();
                    if old.and_then(|label| label.layout.as_ref()) != next.layout.as_ref() {
                        super::layout::update(edits, xml, node, next.layout.as_ref())?;
                    }
                    if old.and_then(|label| label.text.as_deref()) != next.text.as_deref() {
                        text::update(
                            edits,
                            xml,
                            node,
                            next.text.as_deref(),
                            &["spPr", "txPr"],
                            None,
                        )?;
                    }
                } else {
                    edits.node(
                        xml,
                        panel,
                        label,
                        &["extLst"],
                        after.display_unit_label.as_ref().map(display_label_markup),
                    )?;
                }
            }
        } else {
            edits.node(
                xml,
                axis,
                panel,
                &["extLst"],
                after
                    .display_unit
                    .as_ref()
                    .map(|_| display_unit_markup(after)),
            )?;
        }
    }
    for (value_axis, index, old, next) in [
        (
            false,
            0,
            before.category_tick_mark,
            after.category_tick_mark,
        ),
        (
            false,
            1,
            before.category_minor_tick_mark,
            after.category_minor_tick_mark,
        ),
        (
            true,
            0,
            before.value_tick_marks[0],
            after.value_tick_marks[0],
        ),
        (
            true,
            1,
            before.value_tick_marks[1],
            after.value_tick_marks[1],
        ),
    ] {
        if old != next {
            let axis = axis(plot, graph, value_axis).context("图表缺少对应的坐标轴")?;
            let tags = &TITLE_TAIL[1 + index..];
            edits.scalar(
                xml,
                axis,
                tags[0],
                &tags[1..],
                next.map(|mark| mark.xml().into()),
            )?;
        }
    }
    for (value, old, title, old_font, font, old_runs, runs) in [
        (
            false,
            &before.category_title,
            &after.category_title,
            &before.category_title_font,
            &after.category_title_font,
            &before.category_title_runs,
            &after.category_title_runs,
        ),
        (
            true,
            &before.value_title,
            &after.value_title,
            &before.value_title_font,
            &after.value_title_font,
            &before.value_title_runs,
            &after.value_title_runs,
        ),
    ] {
        if title == old {
            continue;
        }
        let axis = axis(plot, graph, value).context("图表缺少要修改的坐标轴")?;
        let existing = child(axis, "title");
        if let Some(existing) = existing.filter(|_| !title.is_empty()) {
            // Text is relocated before fonts are patched so both commands can share a draft batch.
            let mut text_runs = Vec::new();
            let (native_font, native_runs) = if old_font != font {
                text_runs.clone_from(old_runs);
                text::replace_title_run_text(&mut text_runs, title)?;
                (old_font, &text_runs)
            } else {
                (font, runs)
            };
            text::update(
                edits,
                xml,
                existing,
                Some(title),
                &["layout", "overlay", "spPr", "txPr", "extLst"],
                Some(text::AxisTitleFormatting {
                    font: native_font.as_ref().unwrap_or(&Default::default()),
                    runs: native_runs,
                    previous: old_runs,
                }),
            )?;
        } else {
            edits.node(
                xml,
                axis,
                existing,
                TITLE_TAIL,
                (!title.is_empty()).then(|| title_markup(title, font.as_ref())),
            )?;
        }
    }
    if before.value_format != after.value_format
        || (after.value_format.is_none() && default_format(source_kind) != default_format(kind))
    {
        let axis = axis(plot, graph, true).context("图表缺少数值轴")?;
        edits.node(
            xml,
            axis,
            child(axis, "numFmt"),
            &TITLE_TAIL[1..],
            Some(format_markup(after.value_format.as_ref(), kind)),
        )?;
    }
    if before.category_format != after.category_format {
        let axis = axis(plot, graph, false)
            .filter(|axis| kind.is_xy() || axis.has_tag_name((C, "dateAx")))
            .context("类别轴格式仅适用于日期轴")?;
        edits.node(
            xml,
            axis,
            child(axis, "numFmt"),
            &TITLE_TAIL[1..],
            after.category_format.as_ref().map(number_format_markup),
        )?;
    }
    if before.category_label_offset != after.category_label_offset {
        let axis = axis(plot, graph, false).context("图表缺少类别轴")?;
        edits.scalar(
            xml,
            axis,
            "lblOffset",
            &[
                "baseTimeUnit",
                "majorUnit",
                "majorTimeUnit",
                "minorUnit",
                "minorTimeUnit",
                "tickLblSkip",
                "tickMarkSkip",
                "noMultiLvlLbl",
                "extLst",
            ],
            after.category_label_offset.map(|offset| offset.to_string()),
        )?;
    }
    if before.category_label_skip != after.category_label_skip {
        let axis = axis(plot, graph, false).context("图表缺少类别轴")?;
        ensure!(
            axis.has_tag_name((C, "catAx")),
            "标签显示间隔仅适用于文本类别轴"
        );
        edits.scalar(
            xml,
            axis,
            "tickLblSkip",
            &["tickMarkSkip", "noMultiLvlLbl", "extLst"],
            after.category_label_skip.map(|skip| skip.to_string()),
        )?;
    }
    if before.category_label_rotation != after.category_label_rotation
        || before.category_font != after.category_font
    {
        let axis = axis(plot, graph, false).context("图表缺少类别轴")?;
        font::update(
            edits,
            xml,
            axis,
            &["crossAx", "extLst"],
            (before.category_label_rotation, &before.category_font),
            (after.category_label_rotation, &after.category_font),
        )?;
    }
    if before.value_font != after.value_font {
        let axis = axis(plot, graph, true).context("图表缺少数值轴")?;
        font::update(
            edits,
            xml,
            axis,
            &["crossAx", "extLst"],
            (None, &before.value_font),
            (None, &after.value_font),
        )?;
    }
    Ok(())
}
