use super::*;

const CONNECTION_TAGS: [&str; 2] = ["stCxn", "endCxn"];
pub(super) const A: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const ARC_ATTRIBUTES: [&str; 4] = ["wR", "hR", "stAng", "swAng"];

fn is_native_coordinate(value: &str) -> bool {
    value
        .parse::<i64>()
        .is_ok_and(|value| (-27273042329600..=27273042316900).contains(&value))
}

pub(super) fn has_text_region(shape: Node<'_, '_>) -> bool {
    let Some(props) = shape.children().find(|node| node.has_tag_name("spPr")) else {
        return false;
    };
    if let Some(custom) = props.children().find(|n| n.has_tag_name((A, "custGeom"))) {
        return custom.children().any(|node| node.has_tag_name((A, "rect")));
    }
    props
        .children()
        .find(|node| node.has_tag_name("prstGeom"))
        .and_then(|geometry| geometry.attribute("prst"))
        .and_then(GeometryKind::closed_preset)
        .is_some_and(GeometryKind::has_text_region)
}

pub(super) fn connections(shape: Node<'_, '_>) -> Result<Connections> {
    let read = |tag| -> Result<Option<Connection>> {
        named(shape, tag)
            .map(|node| {
                Ok(Connection {
                    target: node.attribute("id").context("缺少连接对象")?.parse()?,
                    site: node.attribute("idx").context("缺少连接点")?.parse()?,
                })
            })
            .transpose()
    };
    Ok([read("stCxn")?, read("endCxn")?])
}

pub(super) fn encode_connections(connections: Connections) -> String {
    CONNECTION_TAGS.into_iter().zip(connections).filter_map(|(tag, connection)| {
        connection.map(|Connection {target, site}| format!(
            r#"<a:{tag} xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" id="{target}" idx="{site}"/>"#
        ))
    }).collect()
}

pub(super) fn patch_connections(
    shape: Node<'_, '_>,
    xml: &str,
    connections: Connections,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let props = named(shape, "cNvCxnSpPr").context("缺少连接符属性")?;
    let output = encode_connections(connections);
    let original = &xml[props.range()];
    if let Some(opening) = original.strip_suffix("/>") {
        let qualified = opening[1..]
            .split_whitespace()
            .next()
            .context("无效的连接符标签")?;
        spans.push((props.range(), format!("{opening}>{output}</{qualified}>")));
    } else {
        let before_ext = props
            .children()
            .find(|node| node.has_tag_name("extLst"))
            .map(|node| node.range().start);
        let at = before_ext
            .or_else(|| {
                original
                    .rfind("</")
                    .map(|index| props.range().start + index)
            })
            .context("缺少连接符结束标签")?;
        for child in props
            .children()
            .filter(|node| CONNECTION_TAGS.contains(&node.tag_name().name()))
        {
            spans.push((child.range(), String::new()));
        }
        spans.push((at..at, output));
    }
    Ok(())
}

pub(super) fn preset_outline(preset: Node<'_, '_>, kind: GeometryKind) -> Result<PresetOutline> {
    let mut route = kind.default_guides();
    let mut seen = vec![false; route.as_ref().map_or(0, Vec::len)];
    let mut preset_scale = kind.preset_scale();
    let mut scale_seen = [false; 2];
    for guide in preset.descendants().filter(|node| node.has_tag_name("gd")) {
        let name = guide.attribute("name");
        if let Some(axis) = kind.preset_scale_axis(name) {
            ensure!(
                !std::mem::replace(&mut scale_seen[axis], true),
                "预设缩放系数重复"
            );
            preset_scale.as_mut().expect("已校验图形预设")[axis] = read_preset_guide(guide)?;
            continue;
        }
        let i = (0..kind.guide_count().unwrap_or_default())
            .find(|&index| name == kind.guide_name(index))
            .context("暂未支持此图形调整点")?;
        let value = route
            .as_mut()
            .and_then(|points| points.get_mut(i))
            .context("暂未支持此图形调整点")?;
        ensure!(!std::mem::replace(&mut seen[i], true), "图形调整点重复");
        *value = read_preset_guide(guide)?;
    }
    Ok(PresetOutline {
        kind,
        route,
        preset_scale,
    })
}

type CustomPath = (Option<u64>, Option<u64>, String, bool, Vec<Vec<String>>);
pub(crate) type CustomCommands = Vec<Vec<Vec<String>>>;

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CustomNodeEdit {
    pub path: usize,
    pub command: usize,
    pub op: CustomNodeOperation,
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum CustomNodeOperation {
    Split,
    Remove,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FreeformPath {
    start: [f64; 2],
    segments: Vec<FreeformSegment>,
    #[serde(default)]
    pub closed: bool,
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(tag = "op", content = "points", rename_all = "camelCase")]
enum FreeformSegment {
    Line([[f64; 2]; 1]),
    Quadratic([[f64; 2]; 2]),
    Cubic([[f64; 2]; 3]),
}

impl FreeformSegment {
    fn command(&self) -> (&'static str, &[[f64; 2]]) {
        match self {
            Self::Line(points) => ("lnTo", points),
            Self::Quadratic(points) => ("quadBezTo", points),
            Self::Cubic(points) => ("cubicBezTo", points),
        }
    }
}

impl FreeformPath {
    pub(crate) fn bounds(&self, page: [f64; 2]) -> Result<[f64; 4]> {
        ensure!(
            self.segments.len() >= if self.closed { 2 } else { 1 } && self.segments.len() <= 4096,
            "自由轮廓需要有效的线段，最多 4096 段"
        );
        let mut min = self.start;
        let mut max = self.start;
        for point in std::iter::once(&self.start)
            .chain(self.segments.iter().flat_map(|segment| segment.command().1))
        {
            for axis in 0..2 {
                ensure!(
                    (0.0..=page[axis]).contains(&point[axis]),
                    "路径坐标超出幻灯片"
                );
                min[axis] = min[axis].min(point[axis]);
                max[axis] = max[axis].max(point[axis]);
            }
        }
        let span = [max[0] - min[0], max[1] - min[1]];
        ensure!(span[0].max(span[1]) >= 1.0, "自由轮廓太小");
        Ok([min[0], min[1], span[0].max(1.0), span[1].max(1.0)])
    }

    pub(crate) fn geometry(&self, bounds: [f64; 4]) -> CustomGeometry {
        let [x, y, w, h] = bounds;
        let encode = |(op, points): (&str, &[[f64; 2]])| {
            std::iter::once(op.to_owned())
                .chain(points.iter().flat_map(|[px, py]| {
                    [px - x, py - y]
                        .map(|value| ((value * EMU_PER_PIXEL).round() as i64).to_string())
                }))
                .collect()
        };
        let mut commands = vec![encode(("moveTo", std::slice::from_ref(&self.start)))];
        commands.extend(
            self.segments
                .iter()
                .map(|segment| encode(segment.command())),
        );
        if self.closed {
            commands.push(vec!["close".into()]);
        }
        CustomGeometry {
            guides: Vec::new(),
            ports: Vec::new(),
            text: None,
            paths: vec![(
                Some((w * EMU_PER_PIXEL).round() as u64),
                Some((h * EMU_PER_PIXEL).round() as u64),
                "norm".into(),
                true,
                commands,
            )],
        }
    }

    pub(super) fn markup(&self, bounds: [f64; 4]) -> String {
        let geometry = self.geometry(bounds);
        let (width, height, fill, _, commands) = &geometry.paths[0];
        let mut xml = format!(
            r#"<a:custGeom><a:pathLst><a:path w="{}" h="{}" fill="{fill}">"#,
            width.unwrap(),
            height.unwrap()
        );
        for command in commands {
            let tag = &command[0];
            if tag == "close" {
                xml.push_str("<a:close/>");
                continue;
            }
            xml.push_str(&format!("<a:{tag}>"));
            for pair in command[1..].chunks_exact(2) {
                xml.push_str(&format!(r#"<a:pt x="{}" y="{}"/>"#, pair[0], pair[1]));
            }
            xml.push_str(&format!("</a:{tag}>"));
        }
        xml.push_str("</a:path></a:pathLst></a:custGeom>");
        xml
    }
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub(crate) struct CustomGeometry {
    guides: Vec<(String, Vec<String>)>,
    ports: Vec<[String; 2]>,
    pub(crate) text: Option<[String; 4]>,
    paths: Vec<CustomPath>,
}

impl CustomGeometry {
    fn read(node: Node<'_, '_>, transform: Node<'_, '_>) -> Result<Self> {
        let children = |name| node.children().find(|child| child.has_tag_name((A, name)));
        let guides = ["avLst", "gdLst"]
            .into_iter()
            .filter_map(children)
            .flat_map(|list| list.children().filter(Node::is_element))
            .map(|guide| {
                Ok((
                    attribute(guide, "name")?.to_owned(),
                    attribute(guide, "fmla")?
                        .split_whitespace()
                        .map(str::to_owned)
                        .collect(),
                ))
            })
            .collect::<Result<_>>()?;
        let ports = children("cxnLst")
            .into_iter()
            .flat_map(|list| list.children().filter(Node::is_element))
            .map(|site| point(named(site, "pos").context("缺少自定义形状连接点位置")?))
            .collect::<Result<_>>()?;
        let text = children("rect")
            .map(|rect| -> Result<[String; 4]> {
                Ok([
                    attribute(rect, "l")?.into(),
                    attribute(rect, "t")?.into(),
                    attribute(rect, "r")?.into(),
                    attribute(rect, "b")?.into(),
                ])
            })
            .transpose()?;
        let paths: Vec<_> = children("pathLst")
            .context("自定义形状缺少路径")?
            .children()
            .filter(|path| path.has_tag_name((A, "path")))
            .map(custom_path)
            .collect::<Result<_>>()?;
        ensure!(!paths.is_empty(), "自定义形状没有可绘制路径");
        let geometry = Self {
            guides,
            ports,
            text,
            paths,
        };
        let ext = named(transform, "ext").context("缺少自定义形状尺寸")?;
        let px =
            |axis| -> Result<f64> { Ok(attribute(ext, axis)?.parse::<f64>()? / EMU_PER_PIXEL) };
        let [w, h] = [px("cx")?, px("cy")?];
        let values = geometry.values(w, h).context("无效的自定义形状公式")?;
        ensure!(
            values.ports(&geometry.ports).is_some()
                && geometry
                    .text
                    .iter()
                    .flatten()
                    .all(|key| values.get(key).is_some())
                && geometry
                    .paths
                    .iter()
                    .flat_map(|path| &path.4)
                    .flat_map(|command| &command[1..])
                    .all(|key| values.get(key).is_some()),
            "无法解析自定义形状坐标"
        );
        Ok(geometry)
    }

    pub(crate) fn commands(&self) -> CustomCommands {
        self.paths.iter().map(|path| path.4.clone()).collect()
    }

    pub(crate) fn replace_commands(&mut self, commands: CustomCommands) {
        for (path, commands) in self.paths.iter_mut().zip(commands) {
            path.4 = commands;
        }
    }

    pub(crate) fn validate_commands(&self, paths: &CustomCommands, w: f64, h: f64) -> Result<()> {
        ensure!(paths.len() == self.paths.len(), "路径数量不能更改");
        let values = self.values(w, h).context("无法读取自定义轮廓引导公式")?;
        for commands in paths {
            ensure!(!commands.is_empty(), "路径至少保留一个命令");
            let mut open = false;
            for command in commands {
                let op = command
                    .first()
                    .map(String::as_str)
                    .context("缺少路径命令")?;
                ensure!(open || op == "moveTo", "自定义路径缺少起点");
                let operands = match op {
                    "close" => 0,
                    "moveTo" | "lnTo" => 2,
                    "quadBezTo" | "arcTo" => 4,
                    "cubicBezTo" => 6,
                    _ => bail!("无法识别自定义形状路径命令 {op}"),
                };
                ensure!(command.len() == operands + 1, "路径命令的参数数量不符");
                ensure!(
                    command[1..].iter().enumerate().all(|(index, value)| {
                        values.get(value).is_some()
                            && (value.parse::<f64>().is_err()
                                || if op == "arcTo" && index >= 2 {
                                    value.parse::<i32>().is_ok()
                                } else {
                                    is_native_coordinate(value)
                                })
                    }),
                    "路径命令包含无效坐标或角度"
                );
                open = op != "close";
            }
        }
        Ok(())
    }

    pub(crate) fn edit_node(&self, edit: CustomNodeEdit, w: f64, h: f64) -> Result<CustomCommands> {
        let values = self.values(w, h).context("无法读取自定义轮廓引导公式")?;
        let mut paths = self.commands();
        let commands = paths.get_mut(edit.path).context("找不到轮廓路径")?;
        let index = edit.command;
        let command = commands.get(index).context("找不到路径节点")?;
        match edit.op {
            CustomNodeOperation::Split => {
                let mut current = [0., 0.];
                let mut start = current;
                for prior in &commands[..index] {
                    current = command_end(prior, current, start, &values)?;
                    if prior[0] == "moveTo" {
                        start = current;
                    }
                }
                let segments = split_command(command, current, start, &values)?;
                ensure!(commands.len() < 16384, "路径节点过多");
                commands.splice(index..=index, segments);
            }
            CustomNodeOperation::Remove => {
                ensure!(command[0] != "close", "闭合命令没有可删除的节点");
                let first = commands[..=index]
                    .iter()
                    .rposition(|part| part[0] == "moveTo")
                    .context("自定义路径缺少起点")?;
                let last = commands[index + 1..]
                    .iter()
                    .position(|part| matches!(part[0].as_str(), "moveTo" | "close"))
                    .map_or(commands.len(), |offset| index + 1 + offset);
                ensure!(last > first + 2, "此子路径至少保留一个线段");
                if index == first {
                    let next = &commands[index + 1];
                    let mut replacement = vec!["moveTo".to_owned()];
                    if next[0] == "arcTo" {
                        let current = command_end(command, [0., 0.], [0., 0.], &values)?;
                        replacement
                            .extend(encode_node(command_end(next, current, current, &values)?));
                    } else {
                        replacement.extend_from_slice(&next[next.len() - 2..]);
                    }
                    commands.splice(index..index + 2, [replacement]);
                } else {
                    commands.remove(index);
                }
            }
        }
        self.validate_commands(&paths, w, h)?;
        Ok(paths)
    }

    pub(crate) fn points(&self) -> Vec<[String; 2]> {
        self.paths
            .iter()
            .flat_map(|path| &path.4)
            .filter(|command| has_control_points(&command[0]))
            .flat_map(|command| command[1..].chunks_exact(2))
            .map(|pair| [pair[0].clone(), pair[1].clone()])
            .collect()
    }

    pub(crate) fn validate_points(&self, points: &[[String; 2]], w: f64, h: f64) -> Result<()> {
        let values = self.values(w, h).context("无法读取自定义轮廓引导公式")?;
        ensure!(
            points.len() == self.points().len(),
            "坐标数量须与原生控制点一致"
        );
        ensure!(
            points.iter().flatten().all(|value| {
                values.get(value).is_some()
                    && (value.parse::<f64>().is_err() || is_native_coordinate(value))
            }),
            "控制点坐标必须是有效的路径数值或引导名称"
        );
        Ok(())
    }

    pub(crate) fn replace_points(&mut self, points: Vec<[String; 2]>) {
        let mut next = points.into_iter().flatten();
        for command in self.paths.iter_mut().flat_map(|path| &mut path.4) {
            if has_control_points(&command[0]) {
                for coord in &mut command[1..] {
                    *coord = next.next().expect("已校验自定义形状控制点数量");
                }
            }
        }
    }

    fn arc_commands(&self) -> impl Iterator<Item = &[String]> {
        self.paths
            .iter()
            .flat_map(|path| &path.4)
            .filter(|command| command[0] == "arcTo")
            .map(|command| &command[1..])
    }

    pub(crate) fn arcs(&self) -> Vec<[String; 4]> {
        self.arc_commands()
            .map(|arc| std::array::from_fn(|axis| arc[axis].clone()))
            .collect()
    }

    pub(crate) fn validate_arcs(&self, arcs: &[[String; 4]], w: f64, h: f64) -> Result<()> {
        let values = self.values(w, h).context("无法读取自定义轮廓引导公式")?;
        ensure!(
            arcs.len() == self.arc_commands().count(),
            "参数数量须与原生圆弧一致"
        );
        for arc in arcs {
            for (index, value) in arc.iter().enumerate() {
                let resolved = values.get(value).context("无法读取圆弧参数")?;
                let valid = if index < 2 {
                    value.parse::<f64>().is_err() || is_native_coordinate(value)
                } else {
                    value.parse::<i32>().is_ok()
                        || (value.parse::<f64>().is_err()
                            && (i32::MIN as f64..=i32::MAX as f64).contains(&resolved))
                };
                ensure!(valid, "圆弧参数超出原生坐标或角度范围");
            }
        }
        Ok(())
    }

    pub(crate) fn replace_arcs(&mut self, arcs: Vec<[String; 4]>) {
        let commands = self.paths.iter_mut().flat_map(|path| &mut path.4);
        for (command, arc) in commands.filter(|command| command[0] == "arcTo").zip(arcs) {
            for (operand, value) in command[1..].iter_mut().zip(arc) {
                *operand = value;
            }
        }
    }

    fn values(&self, w: f64, h: f64) -> Option<crate::preset_shapes::GuideValues<'_>> {
        crate::preset_shapes::GuideValues::new(
            &self.guides,
            (w * EMU_PER_PIXEL).max(1.),
            (h * EMU_PER_PIXEL).max(1.),
            [],
        )
    }

    pub(crate) fn ports(&self, w: f64, h: f64) -> Option<Vec<[f64; 2]>> {
        self.values(w, h)?.ports(&self.ports)
    }
}

fn native_values<const N: usize>(
    operands: &[String],
    values: &crate::preset_shapes::GuideValues<'_>,
) -> Result<[f64; N]> {
    let mut result = [0.; N];
    for (result, value) in result.iter_mut().zip(operands) {
        *result = values.get(value).context("找不到路径参数")?;
    }
    Ok(result)
}

fn encode_node(point: [f64; 2]) -> [String; 2] {
    point.map(|value| (value.round() as i64).to_string())
}

fn command_end(
    command: &[String],
    current: [f64; 2],
    start: [f64; 2],
    values: &crate::preset_shapes::GuideValues<'_>,
) -> Result<[f64; 2]> {
    match command[0].as_str() {
        "close" => Ok(start),
        "arcTo" => {
            let [rx, ry, from, sweep] = native_values(&command[1..], values)?;
            let shift = |angle: f64| {
                let (sin, cos) = (angle / 60000.).to_radians().sin_cos();
                let angle = (rx * sin).atan2(ry * cos);
                [rx * angle.cos(), ry * angle.sin()]
            };
            let before = shift(from);
            let after = shift(from + sweep);
            Ok(std::array::from_fn(|axis| {
                current[axis] - before[axis] + after[axis]
            }))
        }
        _ => native_values(&command[command.len() - 2..], values),
    }
}

fn split_command(
    command: &[String],
    current: [f64; 2],
    start: [f64; 2],
    values: &crate::preset_shapes::GuideValues<'_>,
) -> Result<[Vec<String>; 2]> {
    let op = command[0].as_str();
    ensure!(op != "moveTo", "请选择起点后的线段");
    if op == "arcTo" {
        let [_, _, from, sweep] = native_values(&command[1..], values)?;
        let sweep = sweep.round() as i64;
        let first_sweep = sweep / 2;
        let mut first = command.to_vec();
        let mut second = command.to_vec();
        first[4] = first_sweep.to_string();
        let second_start = (from.round() as i64 + first_sweep).rem_euclid(21600000);
        second[3] = second_start.to_string();
        second[4] = (sweep - first_sweep).to_string();
        return Ok([first, second]);
    }
    let mut points = vec![current];
    if op == "close" {
        points.push(start);
    } else {
        for point in command[1..].chunks_exact(2) {
            points.push(native_values(point, values)?);
        }
    }
    // De Casteljau subdivision keeps both halves on the original curve.
    let mut first = Vec::with_capacity(points.len() - 1);
    let mut second = vec![points.last().copied().unwrap()];
    while points.len() > 1 {
        for index in 0..points.len() - 1 {
            points[index] =
                std::array::from_fn(|axis| (points[index][axis] + points[index + 1][axis]) / 2.);
        }
        points.pop();
        first.push(points[0]);
        if points.len() > 1 {
            second.push(*points.last().unwrap());
        }
    }
    let encode = |op: &str, points: Vec<[f64; 2]>| {
        std::iter::once(op.to_owned())
            .chain(points.into_iter().flat_map(encode_node))
            .collect::<Vec<_>>()
    };
    let first = encode(if op == "close" { "lnTo" } else { op }, first);
    if op == "close" {
        return Ok([first, command.to_vec()]);
    }
    second.reverse();
    let mut second = encode(op, second);
    let end = second.len() - 2;
    second[end..].clone_from_slice(&command[command.len() - 2..]);
    Ok([first, second])
}

fn attribute<'a>(node: Node<'a, '_>, key: &str) -> Result<&'a str> {
    node.attribute(key)
        .with_context(|| format!("缺少自定义形状属性 {key}"))
}

fn has_control_points(op: &str) -> bool {
    matches!(op, "moveTo" | "lnTo" | "quadBezTo" | "cubicBezTo")
}

fn native_paths<'a, 'i>(shape: Node<'a, 'i>) -> Result<impl Iterator<Item = Node<'a, 'i>>> {
    let geometry = shape
        .children()
        .find(|node| node.has_tag_name("spPr"))
        .and_then(|props| {
            props
                .children()
                .find(|node| node.has_tag_name((A, "custGeom")))
        })
        .context("找不到自定义轮廓")?;
    let paths = geometry
        .children()
        .find(|node| node.has_tag_name((A, "pathLst")))
        .context("找不到自定义形状路径")?;
    Ok(paths
        .children()
        .filter(|node| node.has_tag_name((A, "path"))))
}

pub(super) fn patch_custom_commands(
    shape: Node<'_, '_>,
    commands: CustomCommands,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let paths: Vec<_> = native_paths(shape)?.collect();
    ensure!(paths.len() == commands.len(), "找不到自定义形状路径");
    for (path, next) in paths.into_iter().zip(commands) {
        let native: Vec<_> = path.children().filter(Node::is_element).collect();
        let (_, _, _, _, original) = custom_path(path)?;
        if original.len() == next.len() && original.iter().zip(&next).all(|(a, b)| a[0] == b[0]) {
            for (node, command) in native.into_iter().zip(next) {
                if command[0] == "arcTo" {
                    patch_native_operands(node, ARC_ATTRIBUTES, command[1..].try_into()?, spans)?;
                } else if has_control_points(&command[0]) {
                    let points = node.children().filter(|node| node.has_tag_name((A, "pt")));
                    for (point, values) in points.zip(command[1..].chunks_exact(2)) {
                        patch_native_operands(point, ["x", "y"], values.try_into()?, spans)?;
                    }
                }
            }
            continue;
        }
        let prefix = original
            .iter()
            .zip(&next)
            .take_while(|(a, b)| a == b)
            .count();
        let suffix = original[prefix..]
            .iter()
            .rev()
            .zip(next[prefix..].iter().rev())
            .take_while(|(a, b)| a == b)
            .count();
        let start = native.get(prefix).map_or_else(
            || native.last().unwrap().range().end,
            |node| node.range().start,
        );
        let end_at = original.len() - suffix;
        let end = if end_at == prefix {
            start
        } else {
            native[end_at - 1].range().end
        };
        let prefix_name = path
            .lookup_prefix(A)
            .map_or_else(String::new, |prefix| format!("{prefix}:"));
        let xml = next[prefix..next.len() - suffix]
            .iter()
            .map(|command| command_markup(command, &prefix_name))
            .collect::<String>();
        spans.push((start..end, xml));
    }
    Ok(())
}

fn command_markup(command: &[String], prefix: &str) -> String {
    let tag = format!("{prefix}{}", command[0]);
    let escape = |value: &str| insert::escape(value);
    if command[0] == "close" {
        return format!("<{tag}/>");
    }
    if command[0] == "arcTo" {
        let attrs = ARC_ATTRIBUTES
            .into_iter()
            .zip(&command[1..])
            .map(|(key, value)| format!(r#" {key}="{}""#, escape(value)))
            .collect::<String>();
        return format!("<{tag}{attrs}/>");
    }
    let points = command[1..]
        .chunks_exact(2)
        .map(|pair| {
            format!(
                r#"<{prefix}pt x="{}" y="{}"/>"#,
                escape(&pair[0]),
                escape(&pair[1])
            )
        })
        .collect::<String>();
    format!("<{tag}>{points}</{tag}>")
}

fn patch_native_operands<const N: usize>(
    node: Node<'_, '_>,
    keys: [&str; N],
    values: &[String; N],
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    for (key, value) in keys.into_iter().zip(values) {
        let attr = node
            .attribute_node(key)
            .with_context(|| format!("路径缺少属性 {key}"))?;
        if attr.value() != value {
            spans.push((
                attr.range_value(),
                insert::escape(&value).replace('\'', "&apos;"),
            ));
        }
    }
    Ok(())
}

fn point(node: Node<'_, '_>) -> Result<[String; 2]> {
    Ok([attribute(node, "x")?.into(), attribute(node, "y")?.into()])
}

fn custom_path(path: Node<'_, '_>) -> Result<CustomPath> {
    let dimension =
        |name| -> Result<Option<u64>> { Ok(path.attribute(name).map(str::parse).transpose()?) };
    let fill = path.attribute("fill").unwrap_or("norm");
    let stroke = !matches!(path.attribute("stroke"), Some("0" | "false"));
    let mut open = false;
    let mut commands = Vec::new();
    for node in path.children().filter(Node::is_element) {
        let name = node.tag_name().name();
        ensure!(open || name == "moveTo", "自定义路径缺少起点");
        let mut words = vec![name.to_owned()];
        match name {
            "arcTo" => {
                for key in ARC_ATTRIBUTES {
                    words.push(attribute(node, key)?.into());
                }
            }
            "close" => open = false,
            "moveTo" | "lnTo" | "quadBezTo" | "cubicBezTo" => {
                open = true;
                let count = match name {
                    "quadBezTo" => 2,
                    "cubicBezTo" => 3,
                    _ => 1,
                };
                let points = node
                    .children()
                    .filter(|pt| pt.has_tag_name((A, "pt")))
                    .map(point)
                    .collect::<Result<Vec<_>>>()?;
                ensure!(points.len() == count, "自定义路径控制点数量不正确");
                words.extend(points.into_iter().flatten());
            }
            _ => bail!("无法识别自定义形状路径命令 {name}"),
        }
        commands.push(words);
    }
    ensure!(!commands.is_empty(), "自定义形状缺少路径命令");
    Ok((
        dimension("w")?,
        dimension("h")?,
        fill.into(),
        stroke,
        commands,
    ))
}

pub(super) fn read(
    sp: Node<'_, '_>,
    transform: Node<'_, '_>,
    has_text: bool,
    theme: &table_theme::SlideTheme,
    matrix: Option<Node<'_, '_>>,
    local_style: bool,
    picture_links: &std::collections::BTreeMap<String, String>,
) -> Result<Option<Geometry>> {
    let Some(props) = sp.children().find(|node| node.has_tag_name("spPr")) else {
        return Ok(None);
    };
    let custom = props
        .children()
        .find(|n| n.has_tag_name((A, "custGeom")))
        .map(|node| CustomGeometry::read(node, transform))
        .transpose()?;
    let preset = props.children().find(|node| node.has_tag_name("prstGeom"));
    if custom.is_none() && preset.is_none() {
        return Ok(None);
    }
    let connector = sp.has_tag_name("cxnSp")
        || (local_style && sp.children().any(|node| node.has_tag_name("nvCxnSpPr")));
    let PresetOutline {
        kind,
        route,
        preset_scale,
    } = if let Some(preset) = preset {
        let name = preset.attribute("prst").context("缺少预设图形名称")?;
        let kind = match name {
            "line" => Some(GeometryKind::Line),
            "straightConnector1" if connector => Some(GeometryKind::Line),
            _ if connector => GeometryKind::ROUTED_CONNECTORS
                .into_iter()
                .find(|kind| kind.preset() == name),
            _ => GeometryKind::closed_preset(name),
        }
        .with_context(|| format!("暂未支持的图形：{name}"))?;
        preset_outline(preset, kind)?
    } else {
        ensure!(!connector, "暂未支持自定义轮廓连接符");
        PresetOutline {
            kind: GeometryKind::Custom,
            route: None,
            preset_scale: None,
        }
    };
    let style = sp
        .children()
        .find(|n| !local_style && n.has_tag_name("style"));
    let reference = |kind| style.and_then(|node| node.children().find(|n| n.has_tag_name(kind)));
    let effect_ref = reference("effectRef");
    let effects = props
        .children()
        .find(|node| node.has_tag_name((A, "effectLst")));
    let parsed_direct_shadow = effects
        .filter(|_| !connector)
        .and_then(|list| single_outer_shadow(list, theme, effect_ref));
    // A zero-size, unblurred shadow paints no pixels. Keep its source XML
    // intact when saving unrelated edits.
    let empty_shadow = parsed_direct_shadow.as_ref().is_some_and(|style| {
        style.scale == [0., 0.] && style.skew == [0., 0.] && style.shadow.blur_radius == 0.
    });
    let direct_shadow = parsed_direct_shadow.filter(is_offset_shadow);
    ensure!(
        props.children().all(|n| match n.tag_name().name() {
            "effectDag" | "scene3d" | "sp3d" => false,
            "effectLst" =>
                n.first_element_child().is_none()
                    || (Some(n) == effects && (direct_shadow.is_some() || empty_shadow)),
            _ => true,
        }),
        "暂未支持图形特效"
    );
    let outer_shadow = if effects.is_some() || connector {
        direct_shadow
    } else {
        matrix_style(matrix, effect_ref, "effectStyleLst")
            .ok()
            .flatten()
            .and_then(|style| style.children().find(|n| n.has_tag_name((A, "effectLst"))))
            .and_then(|list| offset_outer_shadow(list, theme, effect_ref))
    };
    let mut fill_reference = reference("fillRef");
    let line_reference = reference("lnRef");
    let direct_fill = paint_node(props);
    let mut fill_node = if kind.is_connector() {
        None
    } else if let Some(node) = direct_fill {
        Some(node)
    } else {
        matrix_style(matrix, fill_reference, "fillStyleLst")?
    };
    let mut fill_group = None;
    let inherits_fill = fill_node.is_some_and(|node| node.has_tag_name((A, "grpFill")));
    if inherits_fill {
        fill_reference = None;
        let inherited = sp
            .ancestors()
            .filter(|node| node.has_tag_name((insert::P, "grpSp")))
            .filter_map(|group| {
                let props = group.children().find(|node| node.has_tag_name((insert::P, "grpSpPr")))?;
                paint_node(props).map(|node| (group, node))
            })
            .find(|(_, node)| !node.has_tag_name((A, "grpFill")));
        fill_node = inherited.map(|(_, node)| node);
        if let Some((group, node)) = inherited {
            ensure!(!node.has_tag_name((A, "blipFill")), "暂未支持组合图片填充");
            if matches!(node.tag_name().name(), "gradFill" | "pattFill") {
                ensure!(super::group::transform_element(group).is_some(), "缺少组合填充坐标");
                fill_group = Some(super::group::number(group).context("缺少组合填充 ID")?);
            }
        }
    }
    let picture_fill = fill_node
        .filter(|node| node.has_tag_name((A, "blipFill")))
        .map(|node| {
            let links = if Some(node) == direct_fill {
                picture_links
            } else {
                &theme.matrix_images
            };
            super::picture::fill_picture(node, links, Some(theme), fill_reference)
                .map(|picture| Box::new(picture.view()))
        })
        .transpose()?;
    let (fill, fill_pattern) =
        if let Some(node) = fill_node.filter(|node| node.has_tag_name("pattFill")) {
            (
                Paint::default(),
                Some(super::pattern::read(node, theme, fill_reference)?),
            )
        } else if picture_fill.is_some() {
            (Paint::default(), None)
        } else {
            (paint(fill_node, theme, fill_reference)?, None)
        };
    let outline = props.children().find(|n| n.has_tag_name("ln"));
    let theme_outline = matrix_style(matrix, line_reference, "lnStyleLst")?;
    let line_layers = [outline, theme_outline];
    let line = if empty_solid_stroke(props) {
        // 空描边沿用主题样式。无样式引用的普通文本框采用 PowerPoint 的白色默认描边。
        let inherited = theme_outline.and_then(paint_node);
        let paint = if inherited.is_some() {
            read_paint(inherited, theme, line_reference, false)?
        } else if line_reference.is_none()
            && !connector
            && named(sp, "cNvSpPr")
                .and_then(|node| node.attribute("txBox"))
                .is_some_and(|value| matches!(value, "1" | "true"))
            && named(sp, "ph").is_none()
        {
            Paint {
                color: Some("#FFFFFF".into()),
                ..Paint::default()
            }
        } else {
            bail!("缺少支持的颜色");
        };
        read_stroke_style(line_layers, kind, paint, false)?
    } else {
        read_stroke(line_layers, theme, line_reference, kind, false)?
    };
    let arrows = if kind.is_connector() {
        Some([
            read_arrow(line_child(line_layers, "headEnd"))?,
            read_arrow(line_child(line_layers, "tailEnd"))?,
        ])
    } else {
        None
    };
    let flip = |key| matches!(transform.attribute(key), Some("1" | "true"));
    let text_body = (kind.has_text_region()
        || custom
            .as_ref()
            .is_some_and(|definition| definition.text.is_some())
        || (kind == GeometryKind::Custom && has_text))
        .then(|| read_text_body(sp));
    Ok(Some(Geometry {
        kind,
        custom,
        outer_shadow,
        fill: fill.color,
        fill_opacity: fill.opacity,
        fill_binding: fill.binding,
        fill_gradient: fill.gradient,
        fill_pattern,
        inherits_fill,
        fill_group,
        picture_fill,
        line: line.paint.color,
        line_opacity: line.paint.opacity,
        line_binding: line.paint.binding,
        line_gradient: line.paint.gradient,
        line_width: line.width,
        line_dash: line.dash,
        line_dash_pattern: line.dash_pattern,
        line_cap: line.cap,
        line_compound: line.compound,
        line_join: line.join,
        line_alignment: line.alignment,
        line_miter_limit: line.miter_limit,
        flip_h: flip("flipH"),
        flip_v: flip("flipV"),
        has_text: has_text || text_body.is_some(),
        text_body,
        arrows,
        route,
        preset_scale,
    }))
}

#[test]
fn shape_picture_fill_reads_fixed_direction_crop_and_tile_without_replacing_geometry() -> Result<()>
{
    let xml = format!(
        r#"<p:sp xmlns:p="{}" xmlns:a="{A}" xmlns:r="{}"><p:spPr><a:xfrm rot="1920000"/><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:blipFill rotWithShape="0"><a:blip r:embed="picture"/><a:srcRect l="10000" t="12000" r="7000" b="5000"/><a:tile tx="53340" ty="-34290" sx="76000" sy="84000" flip="x" algn="ctr"/></a:blipFill></p:spPr></p:sp>"#,
        insert::P,
        super::R,
    );
    let doc = Document::parse(&xml)?;
    let shape = doc.root_element();
    let transform = named(shape, "xfrm").context("缺少变换")?;
    let links =
        std::collections::BTreeMap::from([("picture".into(), "ppt/media/image1.png".into())]);
    let geometry = read(
        shape,
        transform,
        false,
        &table_theme::SlideTheme::default(),
        None,
        false,
        &links,
    )?
    .context("缺少形状")?;
    assert_eq!(geometry.kind, GeometryKind::Rect);
    let picture = geometry.picture_fill.context("缺少图片填充")?;
    assert_eq!(picture.rotate_with_shape, Some(false));
    assert_eq!(picture.image.crop, [10000, 12000, 7000, 5000]);
    assert_eq!(picture.tile.as_ref().unwrap().offset, [53340, -34290]);
    assert_eq!(picture.tile.unwrap().scale, [76000, 84000]);
    Ok(())
}

fn offset_outer_shadow(
    list: Node<'_, '_>,
    theme: &table_theme::SlideTheme,
    reference: Option<Node<'_, '_>>,
) -> Option<crate::document::BackgroundOuterShadowStyle> {
    single_outer_shadow(list, theme, reference).filter(is_offset_shadow)
}

fn is_offset_shadow(shadow: &crate::document::BackgroundOuterShadowStyle) -> bool {
    shadow.scale == [1., 1.] && shadow.skew == [0., 0.]
}

fn single_outer_shadow(
    list: Node<'_, '_>,
    theme: &table_theme::SlideTheme,
    reference: Option<Node<'_, '_>>,
) -> Option<crate::document::BackgroundOuterShadowStyle> {
    if list.children().filter(Node::is_element).count() != 1 {
        return None;
    }
    super::background_effect::outer_shadow_with_reference(list, theme, reference)
}

#[cfg(test)]
#[test]
fn reads_direct_offset_shadow_on_shape() -> Result<()> {
    let xml = format!(
        r#"<p:sp xmlns:p="{}" xmlns:a="{A}"><p:spPr><a:xfrm/><a:prstGeom prst="rect"/><a:effectLst><a:outerShdw blurRad="38100" dist="95250" dir="2700000" rotWithShape="0"><a:srgbClr val="123456"><a:alpha val="60000"/></a:srgbClr></a:outerShdw></a:effectLst></p:spPr></p:sp>"#,
        insert::P,
    );
    let read_model = |xml: &str| -> Result<Geometry> {
        let doc = Document::parse(xml)?;
        let shape = doc.root_element();
        let transform = named(shape, "xfrm").context("缺少测试图形外框")?;
        read(
            shape,
            transform,
            false,
            &table_theme::SlideTheme::default(),
            None,
            false,
            &Default::default(),
        )?
        .context("缺少测试图形")
    };
    let model = read_model(&xml)?;
    let shadow = model.outer_shadow.context("缺少测试图形阴影")?;
    assert_eq!(shadow.rotate_with_shape, Some(false));
    assert_eq!(shadow.shadow.opacity, 0.6);
    assert_eq!(shadow.shadow.angle, 45.);
    assert_eq!(shadow.shadow.distance, 10.);
    assert_eq!(shadow.shadow.blur_radius, 4.);
    assert!(read_model(&xml.replace("dist=", "sx=\"50000\" dist=")).is_err());
    let empty = xml
        .replace("blurRad=\"38100\"", "blurRad=\"0\"")
        .replace("dist=", "sx=\"0\" sy=\"0\" dist=");
    assert!(read_model(&empty)?.outer_shadow.is_none());
    assert!(read_model(&empty.replace("blurRad=\"0\"", "blurRad=\"38100\"")).is_err());
    Ok(())
}

#[cfg(test)]
#[test]
fn resolves_theme_offset_shadow_unless_shape_overrides_effects() -> Result<()> {
    let matrix_xml = format!(
        r#"<a:fmtScheme xmlns:a="{A}"><a:effectStyleLst><a:effectStyle><a:effectLst><a:outerShdw dir="5400000" dist="228600"><a:schemeClr val="phClr"><a:alpha val="63000"/></a:schemeClr></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst></a:fmtScheme>"#,
    );
    let matrix = Document::parse(&matrix_xml)?;
    let read_shadow =
        |effects: &str| -> Result<Option<crate::document::BackgroundOuterShadowStyle>> {
            let xml = format!(
                r#"<p:sp xmlns:p="{}" xmlns:a="{A}"><p:spPr><a:xfrm/><a:prstGeom prst="rect"/>{effects}</p:spPr><p:style><a:effectRef idx="1"><a:srgbClr val="A40C18"/></a:effectRef></p:style></p:sp>"#,
                insert::P,
            );
            let doc = Document::parse(&xml)?;
            let shape = doc.root_element();
            let transform = named(shape, "xfrm").context("缺少测试图形外框")?;
            let model = read(
                shape,
                transform,
                false,
                &table_theme::SlideTheme::default(),
                Some(matrix.root_element()),
                false,
                &Default::default(),
            )?
            .context("缺少测试图形")?;
            Ok(model.outer_shadow)
        };
    let inherited = read_shadow("")?.context("缺少继承阴影")?;
    assert_eq!(inherited.shadow.color, "#A40C18");
    assert_eq!(inherited.shadow.opacity, 0.63);
    assert_eq!(inherited.shadow.distance, 24.);
    assert!(read_shadow("<a:effectLst/>")?.is_none());
    Ok(())
}

fn read_preset_guide(guide: Node<'_, '_>) -> Result<f64> {
    let raw = guide
        .attribute("fmla")
        .and_then(|s| s.strip_prefix("val "))
        .context("暂未支持此调整点公式")?
        .parse::<i64>()?;
    Ok(raw as f64 / 100000.)
}

pub(super) fn text_body_node<'a, 'i>(shape: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    shape
        .children()
        .find(|node| node.has_tag_name("txBody"))
        .and_then(|text| text.children().find(|node| node.has_tag_name("bodyPr")))
}

pub(super) fn read_text_body(shape: Node<'_, '_>) -> crate::document::ShapeTextBody {
    text_body_from(text_body_node(shape).into_iter())
}

pub(super) fn text_layout(body: Node<'_, '_>) -> Option<TextBodyLayout> {
    let mut insets = [None; 4];
    for (value, name) in insets.iter_mut().zip(TextBodyLayout::INSET_NAMES) {
        *value = body.attribute(name).map(str::parse).transpose().ok()?;
    }
    let wrap = match body.attribute("wrap") {
        None => None,
        Some("square") => Some(true),
        Some("none") => Some(false),
        _ => return None,
    };
    Some(TextBodyLayout { insets, wrap })
}

pub(super) fn text_body_from<'a, 'i: 'a>(
    bodies: impl Iterator<Item = Node<'a, 'i>> + Clone,
) -> crate::document::ShapeTextBody {
    use crate::document::{
        ShapeTextAutoFit, ShapeTextBody, ShapeTextColumns, TextBodyAnchor, TextBodyOrientation,
    };
    let attr = |key| bodies.clone().find_map(|node| node.attribute(key));
    let edges = TextBodyLayout::INSET_NAMES;
    let defaults = [91440, 45720, 91440, 45720];
    let insets = std::array::from_fn(|index| {
        f64::from(
            attr(edges[index])
                .and_then(|value| value.parse::<i32>().ok())
                .unwrap_or(defaults[index]),
        ) / 9525.
    });
    ShapeTextBody {
        insets,
        anchor: match attr("anchor") {
            Some("ctr") => TextBodyAnchor::Center,
            Some("b") => TextBodyAnchor::Bottom,
            _ => TextBodyAnchor::Top,
        },
        wrap: attr("wrap") != Some("none"),
        orientation: attr("vert")
            .and_then(|value| TextBodyOrientation::parse(value).ok())
            .unwrap_or_default(),
        rotation: attr("rot")
            .and_then(|value| value.parse().ok())
            .unwrap_or_default(),
        upright: matches!(attr("upright"), Some("1" | "true")),
        anchor_center: matches!(attr("anchorCtr"), Some("1" | "true")),
        edge_paragraph_spacing: matches!(attr("spcFirstLastPara"), Some("1" | "true")),
        overflow: crate::document::ShapeTextOverflow::from_native(
            attr("vertOverflow"),
            attr("horzOverflow"),
        ),
        columns: ShapeTextColumns {
            count: attr("numCol")
                .and_then(|value| value.parse().ok())
                .filter(|count| (1..=16).contains(count))
                .unwrap_or(1),
            spacing: attr("spcCol")
                .and_then(|value| value.parse().ok())
                .filter(|spacing| *spacing >= 0)
                .unwrap_or_default(),
            rtl: matches!(attr("rtlCol"), Some("true" | "1")),
        },
        auto_fit: bodies
            .clone()
            .find_map(|body| {
                body.children().find(|node| {
                    node.has_tag_name((A, "normAutofit"))
                        || node.has_tag_name((A, "noAutofit"))
                        || node.has_tag_name((A, "spAutoFit"))
                })
            })
            .filter(|node| node.has_tag_name((A, "normAutofit")))
            .map(|node| {
                let percent = |name| {
                    node.attribute(name)
                        .and_then(|value| fixed_percentage(value).ok())
                };
                ShapeTextAutoFit {
                    font_scale: percent("fontScale")
                        .filter(|scale| *scale != 0)
                        .unwrap_or(100000),
                    line_reduction: percent("lnSpcReduction").unwrap_or(0),
                }
            }),
    }
}

pub(super) fn matrix_style<'a, 'b>(
    matrix: Option<Node<'a, 'b>>,
    reference: Option<Node<'_, '_>>,
    list: &str,
) -> Result<Option<Node<'a, 'b>>> {
    let index = reference
        .and_then(|node| node.attribute("idx"))
        .map(str::parse::<usize>)
        .transpose()?
        .unwrap_or_default();
    if index == 0 || (index == 1000 && list == "fillStyleLst") {
        return Ok(None);
    }
    let (list, index) = if index > 1000 && list == "fillStyleLst" {
        ("bgFillStyleLst", index - 1001)
    } else {
        (list, index - 1)
    };
    Ok(Some(
        matrix
            .and_then(|matrix| named(matrix, list))
            .and_then(|items| items.children().filter(Node::is_element).nth(index))
            .context("主题样式索引不存在")?,
    ))
}
fn line_child<'a, 'b>(layers: [Option<Node<'a, 'b>>; 2], tag: &str) -> Option<Node<'a, 'b>> {
    layers
        .into_iter()
        .flatten()
        .find_map(|node| node.children().find(|child| child.has_tag_name(tag)))
}

pub(super) fn empty_solid_stroke(properties: Node<'_, '_>) -> bool {
    properties.children().find(|node| node.has_tag_name((A, "ln")))
        .and_then(paint_node)
        .is_some_and(|fill| {
            fill.has_tag_name((A, "solidFill")) && !fill.children().any(|child| child.is_element())
        })
}
pub(super) fn read_stroke(
    layers: [Option<Node<'_, '_>>; 2],
    theme: &table_theme::SlideTheme,
    reference: Option<Node<'_, '_>>,
    kind: GeometryKind,
    allow_linear_tile: bool,
) -> Result<Stroke> {
    let paint = read_paint(
        layers.into_iter().flatten().find_map(paint_node),
        theme,
        reference,
        allow_linear_tile,
    )?;
    read_stroke_style(layers, kind, paint, false)
}

pub(super) fn read_stroke_style(
    layers: [Option<Node<'_, '_>>; 2],
    kind: GeometryKind,
    paint: Paint,
    patterned: bool,
) -> Result<Stroke> {
    let attribute = |name| {
        layers
            .into_iter()
            .flatten()
            .find_map(|node| node.attribute(name))
    };
    ensure!(
        layers
            .into_iter()
            .flatten()
            .flat_map(|node| node.children())
            .filter(Node::is_element)
            .all(|n| {
                matches!(
                    n.tag_name().name(),
                    "solidFill"
                        | "gradFill"
                        | "noFill"
                        | "prstDash"
                        | "custDash"
                        | "miter"
                        | "round"
                        | "bevel"
                ) || (patterned && n.has_tag_name("pattFill"))
                    || (matches!(n.tag_name().name(), "headEnd" | "tailEnd")
                        && (kind.is_connector() || n.attribute("type").is_none_or(|v| v == "none")))
            }),
        "暂未支持此描边样式"
    );
    let width = attribute("w").map(str::parse::<u32>).transpose()?;
    let dash_node = layers.into_iter().flatten().find_map(dash_child);
    let dash = dash_node
        .filter(|node| node.has_tag_name("prstDash"))
        .and_then(|node| node.attribute("val"))
        .map(LineDash::parse)
        .transpose()?
        .unwrap_or_default();
    let dash_pattern = dash_node
        .filter(|node| node.has_tag_name("custDash"))
        .map(read_dash_pattern)
        .transpose()?;
    let cap = match attribute("cap") {
        Some("rnd") => LineCap::Round,
        Some("sq") => LineCap::Square,
        None | Some("flat") => LineCap::Flat,
        _ => bail!("暂未支持此线端样式"),
    };
    let width = width.unwrap_or(
        if patterned || paint.color.is_some() || paint.gradient.is_some() {
            9525
        } else {
            0
        },
    );
    let compound = attribute("cmpd")
        .map(LineCompound::parse)
        .transpose()?
        .unwrap_or_default();
    let alignment = match attribute("algn") {
        None | Some("ctr") => LineAlignment::Center,
        Some("in") if !kind.is_connector() => LineAlignment::Inset,
        _ => bail!("暂未支持此描边位置"),
    };
    let join = layers.into_iter().flatten().find_map(|node| {
        node.children()
            .find(|child| matches!(child.tag_name().name(), "miter" | "round" | "bevel"))
    });
    let miter_limit = join
        .and_then(|n| n.attribute("lim"))
        .map(|value| -> Result<f64> {
            if let Some(percent) = value.strip_suffix('%') {
                Ok(percent.parse::<f64>()? / 100.)
            } else {
                Ok(f64::from(value.parse::<u32>()?) / 100000.)
            }
        })
        .transpose()?;
    let join = match join.map(|n| n.tag_name().name()) {
        Some("round") => LineJoin::Round,
        Some("bevel") => LineJoin::Bevel,
        _ => LineJoin::Miter,
    };
    Ok(Stroke {
        paint,
        width: f64::from(width) / 9525.,
        dash,
        dash_pattern,
        cap,
        compound,
        join,
        alignment,
        miter_limit,
    })
}

pub(super) fn dash_child<'a, 'b>(outline: Node<'a, 'b>) -> Option<Node<'a, 'b>> {
    outline
        .children()
        .find(|child| matches!(child.tag_name().name(), "prstDash" | "custDash"))
}

pub(super) fn read_dash_pattern(node: Node<'_, '_>) -> Result<Vec<[f64; 2]>> {
    let mut pattern = Vec::new();
    for stop in node.children().filter(|child| child.has_tag_name("ds")) {
        let length = |key| -> Result<f64> {
            let raw = stop.attribute(key).context("缺少虚线长度")?;
            if let Some(percent) = raw.strip_suffix('%') {
                Ok(percent.parse::<f64>()? / 100.)
            } else {
                Ok(f64::from(raw.parse::<u32>()?) / 100000.)
            }
        };
        pattern.push([length("d")?, length("sp")?]);
    }
    normalize_dash_pattern(&mut pattern)?;
    Ok(pattern)
}

pub(super) fn dash_xml(stroke: &Stroke, namespace: &str) -> Result<String> {
    if let Some(pattern) = &stroke.dash_pattern {
        let mut xml = format!("<a:custDash{namespace}>");
        for &[dash, gap] in pattern {
            xml.push_str(&format!(
                r#"<a:ds d="{}" sp="{}"/>"#,
                (dash * 100000.).round() as u32,
                (gap * 100000.).round() as u32
            ));
        }
        xml.push_str("</a:custDash>");
        Ok(xml)
    } else {
        Ok(format!(
            "<a:prstDash{namespace} val={}/>",
            serde_json::to_value(stroke.dash)?
        ))
    }
}

pub(super) fn encode_route(kind: GeometryKind, route: &[f64], scale: Option<[f64; 2]>) -> String {
    let mut guides: String = route
        .iter()
        .enumerate()
        .map(|(i, value)| {
            format!(
                r#"<a:gd name="{}" fmla="val {}"/>"#,
                kind.guide_name(i).expect("已校验预设调整点"),
                (value * 100000.).round() as i64
            )
        })
        .collect();
    if let Some(scale) = scale {
        for name in ["hf", "vf"] {
            if let Some(axis) = kind.preset_scale_axis(Some(name)) {
                let value = (scale[axis] * 100000.).round() as i64;
                guides.push_str(&format!(r#"<a:gd name="{name}" fmla="val {value}"/>"#));
            }
        }
    }
    format!("<a:avLst>{guides}</a:avLst>")
}

pub(super) fn patch_preset(
    shape: Node<'_, '_>,
    outline: PresetOutline,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let preset = named(shape, "prstGeom").context("缺少图形预设")?;
    let name = if shape.has_tag_name("cxnSp") {
        outline.kind.native_connector_preset()
    } else {
        outline.kind.preset()
    };
    let guides = encode_route(
        outline.kind,
        outline.route.as_deref().unwrap_or_default(),
        outline.preset_scale,
    );
    spans.push((
        preset.range(),
        format!(r#"<a:prstGeom xmlns:a="{A}" prst="{name}">{guides}</a:prstGeom>"#),
    ));
    Ok(())
}

pub(super) fn patch_route(
    sp: Node<'_, '_>,
    route: &[f64],
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let preset = named(sp, "prstGeom").context("缺少图形预设")?;
    let name = preset.attribute("prst").context("缺少图形类型")?;
    let kind = GeometryKind::closed_preset(name)
        .or_else(|| {
            GeometryKind::ROUTED_CONNECTORS
                .into_iter()
                .find(|kind| kind.preset() == name)
        })
        .context("不支持此图形调整点")?;
    // PowerPoint 要求部分星形与多边形的显式调整点同时包含预设缩放系数。
    let mut scale = kind.preset_scale();
    if let Some(scale) = &mut scale {
        for node in preset.descendants().filter(|node| node.has_tag_name("gd")) {
            if let Some(axis) = kind.preset_scale_axis(node.attribute("name")) {
                scale[axis] = read_preset_guide(node)?;
            }
        }
    }
    let guides = encode_route(kind, route, scale);
    spans.push((preset.range(), format!(r#"<a:prstGeom xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" prst="{name}">{guides}</a:prstGeom>"#)));
    Ok(())
}

#[cfg(test)]
mod route_tests {
    use super::*;

    #[test]
    fn large_elbow_guides_round_trip_without_saturation() -> Result<()> {
        for raw in [-22_860_000_000_i64, -7_620_000_000, 22_860_000_000] {
            let xml = format!(r#"<prstGeom prst="bentConnector3"><avLst><gd name="adj1" fmla="val {raw}"/></avLst></prstGeom>"#);
            let doc = Document::parse(&xml)?;
            let kind = GeometryKind::Elbow3;
            let outline = preset_outline(doc.root_element(), kind)?;
            let route = outline.route.unwrap();
            assert_eq!(route, [raw as f64 / 100000.]);
            assert!(encode_route(kind, &route, None).contains(&format!("val {raw}\"")));
        }
        Ok(())
    }

    #[test]
    fn edited_presets_write_implicit_scales_and_preserve_explicit_scales() -> Result<()> {
        for (shape, extra, expected) in [
            ("star5", "", vec![("hf", "105146"), ("vf", "110557")]),
            ("star6", "", vec![("hf", "115470")]),
            ("star7", "", vec![("hf", "102572"), ("vf", "105210")]),
            ("star10", "", vec![("hf", "105146")]),
            ("hexagon", "", vec![("vf", "115470")]),
            (
                "star5",
                r#"<a:gd name="hf" fmla="val 110000"/>"#,
                vec![("hf", "110000"), ("vf", "110557")],
            ),
        ] {
            let xml = format!(
                r#"<a:prstGeom xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" prst="{shape}"><a:avLst>{extra}</a:avLst></a:prstGeom>"#,
            );
            let doc = Document::parse(&xml)?;
            let mut edits = Vec::new();
            patch_route(doc.root(), &[0.2], &mut edits)?;
            let [(_, updated)] = edits.as_slice() else {
                anyhow::bail!("形状调整应只写一次");
            };
            let updated = Document::parse(updated)?;
            let guides = named(updated.root(), "avLst").context("缺少形状调整点")?;
            let mut values = vec![("adj", "val 20000".to_owned())];
            values.extend(
                expected
                    .into_iter()
                    .map(|(name, value)| (name, format!("val {value}"))),
            );
            let actual: Vec<_> = guides
                .children()
                .filter_map(|node| {
                    Some((node.attribute("name")?, node.attribute("fmla")?.to_owned()))
                })
                .collect();
            assert_eq!(actual, values, "{shape}");
        }
        Ok(())
    }
}

fn read_arrow(node: Option<Node<'_, '_>>) -> Result<ArrowEnd> {
    let Some(node) = node else {
        return Ok(ArrowEnd::default());
    };
    Ok(ArrowEnd {
        kind: ArrowEnd::parse(node.attribute("type"), ArrowKind::None)?,
        width: ArrowEnd::parse(node.attribute("w"), ArrowSize::Med)?,
        length: ArrowEnd::parse(node.attribute("len"), ArrowSize::Med)?,
    })
}

pub(super) fn encode_arrows(arrows: Option<[ArrowEnd; 2]>) -> Result<String> {
    let Some([head, tail]) = arrows else {
        return Ok(String::new());
    };
    Ok(encode_arrow("headEnd", head)? + &encode_arrow("tailEnd", tail)?)
}

fn encode_arrow(tag: &str, arrow: ArrowEnd) -> Result<String> {
    let kind = serde_json::to_value(arrow.kind)?;
    let width = serde_json::to_value(arrow.width)?;
    let length = serde_json::to_value(arrow.length)?;
    Ok(format!(
        "<a:{tag} xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" type={kind} w={width} len={length}/>"
    ))
}

pub(super) fn paint_xml(paint: &Paint, namespace: &str) -> String {
    if let Some(gradient) = &paint.gradient {
        let stops = gradient
            .stops
            .iter()
            .map(|stop| {
                let position = (stop.position * 100000.).round() as u32;
                let color = color_xml(&stop.color, stop.opacity, stop.binding.as_ref());
                format!(r#"<a:gs pos="{position}">{color}</a:gs>"#)
            })
            .collect::<String>();
        let shade = if let Some(path) = &gradient.path {
            let kind = path.kind.name();
            let [l, t, r, b] = path.insets.map(|n| (n * 100000.).round() as u32);
            format!(
                r#"<a:path path="{kind}"><a:fillToRect l="{l}" t="{t}" r="{r}" b="{b}"/></a:path>"#
            )
        } else {
            let angle = (gradient.angle * 60000.).round() as u32;
            let scaled = u8::from(gradient.scaled);
            format!(r#"<a:lin ang="{angle}" scaled="{scaled}"/>"#)
        };
        let rotates = u8::from(gradient.rotate_with_shape);
        let (flip, tile) = gradient.tile.as_ref().map_or_else(
            || (String::new(), "<a:tileRect/>".into()),
            |tile| {
                let flip = tile.flip.name();
                let [l, t, r, b] = tile.insets.map(|n| (n * 100000.).round() as i32);
                (
                    format!(r#" flip="{flip}""#),
                    format!(r#"<a:tileRect l="{l}" t="{t}" r="{r}" b="{b}"/>"#),
                )
            },
        );
        return format!(
            r#"<a:gradFill{namespace} rotWithShape="{rotates}"{flip}><a:gsLst>{stops}</a:gsLst>{shade}{tile}</a:gradFill>"#
        );
    }
    let Some(color) = &paint.color else {
        return format!("<a:noFill{namespace}/>");
    };
    let color = color_xml(color, paint.opacity, paint.binding.as_ref());
    format!("<a:solidFill{namespace}>{color}</a:solidFill>")
}

pub(super) fn color_xml(color: &str, opacity: f64, binding: Option<&PaintBinding>) -> String {
    super::drawing_color::write(color, opacity, binding)
}

fn patch_arrows(
    outline: Option<Node<'_, '_>>,
    insertion: usize,
    xml: &str,
    arrows: [Option<ArrowEnd>; 2],
    drawing: &str,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let ends = ["headEnd", "tailEnd"];
    let mut encoded = [String::new(), String::new()];
    for ((output, tag), arrow) in encoded.iter_mut().zip(ends).zip(arrows) {
        if let Some(arrow) = arrow {
            *output = encode_arrow(tag, arrow)?;
        }
    }
    let Some(outline) = outline else {
        spans.push((
            insertion..insertion,
            format!(r#"<a:ln xmlns:a="{drawing}">{}</a:ln>"#, encoded.concat()),
        ));
        return Ok(());
    };
    let range = outline.range();
    let original = &xml[range.clone()];
    if let Some(start) = original.strip_suffix("/>") {
        let name = start[1..]
            .split_whitespace()
            .next()
            .context("缺少线条标签")?;
        spans.push((range, format!("{start}>{}</{name}>", encoded.concat())));
        return Ok(());
    }
    let child = |tag| outline.children().find(|node| node.has_tag_name(tag));
    let closing = range.start + original.rfind("</").context("缺少线条结束标签")?;
    let tail_insertion = child("extLst").map_or(closing, |node| node.range().start);
    let head_insertion = child("tailEnd").map_or(tail_insertion, |node| node.range().start);
    for ((tag, output), at) in ends
        .into_iter()
        .zip(encoded)
        .zip([head_insertion, tail_insertion])
    {
        if !output.is_empty() {
            spans.push((child(tag).map_or(at..at, |node| node.range()), output));
        }
    }
    Ok(())
}

pub(super) fn patch_paint(
    sp: Node<'_, '_>,
    xml: &str,
    edits: PaintEdits,
    arrows: [Option<ArrowEnd>; 2],
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let props = sp
        .children()
        .find(|node| node.has_tag_name("spPr"))
        .context("缺少图形样式")?;
    let outline = props.children().find(|node| node.has_tag_name("ln"));
    let after_line = props.children().find(|node| {
        matches!(
            node.tag_name().name(),
            "effectLst" | "effectDag" | "scene3d" | "sp3d" | "extLst"
        )
    });
    let insertion = after_line
        .map_or_else(
            || {
                xml[props.range()]
                    .rfind("</")
                    .map(|at| props.range().start + at)
            },
            |node| Some(node.range().start),
        )
        .context("缺少图形样式结束标签")?;
    let drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
    if let Some(fill) = edits.fill {
        let current = paint_node(props);
        ensure!(
            !current.is_some_and(|node| node.has_tag_name((A, "grpFill"))),
            "此图形继承组合填充"
        );
        if !patch_path_tile_insets(current, &fill, xml, spans)? {
            let paint = fill_xml(&fill, &format!(r#" xmlns:a="{drawing}""#));
            let at = outline.map_or(insertion, |node| node.range().start);
            spans.push((current.map_or(at..at, |node| node.range()), paint));
        }
    }
    if let Some(stroke) = edits.stroke {
        let paint = paint_xml(&stroke.paint, "");
        let width = (stroke.width * 9525.).round() as u32;
        let dash = dash_xml(&stroke, "")?;
        let cap = match stroke.cap {
            LineCap::Flat => "flat",
            LineCap::Round => "rnd",
            LineCap::Square => "sq",
        };
        let compound = stroke.compound.native_name();
        let alignment = if stroke.alignment == LineAlignment::Inset {
            "in"
        } else {
            "ctr"
        };
        let join = join_xml(&stroke, "");
        let mut body = format!(
            r#"<a:ln xmlns:a="{drawing}" w="{width}" cap="{cap}" cmpd="{compound}" algn="{alignment}">{paint}{dash}{join}"#
        );
        let child =
            |tag| outline.and_then(|node| node.children().find(|child| child.has_tag_name(tag)));
        for (tag, arrow) in ["headEnd", "tailEnd"].into_iter().zip(arrows) {
            if let Some(arrow) = arrow {
                body.push_str(&encode_arrow(tag, arrow)?);
            } else if let Some(node) = child(tag) {
                body.push_str(&encode_arrow(tag, read_arrow(Some(node))?)?);
            }
        }
        body.push_str("</a:ln>");
        spans.push((
            outline.map_or(insertion..insertion, |node| node.range()),
            body,
        ));
    } else if arrows.iter().any(Option::is_some) {
        patch_arrows(outline, insertion, xml, arrows, drawing, spans)?;
    }
    Ok(())
}

fn patch_path_tile_insets(
    current: Option<Node<'_, '_>>,
    fill: &FillStyle,
    xml: &str,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<bool> {
    let (Some(node), FillStyle::Paint(after)) = (current, fill) else {
        return Ok(false);
    };
    let Some(after_tile) = after
        .gradient
        .as_ref()
        .filter(|gradient| gradient.path.is_some())
        .and_then(|gradient| gradient.tile.as_ref())
    else {
        return Ok(false);
    };
    let Some(tile) = node
        .children()
        .find(|node| node.has_tag_name((A, "tileRect")))
    else {
        return Ok(false);
    };
    // A theme-dependent or unsupported fill still goes through the existing writer.
    let Ok(mut before) = paint(Some(node), &table_theme::SlideTheme::default(), None) else {
        return Ok(false);
    };
    let Some(gradient) = &mut before.gradient else {
        return Ok(false);
    };
    let (old_insets, old_flip) = gradient
        .tile
        .as_ref()
        .map_or(([0.; 4], TileFlip::None), |tile| (tile.insets, tile.flip));
    if old_flip != after_tile.flip {
        return Ok(false);
    }
    gradient.tile = Some(after_tile.clone());
    if &before != after {
        return Ok(false);
    }
    let changes = ["l", "t", "r", "b"]
        .into_iter()
        .zip(old_insets)
        .zip(after_tile.insets)
        .filter(|((_, old), next)| old != next)
        .map(|((name, _), next)| (name, Some(((next * 100000.).round() as i32).to_string())));
    super::patch_attributes(tile, xml, changes, spans)?;
    Ok(true)
}

#[test]
fn editing_existing_path_tile_preserves_native_gradient_markup() -> Result<()> {
    let xml = format!(
        r#"<p:sp xmlns:p="{}" xmlns:d="{A}"><p:spPr><d:gradFill flip="y" rotWithShape="false"><d:gsLst><d:gs pos="0"><d:srgbClr val="EE3344"/></d:gs><d:gs pos="100000"><d:srgbClr val="1166DD"/></d:gs></d:gsLst><d:path path="circle"><d:fillToRect l="30000" t="40000" r="70000" b="60000"/></d:path><d:tileRect l="10000" t="15%" r="40000" b="35000"/></d:gradFill></p:spPr></p:sp>"#,
        insert::P,
    );
    let doc = Document::parse(&xml)?;
    let shape = doc.root_element();
    let mut target = paint(
        paint_node(shape.first_element_child().unwrap()),
        &table_theme::SlideTheme::default(),
        None,
    )?;
    target
        .gradient
        .as_mut()
        .unwrap()
        .tile
        .as_mut()
        .unwrap()
        .insets[0] = 0.15;
    let mut spans = Vec::new();
    patch_paint(
        shape,
        &xml,
        PaintEdits {
            fill: Some(FillStyle::Paint(target)),
            ..Default::default()
        },
        [None, None],
        &mut spans,
    )?;
    let [(span, replacement)] = spans.as_slice() else {
        panic!("expected one tile attribute patch");
    };
    let mut written = xml.clone();
    written.replace_range(span.clone(), replacement);
    assert_eq!(written, xml.replace(r#"l="10000""#, r#"l="15000""#));
    Ok(())
}

pub(super) fn join_xml(stroke: &Stroke, namespace: &str) -> String {
    match stroke.join {
        LineJoin::Round => format!("<a:round{namespace}/>"),
        LineJoin::Bevel => format!("<a:bevel{namespace}/>"),
        LineJoin::Miter => match stroke.miter_limit {
            Some(limit) => format!(
                r#"<a:miter{namespace} lim="{}"/>"#,
                (100000. * limit).round() as u32
            ),
            None => format!("<a:miter{namespace}/>"),
        },
    }
}

pub(super) fn patch_endpoints(
    sp: Node<'_, '_>,
    xml: &str,
    points: Option<[f64; 4]>,
    new_rotation: Option<f64>,
    straight: Option<StraightFrame>,
    spans: &mut Vec<(std::ops::Range<usize>, String)>,
) -> Result<()> {
    let preset = named(sp, "prstGeom").and_then(|node| node.attribute("prst"));
    ensure!(
        sp.has_tag_name("cxnSp") || (sp.has_tag_name("sp") && preset == Some("line")),
        "端点编辑需要直线"
    );
    let transform = named(sp, "xfrm").context("缺少直线变换")?;
    let routed = preset.is_some_and(|kind| {
        kind.starts_with("bentConnector") || kind.starts_with("curvedConnector")
    });
    let rotation = if routed {
        new_rotation
            .unwrap_or(transform.attribute("rot").unwrap_or("0").parse::<i32>()? as f64 / 60000.)
    } else {
        0.
    };
    let (bounds, [flip_h, flip_v]) = if let Some(frame) = straight {
        ensure!(!routed, "原生直线变换不适用于折线或曲线");
        (frame.bounds, frame.flips)
    } else {
        let (frame, flips) = connector_frame(points.context("缺少连线端点")?, rotation);
        (frame.map(|n| (n * EMU_PER_PIXEL).round() as i64), flips)
    };
    let off = named(transform, "off").context("缺少直线位置")?;
    let ext = named(transform, "ext").context("缺少直线尺寸")?;
    for ((node, key), value) in [(off, "x"), (off, "y"), (ext, "cx"), (ext, "cy")]
        .into_iter()
        .zip(bounds)
    {
        let attr = node.attribute_node(key).context("缺少直线坐标")?;
        spans.push((attr.range_value(), value.to_string()));
    }
    let mut added = String::new();
    for (key, on) in [("flipH", flip_h), ("flipV", flip_v)] {
        if let Some(attr) = transform.attribute_node(key) {
            spans.push((attr.range_value(), u8::from(on).to_string()));
        } else if on {
            added.push_str(&format!(" {key}=\"1\""));
        }
    }
    if !routed {
        let rotation = straight.map_or(0, |frame| frame.rotation);
        if let Some(attr) = transform.attribute_node("rot") {
            spans.push((attr.range_value(), rotation.to_string()));
        } else if rotation != 0 {
            added.push_str(&format!(" rot=\"{rotation}\""));
        }
    }
    if !added.is_empty() {
        let at = transform.range().start
            + xml[transform.range()]
                .find([' ', '>', '\n', '\r', '\t'])
                .context("无效的直线变换标签")?;
        spans.push((at..at, added));
    }
    Ok(())
}

pub(super) fn paint_node<'a, 'b>(parent: Node<'a, 'b>) -> Option<Node<'a, 'b>> {
    parent.children().find(|n| {
        matches!(
            n.tag_name().name(),
            "noFill" | "solidFill" | "gradFill" | "pattFill" | "blipFill" | "grpFill"
        )
    })
}
pub(super) fn fill_xml(fill: &FillStyle, namespace: &str) -> String {
    match fill {
        FillStyle::Paint(paint) => paint_xml(paint, namespace),
        FillStyle::Pattern(pattern) => super::pattern::xml(pattern, namespace),
    }
}

pub(super) fn paint(
    node: Option<Node<'_, '_>>,
    theme: &table_theme::SlideTheme,
    reference: Option<Node<'_, '_>>,
) -> Result<Paint> {
    read_paint(node, theme, reference, false)
}

pub(super) fn read_paint(
    node: Option<Node<'_, '_>>,
    theme: &table_theme::SlideTheme,
    reference: Option<Node<'_, '_>>,
    allow_linear_tile: bool,
) -> Result<Paint> {
    match node {
        Some(node) if node.has_tag_name("noFill") => Ok(Paint::default()),
        Some(node) if node.has_tag_name("solidFill") => solid_paint(node, theme, reference),
        Some(node) if node.has_tag_name("gradFill") => {
            let linear = named(node, "lin");
            let path = named(node, "path").map(read_gradient_path).transpose()?;
            ensure!(linear.is_none() || path.is_none(), "渐变只能指定一种路径");
            let insets = gradient_insets(named(node, "tileRect"))?;
            let flip = match node.attribute("flip").unwrap_or("none") {
                "none" => TileFlip::None,
                "x" => TileFlip::X,
                "y" => TileFlip::Y,
                "xy" => TileFlip::Xy,
                _ => bail!("未知的渐变平铺镜像方向"),
            };
            let tile = (insets != [0.; 4] || flip != TileFlip::None)
                .then_some(GradientTile { insets, flip });
            let mut gradient = Gradient {
                angle: linear
                    .and_then(|n| n.attribute("ang"))
                    .unwrap_or("0")
                    .parse::<i32>()? as f64
                    / 60000.,
                scaled: matches!(
                    linear.and_then(|n| n.attribute("scaled")),
                    Some("true" | "1")
                ),
                rotate_with_shape: !matches!(node.attribute("rotWithShape"), Some("false" | "0")),
                stops: Vec::new(),
                path,
                tile,
            };
            let stops = named(node, "gsLst").context("缺少渐变色标")?;
            for stop in stops.children().filter(|child| child.has_tag_name("gs")) {
                let position = stop
                    .attribute("pos")
                    .context("缺少色标位置")?
                    .parse::<u32>()? as f64
                    / 100000.;
                let paint = solid_paint(stop, theme, reference)?;
                gradient.stops.push(GradientStop {
                    position,
                    color: paint.color.context("缺少色标颜色")?,
                    opacity: paint.opacity,
                    binding: paint.binding,
                });
            }
            gradient.normalize_with_linear_tile(allow_linear_tile)?;
            Ok(Paint {
                gradient: Some(gradient),
                ..Paint::default()
            })
        }
        None => Ok(Paint::default()),
        _ => bail!("暂未支持复杂填充"),
    }
}

fn read_gradient_path(node: Node<'_, '_>) -> Result<GradientPath> {
    let kind = match node.attribute("path").unwrap_or("rect") {
        "circle" => GradientPathKind::Circle,
        "rect" => GradientPathKind::Rect,
        "shape" => GradientPathKind::Shape,
        _ => bail!("未知的渐变路径"),
    };
    let insets = gradient_insets(named(node, "fillToRect"))?;
    Ok(GradientPath { kind, insets })
}

fn gradient_insets(rect: Option<Node<'_, '_>>) -> Result<[f64; 4]> {
    let mut insets = [0.; 4];
    for (inset, key) in insets.iter_mut().zip(["l", "t", "r", "b"]) {
        let raw = rect.and_then(|rect| rect.attribute(key)).unwrap_or("0");
        *inset = if let Some(percent) = raw.strip_suffix('%') {
            percent.parse::<f64>()? / 100.
        } else {
            f64::from(raw.parse::<i32>()?) / 100000.
        };
    }
    Ok(insets)
}

pub(super) fn solid_paint(
    node: Node<'_, '_>,
    theme: &table_theme::SlideTheme,
    reference: Option<Node<'_, '_>>,
) -> Result<Paint> {
    let placeholder = node
        .first_element_child()
        .is_some_and(|color| {
            color.has_tag_name("schemeClr") && color.attribute("val") == Some("phClr")
        })
        .then(|| theme.paint(reference.context("缺少主题颜色引用")?, None))
        .transpose()?;
    theme.paint(node, placeholder.as_ref())
}
