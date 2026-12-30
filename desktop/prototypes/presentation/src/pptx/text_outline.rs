use super::*;
use std::fmt::Write as _;

pub(super) fn read(
    line: Node<'_, '_>,
    theme: &table_theme::SlideTheme,
    allow_linear_tile: bool,
) -> RunOutline {
    let fill = geometry::paint_node(line);
    let pattern = fill
        .filter(|node| node.has_tag_name("pattFill"))
        .and_then(|node| super::pattern::read(node, theme, None).ok());
    let base = RunOutline {
        width: line.attribute("w").and_then(|width| width.parse().ok()),
        pattern,
        ..RunOutline::default()
    };
    let patterned = base.pattern.is_some();
    let stroke = if patterned {
        geometry::read_stroke_style(
            [Some(line), None],
            GeometryKind::Rect,
            Paint::default(),
            true,
        )
    } else {
        geometry::read_stroke(
            [Some(line), None],
            theme,
            None,
            GeometryKind::Rect,
            allow_linear_tile,
        )
    };
    match stroke {
        Ok(stroke) => RunOutline {
            paint: (!patterned && fill.is_some()).then_some(stroke.paint),
            dash: stroke.dash,
            dash_pattern: stroke.dash_pattern,
            cap: line.attribute("cap").map(|_| stroke.cap),
            compound: stroke.compound,
            join: line
                .children()
                .any(|child| matches!(child.tag_name().name(), "miter" | "round" | "bevel"))
                .then_some(stroke.join),
            alignment: stroke.alignment,
            miter_limit: stroke.miter_limit,
            ..base
        },
        Err(_) => RunOutline {
            paint: fill.and_then(|node| {
                geometry::read_paint(Some(node), theme, None, allow_linear_tile).ok()
            }),
            ..base
        },
    }
}

#[derive(PartialEq)]
enum Color {
    None,
    Rgb(String),
    Scheme(String),
}

impl Color {
    fn parse(value: &str) -> Result<Self> {
        let value = value.trim().to_ascii_lowercase();
        if value == "none" {
            return Ok(Self::None);
        }
        if matches!(
            value.as_str(),
            "accent1"
                | "accent2"
                | "accent3"
                | "accent4"
                | "accent5"
                | "accent6"
                | "dk1"
                | "dk2"
                | "lt1"
                | "lt2"
                | "tx1"
                | "tx2"
                | "bg1"
                | "bg2"
                | "hlink"
                | "folhlink"
        ) {
            return Ok(Self::Scheme(value));
        }
        if let Some(rgb) = value.strip_prefix("rgb(").and_then(|v| v.strip_suffix(')')) {
            let channels = rgb
                .split(',')
                .map(|v| v.trim().parse::<u8>())
                .collect::<std::result::Result<Vec<_>, _>>()
                .context("RGB 颜色分量须在 0 到 255 之间")?;
            let [r, g, b] = channels.as_slice() else {
                bail!("RGB 颜色需要三个分量");
            };
            return Ok(Self::Rgb(format!("#{r:02X}{g:02X}{b:02X}")));
        }
        let hex = value.strip_prefix('#').unwrap_or(&value);
        if hex.bytes().all(|b| b.is_ascii_hexdigit()) {
            match hex.len() {
                3 => {
                    let rgb: String = hex.chars().flat_map(|ch| [ch, ch]).collect();
                    return Ok(Self::Rgb(format!("#{}", rgb.to_ascii_uppercase())));
                }
                6 => return Ok(Self::Rgb(format!("#{}", hex.to_ascii_uppercase()))),
                _ => {}
            }
        }
        // CSS Color 的标准颜色名称。https://www.w3.org/TR/css-color-4/#named-colors
        let hex = match value.as_str() {
            "aliceblue" => "F0F8FF",
            "antiquewhite" => "FAEBD7",
            "aqua" | "cyan" => "00FFFF",
            "aquamarine" => "7FFFD4",
            "azure" => "F0FFFF",
            "beige" => "F5F5DC",
            "bisque" => "FFE4C4",
            "black" => "000000",
            "blanchedalmond" => "FFEBCD",
            "blue" => "0000FF",
            "blueviolet" => "8A2BE2",
            "brown" => "A52A2A",
            "burlywood" => "DEB887",
            "cadetblue" => "5F9EA0",
            "chartreuse" => "7FFF00",
            "chocolate" => "D2691E",
            "coral" => "FF7F50",
            "cornflowerblue" => "6495ED",
            "cornsilk" => "FFF8DC",
            "crimson" => "DC143C",
            "darkblue" => "00008B",
            "darkcyan" => "008B8B",
            "darkgoldenrod" => "B8860B",
            "darkgray" | "darkgrey" => "A9A9A9",
            "darkgreen" => "006400",
            "darkkhaki" => "BDB76B",
            "darkmagenta" => "8B008B",
            "darkolivegreen" => "556B2F",
            "darkorange" => "FF8C00",
            "darkorchid" => "9932CC",
            "darkred" => "8B0000",
            "darksalmon" => "E9967A",
            "darkseagreen" => "8FBC8F",
            "darkslateblue" => "483D8B",
            "darkslategray" | "darkslategrey" => "2F4F4F",
            "darkturquoise" => "00CED1",
            "darkviolet" => "9400D3",
            "deeppink" => "FF1493",
            "deepskyblue" => "00BFFF",
            "dimgray" | "dimgrey" => "696969",
            "dodgerblue" => "1E90FF",
            "firebrick" => "B22222",
            "floralwhite" => "FFFAF0",
            "forestgreen" => "228B22",
            "fuchsia" | "magenta" => "FF00FF",
            "gainsboro" => "DCDCDC",
            "ghostwhite" => "F8F8FF",
            "gold" => "FFD700",
            "goldenrod" => "DAA520",
            "gray" | "grey" => "808080",
            "green" => "008000",
            "greenyellow" => "ADFF2F",
            "honeydew" => "F0FFF0",
            "hotpink" => "FF69B4",
            "indianred" => "CD5C5C",
            "indigo" => "4B0082",
            "ivory" => "FFFFF0",
            "khaki" => "F0E68C",
            "lavender" => "E6E6FA",
            "lavenderblush" => "FFF0F5",
            "lawngreen" => "7CFC00",
            "lemonchiffon" => "FFFACD",
            "lightblue" => "ADD8E6",
            "lightcoral" => "F08080",
            "lightcyan" => "E0FFFF",
            "lightgoldenrodyellow" => "FAFAD2",
            "lightgray" | "lightgrey" => "D3D3D3",
            "lightgreen" => "90EE90",
            "lightpink" => "FFB6C1",
            "lightsalmon" => "FFA07A",
            "lightseagreen" => "20B2AA",
            "lightskyblue" => "87CEFA",
            "lightslategray" | "lightslategrey" => "778899",
            "lightsteelblue" => "B0C4DE",
            "lightyellow" => "FFFFE0",
            "lime" => "00FF00",
            "limegreen" => "32CD32",
            "linen" => "FAF0E6",
            "maroon" => "800000",
            "mediumaquamarine" => "66CDAA",
            "mediumblue" => "0000CD",
            "mediumorchid" => "BA55D3",
            "mediumpurple" => "9370DB",
            "mediumseagreen" => "3CB371",
            "mediumslateblue" => "7B68EE",
            "mediumspringgreen" => "00FA9A",
            "mediumturquoise" => "48D1CC",
            "mediumvioletred" => "C71585",
            "midnightblue" => "191970",
            "mintcream" => "F5FFFA",
            "mistyrose" => "FFE4E1",
            "moccasin" => "FFE4B5",
            "navajowhite" => "FFDEAD",
            "navy" => "000080",
            "oldlace" => "FDF5E6",
            "olive" => "808000",
            "olivedrab" => "6B8E23",
            "orange" => "FFA500",
            "orangered" => "FF4500",
            "orchid" => "DA70D6",
            "palegoldenrod" => "EEE8AA",
            "palegreen" => "98FB98",
            "paleturquoise" => "AFEEEE",
            "palevioletred" => "DB7093",
            "papayawhip" => "FFEFD5",
            "peachpuff" => "FFDAB9",
            "peru" => "CD853F",
            "pink" => "FFC0CB",
            "plum" => "DDA0DD",
            "powderblue" => "B0E0E6",
            "purple" => "800080",
            "rebeccapurple" => "663399",
            "red" => "FF0000",
            "rosybrown" => "BC8F8F",
            "royalblue" => "4169E1",
            "saddlebrown" => "8B4513",
            "salmon" => "FA8072",
            "sandybrown" => "F4A460",
            "seagreen" => "2E8B57",
            "seashell" => "FFF5EE",
            "sienna" => "A0522D",
            "silver" => "C0C0C0",
            "skyblue" => "87CEEB",
            "slateblue" => "6A5ACD",
            "slategray" | "slategrey" => "708090",
            "snow" => "FFFAFA",
            "springgreen" => "00FF7F",
            "steelblue" => "4682B4",
            "tan" => "D2B48C",
            "teal" => "008080",
            "thistle" => "D8BFD8",
            "tomato" => "FF6347",
            "turquoise" => "40E0D0",
            "violet" => "EE82EE",
            "wheat" => "F5DEB3",
            "white" => "FFFFFF",
            "whitesmoke" => "F5F5F5",
            "yellow" => "FFFF00",
            "yellowgreen" => "9ACD32",
            _ => bail!("不支持的文字描边颜色"),
        };
        Ok(Self::Rgb(format!("#{hex}")))
    }

    fn token(&self) -> &str {
        match self {
            Self::None => "none",
            Self::Rgb(color) | Self::Scheme(color) => color,
        }
    }

    fn paint(&self, theme: Option<&table_theme::SlideTheme>) -> Result<Paint> {
        Ok(match self {
            Self::None => Paint::default(),
            Self::Rgb(color) => Paint {
                color: Some(color.clone()),
                ..Paint::default()
            },
            Self::Scheme(name) => {
                let color = theme
                    .map(|theme| theme.scheme_color(name, &[]))
                    .transpose()?
                    .unwrap_or_else(|| "#000000".to_owned());
                Paint {
                    color: Some(color),
                    binding: Some(PaintBinding::Scheme {
                        name: name.clone(),
                        tones: Vec::new(),
                    }),
                    ..Paint::default()
                }
            }
        })
    }
}

pub(crate) fn text_rgb(value: &str) -> Result<String> {
    match Color::parse(value)? {
        Color::Rgb(color) => Ok(color),
        _ => bail!("字色须为实色 RGB"),
    }
}

pub(super) fn highlight_xml(value: &str) -> Result<String> {
    let color = match Color::parse(value)? {
        Color::None => r#"<a:srgbClr val="000000"><a:alpha val="0"/></a:srgbClr>"#.into(),
        Color::Rgb(color) => format!(r#"<a:srgbClr val="{}"/>"#, &color[1..]),
        Color::Scheme(name) => format!(r#"<a:schemeClr val="{name}"/>"#),
    };
    Ok(format!("<a:highlight>{color}</a:highlight>"))
}

pub(crate) fn edit_color(bytes: &[u8], owner: &str, value: &str) -> Result<(String, Paint)> {
    let color = Color::parse(value)?;
    let paint = if matches!(color, Color::Scheme(_)) {
        let mut package = ZipArchive::new(Cursor::new(bytes))?;
        let xml = part(&mut package, owner)?;
        let doc = Document::parse(&xml)?;
        let root = doc.root_element();
        let theme = if matches!(root.tag_name().name(), "sldMaster" | "sldLayout") {
            table_theme::SlideTheme::load_template(&mut package, owner, root, false)?.0
        } else {
            table_theme::SlideTheme::load(&mut package, owner, doc.root(), false)?
        };
        color.paint(Some(&theme))?
    } else {
        color.paint(None)?
    };
    Ok((color.token().to_owned(), paint))
}

pub(super) fn resolve_color(
    value: &str,
    theme: &table_theme::SlideTheme,
) -> Result<(String, Paint)> {
    let color = Color::parse(value)?;
    Ok((color.token().to_owned(), color.paint(Some(theme))?))
}

pub(super) fn write(
    line: Option<Node<'_, '_>>,
    edits: &crate::document::RunStyle,
    copy: &impl Fn(Node<'_, '_>) -> String,
    escape: &impl Fn(&str) -> String,
) -> Result<String> {
    let width = edits.outline_width;
    let color = edits.outline_color.as_deref();
    let mut xml = String::from("<a:ln");
    for attribute in line.into_iter().flat_map(|node| node.attributes()) {
        if attribute.namespace().is_none()
            && ((attribute.name() == "w" && width.is_some())
                || (attribute.name() == "cmpd" && edits.outline_compound.is_some()))
        {
            continue;
        }
        let key = attribute.name();
        if let Some(uri) = attribute.namespace() {
            let prefix = line
                .and_then(|node| node.lookup_prefix(uri))
                .context("描边属性缺少前缀")?;
            write!(xml, " {prefix}:{key}=\"{}\"", escape(attribute.value()))?;
        } else {
            write!(xml, " {key}=\"{}\"", escape(attribute.value()))?;
        }
    }
    if let Some(width) = width {
        write!(xml, " w=\"{width}\"")?;
    }
    if let Some(compound) = edits.outline_compound {
        write!(xml, " cmpd=\"{}\"", compound.native_name())?;
    }
    xml.push('>');
    let original_fill = line.and_then(geometry::paint_node);
    if let Some(pattern) = &edits.outline_pattern {
        xml.push_str(&super::pattern::xml(pattern, ""));
    } else if let Some(gradient) = &edits.outline_gradient {
        let paint = Paint {
            gradient: Some(gradient.clone()),
            ..Paint::default()
        };
        xml.push_str(&geometry::paint_xml(&paint, ""));
    } else if let Some(color) = color {
        xml.push_str(&geometry::paint_xml(&Color::parse(color)?.paint(None)?, ""));
    } else if let Some(fill) = original_fill {
        xml.push_str(&copy(fill));
    }
    if let Some(dash) = edits.outline_dash {
        write!(xml, "<a:prstDash val={}/>", serde_json::to_value(dash)?)?;
    }
    for node in line.into_iter().flat_map(|node| node.children()) {
        if Some(node) != original_fill
            && !(edits.outline_dash.is_some()
                && matches!(node.tag_name().name(), "prstDash" | "custDash"))
        {
            xml.push_str(&copy(node));
        }
    }
    xml.push_str("</a:ln>");
    Ok(xml)
}
