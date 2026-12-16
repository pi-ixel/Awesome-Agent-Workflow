use super::*;
use crate::pptx::{drawing_color, geometry::A, group, insert::P, patch_attributes};
use roxmltree::Document;
use std::{collections::BTreeSet, ops::Range};

type Spans = Vec<(Range<usize>, String)>;
const PT: f64 = 12700.;
const DEG: f64 = 60000.;
const PCT: f64 = 1000.;
const FILLS: &[&str] = &[
    "solidFill",
    "noFill",
    "gradFill",
    "pattFill",
    "blipFill",
    "grpFill",
];
const SHADOWS: &[&str] = &["outerShdw", "innerShdw", "prstShdw"];

fn child<'a, 'b>(parent: Node<'a, 'b>, key: &str) -> Option<Node<'a, 'b>> {
    parent.children().find(|n| n.has_tag_name((A, key)))
}
fn props<'a, 'b>(parent: Node<'a, 'b>, key: &str) -> Option<Node<'a, 'b>> {
    parent.children().find(|n| n.has_tag_name((P, key)))
}
fn attr(node: Node<'_, '_>, name: &str, scale: f64, default: f64) -> f64 {
    node.attribute(name)
        .and_then(|s| s.parse::<i64>().ok())
        .map_or(default, |n| n as f64 / scale)
}
fn read_paint(node: Node<'_, '_>, theme: &SlideTheme) -> Value {
    if node.has_tag_name((A, "noFill")) {
        return json!({"color":"none"});
    }
    if matches!(node.tag_name().name(), "gradFill" | "pattFill") {
        let mut values = paint_colors(node).map(|c| {
            (100000. - child(c, "alpha").map_or(100000., |a| attr(a, "val", 1., 100000.))) / PCT
        });
        let first = values.next();
        return if values.all(|v| Some(v) == first) {
            json!({"transparency":first})
        } else {
            json!({})
        };
    }
    if let Ok(paint) = theme.paint(node, None) {
        json!({"color":paint.color,"transparency":((1.-paint.opacity)*100000.).round()/PCT})
    } else {
        json!({})
    }
}
fn read_list(parent: Node<'_, '_>, theme: &SlideTheme, scope: &mut Value) {
    let Some(list) = child(parent, "effectLst") else {
        return;
    };
    for n in list
        .children()
        .filter(|n| n.tag_name().namespace() == Some(A))
    {
        match n.tag_name().name() {
            "outerShdw" | "innerShdw" => {
                let mut v = read_paint(n, theme);
                let skew = attr(n, "kx", DEG, 0.);
                let kind = if n.has_tag_name("innerShdw") {
                    "inner"
                } else if skew != 0.
                    || attr(n, "ky", DEG, 0.) != 0.
                    || attr(n, "sy", PCT, 100.) < 0.
                {
                    "perspective"
                } else {
                    "outer"
                };
                overlay(
                    &mut v,
                    &json!({"kind":kind,"size":attr(n,"sx",PCT,100.),"skew":skew,"rotate":!matches!(n.attribute("rotWithShape"),Some("false"|"0")),"angle":attr(n,"dir",DEG,0.),"blur":attr(n,"blurRad",PT,0.),"distance":attr(n,"dist",PT,0.)}),
                );
                scope["shadow"] = v;
            }
            "glow" => {
                let mut v = read_paint(n, theme);
                v["radius"] = json!(attr(n, "rad", PT, 0.));
                scope["glow"] = v;
            }
            "reflection" => {
                scope["reflection"] = json!({"transparency":(100000.-attr(n,"stA",1.,100000.))/PCT,"size":attr(n,"endPos",PCT,100.),"blur":attr(n,"blurRad",PT,0.),"distance":attr(n,"dist",PT,0.)})
            }
            "softEdge" => scope["softEdge"] = json!(attr(n, "rad", PT, 0.)),
            _ => {}
        }
    }
}
fn read_3d(parent: Node<'_, '_>, theme: &SlideTheme, scope: &mut Value) {
    let scene = child(parent, "scene3d");
    if let Some(camera) = scene.and_then(|s| child(s, "camera")) {
        let rot = child(camera, "rot");
        let angle = |key| rot.map_or(0., |r| attr(r, key, DEG, 0.));
        // PowerPoint's RotationX/Y/Z describe the object. DrawingML stores
        // the camera's latitude, longitude and revolution, all unsigned.
        scope["rotation3d"] = json!({
            "camera":camera.attribute("prst").unwrap_or("orthographicFront"),
            "perspective":attr(camera,"fov",DEG,0.),
            "x":signed_degrees(-angle("lon")),
            "y":signed_degrees(angle("lat")),
            "z":signed_degrees(-angle("rev"))
        });
    }
    let mut format = Value::Null;
    if let Some(sp) = child(parent, "sp3d") {
        format = json!({"depth":attr(sp,"extrusionH",PT,0.),"contour":attr(sp,"contourW",PT,0.),"material":sp.attribute("prstMaterial").unwrap_or("warmMatte")});
        for (tag, key) in [("bevelT", "top"), ("bevelB", "bottom")] {
            if let Some(b) = child(sp, tag) {
                format[key] = json!(b.attribute("prst").unwrap_or("circle"));
                format[format!("{key}Width")] = json!(attr(b, "w", PT, 6.));
                format[format!("{key}Height")] = json!(attr(b, "h", PT, 6.));
            }
        }
        for (tag, key) in [
            ("extrusionClr", "depthColor"),
            ("contourClr", "contourColor"),
        ] {
            if let Some(color) = child(sp, tag).and_then(|n| theme.color(n)) {
                format[key] = json!(color);
            }
        }
    }
    if !parent.has_tag_name("grpSpPr")
        && let Some(light) = scene.and_then(|s| child(s, "lightRig"))
    {
        format["lighting"] = json!(light.attribute("rig").unwrap_or("threePt"));
        format["lightAngle"] = json!(child(light, "rot").map_or(0., |r| attr(r, "rev", DEG, 0.)));
    }
    if !format.is_null() {
        let mut complete = defaults("format3d");
        overlay(&mut complete, &format);
        scope["format3d"] = complete;
    }
}
fn read_run(style: Option<Node<'_, '_>>, theme: &SlideTheme) -> Value {
    let mut value = Value::Null;
    let Some(style) = style else { return value };
    read_list(style, theme, &mut value);
    if let Some(fill) = crate::pptx::geometry::paint_node(style) {
        value["fill"] = read_paint(fill, theme);
    }
    if let Some(line) = child(style, "ln") {
        let mut outline = crate::pptx::geometry::paint_node(line)
            .map_or_else(|| json!({}), |f| read_paint(f, theme));
        outline["width"] = json!(attr(line, "w", PT, 1.));
        outline["dash"] = json!(
            child(line, "prstDash")
                .and_then(|n| n.attribute("val"))
                .unwrap_or("solid")
        );
        value["outline"] = outline;
    }
    value
}
fn combine(first: &mut Value, other: &Value) {
    if *first == *other {
        return;
    }
    if first.is_object() && other.is_object() {
        let keys: BTreeSet<_> = entries(first)
            .chain(entries(other))
            .map(|(k, _)| k.clone())
            .collect();
        for k in keys {
            combine(&mut first[&k], &other[&k]);
        }
    } else {
        *first = Value::Null;
    }
}
fn is_run(n: Node<'_, '_>) -> bool {
    n.tag_name().namespace() == Some(A) && matches!(n.tag_name().name(), "r" | "fld" | "br")
}

pub(in crate::pptx) fn read(node: Node<'_, '_>, theme: &SlideTheme) -> Value {
    let mut result = Value::Null;
    if let Some(p) = props(node, "spPr").or_else(|| props(node, "grpSpPr")) {
        let mut shape = Value::Null;
        read_list(p, theme, &mut shape);
        read_3d(p, theme, &mut shape);
        if !shape.is_null() {
            result["shape"] = shape;
        }
    }
    if let Some(body) = props(node, "txBody") {
        let mut runs = body
            .children()
            .filter(|n| n.has_tag_name((A, "p")))
            .flat_map(|p| {
                let end = child(p, "endParaRPr").filter(|_| !p.children().any(is_run));
                p.children()
                    .filter(|n| is_run(*n))
                    .map(|r| child(r, "rPr"))
                    .chain(end.map(Some))
            })
            .map(|r| read_run(r, theme));
        let mut text = runs.next().unwrap_or_default();
        for other in runs {
            if text.is_null() && !other.is_null() {
                text = json!({});
            }
            combine(&mut text, &if other.is_null() { json!({}) } else { other });
        }
        if let Some(p) = child(body, "bodyPr") {
            read_3d(p, theme, &mut text);
        }
        if !text.is_null() {
            result["text"] = text;
        }
    }
    result
}

// Apply a small, namespace-aware tree of changes. Unmentioned children,
// extension elements, attributes and whitespace stay in the source bytes.
#[derive(Default)]
struct Edit {
    tag: &'static str,
    attrs: Vec<(&'static str, Option<String>)>,
    children: Vec<Edit>,
    remove: bool,
    replacement: Option<String>,
}
fn element(tag: &'static str) -> Edit {
    Edit {
        tag,
        ..Default::default()
    }
}
fn remove(tag: &'static str) -> Edit {
    Edit {
        tag,
        remove: true,
        ..Default::default()
    }
}
fn rank(tag: &str) -> u8 {
    match tag {
        "rPr" | "pPr" | "xfrm" | "prstTxWarp" | "camera" | "bevelT" | "blur" => 1,
        "prstGeom" | "custGeom" | "lightRig" | "bevelB" | "noAutofit" | "normAutofit"
        | "spAutoFit" | "fillOverlay" => 2,
        "ln" | "extrusionClr" | "glow" => 3,
        "innerShdw" | "contourClr" => 4,
        "outerShdw" => 5,
        "prstShdw" => 6,
        "reflection" => 7,
        "softEdge" => 8,
        "effectLst" | "effectDag" | "prstDash" | "custDash" => 10,
        "scene3d" => 11,
        "sp3d" | "flatTx" => 12,
        "extLst" => 100,
        _ => 50,
    }
}
fn order(parent: &str, tag: &str) -> u8 {
    if FILLS.contains(&tag) {
        if matches!(parent, "spPr" | "grpSpPr") {
            2
        } else {
            5
        }
    } else {
        rank(tag)
    }
}
impl Edit {
    fn attr(&mut self, key: &'static str, value: impl ToString) {
        self.attrs.push((key, Some(value.to_string())));
    }
    fn unit(&mut self, key: &'static str, v: &Value, scale: f64) {
        if let Some(n) = v.as_f64() {
            self.attr(key, (n * scale).round() as i64);
        }
    }
    fn string(&mut self, key: &'static str, v: &Value) {
        if let Some(s) = v.as_str() {
            self.attr(key, s);
        }
    }
    fn apply(&self, node: Option<Node<'_, '_>>, xml: &str) -> Result<String> {
        if let Some(raw) = &self.replacement {
            return Ok(raw.clone());
        }
        if self.remove {
            return Ok(String::new());
        }
        let Some(node) = node else {
            let mut out = format!("<a:{}", self.tag);
            for (name, value) in &self.attrs {
                if let Some(v) = value {
                    out.push_str(&format!(" {name}=\"{v}\""));
                }
            }
            let content = self
                .children
                .iter()
                .map(|c| c.apply(None, xml))
                .collect::<Result<String>>()?;
            if content.is_empty() {
                out.push_str("/>");
            } else {
                out.push_str(&format!(">{content}</a:{}>", self.tag));
            }
            return Ok(out);
        };
        let mut spans = Spans::new();
        patch_attributes(node, xml, self.attrs.clone(), &mut spans)?;
        let mut tail = String::new();
        for edit in &self.children {
            if let Some(old) = child(node, edit.tag) {
                spans.push((old.range(), edit.apply(Some(old), xml)?));
            } else if !edit.remove {
                let content = edit.apply(None, xml)?;
                if let Some(after) = node.children().find(|n| {
                    n.tag_name().namespace() == Some(A)
                        && order(self.tag, n.tag_name().name()) > order(self.tag, edit.tag)
                }) {
                    let pos = after.range().start;
                    spans.push((pos..pos, content));
                } else {
                    tail.push_str(&content);
                }
            }
        }
        let base = node.range().start;
        let mut result = xml[node.range()].to_owned();
        spans.sort_by_key(|(r, _)| (r.start, r.end));
        for (range, s) in spans.into_iter().rev() {
            result.replace_range(range.start - base..range.end - base, &s);
        }
        if !tail.is_empty() {
            if result.ends_with("/>") {
                let name = result[1..]
                    .split(|c: char| c.is_whitespace() || c == '/')
                    .next()
                    .unwrap()
                    .to_owned();
                result.truncate(result.len() - 2);
                result.push_str(&format!(">{tail}</{name}>"));
            } else {
                result.insert_str(result.rfind("</").context("缺少 XML 结束标签")?, &tail);
            }
        }
        Ok(result)
    }
}

fn color(parent: &mut Edit, existing: Option<Node<'_, '_>>, value: &Value) {
    let old = existing.and_then(|p| {
        p.children().find(|n| {
            n.tag_name().namespace() == Some(A)
                && drawing_color::MODELS.contains(&n.tag_name().name())
        })
    });
    let rgb = value["color"].as_str();
    let tag = if rgb.is_some() {
        "srgbClr"
    } else {
        old.and_then(|n| {
            drawing_color::MODELS
                .iter()
                .find(|&&s| n.has_tag_name(s))
                .copied()
        })
        .unwrap_or("srgbClr")
    };
    if old.is_some() && rgb.is_none() && value["transparency"].is_null() {
        return;
    }
    if rgb.is_some() {
        for &other in drawing_color::MODELS.iter().filter(|&&s| s != tag) {
            parent.children.push(remove(other));
        }
    }
    let mut c = element(tag);
    if let Some(rgb) = rgb {
        c.attr("val", rgb.trim_start_matches('#'));
    } else if old.is_none() {
        c.attr("val", "000000");
    }
    if let Some(t) = value["transparency"].as_f64() {
        let mut a = element("alpha");
        a.attr("val", (100000. - t * PCT).round() as i64);
        c.children.push(a);
    } else if let Some(alpha) = old
        .filter(|n| !n.has_tag_name(tag))
        .and_then(|n| child(n, "alpha"))
        .and_then(|n| n.attribute("val"))
    {
        let mut a = element("alpha");
        a.attr("val", alpha);
        c.children.push(a);
    }
    parent.children.push(c);
}
fn fill(parent: &mut Edit, node: Option<Node<'_, '_>>, value: &Value) {
    let tag = if value["color"] == "none" {
        "noFill"
    } else {
        "solidFill"
    };
    for &other in FILLS.iter().filter(|&&s| s != tag || value.is_null()) {
        parent.children.push(remove(other));
    }
    if value.is_null() {
        return;
    }
    let mut f = element(tag);
    if tag == "solidFill" {
        color(&mut f, node.and_then(|p| child(p, tag)), value);
    }
    parent.children.push(f);
}
fn paint_colors<'a, 'b>(paint: Node<'a, 'b>) -> impl Iterator<Item = Node<'a, 'b>> {
    paint.descendants().filter(|c| {
        c.tag_name().namespace() == Some(A)
            && drawing_color::MODELS.contains(&c.tag_name().name())
            && c.parent().is_some_and(|p| {
                matches!(
                    p.tag_name().name(),
                    "solidFill" | "gs" | "fgClr" | "bgClr" | "fontRef"
                )
            })
    })
}

// 只更新颜色的透明度。继承的填充复制到当前文字区间，保留主题绑定和渐变色标。
fn alpha_fill(edit: &mut Edit, source: Node<'_, '_>, xml: &str, transparency: f64) -> Result<()> {
    let tag = FILLS
        .iter()
        .copied()
        .find(|&tag| source.has_tag_name(tag))
        .unwrap_or("solidFill");
    if tag == "noFill" {
        return Ok(());
    }
    let base = source.range().start;
    let mut raw = xml[source.range()].to_owned();
    let colors: Vec<_> = paint_colors(source).collect();
    ensure!(
        !colors.is_empty(),
        "无法单独调整此文字填充的透明度，请先选择颜色"
    );
    for c in colors.into_iter().rev() {
        let mut change = element("color");
        let mut alpha = element("alpha");
        alpha.attr("val", (100000. - transparency * PCT).round() as i64);
        change
            .children
            .extend([remove("alphaMod"), remove("alphaOff"), alpha]);
        let painted = change.apply(Some(c), xml)?;
        if source.has_tag_name("fontRef") {
            raw = format!("<a:solidFill>{painted}</a:solidFill>");
        } else {
            raw.replace_range(c.range().start - base..c.range().end - base, &painted);
        }
    }
    let mut paint = element(tag);
    paint.replacement = Some(raw);
    edit.children.push(paint);
    Ok(())
}

fn edit_run(
    edit: &mut Edit,
    node: Option<Node<'_, '_>>,
    patch: &Value,
    inherited: Option<Node<'_, '_>>,
    xml: &str,
) -> Result<()> {
    if let Some(v) = patch.get("outline") {
        if v.is_null() {
            edit.children.push(remove("ln"));
        } else {
            let old = node.and_then(|p| child(p, "ln"));
            let mut line = element("ln");
            line.unit("w", &v["width"], PT);
            if old.is_none() || v.get("color").is_some() || v.get("transparency").is_some() {
                fill(&mut line, old, v);
            }
            if let Some(dash) = v["dash"].as_str() {
                let mut d = element("prstDash");
                d.attr("val", dash);
                line.children.extend([remove("custDash"), d]);
            }
            edit.children.push(line);
        }
    }
    if let Some(v) = patch.get("fill") {
        if let Some(t) = v["transparency"]
            .as_f64()
            .filter(|_| v.get("color").is_none())
        {
            let source = node
                .and_then(crate::pptx::geometry::paint_node)
                .or(inherited)
                .context("无法解析继承的文字填充，请先选择颜色")?;
            alpha_fill(edit, source, xml, t)?;
        } else {
            fill(edit, node, v);
        }
    }
    edit_list(edit, node, patch)
}
fn edit_list(edit: &mut Edit, node: Option<Node<'_, '_>>, patch: &Value) -> Result<()> {
    if !["glow", "shadow", "reflection", "softEdge"]
        .iter()
        .any(|k| patch.get(*k).is_some())
    {
        return Ok(());
    }
    let old = node.and_then(|p| child(p, "effectLst"));
    if node.and_then(|p| child(p, "effectDag")).is_some() {
        ensure!(
            ["glow", "shadow", "reflection", "softEdge"]
                .iter()
                .all(|k| patch[*k].is_null()),
            "复杂效果图已保留，无法同时写入效果列表"
        );
        return Ok(());
    }
    let mut list = element("effectLst");
    for key in ["glow", "shadow", "reflection", "softEdge"] {
        let Some(v) = patch.get(key) else { continue };
        let mut tag = match key {
            "glow" => "glow",
            "reflection" => "reflection",
            "softEdge" => "softEdge",
            _ => "outerShdw",
        };
        let kind = v["kind"].as_str();
        if key == "shadow" {
            if kind == Some("inner")
                || kind.is_none() && old.and_then(|p| child(p, "innerShdw")).is_some()
            {
                tag = "innerShdw";
            }
            for &s in SHADOWS.iter().filter(|&&s| s != tag) {
                list.children.push(remove(s));
            }
        }
        if v.is_null() {
            list.children.push(remove(tag));
            continue;
        }
        let prev = old.and_then(|p| child(p, tag));
        let mut n = element(tag);
        let mut values = if prev.is_none() {
            defaults(key)
        } else {
            Value::Null
        };
        overlay(&mut values, v);
        let v = &values;
        match key {
            "glow" => {
                n.unit("rad", &v["radius"], PT);
                color(&mut n, prev, v);
            }
            "softEdge" => n.unit("rad", v, PT),
            "reflection" => {
                if let Some(t) = v["transparency"].as_f64() {
                    n.attr("stA", (100000. - t * PCT).round() as i64);
                }
                n.unit("endPos", &v["size"], PCT);
                n.unit("dist", &v["distance"], PT);
                n.unit("blurRad", &v["blur"], PT);
                if prev.is_none() {
                    for (k, s) in [
                        ("dir", "5400000"),
                        ("sy", "-100000"),
                        ("algn", "bl"),
                        ("rotWithShape", "0"),
                        ("endA", "0"),
                    ] {
                        n.attr(k, s);
                    }
                }
            }
            _ => {
                n.unit("dist", &v["distance"], PT);
                n.unit("blurRad", &v["blur"], PT);
                if let Some(angle) = v["angle"].as_f64() {
                    n.attr("dir", ((angle * DEG).round() as i64).rem_euclid(21600000));
                }
                if tag == "outerShdw" {
                    if let Some(rotate) = v["rotate"].as_bool() {
                        n.attr("rotWithShape", u8::from(rotate));
                    }
                    let perspective = kind == Some("perspective")
                        || kind.is_none() && prev.is_some_and(|p| attr(p, "kx", DEG, 0.) != 0.);
                    n.unit("sx", &v["size"], PCT);
                    if perspective {
                        if kind.is_some() || v.get("skew").is_some() {
                            let skew = v["skew"].as_f64().filter(|s| *s != 0.).unwrap_or(-20.);
                            n.attr("kx", (skew * DEG).round() as i64);
                            n.attr("algn", if skew < 0. { "bl" } else { "br" });
                        }
                        if kind.is_some() || v.get("size").is_some() {
                            n.attr(
                                "sy",
                                (v["size"].as_f64().unwrap_or(100.) * 500.).round() as i64,
                            );
                        }
                    } else {
                        n.unit("sy", &v["size"], PCT);
                        if kind.is_some() {
                            n.attrs.extend([("kx", None), ("ky", None)]);
                            n.attr("algn", "ctr");
                        }
                    }
                }
                color(&mut n, prev, v);
            }
        }
        list.children.push(n);
    }
    edit.children.push(list);
    Ok(())
}
fn rotation(v: &Value, light: bool, old: Option<Node<'_, '_>>) -> Edit {
    let mut rot = element("rot");
    for (axis, key, sign) in [("lat", "y", 1.), ("lon", "x", -1.), ("rev", "z", -1.)] {
        let n = if light {
            if key == "z" {
                v["lightAngle"].as_f64()
            } else {
                None
            }
        } else {
            v[key].as_f64().map(|n| n * sign)
        };
        if let Some(n) = n {
            rot.attr(axis, ((n * DEG).round() as i64).rem_euclid(21600000));
        } else if old.is_none() {
            rot.attr(axis, 0);
        }
    }
    rot
}
fn edit_3d(edit: &mut Edit, node: Option<Node<'_, '_>>, patch: &Value) {
    let format = patch.get("format3d");
    let rotation_edit = patch.get("rotation3d");
    if format.is_none() && rotation_edit.is_none() {
        return;
    }
    let old_scene = node.and_then(|p| child(p, "scene3d"));
    let old_sp = node.and_then(|p| child(p, "sp3d"));
    let keep_format = format.map_or(old_sp.is_some(), |v| !v.is_null());
    let keep_rotation = rotation_edit.map_or(old_scene.is_some(), |v| !v.is_null());
    if !keep_format && !keep_rotation {
        edit.children.push(remove("scene3d"));
    } else {
        let mut scene = element("scene3d");
        let existing_camera = old_scene.and_then(|p| child(p, "camera"));
        if rotation_edit.is_some() || existing_camera.is_none() {
            let mut camera = element("camera");
            let v = &patch["rotation3d"];
            if v.is_null() || existing_camera.is_none() {
                camera.attr("prst", v["camera"].as_str().unwrap_or("orthographicFront"));
            } else {
                camera.string("prst", &v["camera"]);
            }
            if v.is_null() || v["perspective"].as_f64() == Some(0.) {
                camera.attrs.push(("fov", None));
            } else {
                camera.unit("fov", &v["perspective"], DEG);
            }
            if v.is_null() {
                camera.children.push(remove("rot"));
            } else if ["x", "y", "z"].iter().any(|k| v.get(*k).is_some()) {
                camera.children.push(rotation(
                    v,
                    false,
                    existing_camera.and_then(|p| child(p, "rot")),
                ));
            }
            scene.children.push(camera);
        }
        let old_light = old_scene.and_then(|p| child(p, "lightRig"));
        if old_light.is_none() || format.is_some() {
            let mut light = element("lightRig");
            let v = &patch["format3d"];
            if old_light.is_none() || v.is_null() {
                light.attr("rig", v["lighting"].as_str().unwrap_or("threePt"));
                light.attr("dir", "t");
            } else {
                light.string("rig", &v["lighting"]);
            }
            if v.is_null() {
                light.children.push(remove("rot"));
            } else if v.get("lightAngle").is_some() {
                light
                    .children
                    .push(rotation(v, true, old_light.and_then(|p| child(p, "rot"))));
            }
            scene.children.push(light);
        }
        edit.children.push(scene);
    }
    let Some(v) = format else { return };
    if v.is_null() {
        edit.children.push(remove("sp3d"));
        return;
    }
    if edit.tag == "bodyPr" {
        edit.children.push(remove("flatTx"));
    }
    let mut sp = element("sp3d");
    sp.unit("extrusionH", &v["depth"], PT);
    sp.unit("contourW", &v["contour"], PT);
    sp.string("prstMaterial", &v["material"]);
    for (tag, key) in [("bevelT", "top"), ("bevelB", "bottom")] {
        let width = &v[format!("{key}Width")];
        let height = &v[format!("{key}Height")];
        if v[key] == "none" {
            sp.children.push(remove(tag));
        } else if v.get(key).is_some() || width.is_number() || height.is_number() {
            let mut b = element(tag);
            b.string("prst", &v[key]);
            b.unit("w", width, PT);
            b.unit("h", height, PT);
            sp.children.push(b);
        }
    }
    for (tag, key) in [
        ("extrusionClr", "depthColor"),
        ("contourClr", "contourColor"),
    ] {
        if let Some(rgb) = v.get(key) {
            let mut c = element(tag);
            color(&mut c, None, &json!({"color":rgb}));
            sp.children.push(c);
        }
    }
    edit.children.push(sp);
}

fn patch_text(body: Node<'_, '_>, patch: &Value, xml: &str, spans: &mut Spans) -> Result<()> {
    if patch.get("format3d").is_some() || patch.get("rotation3d").is_some() {
        let p = child(body, "bodyPr").context("缺少文字体属性")?;
        let mut edit = element("bodyPr");
        edit_3d(&mut edit, Some(p), patch);
        spans.push((p.range(), edit.apply(Some(p), xml)?));
    }
    if entries(patch).all(|(k, _)| matches!(k.as_str(), "format3d" | "rotation3d")) {
        return Ok(());
    }
    for p in body.children().filter(|n| n.has_tag_name((A, "p"))) {
        let inherited = crate::pptx::rich_text::default_run_styles(p, None)
            .into_iter()
            .flatten()
            .find_map(crate::pptx::geometry::paint_node)
            .or_else(|| props(body.parent()?, "style").and_then(|s| child(s, "fontRef")));
        let mut has_run = false;
        for run in p.children().filter(|r| is_run(*r)) {
            has_run = true;
            let old = child(run, "rPr");
            let mut edit = element("rPr");
            edit_run(&mut edit, old, patch, inherited, xml)?;
            if let Some(old) = old {
                spans.push((old.range(), edit.apply(Some(old), xml)?));
            } else {
                let mut parent = element(if run.has_tag_name("br") {
                    "br"
                } else if run.has_tag_name("fld") {
                    "fld"
                } else {
                    "r"
                });
                parent.children.push(edit);
                spans.push((run.range(), parent.apply(Some(run), xml)?));
            }
        }
        let old = child(p, "endParaRPr");
        if old.is_some() || !has_run {
            let mut edit = element("endParaRPr");
            // 段尾标记不属于可见文字，不用覆盖其继承色。
            let mut end_patch;
            let patch =
                if has_run && patch["fill"].is_object() && patch["fill"].get("color").is_none() {
                    end_patch = patch.clone();
                    end_patch.as_object_mut().unwrap().remove("fill");
                    &end_patch
                } else {
                    patch
                };
            edit_run(&mut edit, old, patch, inherited, xml)?;
            if let Some(old) = old {
                spans.push((old.range(), edit.apply(Some(old), xml)?));
            } else {
                let mut parent = element("p");
                parent.children.push(edit);
                spans.push((p.range(), parent.apply(Some(p), xml)?));
            }
        }
    }
    Ok(())
}

pub(in crate::pptx) fn write(
    xml: &mut String,
    path: &str,
    edits: &crate::document::Edits,
    layout: Option<&crate::document::Grouping>,
) -> Result<usize> {
    if layout.is_none()
        && !edits
            .keys()
            .any(|k| k.ends_with(":effects") && k.starts_with(path))
    {
        return Ok(0);
    }
    let doc = Document::parse(xml)?;
    let mut spans = Spans::new();
    let mut count = 0;
    for node in doc.descendants().filter(|n| {
        n.tag_name().namespace() == Some(P)
            && matches!(n.tag_name().name(), "sp" | "pic" | "grpSp" | "cxnSp")
    }) {
        let Some(id) = group::number(node) else {
            continue;
        };
        let tag = if node.has_tag_name("grpSp") {
            "grpSpPr"
        } else {
            "spPr"
        };
        let patch = if tag == "grpSpPr" {
            let Some(group) = layout.and_then(|l| l.groups.iter().find(|g| g.id == id)) else {
                continue;
            };
            let native = read(node, &Default::default());
            if group.effects == native {
                continue;
            }
            let mut delta = Value::Null;
            for key in EFFECTS {
                if native["shape"][key] != group.effects["shape"][key] {
                    let v = &group.effects["shape"][key];
                    if v.is_object() {
                        for (k, t) in entries(v) {
                            if native["shape"][key][k] != *t {
                                delta["shape"][key][k] = t.clone();
                            }
                        }
                    } else {
                        delta["shape"][key] = v.clone();
                    }
                }
            }
            if delta.is_null() {
                continue;
            }
            validate(&delta.to_string(), false, true)?
        } else {
            let Some(value) = edits.get(&format!("{path}#{id}:effects")) else {
                continue;
            };
            count += 1;
            if value == "null" {
                continue;
            }
            validate(value, true, false)?
        };
        if let Some(shape) = patch.get("shape") {
            let p = props(node, tag).context("缺少图形属性")?;
            let mut edit = element(tag);
            edit_list(&mut edit, Some(p), shape)?;
            edit_3d(&mut edit, Some(p), shape);
            spans.push((p.range(), edit.apply(Some(p), xml)?));
        }
        if let Some(text) = patch.get("text") {
            if let Some(body) = props(node, "txBody") {
                patch_text(body, text, xml, &mut spans)?;
            } else {
                ensure!(entries(text).all(|(_, v)| v.is_null()), "缺少文字体");
            }
        }
    }
    spans.sort_by_key(|(r, _)| r.start);
    for (range, s) in spans.into_iter().rev() {
        xml.replace_range(range, &s);
    }
    Ok(count)
}

#[test]
fn alpha_only_keeps_inherited_and_gradient_text_colors() -> Result<()> {
    let mut xml = format!(
        r#"<p:sld xmlns:p="{P}" xmlns:a="{A}"><p:sp><p:nvSpPr><p:cNvPr id="2"/></p:nvSpPr><p:txBody><a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="0088FF"/></a:solidFill></a:defRPr></a:pPr><a:r><a:t>继承</a:t></a:r><a:r><a:rPr><a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:schemeClr val="accent1"><a:lumMod val="65000"/><a:alpha val="38000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="3200000"/></a:gradFill></a:rPr><a:t>渐变</a:t></a:r><a:endParaRPr/></a:p></p:txBody></p:sp></p:sld>"#
    );
    let patch = json!({"text":{"fill":{"transparency":40}}});
    let edits = crate::document::Edits::from([("page#2:effects".into(), patch.to_string())]);
    write(&mut xml, "page", &edits, None)?;
    let doc = Document::parse(&xml)?;
    let shape = doc.descendants().find(|n| n.has_tag_name("sp")).unwrap();
    assert_eq!(
        read(shape, &Default::default())["text"]["fill"]["transparency"],
        40.
    );
    assert_eq!(xml.matches("0088FF").count(), 2);
    assert_eq!(xml.matches(r#"alpha val="60000""#).count(), 3);
    assert!(xml.contains(r#"schemeClr val="accent1"><a:lumMod val="65000"/>"#));
    assert!(xml.contains("FF0000") && xml.contains("3200000") && !xml.contains("000000\""));
    Ok(())
}

#[test]
fn object_effects_preserve_unknown_xml_and_mixed_run_attributes() -> Result<()> {
    let mut xml = format!(
        r#"<p:sld xmlns:p="{P}" xmlns:a="{A}" xmlns:v="urn:test"><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2"/></p:nvSpPr><p:spPr><a:effectLst v:flag="same"><a:blur rad="137"/><a:glow rad="40000" v:meta="same"><a:srgbClr val="220011"><a:alpha val="36000"/></a:srgbClr><v:child n="unknown"/></a:glow><v:future a="keep"/></a:effectLst><a:extLst/></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:rPr><a:solidFill><a:srgbClr val="ABCDEF"/></a:solidFill></a:rPr><a:t>A</a:t></a:r><a:r><a:rPr><a:solidFill><a:srgbClr val="112233"/></a:solidFill></a:rPr><a:t>B</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3"/></p:nvSpPr><p:spPr v:attr="other"/></p:sp></p:spTree></p:sld>"#
    );
    let parse = |xml: &str| -> Result<Value> {
        let doc = Document::parse(xml)?;
        Ok(read(
            doc.descendants().find(|n| n.has_tag_name("sp")).unwrap(),
            &Default::default(),
        ))
    };
    let before = parse(&xml)?;
    assert_eq!(before["text"]["fill"]["color"], Value::Null);
    let edit = json!({"shape":{"glow":{"radius":7}},"text":{"fill":{"transparency":25}}});
    let edits = crate::document::Edits::from([("page#2:effects".to_owned(), edit.to_string())]);
    assert_eq!(write(&mut xml, "page", &edits, None)?, 1);
    let after = parse(&xml)?;
    assert_eq!(after["shape"]["glow"]["radius"].as_f64(), Some(7.));
    assert_eq!(after["shape"]["glow"]["transparency"].as_f64(), Some(64.));
    assert_eq!(after["text"]["fill"]["transparency"].as_f64(), Some(25.));
    assert_eq!(after["text"]["fill"]["color"], Value::Null);
    assert!(xml.contains(r#"<a:effectLst v:flag="same"><a:blur rad="137"/><a:glow rad="88900" v:meta="same"><a:srgbClr val="220011"><a:alpha val="36000"/></a:srgbClr><v:child n="unknown"/></a:glow><v:future a="keep"/></a:effectLst>"#));
    assert!(xml.contains(r#"<p:spPr v:attr="other"/>"#));
    assert!(xml.contains(r#"<a:srgbClr val="ABCDEF"><a:alpha val="75000"/></a:srgbClr>"#));
    assert!(xml.contains(r#"<a:srgbClr val="112233"><a:alpha val="75000"/></a:srgbClr>"#));
    Ok(())
}

#[test]
fn object_effects_camera_coordinates_match_powerpoint() -> Result<()> {
    // Values saved by Windows PowerPoint for the indicated ThreeD rotations.
    for (xyz, angles) in [
        ([25, 35, 0], [35, 335, 0]),
        ([-25, 35, 0], [35, 25, 0]),
        ([25, -35, 45], [325, 335, 315]),
        ([0, 0, -30], [0, 0, 30]),
        ([350, 30, 270], [30, 10, 90]),
        ([0, 180, 360], [180, 0, 0]),
    ] {
        let [x, y, z] = xyz;
        let edit = json!({"shape":{"rotation3d":{"x":x,"y":y,"z":z}}});
        let edits = crate::document::Edits::from([("page#2:effects".to_owned(), edit.to_string())]);
        let mut xml = format!(
            r#"<p:sp xmlns:p="{P}" xmlns:a="{A}"><p:nvSpPr><p:cNvPr id="2"/></p:nvSpPr><p:spPr/></p:sp>"#
        );
        write(&mut xml, "page", &edits, None)?;
        let doc = Document::parse(&xml)?;
        let rot = doc.descendants().find(|n| n.has_tag_name("rot")).unwrap();
        assert_eq!(
            ["lat", "lon", "rev"].map(|key| attr(rot, key, DEG, -1.)),
            angles.map(f64::from)
        );
        let result = read(doc.root_element(), &Default::default());
        assert_eq!(
            ["x", "y", "z"].map(|key| result["shape"]["rotation3d"][key].as_f64().unwrap()),
            xyz.map(|n| signed_degrees(f64::from(n)))
        );
    }
    Ok(())
}
