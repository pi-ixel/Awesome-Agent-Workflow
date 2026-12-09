use super::{geometry, table_theme::SlideTheme};
use crate::document::{Paint, PatternFill};
use anyhow::Result;
use roxmltree::Node;

pub(super) fn read(
    fill: Node<'_, '_>,
    theme: &SlideTheme,
    reference: Option<Node<'_, '_>>,
) -> Result<PatternFill> {
    let mut pattern = PatternFill::default();
    if let Some(preset) = fill.attribute("prst") {
        pattern.preset = preset.into();
    }
    for (tag, paint) in [
        ("fgClr", &mut pattern.foreground),
        ("bgClr", &mut pattern.background),
    ] {
        if let Some(node) = fill.children().find(|child| child.has_tag_name(tag)) {
            *paint = geometry::solid_paint(node, theme, reference)?;
        }
    }
    pattern.normalize()?;
    Ok(pattern)
}

pub(super) fn xml(pattern: &PatternFill, namespace: &str) -> String {
    let color = |paint: &Paint| {
        geometry::color_xml(
            paint.color.as_deref().unwrap_or("#000000"),
            paint.opacity,
            paint.binding.as_ref(),
        )
    };
    format!(
        r#"<a:pattFill{namespace} prst="{}"><a:fgClr>{}</a:fgClr><a:bgClr>{}</a:bgClr></a:pattFill>"#,
        pattern.preset,
        color(&pattern.foreground),
        color(&pattern.background)
    )
}
