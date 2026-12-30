use super::{A, C, ChartXmlEdits, child, drawing, ordered_series, plot, text_effects};
use crate::document::{ChartKind, ChartStyle, ChartTitleShadow};
use crate::pptx::{Document, Node, patch_attributes, table_theme::SlideTheme};
use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

type SeriesShadows = BTreeMap<usize, ChartTitleShadow>;

pub(crate) fn cli_property(patch: &mut Map<String, Value>, key: &str, value: &str) -> Result<bool> {
    let key = key.to_ascii_lowercase();
    let slot = if matches!(key.as_str(), "series.shadow" | "seriesshadow") {
        "all".into()
    } else if let Some(slot) = key
        .strip_prefix("series")
        .and_then(|key| key.strip_suffix(".shadow"))
    {
        slot.parse::<usize>()?
            .checked_sub(1)
            .context("图表系列编号从 1 开始")?
            .to_string()
    } else {
        return Ok(false);
    };
    let edits = patch
        .entry("seriesShadowEdits")
        .or_insert_with(|| Value::Object(Map::new()));
    ensure!(
        edits
            .as_object_mut()
            .context("系列阴影设置无效")?
            .insert(slot, value.into())
            .is_none(),
        "系列阴影设置重复"
    );
    Ok(true)
}

pub(in crate::pptx::chart) fn edit(
    style: &mut ChartStyle,
    kind: ChartKind,
    count: usize,
    edits: &Value,
) -> Result<()> {
    ensure!(
        (kind.is_bar()
            || kind.is_area()
            || kind.is_line()
            || kind.is_xy()
            || kind.radar_style().is_some()
            || kind.is_radial())
            && style.bar_3d.is_none()
            && style.area_3d.is_none()
            && style.line_3d.is_none()
            && style.radial.as_ref().is_none_or(|radial| {
                radial.pie_projection.is_none() && radial.split_pie.is_none()
            }),
        "此图表类型暂不支持编辑系列阴影"
    );
    let edits = edits.as_object().context("系列阴影设置无效")?;
    if let Some(value) = edits.get("all") {
        let shadow = text_effects::parse_shadow(value)?;
        for slot in 0..count {
            update(&mut style.series_shadows, slot, shadow.clone());
        }
    }
    for (slot, value) in edits.iter().filter(|(slot, _)| *slot != "all") {
        let slot: usize = slot.parse()?;
        ensure!(slot < count, "图表系列编号越界");
        update(
            &mut style.series_shadows,
            slot,
            text_effects::parse_shadow(value)?,
        );
    }
    Ok(())
}

fn update(shadows: &mut SeriesShadows, slot: usize, next: Option<ChartTitleShadow>) {
    if let Some(mut shadow) = next {
        if let Some(prior) = shadows
            .get(&slot)
            .filter(|prior| prior.paint.color == shadow.paint.color)
        {
            shadow.paint.binding.clone_from(&prior.paint.binding);
        }
        shadows.insert(slot, shadow);
    } else {
        shadows.remove(&slot);
    }
}

pub(in crate::pptx::chart) fn read(
    series: Node<'_, '_>,
    theme: &SlideTheme,
) -> Option<ChartTitleShadow> {
    text_effects::read_scopes(&[child(series, "spPr")], theme).shadow
}

pub(in crate::pptx::chart) fn read_point_overrides(
    series: Node<'_, '_>,
    theme: &SlideTheme,
    inherited: Option<&ChartTitleShadow>,
) -> SeriesShadows {
    super::bubbles::point_nodes(series)
        .filter_map(|(index, node)| {
            let shadow = read(node, theme)?;
            (Some(&shadow) != inherited).then_some((index, shadow))
        })
        .collect()
}

pub(in crate::pptx::chart) fn write(
    xml: String,
    before: &SeriesShadows,
    after: &SeriesShadows,
    theme: &SlideTheme,
) -> Result<String> {
    if before == after {
        return Ok(xml);
    }
    let doc = Document::parse(&xml)?;
    let (_, area, graph) = plot(doc.root())?;
    let series = ordered_series(area, graph);
    let mut edits = ChartXmlEdits::default();
    for slot in before.keys().chain(after.keys()).collect::<BTreeSet<_>>() {
        let next = after.get(slot);
        if next == before.get(slot) {
            continue;
        }
        let series = *series.get(*slot).context("图表系列已更改")?;
        write_on(&mut edits, &xml, series, before.get(slot), next)?;
        let radial = series
            .parent()
            .is_some_and(|parent| matches!(parent.tag_name().name(), "pieChart" | "doughnutChart"));
        let linked = child(series, "marker").into_iter().chain(
            super::bubbles::point_nodes(series)
                .filter(|_| radial)
                .map(|(_, node)| node),
        );
        for child_style in linked {
            let own = read(child_style, theme);
            let independent = child(child_style, "spPr").is_some_and(|props| {
                drawing(props, "effectDag").is_some()
                    || own
                        .as_ref()
                        .is_some_and(|shadow| Some(shadow) != before.get(slot))
            });
            if !independent {
                write_on(&mut edits, &xml, child_style, own.as_ref(), next)?;
            }
        }
    }
    Ok(edits.write(xml))
}

fn write_on(
    edits: &mut ChartXmlEdits,
    xml: &str,
    owner: Node<'_, '_>,
    prior: Option<&ChartTitleShadow>,
    next: Option<&ChartTitleShadow>,
) -> Result<()> {
    let props = child(owner, "spPr");
    ensure!(
        props
            .and_then(|props| drawing(props, "effectDag"))
            .is_none(),
        "此系列使用组合特效，无法单独修改阴影"
    );
    let list = props.and_then(|props| drawing(props, "effectLst"));
    let native = list.and_then(|list| drawing(list, "outerShdw"));
    if let (Some(native), Some(next)) = (native, next) {
        patch_attributes(
            native,
            xml,
            [
                ("blurRad", Some(next.blur.to_string())),
                ("dir", Some(next.angle.to_string())),
                ("dist", Some(next.distance.to_string())),
            ],
            &mut edits.spans,
        )?;
        if prior.is_none_or(|old| old.paint != next.paint) {
            let color = native
                .children()
                .find(Node::is_element)
                .context("阴影缺少颜色")?;
            edits
                .spans
                .push((color.range(), text_effects::color_xml(&next.paint)));
        }
        return Ok(());
    }
    let markup = next.map(|next| {
        text_effects::shadow_xml(next).replacen(
            "<a:outerShdw ",
            "<a:outerShdw rotWithShape=\"0\" ",
            1,
        )
    });
    if let Some(list) = list {
        edits.node(
            xml,
            list,
            native,
            &["prstShdw", "reflection", "softEdge"],
            markup,
        )?;
    } else if let Some(markup) = markup {
        let list = format!(r#"<a:effectLst xmlns:a="{A}">{markup}</a:effectLst>"#);
        if let Some(props) = props {
            edits.insert(xml, props, &["scene3d", "sp3d", "extLst"], list)?;
        } else {
            let following = owner.children().find(|node| {
                node.is_element()
                    && !matches!(
                        node.tag_name().name(),
                        "idx" | "order" | "tx" | "symbol" | "size"
                    )
                    && !(owner.has_tag_name((C, "dPt"))
                        && matches!(
                            node.tag_name().name(),
                            "invertIfNegative" | "marker" | "bubble3D" | "explosion"
                        ))
            });
            edits.insert_before(
                xml,
                owner,
                following,
                format!(r#"<c:spPr xmlns:c="{C}">{list}</c:spPr>"#),
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn edits_series_and_linked_marker_without_rewriting_other_effects() -> Result<()> {
    let theme = SlideTheme::default();
    let outer = r#"<a:outerShdw rotWithShape="0" sx="95000" dist="12700"><a:srgbClr val="234567"/></a:outerShdw>"#;
    let glow = r#"<a:glow rad="12700"><a:srgbClr val="010203"/></a:glow>"#;
    let props = format!("<c:spPr><a:effectLst>{glow}{outer}</a:effectLst></c:spPr>");
    let xml = format!(
        r#"
      <c:chartSpace xmlns:c="{C}" xmlns:a="{A}"><c:chart><c:plotArea><c:lineChart>
        <c:ser><c:idx val="3"/><c:order val="0"/>{props}
          <c:marker><c:symbol val="circle"/>{props}</c:marker><c:val/></c:ser>
        <c:ser><c:idx val="8"/><c:order val="1"/>{props}
          <c:marker><c:symbol val="square"/><c:spPr><a:effectLst>{}</a:effectLst></c:spPr></c:marker>
          <c:val/></c:ser>
      </c:lineChart></c:plotArea></c:chart></c:chartSpace>
    "#,
        outer.replace("234567", "AABBCC")
    );
    let doc = Document::parse(&xml)?;
    let (_, area, graph) = plot(doc.root())?;
    let nodes = ordered_series(area, graph);
    let before = nodes
        .iter()
        .enumerate()
        .map(|(index, series)| Ok((index, read(*series, &theme).context("缺少测试系列阴影")?)))
        .collect::<Result<BTreeMap<_, _>>>()?;
    let mut after = before.clone();
    update(
        &mut after,
        0,
        text_effects::parse_shadow(&"345678-3--90-4-60".into())?,
    );
    update(&mut after, 1, None);
    let edited = write(xml.clone(), &before, &after, &theme)?;
    assert_eq!(edited.matches(glow).count(), 3);
    assert_eq!(edited.matches(r#"sx="95000""#).count(), 3);
    let doc = Document::parse(&edited)?;
    let (_, area, graph) = plot(doc.root())?;
    let nodes = ordered_series(area, graph);
    let first = read(nodes[0], &theme).unwrap();
    assert_eq!(first.angle, 16200000);
    assert_eq!(
        read(child(nodes[0], "marker").unwrap(), &theme),
        Some(first)
    );
    assert!(read(nodes[1], &theme).is_none());
    assert_eq!(
        read(child(nodes[1], "marker").unwrap(), &theme)
            .unwrap()
            .paint
            .color
            .as_deref(),
        Some("#AABBCC")
    );
    Ok(())
}
