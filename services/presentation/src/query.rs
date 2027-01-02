use super::{
    Draft, chart_series_id,
    document::{Shape, object_number},
    length_px,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::collections::BTreeSet;

enum Filter {
    Any(Vec<Filter>),
    All(Vec<Filter>),
    Not(Box<Filter>),
    Text {
        key: String,
        op: String,
        value: String,
    },
    Length {
        key: String,
        op: String,
        px: f64,
    },
}
fn expression(s: &str, depth: usize) -> Result<Filter> {
    ensure!(depth < 32, "筛选表达式嵌套过深");
    let s = s.trim();
    let mut quote = None;
    let mut parens = 0usize;
    let mut ands = Vec::new();
    let mut ors = Vec::new();
    for (i, ch) in s.char_indices() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = Some(ch),
            '(' => parens += 1,
            ')' => parens = parens.checked_sub(1).context("筛选表达式括号不匹配")?,
            'a' | 'A' | 'o' | 'O' if parens == 0 && s[..i].ends_with(char::is_whitespace) => {
                for (word, positions) in [("and", &mut ands), ("or", &mut ors)] {
                    if s[i..]
                        .get(..word.len())
                        .is_some_and(|v| v.eq_ignore_ascii_case(word))
                        && s[i + word.len()..].starts_with(char::is_whitespace)
                    {
                        positions.push(i);
                    }
                }
            }
            _ => {}
        }
    }
    ensure!(quote.is_none() && parens == 0, "筛选表达式未闭合");
    for (word, positions) in [("or", ors), ("and", ands)] {
        if !positions.is_empty() {
            let mut start = 0;
            let mut operands = Vec::new();
            for i in positions {
                operands.push(expression(&s[start..i], depth + 1)?);
                start = i + word.len();
            }
            operands.push(expression(&s[start..], depth + 1)?);
            return Ok(if word == "or" {
                Filter::Any(operands)
            } else {
                Filter::All(operands)
            });
        }
    }
    if s.get(..4)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("not("))
        && s.ends_with(')')
    {
        return Ok(Filter::Not(Box::new(expression(
            &s[4..s.len() - 1],
            depth + 1,
        )?)));
    }
    if let Some(body) = s.strip_prefix('(').and_then(|v| v.strip_suffix(')')) {
        return expression(body, depth + 1);
    }
    attribute(s)
}

// Delimiters inside quoted names or text belong to the value.
fn argument(input: &str, end: char) -> Result<(&str, &str)> {
    let mut quote = None;
    for (index, ch) in input.char_indices() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
        } else if ch == end {
            return Ok((&input[..index], &input[index + ch.len_utf8()..]));
        } else if matches!(ch, '"' | '\'') {
            quote = Some(ch);
        }
    }
    bail!("选择器缺少闭合的引号或 {end}")
}
fn unquote(s: &str) -> Result<&str> {
    let s = s.trim();
    if let Some(q @ ('"' | '\'')) = s.chars().next() {
        let value = s[1..].strip_suffix(q).context("选择器引号不匹配")?;
        ensure!(!value.contains(q), "值包含多余的引号");
        Ok(value)
    } else {
        Ok(s)
    }
}
fn attribute(input: &str) -> Result<Filter> {
    let input = input.trim();
    let input = input.strip_prefix('@').unwrap_or(input);
    let end = input
        .find(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '.'))
        .unwrap_or(input.len());
    let key = input[..end].to_ascii_lowercase();
    let tail = input[end..].trim_start();
    let op = if tail.is_empty() {
        ""
    } else {
        ["!=", "~=", ">=", "<=", "=", ">", "<"]
            .into_iter()
            .find(|o| tail.starts_with(o))
            .context("无效的筛选运算符")?
    };
    let raw = tail[op.len()..].trim();
    ensure!(op.is_empty() || !raw.is_empty(), "缺少属性筛选值");
    let value = unquote(raw)?;
    if matches!(
        key.as_str(),
        "width" | "height" | "x" | "y" | "effective.size"
    ) && !op.is_empty()
    {
        ensure!(op != "~=", "尺寸不支持文本包含筛选");
        let px = length_px(value)?;
        ensure!(px.is_finite(), "无效的尺寸");
        return Ok(Filter::Length {
            key,
            op: op.into(),
            px,
        });
    }
    ensure!(
        matches!(
            key.as_str(),
            "id" | "name"
                | "text"
                | "type"
                | "geometry"
                | "effective.font"
                | "effective.color"
                | "width"
                | "height"
                | "x"
                | "y"
                | "effective.size"
        ),
        "尚未支持的筛选属性 {key}"
    );
    ensure!(
        matches!(op, "" | "=" | "!=" | "~="),
        "文本属性不支持数值比较"
    );
    Ok(Filter::Text {
        key,
        op: op.into(),
        value: value.to_lowercase(),
    })
}
#[derive(Clone, Copy)]
struct Object<'a> {
    kind: &'a str,
    id: &'a str,
    name: &'a str,
    shape: Option<&'a Shape>,
    bounds: Option<[f64; 4]>,
}
impl Object<'_> {
    fn length(&self, key: &str) -> Option<f64> {
        if let Some([x, y, w, h]) = self.bounds {
            return match key {
                "width" => Some(w),
                "height" => Some(h),
                "x" => Some(x),
                "y" => Some(y),
                _ => None,
            };
        }
        let s = self.shape?;
        match key {
            "width" => Some(s.w),
            "height" => Some(s.h),
            "x" => Some(s.x),
            "y" => Some(s.y),
            "effective.size" => Some(s.size),
            _ => None,
        }
    }
    fn matches(&self, filter: &Filter) -> bool {
        match filter {
            Filter::Any(parts) => parts.iter().any(|spec| self.matches(spec)),
            Filter::All(parts) => parts.iter().all(|spec| self.matches(spec)),
            Filter::Not(part) => !self.matches(part),
            Filter::Length { key, op, px } => self.length(key).is_some_and(|n| {
                let equal = (n - px).abs() <= 0.000106; // one EMU
                match op.as_str() {
                    "=" => equal,
                    "!=" => !equal,
                    ">=" => equal || n > *px,
                    "<=" => equal || n < *px,
                    ">" => !equal && n > *px,
                    "<" => !equal && n < *px,
                    _ => false,
                }
            }),
            Filter::Text { key, op, value } => {
                let candidate = match key.as_str() {
                    "id" => self.id.rsplit('#').next().filter(|id| !id.is_empty()),
                    "type" => Some(self.kind),
                    "geometry" => self
                        .shape
                        .and_then(|shape| shape.geometry.as_ref())
                        .map(|g| g.kind.preset()),
                    "name" => Some(self.name),
                    "text" => self.shape.map(|s| s.text.as_str()),
                    "effective.font" => self.shape.map(|s| s.font.as_str()),
                    "effective.color" => self.shape.map(|s| s.color.as_str()),
                    _ => return self.length(key).is_some(),
                };
                candidate.is_some_and(|s| match op.as_str() {
                    "" => !s.is_empty(),
                    "=" => s.to_lowercase() == *value,
                    "!=" => s.to_lowercase() != *value,
                    "~=" => s.to_lowercase().contains(value),
                    _ => false,
                })
            }
        }
    }
}
struct Selector<'a> {
    kind: &'a str,
    ordinal: Option<usize>,
    filters: Vec<Filter>,
}

impl Selector<'_> {
    fn matches(&self, index: usize, object: Object<'_>) -> bool {
        self.ordinal.is_none_or(|ordinal| ordinal == index)
            && self.filters.iter().all(|filter| object.matches(filter))
    }
}

fn parse_segment(selector: &str) -> Result<(Selector<'_>, &str)> {
    let selector = selector.trim();
    let end = selector.find(['[', ':', '>']).unwrap_or(selector.len());
    let kind = selector[..end].trim();
    ensure!(
        matches!(
            kind,
            "slide"
                | "shape"
                | "textbox"
                | "table"
                | "picture"
                | "pic"
                | "group"
                | "chart"
                | "connector"
                | "audio"
                | "video"
                | "cell"
                | "series"
        ),
        "尚未支持的对象选择器 {kind}"
    );
    let mut tail = selector[end..].trim();
    let mut parsed = Selector {
        kind,
        ordinal: None,
        filters: Vec::new(),
    };
    while !tail.is_empty() && !tail.starts_with('>') {
        let (filter, rest) = if let Some(s) = tail.strip_prefix('[') {
            let (arg, rest) = argument(s, ']')?;
            let number = arg.trim();
            if !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()) {
                let index = number
                    .parse::<usize>()?
                    .checked_sub(1)
                    .context("序号从 1 开始")?;
                ensure!(parsed.ordinal.replace(index).is_none(), "选择器含重复序号");
                tail = rest.trim_start();
                continue;
            }
            (expression(arg, 0)?, rest)
        } else if let Some(s) = tail.strip_prefix(":contains(") {
            let (arg, rest) = argument(s, ')')?;
            (
                Filter::Text {
                    key: "text".into(),
                    op: "~=".into(),
                    value: unquote(arg)?.to_lowercase(),
                },
                rest,
            )
        } else if let Some(rest) = tail.strip_prefix(":text") {
            (attribute("text")?, rest)
        } else {
            bail!("无法识别选择器 {tail}");
        };
        parsed.filters.push(filter);
        tail = rest.trim_start();
    }
    Ok((parsed, tail))
}

pub(super) fn query(d: &Draft, selector: &str) -> Result<Value> {
    let (first, rest) = parse_segment(selector)?;
    let (page, first, rest) = if first.kind == "slide" && !rest.is_empty() {
        let (child, remaining) = parse_segment(&rest[1..])?;
        (Some(first), child, remaining)
    } else {
        (None, first, rest)
    };
    let (parent, target) = if rest.is_empty() {
        (None, first)
    } else {
        let (child, remaining) = parse_segment(&rest[1..])?;
        ensure!(
            remaining.is_empty()
                && matches!(
                    (first.kind, child.kind),
                    ("table", "cell") | ("chart", "series")
                ),
            "支持的子选择器为 slide > 对象、table > cell、chart > series"
        );
        (Some(first), child)
    };
    ensure!(
        page.is_none() || target.kind != "slide",
        "幻灯片不能作为子对象"
    );
    let kind = target.kind;
    let mut hits = Vec::new();
    for (i, slide) in d.deck.slides.iter().enumerate() {
        let slide_object = Object {
            kind: "slide",
            id: &slide.id,
            name: &slide.name,
            shape: None,
            bounds: None,
        };
        if page
            .as_ref()
            .is_some_and(|scope| !scope.matches(i, slide_object))
        {
            continue;
        }
        let path = format!("/slide[{}]", i + 1);
        match kind {
            "slide" => {
                if target.matches(i, slide_object) {
                    hits.push(json!({"path":path, "id":slide.id, "name":slide.name, "nameVersion":slide.name_version}));
                }
            }
            "table" | "cell" => {
                for (j, t) in slide.tables_in_stack().into_iter().enumerate() {
                    let table = Object {
                        kind: "table",
                        id: &t.id,
                        name: &t.name,
                        shape: None,
                        bounds: Some(t.bounds),
                    };
                    if kind == "table" {
                        if target.matches(j, table) {
                            hits.push(json!({"path":format!("{path}/table[{}]",j+1),"id":t.id,"name":t.name}));
                        }
                        continue;
                    }
                    if parent
                        .as_ref()
                        .is_some_and(|scope| !scope.matches(j, table))
                    {
                        continue;
                    }
                    let id = object_number(&t.id).context("无效的表格 ID")?;
                    let mut index = 0;
                    for (r, row) in t.rows.iter().enumerate() {
                        for (c, cell) in row.iter().enumerate() {
                            if !cell.cell.as_ref().is_some_and(|style| style.covered)
                                && target.matches(
                                    index,
                                    Object {
                                        kind,
                                        id: &cell.id,
                                        name: &cell.name,
                                        shape: Some(cell),
                                        bounds: None,
                                    },
                                )
                            {
                                hits.push(json!({
                                    "path":format!("{path}/table[@id={id}]/cell[{},{}]",r+1,c+1),
                                    "id":cell.id, "text":cell.text, "row":r+1, "column":c+1,
                                    "version":cell.version, "tableVersion":t.structure_version,
                                }));
                            }
                            index += 1;
                        }
                    }
                }
            }
            "series" => {
                for (j, shape) in slide
                    .shapes_in_stack()
                    .into_iter()
                    .filter(|s| s.chart.is_some())
                    .enumerate()
                {
                    let chart = shape.chart.as_ref().expect("已筛选图表");
                    let chart_object = Object {
                        kind: "chart",
                        id: &shape.id,
                        name: &shape.name,
                        shape: Some(shape),
                        bounds: None,
                    };
                    if parent
                        .as_ref()
                        .is_some_and(|scope| !scope.matches(j, chart_object))
                    {
                        continue;
                    }
                    let native_id = object_number(&shape.id).context("无效的图表 ID")?;
                    let mut seen = BTreeSet::new();
                    let ambiguous: BTreeSet<_> = chart
                        .series_ids
                        .iter()
                        .flatten()
                        .copied()
                        .filter(|&id| !seen.insert(id))
                        .collect();
                    for (index, series) in chart.data.series.iter().enumerate() {
                        let id = chart_series_id(chart, index);
                        let filter_id = id.map(|id| id.to_string()).unwrap_or_default();
                        if target.matches(
                            index,
                            Object {
                                kind,
                                id: &filter_id,
                                name: &series.name,
                                shape: None,
                                bounds: None,
                            },
                        ) {
                            let selector = if let Some(id) = id
                                && !ambiguous.contains(&id)
                            {
                                format!("@id={id}")
                            } else {
                                (index + 1).to_string()
                            };
                            hits.push(json!({
                                "path":format!("{path}/chart[@id={native_id}]/series[{selector}]"),
                                "id":id, "object":shape.id, "name":series.name, "index":index+1,
                                "version":chart.version, "styleVersion":chart.style_version,
                            }));
                        }
                    }
                }
            }
            "group" => {
                for (index, group) in slide.grouping.groups.iter().enumerate() {
                    let id = format!("{}#{}", slide.id, group.id);
                    if target.matches(
                        index,
                        Object {
                            kind,
                            id: &id,
                            name: &group.name,
                            shape: None,
                            bounds: None,
                        },
                    ) {
                        hits.push(
                            json!({"path": format!("{path}/group[@id={}]", group.id), "id": id,
                            "name": group.name, "version": d.rev, "children": group.children}),
                        );
                    }
                }
            }
            _ => {
                let segment = match kind {
                    "pic" => "picture",
                    "textbox" => "shape",
                    other => other,
                };
                for (j, s) in slide
                    .shapes_in_stack()
                    .into_iter()
                    .filter(|s| s.matches_selector_kind(segment))
                    .enumerate()
                {
                    if target.matches(
                        j,
                        Object {
                            kind: if s.textbox { "textbox" } else { segment },
                            id: &s.id,
                            name: &s.name,
                            shape: Some(s),
                            bounds: None,
                        },
                    ) {
                        let object_path = if segment == "connector" {
                            let id =
                                crate::document::object_number(&s.id).context("无效的连线 ID")?;
                            format!("{path}/connector[@id={id}]")
                        } else {
                            format!("{path}/{segment}[{}]", j + 1)
                        };
                        hits.push(json!({"path":object_path,"id":s.id,"name":s.name,"text":s.text,"version":if let Some(p)=&s.picture {p.version} else if let Some(c)=&s.chart {c.version} else {s.version}}));
                    }
                }
            }
        }
    }
    Ok(json!({"matches":hits,"orderVersion":d.order_version}))
}
