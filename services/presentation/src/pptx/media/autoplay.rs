use super::*;

fn child<'a, 'i>(node: Node<'a, 'i>, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|child| child.has_tag_name((P, name)))
}

fn shape_target<'a, 'i>(node: Node<'a, 'i>) -> Option<&'a str> {
    child(child(node, "tgtEl")?, "spTgt")?.attribute("spid")
}

fn simple_delay<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    let list = child(common_timing(node)?, "stCondLst")?;
    let mut conditions = list.children().filter(Node::is_element);
    let first = conditions.next()?;
    (conditions.next().is_none()
        && first.has_tag_name((P, "cond"))
        && first.attributes().len() == 1
        && matches!(first.attribute("delay"), Some("0" | "indefinite"))
        && !first.children().any(|child| child.is_element()))
    .then_some(first)
}

fn slide_timing<'a, 'i>(node: Node<'a, 'i>) -> Option<Node<'a, 'i>> {
    node.ancestors()
        .find(|ancestor| ancestor.has_tag_name((P, "timing")))
}

fn authored_effects<'a, 'i>(
    timeline: Node<'a, 'i>,
    target: &str,
) -> Vec<(Node<'a, 'i>, Node<'a, 'i>)> {
    let mut effects = Vec::new();
    for main in timeline.descendants().filter(|node| {
        node.has_tag_name((P, "cTn")) && node.attribute("nodeType") == Some("mainSeq")
    }) {
        let Some(entries) = child(main, "childTnLst") else {
            continue;
        };
        let number = main.attribute("id").and_then(|id| id.parse::<u32>().ok());
        for group in entries
            .children()
            .filter(|node| node.has_tag_name((P, "par")))
        {
            let begins_with_main = child(group, "cTn")
                .and_then(|node| child(node, "stCondLst"))
                .is_some_and(|conditions| {
                    conditions.children().any(|cond| {
                        cond.has_tag_name((P, "cond"))
                            && cond.attribute("evt") == Some("onBegin")
                            && cond.attribute("delay").is_none_or(|value| value == "0")
                            && number.is_some()
                            && child(cond, "tn")
                                .and_then(|node| node.attribute("val"))
                                .and_then(|value| value.parse::<u32>().ok())
                                == number
                    })
                });
            if !begins_with_main {
                continue;
            }
            for effect in group.descendants().filter(|node| {
                node.has_tag_name((P, "cTn"))
                    && matches!(
                        node.attribute("nodeType"),
                        Some("withEffect" | "afterEffect")
                    )
                    && node.attribute("presetClass") == Some("mediacall")
                    && node.attribute("presetID") == Some("1")
            }) {
                let Some(parent) = effect.parent().filter(|node| node.has_tag_name((P, "par")))
                else {
                    continue;
                };
                let Some(commands) = child(effect, "childTnLst") else {
                    continue;
                };
                let mut commands = commands.children().filter(Node::is_element);
                if let Some(command) = commands.next()
                    && commands.next().is_none()
                    && command.has_tag_name((P, "cmd"))
                    && command.attribute("type") == Some("call")
                    && command
                        .attribute("cmd")
                        .is_some_and(|cmd| cmd == "play" || cmd.starts_with("playFrom("))
                    && child(command, "cBhvr").and_then(shape_target) == Some(target)
                {
                    let mut branch = parent;
                    while let Some(container) = branch.parent().filter(|node| {
                        node.has_tag_name((P, "childTnLst"))
                            && node.children().filter(Node::is_element).count() == 1
                    }) {
                        let Some(outer) = container
                            .parent()
                            .filter(|node| node != &main && node.has_tag_name((P, "cTn")))
                            .and_then(|node| node.parent())
                            .filter(|node| removal::owned_effect(*node, target))
                        else {
                            break;
                        };
                        branch = outer;
                    }
                    effects.push((branch, effect));
                }
            }
        }
    }
    effects
}

fn click_sequence(node: Node<'_, '_>) -> bool {
    node.has_tag_name((P, "cTn")) && node.attribute("nodeType") == Some("interactiveSeq")
}

fn playback_command(command: Node<'_, '_>, target: &str) -> bool {
    command.has_tag_name((P, "cmd"))
        && command.attribute("type") == Some("call")
        && command.attribute("cmd").is_some_and(|value| {
            matches!(value, "play" | "togglePause") || value.starts_with("playFrom(")
        })
        && child(command, "cBhvr").and_then(shape_target) == Some(target)
}

fn has_manual_click(timeline: Node<'_, '_>, target: &str) -> bool {
    timeline
        .descendants()
        .filter(|node| click_sequence(*node))
        .any(|sequence| {
            child(sequence, "stCondLst").is_some_and(|conditions| {
                conditions.children().any(|cond| {
                    cond.has_tag_name((P, "cond"))
                        && cond.attribute("evt") == Some("onClick")
                        && shape_target(cond) == Some(target)
                })
            }) && sequence
                .descendants()
                .any(|cmd| playback_command(cmd, target))
        })
}

pub(super) fn enabled(node: Node<'_, '_>) -> bool {
    simple_delay(node).and_then(|cond| cond.attribute("delay")) == Some("0")
        || slide_timing(node)
            .zip(shape_target(node))
            .is_some_and(|(timing, id)| !authored_effects(timing, id).is_empty())
}

pub(super) fn editable(node: Node<'_, '_>) -> bool {
    if simple_delay(node).is_none() {
        return false;
    }
    let Some((timeline, id)) = slide_timing(node).zip(shape_target(node)) else {
        return false;
    };
    let effects = authored_effects(timeline, id);
    effects.is_empty()
        || (has_manual_click(timeline, id)
            && effects
                .iter()
                .all(|(node, _)| removal::owned_effect(*node, id))
            && !removal::has_external_reference(
                timeline,
                &effects
                    .iter()
                    .map(|(node, _)| node.range())
                    .collect::<Vec<_>>(),
            ))
}

pub(super) fn patch(node: Node<'_, '_>, autoplay: bool, spans: &mut Vec<Span>) -> Result<()> {
    ensure!(
        editable(node),
        "此媒体由放映动画控制，请在 PowerPoint 中调整"
    );
    let delay = simple_delay(node)
        .and_then(|cond| cond.attribute_node("delay"))
        .context("媒体缺少开始计时")?;
    spans.push((
        delay.range_value(),
        if autoplay { "0" } else { "indefinite" }.into(),
    ));
    if !autoplay && let Some((timeline, id)) = slide_timing(node).zip(shape_target(node)) {
        spans.extend(
            authored_effects(timeline, id)
                .into_iter()
                .map(|(branch, _)| (branch.range(), String::new())),
        );
    }
    Ok(())
}

pub(super) fn authored_delay<'a, 'i>(node: Node<'a, 'i>) -> Option<roxmltree::Attribute<'a, 'i>> {
    let timeline = slide_timing(node)?;
    let effects = authored_effects(timeline, shape_target(node)?);
    let [(_, effect)] = effects.as_slice() else {
        return None;
    };
    numeric_delay(*effect)
}

pub(super) fn click_delay<'a, 'i>(node: Node<'a, 'i>) -> Option<roxmltree::Attribute<'a, 'i>> {
    let target = shape_target(node)?;
    let mut commands = slide_timing(node)?.descendants().filter(|command| {
        playback_command(*command, target) && command.ancestors().any(click_sequence)
    });
    let command = commands.next()?;
    if commands.next().is_some() {
        return None;
    }

    let effect = command.parent()?.parent()?;
    if !effect.has_tag_name((P, "cTn"))
        || effect.attribute("nodeType") != Some("clickEffect")
        || effect.attribute("presetClass") != Some("mediacall")
        || child(effect, "childTnLst")?
            .children()
            .filter(Node::is_element)
            .count()
            != 1
    {
        return None;
    }
    let sequence = effect.ancestors().find(|node| click_sequence(*node))?;
    let mut conditions = child(sequence, "stCondLst")?
        .children()
        .filter(Node::is_element);
    let trigger = conditions.next()?;
    if conditions.next().is_some()
        || !trigger.has_tag_name((P, "cond"))
        || trigger.attribute("evt") != Some("onClick")
        || trigger.attribute("delay").is_some_and(|delay| delay != "0")
        || shape_target(trigger).is_none()
    {
        return None;
    }
    numeric_delay(effect)
}

fn numeric_delay<'a, 'i>(effect: Node<'a, 'i>) -> Option<roxmltree::Attribute<'a, 'i>> {
    let conditions = child(effect, "stCondLst")?;
    let mut children = conditions.children().filter(Node::is_element);
    let condition = children.next()?;
    if children.next().is_some()
        || !condition.has_tag_name((P, "cond"))
        || condition.attributes().len() != 1
        || condition.children().any(|child| child.is_element())
    {
        return None;
    }
    let delay = condition.attribute_node("delay")?;
    delay.value().parse::<u32>().ok()?;
    Some(delay)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn click_delay_requires_a_unique_click_effect_with_a_plain_delay() {
        let command = r#"<p:cmd type="call" cmd="playFrom(0.0)"><p:cBhvr>
            <p:tgtEl><p:spTgt spid="3"/></p:tgtEl></p:cBhvr></p:cmd>"#;
        let effect = format!(
            r#"<p:par><p:cTn nodeType="clickEffect" presetClass="mediacall">
                <p:stCondLst><p:cond delay="470"/></p:stCondLst>
                <p:childTnLst>{command}</p:childTnLst></p:cTn></p:par>"#
        );
        let read = |effects: &str, event: &str| {
            let xml = format!(
                r#"<p:timing xmlns:p="{P}"><p:cMediaNode>
                    <p:tgtEl><p:spTgt spid="3"/></p:tgtEl>
                </p:cMediaNode><p:cTn nodeType="interactiveSeq"><p:stCondLst>
                    <p:cond evt="{event}" delay="0"><p:tgtEl><p:spTgt spid="9"/></p:tgtEl></p:cond>
                </p:stCondLst><p:childTnLst>{effects}</p:childTnLst></p:cTn></p:timing>"#
            );
            let doc = roxmltree::Document::parse(&xml).unwrap();
            let media = child(doc.root_element(), "cMediaNode").unwrap();
            click_delay(media).map(|delay| delay.value().to_owned())
        };
        assert_eq!(read(&effect, "onClick").as_deref(), Some("470"));
        assert_eq!(read(&effect, "onBegin"), None);
        assert_eq!(read(&effect.repeat(2), "onClick"), None);
        assert_eq!(read(&effect.replace("470", "indefinite"), "onClick"), None);
        assert_eq!(
            read(&effect.replace("playFrom(0.0)", "stop"), "onClick"),
            None
        );
    }
}
