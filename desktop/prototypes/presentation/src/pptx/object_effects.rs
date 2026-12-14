//! Object-level formatting. Store only the user's changes in draft history.
//! Runs may have different native values, so writing the merged inspector
//! value back would alter unselected properties and lose theme bindings.
mod xml;

use super::{Node, table_theme::SlideTheme};
use anyhow::{Context, Result, bail, ensure};
use serde::Serialize;
use serde_json::{Value, json};
pub(super) use xml::{read, write};

const EFFECTS: [&str; 6] = [
    "shadow",
    "glow",
    "reflection",
    "softEdge",
    "format3d",
    "rotation3d",
];

#[derive(Default, Debug, Clone)]
pub(crate) struct Effects {
    native: Value,
    patch: Value,
    run_color: Option<Value>,
    blocked_lists: [bool; 2],
}
impl Serialize for Effects {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.display().serialize(serializer)
    }
}
impl Effects {
    pub(super) fn load(node: Node<'_, '_>, theme: &SlideTheme) -> Self {
        Self {
            native: read(node, theme),
            patch: Value::Null,
            run_color: None,
            blocked_lists: ["spPr", "txBody"].map(|tag| {
                node.children()
                    .filter(|n| n.has_tag_name((super::insert::P, tag)))
                    .any(|n| {
                        n.descendants()
                            .any(|c| c.has_tag_name((super::geometry::A, "effectDag")))
                    })
            }),
        }
    }
    pub(crate) fn empty(&self) -> bool {
        self.native.is_null() && self.patch.is_null() && self.run_color.is_none()
    }
    pub(crate) fn encoded(&self) -> String {
        self.patch.to_string()
    }
    pub(crate) fn set(&mut self, value: &str) {
        self.patch = serde_json::from_str(value).expect("已校验效果");
    }
    pub(crate) fn edits(&self, scope: &str, key: &str) -> bool {
        self.patch[scope].get(key).is_some()
    }
    pub(crate) fn display(&self) -> Value {
        let mut native = self.native.clone();
        if let Some(color) = &self.run_color {
            native["text"]["fill"]["color"] = color.clone();
        }
        merged(native, &self.patch)
    }

    pub(crate) fn sync_color(&mut self, color: Option<Value>) {
        self.run_color = color;
    }

    // When editing a subset with ordinary font tools, move an existing solid
    // override to the individual runs. Keep alpha and other effects independent.
    pub(crate) fn release_color(
        &self,
        id: &str,
        paragraphs: &mut [crate::document::TextParagraph],
    ) -> Option<(String, crate::document::Field, String, String)> {
        let fill = self.patch["text"].get("fill")?;
        if !fill.is_null() && fill.get("color").is_none() {
            return None;
        }
        if let Some(color) = fill["color"].as_str().filter(|s| *s != "none") {
            for r in paragraphs
                .iter_mut()
                .flat_map(|p| &mut p.runs)
                .filter(|r| r.editable)
            {
                r.color = Some(color.to_owned());
                r.style_override
                    .get_or_insert_default()
                    .color
                    .clone_from(&r.color);
            }
        }
        let mut next = self.patch.clone();
        if let Some(props) = next["text"]["fill"].as_object_mut() {
            props.remove("color");
        }
        if next["text"]["fill"]
            .as_object()
            .is_none_or(|v| v.is_empty())
        {
            next["text"].as_object_mut()?.remove("fill");
        }
        if next["text"].as_object()?.is_empty() {
            next.as_object_mut()?.remove("text");
        }
        if next.as_object()?.is_empty() {
            next = Value::Null;
        }
        Some((
            id.to_owned(),
            crate::document::Field::Effects,
            self.encoded(),
            next.to_string(),
        ))
    }
    pub(crate) fn change(&self, raw: &str, allow_text: bool) -> Result<String> {
        let mut patch = self.patch.clone();
        let changes = validate(raw, allow_text, false)?;
        for (scope, effects) in entries(&changes) {
            for (key, value) in entries(effects) {
                if self.blocked_lists[usize::from(scope == "text")]
                    && matches!(key.as_str(), "shadow" | "glow" | "reflection" | "softEdge")
                {
                    ensure!(value.is_null(), "复杂效果图保留原样，无法同时写入效果列表");
                    continue;
                }
                overlay(&mut patch[scope][key], value);
            }
        }
        Ok(patch.to_string())
    }
}

pub(crate) fn decode(raw: &str) -> Result<()> {
    if raw != "null" {
        validate(raw, true, false)?;
    }
    Ok(())
}
pub(crate) fn change_group(original: &Value, raw: &str) -> Result<Value> {
    Ok(merged(original.clone(), &validate(raw, false, true)?))
}
fn entries(value: &Value) -> impl Iterator<Item = (&String, &Value)> {
    value.as_object().into_iter().flatten()
}

fn overlay(target: &mut Value, patch: &Value) {
    if patch.is_object() {
        for (key, value) in entries(patch) {
            target[key] = value.clone();
        }
    } else {
        *target = patch.clone();
    }
}
fn defaults(key: &str) -> Value {
    match key {
        "shadow" => {
            json!({"kind":"outer","color":"#000000","transparency":60,"blur":4,"distance":3,"angle":45,"size":100,"skew":0,"rotate":false})
        }
        "glow" => json!({"radius":5,"color":"#4472C4","transparency":40}),
        "reflection" => json!({"transparency":50,"blur":0.5,"distance":0,"size":50}),
        "format3d" => {
            json!({"top":"none","topWidth":6,"topHeight":6,"bottom":"none","bottomWidth":6,"bottomHeight":6,"depth":0,"depthColor":"#000000","contour":0,"contourColor":"#000000","material":"warmMatte","lighting":"threePt","lightAngle":0})
        }
        "rotation3d" => json!({"camera":"orthographicFront","x":0,"y":0,"z":0,"perspective":0}),
        "fill" => json!({"color":"#000000","transparency":0}),
        "outline" => json!({"color":"#000000","transparency":0,"width":1,"dash":"solid"}),
        _ => Value::Null,
    }
}

fn merged(mut state: Value, patch: &Value) -> Value {
    for (scope, groups) in entries(patch) {
        for (key, value) in entries(groups) {
            if value.is_null() {
                if let Some(object) = state.get_mut(scope).and_then(Value::as_object_mut) {
                    object.remove(key);
                }
                continue;
            }
            let item = &mut state[scope][key];
            if item.is_null() && !(key == "fill" && value.get("color").is_none()) {
                *item = defaults(key);
            }
            overlay(item, value);
            if key == "shadow" {
                if item["kind"] == "perspective" && item["skew"].as_f64() == Some(0.) {
                    item["skew"] = json!(-20);
                }
                if item["kind"] != "perspective" {
                    item["skew"] = json!(0);
                }
            }
        }
        if state[scope].as_object().is_some_and(|o| o.is_empty()) {
            state.as_object_mut().unwrap().remove(scope);
        }
    }
    if state.as_object().is_some_and(|o| o.is_empty()) {
        Value::Null
    } else {
        state
    }
}

fn signed_degrees(angle: f64) -> f64 {
    ((angle * 60000.).round() + 10800000.).rem_euclid(21600000.) / 60000. - 180.
}

fn validate(raw: &str, allow_text: bool, group: bool) -> Result<Value> {
    let mut patch: Value = serde_json::from_str(raw)?;
    let scopes = patch.as_object_mut().context("效果须为 JSON 对象")?;
    ensure!(!scopes.is_empty(), "请选择效果属性");
    for (scope, values) in scopes {
        ensure!(
            scope == "shape" || scope == "text" && (allow_text || values.is_null()),
            "此对象不支持 {scope} 效果"
        );
        if values.is_null() {
            *values = json!({});
            for key in EFFECTS {
                if !group || key != "format3d" {
                    values[key] = Value::Null;
                }
            }
            if scope == "text" && allow_text {
                values["fill"] = Value::Null;
                values["outline"] = Value::Null;
            }
        }
        let values = values.as_object_mut().context("效果分组须为 JSON 对象")?;
        ensure!(!values.is_empty(), "效果分组为空");
        for (key, value) in values {
            ensure!(
                EFFECTS.contains(&key.as_str())
                    || scope == "text" && matches!(key.as_str(), "fill" | "outline"),
                "不支持的效果 {key}"
            );
            ensure!(
                !group || key != "format3d" || value.is_null(),
                "组合仅支持三维旋转，棱台和深度请对成员设置"
            );
            if value.is_null() {
                continue;
            }
            if key == "softEdge" {
                number(value, 0., 1584.)?;
                continue;
            }
            let known = defaults(key);
            let props = value.as_object_mut().context("效果参数须为对象")?;
            ensure!(!props.is_empty(), "效果参数为空");
            for (name, v) in props {
                ensure!(known.get(name).is_some(), "未知效果属性 {key}.{name}");
                match name.as_str() {
                    "color" | "contourColor" | "depthColor" => {
                        let color = v.as_str().context("颜色须为 #RRGGBB")?;
                        if matches!(key.as_str(), "fill" | "outline") && color == "none" {
                            continue;
                        }
                        ensure!(
                            color.len() == 7
                                && color.starts_with('#')
                                && color[1..].bytes().all(|b| b.is_ascii_hexdigit()),
                            "颜色须为 #RRGGBB"
                        );
                        *v = json!(color.to_ascii_uppercase());
                    }
                    "kind" => choice(v, "inner outer perspective")?,
                    "rotate" => ensure!(v.is_boolean(), "跟随形状旋转须为布尔值"),
                    "top" | "bottom" => choice(
                        v,
                        "none relaxedInset circle slope cross angle softRound convex coolSlant divot riblet hardEdge artDeco",
                    )?,
                    "material" => choice(
                        v,
                        "legacyMatte legacyPlastic legacyMetal legacyWireframe matte plastic metal warmMatte translucentPowder powder dkEdge softMetal clear flat softEdge",
                    )?,
                    "lighting" => choice(
                        v,
                        "legacyFlat1 legacyFlat2 legacyFlat3 legacyFlat4 legacyNormal1 legacyNormal2 legacyNormal3 legacyNormal4 legacyHarsh1 legacyHarsh2 legacyHarsh3 legacyHarsh4 threePt balanced soft harsh flood contrasting morning sunrise sunset chilly freezing flat twoPt glow brightRoom",
                    )?,
                    "camera" => choice(v, CAMERAS)?,
                    "dash" => choice(
                        v,
                        "solid dot dash lgDash dashDot lgDashDot lgDashDotDot sysDash sysDot sysDashDot sysDashDotDot",
                    )?,
                    "skew" => number(v, -89.99, 89.99)?,
                    "size" if key == "shadow" => number(v, 0., 1000.)?,
                    "size" | "transparency" => number(v, 0., 100.)?,
                    "perspective" => number(v, 0., 180.)?,
                    "angle" | "lightAngle" => number(v, -360., 360.)?,
                    "x" | "y" | "z" => {
                        number(v, -360., 360.)?;
                        *v = json!(signed_degrees(v.as_f64().unwrap()));
                    }
                    "width" => number(v, 0., 1584.)?,
                    "depth" | "contour" | "distance" | "blur" | "radius" | "topWidth"
                    | "topHeight" | "bottomWidth" | "bottomHeight" => number(v, 0., 10000.)?,
                    _ => bail!("不支持的效果参数"),
                }
            }
        }
    }
    Ok(patch)
}
fn choice(value: &Value, choices: &str) -> Result<()> {
    ensure!(
        choices.split_ascii_whitespace().any(|s| value == s),
        "不支持的效果选项 {value}"
    );
    Ok(())
}
fn number(value: &Value, min: f64, max: f64) -> Result<()> {
    ensure!(
        value.as_f64().is_some_and(|v| (min..=max).contains(&v)),
        "效果数值必须在 {min} 到 {max} 之间"
    );
    Ok(())
}

const CAMERAS: &str = "legacyObliqueTopLeft legacyObliqueTop legacyObliqueTopRight legacyObliqueLeft legacyObliqueFront legacyObliqueRight legacyObliqueBottomLeft legacyObliqueBottom legacyObliqueBottomRight legacyPerspectiveTopLeft legacyPerspectiveTop legacyPerspectiveTopRight legacyPerspectiveLeft legacyPerspectiveFront legacyPerspectiveRight legacyPerspectiveBottomLeft legacyPerspectiveBottom legacyPerspectiveBottomRight orthographicFront isometricTopUp isometricTopDown isometricBottomUp isometricBottomDown isometricLeftUp isometricLeftDown isometricRightUp isometricRightDown isometricOffAxis1Left isometricOffAxis1Right isometricOffAxis1Top isometricOffAxis2Left isometricOffAxis2Right isometricOffAxis2Top isometricOffAxis3Left isometricOffAxis3Right isometricOffAxis3Bottom isometricOffAxis4Left isometricOffAxis4Right isometricOffAxis4Bottom obliqueTopLeft obliqueTop obliqueTopRight obliqueLeft obliqueRight obliqueBottomLeft obliqueBottom obliqueBottomRight perspectiveFront perspectiveLeft perspectiveRight perspectiveAbove perspectiveBelow perspectiveAboveLeftFacing perspectiveAboveRightFacing perspectiveContrastingLeftFacing perspectiveContrastingRightFacing perspectiveHeroicLeftFacing perspectiveHeroicRightFacing perspectiveHeroicExtremeLeftFacing perspectiveHeroicExtremeRightFacing perspectiveRelaxed perspectiveRelaxedModerately";

pub(crate) fn editor_defaults() -> String {
    let mut values = json!({});
    for key in EFFECTS.into_iter().chain(["fill", "outline"]) {
        values[key] = defaults(key);
    }
    values["softEdge"] = json!(0);
    values.to_string()
}

fn matches_effect(v: &Value, actual: &Value, key: &str) -> bool {
    if v == actual {
        return true;
    }
    if let (Some(x), Some(y)) = (v.as_f64(), actual.as_f64()) {
        let mut delta = (x - y).abs();
        if matches!(key, "angle" | "lightAngle" | "x" | "y" | "z") {
            delta = (delta + 180.).rem_euclid(360.) - 180.;
        }
        return delta.abs() < 0.00051;
    }
    if v.is_object() {
        return entries(v).all(|(k, t)| {
            if actual["kind"] == "inner" && matches!(k.as_str(), "rotate" | "size" | "skew") {
                return true;
            }
            if actual["kind"] == "outer" && k == "skew" {
                return true;
            }
            if actual["color"] == "none" && k == "transparency" {
                return true;
            }
            if k == "skew" && t.as_f64() == Some(0.) && actual["kind"] == "perspective" {
                return true;
            }
            if key == "format3d" && t == "none" && actual.get(k).is_none() {
                return true;
            }
            if key == "format3d"
                && (k.ends_with("Width") || k.ends_with("Height"))
                && v[if k.starts_with("top") {
                    "top"
                } else {
                    "bottom"
                }] == "none"
            {
                return true;
            }
            if t.is_null()
                && matches!(k.as_str(), "format3d" | "rotation3d")
                && actual[k].is_object()
            {
                // A native scene needs both a camera and a light rig.
                return matches_effect(&actual[k], &defaults(k), k);
            }
            matches_effect(t, &actual[k], k)
        });
    }
    false
}

pub(crate) fn saved_grouping(
    mut expected: crate::document::Grouping,
    actual: crate::document::Grouping,
) -> bool {
    for (a, b) in expected.groups.iter_mut().zip(&actual.groups) {
        if !matches_effect(&a.effects, &b.effects, "") {
            return false;
        }
        a.effects = b.effects.clone();
    }
    expected == actual
}

impl Effects {
    // The old renderer also projects portions of direct DrawingML effects
    // into geometry and rich-text fields. Check the explicitly edited native
    // properties, then reconcile only these overlapping projections.
    pub(crate) fn verified_shape<'a>(
        &self,
        expected: &'a crate::document::Shape,
        actual: &crate::document::Shape,
    ) -> Result<std::borrow::Cow<'a, crate::document::Shape>> {
        use std::borrow::Cow;
        let mut predicted = Cow::Borrowed(expected);
        if self.patch.is_null() {
            return Ok(predicted);
        }
        ensure!(
            matches_effect(&self.patch, &actual.effects.native, ""),
            "保存后对象 {} 的效果不匹配",
            expected.id
        );
        if self.patch["shape"].is_object()
            && let Some(geometry) = &mut predicted.to_mut().geometry
        {
            geometry.outer_shadow = actual
                .geometry
                .as_ref()
                .and_then(|g| g.outer_shadow.clone());
        }
        let fill = self.edits("text", "fill");
        let outline = self.edits("text", "outline");
        if fill || outline {
            let s = predicted.to_mut();
            if fill {
                s.color.clone_from(&actual.color);
            }
            for (left, right) in s.paragraphs.iter_mut().zip(&actual.paragraphs) {
                ensure!(left.runs.len() == right.runs.len(), "保存后文字区间数不符");
                for (a, b) in left.runs.iter_mut().zip(&right.runs) {
                    if fill {
                        a.color.clone_from(&b.color);
                    }
                    if outline {
                        a.outline.clone_from(&b.outline);
                    }
                }
            }
        }
        Ok(predicted)
    }
}
