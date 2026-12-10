use crate::document::{PaintBinding, Tone};
use anyhow::{Context, Result, bail, ensure};
use roxmltree::Node;

pub(super) const MODELS: &[&str] = &[
    "srgbClr",
    "scrgbClr",
    "hslClr",
    "sysClr",
    "schemeClr",
    "prstClr",
];

fn transform(name: &str) -> Option<Option<(i32, i32)>> {
    Some(match name {
        "comp" | "inv" | "gray" | "gamma" | "invGamma" => None,
        "hue" => Some((0, 21_600_000)),
        "hueOff" => Some((-21_600_000, 21_600_000)),
        "hueMod" | "satMod" | "lumMod" | "alphaMod" | "redMod" | "greenMod" | "blueMod" => {
            Some((0, i32::MAX))
        }
        "satOff" | "lumOff" | "redOff" | "greenOff" | "blueOff" => Some((i32::MIN, i32::MAX)),
        "alphaOff" => Some((-100_000, 100_000)),
        "tint" | "shade" | "alpha" | "sat" | "lum" | "red" | "green" | "blue" => Some((0, 100_000)),
        _ => return None,
    })
}

fn percentage(raw: &str) -> Result<i32> {
    if let Some(value) = raw.strip_suffix('%') {
        let scaled = value.parse::<f64>()? * 1000.;
        ensure!(
            scaled.is_finite() && (i32::MIN as f64..=i32::MAX as f64).contains(&scaled),
            "无效颜色百分比"
        );
        Ok(scaled.round() as i32)
    } else {
        Ok(raw.parse()?)
    }
}

impl Tone {
    fn parts(&self) -> (&str, Option<i32>) {
        match self {
            Self::Tint(v) => ("tint", i32::try_from(*v).ok()),
            Self::Shade(v) => ("shade", i32::try_from(*v).ok()),
            Self::Transform { name, value } => (name, *value),
        }
    }

    fn valid(&self) -> bool {
        let (name, value) = self.parts();
        match (transform(name), value) {
            (Some(None), None) => true,
            (Some(Some((low, high))), Some(value)) => (low..=high).contains(&value),
            _ => false,
        }
    }
}

pub(super) fn read_tones(node: Node<'_, '_>) -> Result<Vec<Tone>> {
    node.children()
        .filter(Node::is_element)
        .map(|child| {
            let name = child.tag_name().name();
            ensure!(
                child.tag_name().namespace() == Some(super::geometry::A),
                "未知颜色变换命名空间"
            );
            let value = child
                .attribute("val")
                .map(|raw| {
                    if matches!(name, "hue" | "hueOff") {
                        Ok(raw.parse()?)
                    } else {
                        percentage(raw)
                    }
                })
                .transpose()?;
            let tone = match (name, value) {
                ("tint", Some(value)) if value >= 0 => Tone::Tint(value as u32),
                ("shade", Some(value)) if value >= 0 => Tone::Shade(value as u32),
                _ => Tone::Transform {
                    name: name.into(),
                    value,
                },
            };
            ensure!(tone.valid(), "不支持或无效的颜色变换 {name}");
            Ok(tone)
        })
        .collect()
}

fn attributes(model: &str) -> &'static [&'static str] {
    match model {
        "srgbClr" | "prstClr" => &["val"],
        "sysClr" => &["val", "lastClr"],
        "scrgbClr" => &["r", "g", "b"],
        "hslClr" => &["hue", "sat", "lum"],
        _ => &[],
    }
}

pub(super) fn direct(node: Node<'_, '_>, tones: Vec<Tone>) -> PaintBinding {
    let model = node.tag_name().name();
    let attributes = attributes(model)
        .iter()
        .filter_map(|name| {
            node.attribute(*name)
                .map(|value| ((*name).to_owned(), value.to_owned()))
        })
        .collect();
    PaintBinding::Direct {
        model: model.into(),
        attributes,
        tones,
    }
}

pub(crate) fn valid_binding(binding: &PaintBinding) -> bool {
    let tones = match binding {
        PaintBinding::Scheme { name, tones } => {
            if name.is_empty() || !name.bytes().all(|b| b.is_ascii_alphanumeric()) {
                return false;
            }
            tones
        }
        PaintBinding::Direct {
            model,
            attributes: values,
            tones,
        } => {
            let keys = attributes(model);
            if keys.is_empty()
                || values.iter().enumerate().any(|(i, (key, value))| {
                    !keys.contains(&key.as_str())
                        || values[..i].iter().any(|(prior, _)| prior == key)
                        || !value
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b".+-%".contains(&b))
                })
                || direct_rgb(model, values).is_err()
            {
                return false;
            }
            tones
        }
    };
    tones.iter().all(Tone::valid)
}

fn rgb(raw: &str) -> Result<[f64; 3]> {
    let raw = raw.strip_prefix('#').unwrap_or(raw);
    ensure!(
        raw.len() == 6 && raw.bytes().all(|b| b.is_ascii_hexdigit()),
        "无效颜色"
    );
    let mut channels = [0.; 3];
    for (index, channel) in channels.iter_mut().enumerate() {
        *channel = f64::from(u8::from_str_radix(&raw[index * 2..index * 2 + 2], 16)?) / 255.;
    }
    Ok(channels)
}

fn linear(value: f64) -> f64 {
    if value <= 0.04045 {
        value / 12.92
    } else {
        ((value + 0.055) / 1.055).powf(2.4)
    }
}

fn gamma(value: f64) -> f64 {
    if value <= 0.0031308 {
        12.92 * value
    } else {
        1.055 * value.powf(1. / 2.4) - 0.055
    }
}

fn to_hsl([r, g, b]: [f64; 3]) -> [f64; 3] {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let delta = max - min;
    let light = (max + min) / 2.;
    if delta == 0. {
        return [0., 0., light];
    }
    let hue = if max == r {
        (g - b) / delta
    } else if max == g {
        2. + (b - r) / delta
    } else {
        4. + (r - g) / delta
    };
    [
        hue.rem_euclid(6.) / 6.,
        delta / (1. - (2. * light - 1.).abs()),
        light,
    ]
}

fn from_hsl([hue, sat, light]: [f64; 3]) -> [f64; 3] {
    let amplitude = sat * light.min(1. - light);
    [0., 8., 4.].map(|offset| {
        let k = (offset + hue * 12.).rem_euclid(12.);
        light - amplitude * (k - 3.).min(9. - k).clamp(-1., 1.)
    })
}

fn direct_rgb(model: &str, values: &[(String, String)]) -> Result<[f64; 3]> {
    let get = |key| {
        values
            .iter()
            .find(|(name, _)| name == key)
            .map(|(_, value)| value.as_str())
    };
    let required = |key| get(key).context("缺少颜色模型属性");
    let pct = |key| Ok::<_, anyhow::Error>(f64::from(percentage(required(key)?)?) / 100_000.);
    match model {
        "srgbClr" => rgb(required("val")?),
        "sysClr" => {
            let name = required("val")?;
            rgb(match get("lastClr") {
                Some(cached) => cached,
                None => system_default(name).context("未知系统颜色")?,
            })
        }
        "prstClr" => {
            let name = required("val")?;
            let name = [("dk", "dark"), ("lt", "light"), ("med", "medium")]
                .iter()
                .find_map(|(short, full)| {
                    name.strip_prefix(short).map(|tail| format!("{full}{tail}"))
                })
                .unwrap_or_else(|| name.to_owned());
            rgb(&super::text_outline::text_rgb(&name)?)
        }
        "scrgbClr" => Ok([pct("r")?, pct("g")?, pct("b")?].map(gamma)),
        "hslClr" => Ok(from_hsl([
            f64::from(required("hue")?.parse::<i32>()?) / 21_600_000.,
            pct("sat")?.clamp(0., 1.),
            pct("lum")?.clamp(0., 1.),
        ])),
        _ => bail!("不支持此颜色模型"),
    }
}

fn system_default(name: &str) -> Option<&'static str> {
    // 缓存缺失时使用 Windows 经典系统色，保证不同环境重开结果相同。
    Some(match name {
        "scrollBar" | "menu" | "btnFace" | "inactiveBorder" | "menuBar" => "F0F0F0",
        "background" | "windowFrame" | "menuText" | "windowText" | "btnText" | "infoText" => {
            "000000"
        }
        "activeCaption" | "gradientActiveCaption" => "99B4D1",
        "inactiveCaption" | "gradientInactiveCaption" => "BFCDDB",
        "window" | "highlightText" | "btnHighlight" => "FFFFFF",
        "captionText" | "inactiveCaptionText" => "000000",
        "activeBorder" => "B4B4B4",
        "appWorkspace" | "btnShadow" => "A0A0A0",
        "highlight" | "menuHighlight" => "0078D7",
        "grayText" => "6D6D6D",
        "3dDkShadow" => "696969",
        "3dLight" => "E3E3E3",
        "infoBk" => "FFFFE1",
        "hotLight" => "0066CC",
        _ => return None,
    })
}

pub(super) fn opacity_after(tones: &[Tone], mut opacity: f64) -> f64 {
    for tone in tones {
        let (name, value) = tone.parts();
        let percent = f64::from(value.unwrap_or_default()) / 100_000.;
        opacity = match name {
            "alpha" => percent,
            "alphaMod" => opacity * percent,
            "alphaOff" => opacity + percent,
            _ => continue,
        }
        .clamp(0., 1.);
    }
    opacity
}

pub(crate) fn normalize_opacity(binding: &mut PaintBinding, opacity: f64) {
    let requires_alpha_node = match binding {
        PaintBinding::Scheme { tones, .. } => tones
            .iter()
            .any(|tone| matches!(tone, Tone::Transform { .. })),
        PaintBinding::Direct { model, tones, .. } => {
            model != "srgbClr"
                || tones
                    .iter()
                    .any(|tone| matches!(tone, Tone::Transform { .. }))
        }
    };
    let tones = match binding {
        PaintBinding::Scheme { tones, .. } | PaintBinding::Direct { tones, .. } => tones,
    };
    if requires_alpha_node && (opacity_after(tones, 1.) - opacity).abs() >= 0.000005 {
        tones.push(Tone::Transform {
            name: "alpha".into(),
            value: Some((opacity * 100_000.).round() as i32),
        });
    }
}

pub(super) fn resolve_direct(binding: &PaintBinding) -> Result<(String, f64)> {
    let PaintBinding::Direct {
        model,
        attributes,
        tones,
    } = binding
    else {
        bail!("需要直接颜色");
    };
    Ok(resolve(direct_rgb(model, attributes)?, tones))
}

pub(super) fn resolve_scheme(raw: &str, tones: &[Tone]) -> Result<(String, f64)> {
    Ok(resolve(rgb(raw)?, tones))
}

fn resolve(mut channels: [f64; 3], tones: &[Tone]) -> (String, f64) {
    let mut hsl = None;
    for tone in tones {
        let (name, value) = tone.parts();
        let val = f64::from(value.unwrap_or_default());
        let percent = val / 100_000.;
        let adjust = |previous: f64| {
            if name.ends_with("Mod") {
                previous * percent
            } else if name.ends_with("Off") {
                previous + percent
            } else {
                percent
            }
        };
        if matches!(name, "alpha" | "alphaMod" | "alphaOff") {
            continue;
        }
        if matches!(
            name,
            "comp"
                | "hue"
                | "hueMod"
                | "hueOff"
                | "sat"
                | "satMod"
                | "satOff"
                | "lum"
                | "lumMod"
                | "lumOff"
        ) {
            let [hue, sat, light] =
                hsl.get_or_insert_with(|| to_hsl(channels.map(|v| v.clamp(0., 1.))));
            match name {
                "comp" => *hue += 0.5,
                "hue" => *hue = val / 21_600_000.,
                "hueMod" => *hue *= percent,
                "hueOff" => *hue += val / 21_600_000.,
                "sat" | "satMod" | "satOff" => *sat = adjust(*sat).clamp(0., 1.),
                _ => *light = adjust(*light).clamp(0., 1.),
            }
            *hue = hue.rem_euclid(1.);
            continue;
        }
        if let Some(value) = hsl.take() {
            channels = from_hsl(value);
        }
        match name {
            "tint" => channels = channels.map(|v| gamma(1. - (1. - linear(v)) * percent)),
            "shade" => channels = channels.map(|v| gamma(linear(v) * percent)),
            "inv" => channels = channels.map(|v| 1. - v),
            "gray" => {
                let [r, g, b] = channels;
                channels = [r * 0.22 + g * 0.72 + b * 0.06; 3];
            }
            "gamma" => channels = channels.map(gamma),
            "invGamma" => channels = channels.map(linear),
            _ => {
                let channel = match name.as_bytes().first() {
                    Some(b'r') => &mut channels[0],
                    Some(b'g') => &mut channels[1],
                    Some(b'b') => &mut channels[2],
                    _ => continue,
                };
                *channel = adjust(*channel);
            }
        }
        channels = channels.map(|v| v.clamp(0., 1.));
    }
    if let Some(value) = hsl {
        channels = from_hsl(value);
    }
    let [r, g, b] = channels.map(|v| (v.clamp(0., 1.) * 255.).round() as u8);
    (format!("#{r:02X}{g:02X}{b:02X}"), opacity_after(tones, 1.))
}

pub(super) fn write(color: &str, opacity: f64, binding: Option<&PaintBinding>) -> String {
    let (tag, attributes, tones) = match binding {
        Some(PaintBinding::Scheme { name, tones }) => {
            ("schemeClr", format!(r#" val="{name}""#), tones.as_slice())
        }
        Some(PaintBinding::Direct {
            model,
            attributes,
            tones,
        }) => (
            model.as_str(),
            attributes
                .iter()
                .map(|(name, value)| format!(r#" {name}="{value}""#))
                .collect(),
            tones.as_slice(),
        ),
        None => ("srgbClr", format!(r#" val="{}""#, &color[1..]), &[][..]),
    };
    let mut transforms = String::new();
    for tone in tones {
        let (name, value) = tone.parts();
        if let Some(value) = value {
            transforms.push_str(&format!(r#"<a:{name} val="{value}"/>"#));
        } else {
            transforms.push_str(&format!("<a:{name}/>"));
        }
    }
    if binding.is_none() || (opacity_after(tones, 1.) - opacity).abs() >= 0.000005 {
        let alpha = (opacity * 100_000.).round() as u32;
        transforms.push_str(&format!(r#"<a:alpha val="{alpha}"/>"#));
    }
    format!("<a:{tag}{attributes}>{transforms}</a:{tag}>")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pptx::table_theme::SlideTheme;

    #[test]
    fn color_models_and_ordered_transforms_round_trip() -> Result<()> {
        let theme = SlideTheme::default();
        for (source, color, opacity) in [
            (
                r#"<a:srgbClr val="800000"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:srgbClr>"#,
                "#FF0707",
                1.,
            ),
            (
                r#"<a:srgbClr val="112233"><a:inv/><a:alpha val="75%"/><a:alphaMod val="80000"/><a:alphaOff val="-10000"/></a:srgbClr>"#,
                "#EEDDCC",
                0.5,
            ),
            (
                r#"<a:hslClr hue="7200000" sat="100000" lum="50000"><a:hueOff val="-7200000"/></a:hslClr>"#,
                "#FF0000",
                1.,
            ),
            (r#"<a:scrgbClr r="0" g="50000" b="100000"/>"#, "#00BCFF", 1.),
            (
                r#"<a:sysClr val="window" lastClr="123456"/>"#,
                "#123456",
                1.,
            ),
            (r#"<a:prstClr val="dkBlue"/>"#, "#00008B", 1.),
        ] {
            let fixture = |content: &str| {
                format!(
                    r#"<a:solidFill xmlns:a="{}">{content}</a:solidFill>"#,
                    super::super::geometry::A
                )
            };
            let xml = fixture(source);
            let doc = roxmltree::Document::parse(&xml)?;
            let paint = theme.paint(doc.root_element(), None)?;
            assert_eq!(paint.color.as_deref(), Some(color), "{source}");
            assert!((paint.opacity - opacity).abs() < 1e-9);
            let saved = fixture(&write(color, paint.opacity, paint.binding.as_ref()));
            let reopened = theme.paint(roxmltree::Document::parse(&saved)?.root_element(), None)?;
            assert_eq!(reopened, paint, "{source}");
        }
        Ok(())
    }
}
