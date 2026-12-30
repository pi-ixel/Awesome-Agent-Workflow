use crate::document::{ChartData, ChartFill, ChartKind, ChartStyle, Paint};
use crate::pptx::text_outline::text_rgb;
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value, json};

const KEY: &str = "colorRule";

pub(crate) fn cli(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    if !key.eq_ignore_ascii_case(KEY) && !key.eq_ignore_ascii_case("conditionalColor") {
        return Ok(false);
    }
    ensure!(
        patch.insert(KEY.into(), json!(value)).is_none(),
        "条件着色规则重复"
    );
    Ok(true)
}

struct ColorRule {
    thresholds: Vec<(f64, String)>,
    fallback: String,
}

impl ColorRule {
    fn parse(spec: &str) -> Result<Self> {
        let tokens: Vec<_> = spec.split(':').map(str::trim).collect();
        ensure!(tokens.len() >= 3, "条件着色格式为 阈值:低值颜色:高值颜色");
        let mut thresholds = Vec::new();
        for pair in tokens.chunks_exact(2) {
            let threshold = pair[0].parse::<f64>().context("着色阈值须为数值")?;
            ensure!(threshold.is_finite(), "着色阈值须为有限数值");
            ensure!(
                thresholds
                    .last()
                    .is_none_or(|(previous, _)| threshold > *previous),
                "着色阈值须按从小到大排列"
            );
            thresholds.push((
                threshold,
                text_rgb(pair[1]).context("阈值颜色须为实色 RGB")?,
            ));
        }
        let fallback = if tokens.len() % 2 == 0 {
            // OfficeCLI also accepts a threshold/color pair for the final range.
            thresholds.pop().unwrap().1
        } else {
            text_rgb(tokens[tokens.len() - 1]).context("高值颜色须为实色 RGB")?
        };
        Ok(Self {
            thresholds,
            fallback,
        })
    }

    fn color(&self, value: f64) -> &str {
        let i = self
            .thresholds
            .partition_point(|(threshold, _)| value >= *threshold);
        self.thresholds
            .get(i)
            .map_or(&self.fallback, |(_, color)| color)
    }
}

pub(in crate::pptx::chart) fn apply(
    style: &mut ChartStyle,
    kind: ChartKind,
    data: &ChartData,
    spec: Option<&Value>,
) -> Result<()> {
    let Some(spec) = spec else {
        return Ok(());
    };
    ensure!(
        kind.is_bar()
            || kind.is_radial()
            || kind == ChartKind::Bubble
            || super::point_markers::supported(kind),
        "此图表类型不支持条件着色"
    );
    let rule = ColorRule::parse(spec.as_str().context("条件着色规则须为字符串")?)?;
    for (series, values) in data.series.iter().enumerate() {
        for (point, value) in values.values.iter().enumerate() {
            let Some(value) = value else {
                continue;
            };
            let color = rule.color(*value).to_owned();
            if let Some(radial) = &mut style.radial {
                radial.set_slice_color(series, point, color);
                continue;
            }
            let paint = Paint {
                color: Some(color),
                ..Paint::default()
            };
            if let Some(bubble) = &mut style.bubble {
                bubble
                    .point_styles
                    .entry(super::bubbles::point_key(series, point))
                    .or_default()
                    .fill = Some(ChartFill::Paint(paint));
            } else if style.is_bar_series(kind, series) {
                super::bar_points::set_point_fill(style, series, point, ChartFill::Paint(paint));
            } else if super::point_markers::supported(kind)
                || style
                    .combination
                    .as_ref()
                    .is_some_and(|combo| combo.line_index(series).is_some())
            {
                let series_style = style.line_styles.get(series);
                let series_symbol = series_style.map(|style| style.symbol.as_str());
                let marker = style
                    .point_markers
                    .entry(series)
                    .or_default()
                    .entry(point)
                    .or_default();
                if matches!(
                    marker.symbol.as_deref().or(series_symbol),
                    Some("x" | "plus" | "dash")
                ) {
                    let outline = marker.outline.get_or_insert_with(|| {
                        series_style
                            .and_then(|style| style.marker_outline.clone())
                            .unwrap_or_default()
                    });
                    outline.paint = Some(Paint {
                        opacity: outline.paint.as_ref().map_or(1., |paint| paint.opacity),
                        ..paint
                    });
                } else {
                    marker.fill = Some(ChartFill::Paint(paint));
                }
            }
        }
    }
    if let Some(radial) = &mut style.radial {
        radial.trim_point_fills();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn threshold_equality_enters_the_next_range() -> Result<()> {
        let simple = ColorRule::parse("0:CC2244:008650")?;
        assert_eq!(simple.color(-0.01), "#CC2244");
        assert_eq!(simple.color(0.), "#008650");

        let odd = ColorRule::parse("0:CC2244:50:FFAA00:008650")?;
        let even = ColorRule::parse("0:CC2244:50:FFAA00:100:008650")?;
        for rule in [odd, even] {
            assert_eq!(rule.color(-5.), "#CC2244");
            assert_eq!(rule.color(0.), "#FFAA00");
            assert_eq!(rule.color(49.9), "#FFAA00");
            assert_eq!(rule.color(50.), "#008650");
        }
        for invalid in [
            "0:FF0000",
            "NaN:FF0000:00AA00",
            "0:bad color:00AA00",
            "10:FF0000:0:00AA00:777777",
        ] {
            assert!(ColorRule::parse(invalid).is_err());
        }
        Ok(())
    }
}
