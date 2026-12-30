use super::*;
use std::collections::BTreeSet;
use std::ops::Range;

pub(crate) fn timing_spans(doc: &Document<'_>, object: &str) -> Result<Vec<Range<usize>>> {
    let root = doc.root_element();
    let Some(timing) = root
        .children()
        .find(|node| node.has_tag_name((P, "timing")))
    else {
        return Ok(Vec::new());
    };
    let mut ranges: Vec<Range<usize>> = Vec::new();
    for node in timing.descendants().filter(Node::is_element) {
        if ranges
            .last()
            .is_some_and(|range| range.contains(&node.range().start))
        {
            continue;
        }
        if owned_playback(node, object) || owned_effect(node, object) {
            ranges.push(node.range());
        }
    }
    if ranges.is_empty() {
        return Ok(ranges);
    }
    ensure!(
        !has_external_reference(timing, &ranges),
        "此媒体的计时被其他动画引用"
    );
    Ok(ranges)
}

pub(super) fn has_external_reference(timing: Node<'_, '_>, spans: &[Range<usize>]) -> bool {
    let deleted = |node: Node<'_, '_>| {
        spans
            .iter()
            .any(|range| range.contains(&node.range().start))
    };
    let ids: BTreeSet<_> = timing
        .descendants()
        .filter(|node| node.has_tag_name((P, "cTn")) && deleted(*node))
        .filter_map(|node| node.attribute("id")?.parse::<u32>().ok())
        .collect();
    timing.descendants().any(|node| {
        node.has_tag_name((P, "tn"))
            && node
                .attribute("val")
                .and_then(|value| value.parse::<u32>().ok())
                .is_some_and(|id| ids.contains(&id))
            && !deleted(node)
    })
}

pub(crate) fn collapse_empty_timing(doc: &Document<'_>, spans: &mut Vec<Range<usize>>) {
    let Some(timing) = doc
        .root_element()
        .children()
        .find(|node| node.has_tag_name((P, "timing")))
    else {
        return;
    };
    let range = timing.range();
    if !spans.iter().any(|span| range.contains(&span.start)) {
        return;
    }
    let root_time = |node: Node<'_, '_>| {
        node.has_tag_name((P, "cTn")) && node.attribute("nodeType") == Some("tmRoot")
    };
    if timing.descendants().filter(Node::is_element).all(|node| {
        spans.iter().any(|span| span.contains(&node.range().start))
            || matches!(
                (node.tag_name().namespace(), node.tag_name().name()),
                (Some(P), "timing" | "tnLst" | "childTnLst")
            )
            || root_time(node)
            || (node.has_tag_name((P, "par")) && node.children().any(root_time))
    }) {
        spans.retain(|span| !range.contains(&span.start));
        spans.push(range);
    }
}

fn exclusively_targets(node: Node<'_, '_>, object: &str) -> bool {
    let mut targets = node
        .descendants()
        .filter_map(|child| child.attribute("spid"));
    targets.next() == Some(object) && targets.all(|id| id == object)
}

fn owned_playback(node: Node<'_, '_>, object: &str) -> bool {
    matches!(
        (node.tag_name().namespace(), node.tag_name().name()),
        (Some(P), "audio" | "video")
    ) && node
        .children()
        .any(|child| child.has_tag_name((P, "cMediaNode")))
        && exclusively_targets(node, object)
        && !node.descendants().filter(Node::is_element).any(|child| {
            child.tag_name().namespace() != Some(P)
                || matches!(child.tag_name().name(), "childTnLst" | "subTnLst")
        })
}

pub(super) fn owned_effect(node: Node<'_, '_>, object: &str) -> bool {
    if !matches!(
        (node.tag_name().namespace(), node.tag_name().name()),
        (Some(P), "par" | "seq" | "excl")
    ) || node.children().any(|child| {
        child.has_tag_name((P, "cTn"))
            && matches!(child.attribute("nodeType"), Some("tmRoot" | "mainSeq"))
    }) || !exclusively_targets(node, object)
    {
        return false;
    }
    let mut plays_media = false;
    for child in node.descendants().filter(Node::is_element) {
        if child.tag_name().namespace() != Some(P) {
            return false;
        }
        match child.tag_name().name() {
            "cmd" => {
                if child.attribute("type") != Some("call")
                    || child.attribute("cmd").is_none_or(|cmd| {
                        !matches!(cmd, "play" | "stop" | "pause" | "resume" | "togglePause")
                            && !cmd.starts_with("playFrom(")
                    })
                    || !exclusively_targets(child, object)
                {
                    return false;
                }
                plays_media = true;
            }
            "par" | "seq" | "excl" | "cTn" | "stCondLst" | "endCondLst" | "prevCondLst"
            | "nextCondLst" | "endSync" | "rtn" | "childTnLst" | "subTnLst" | "cond" | "tgtEl"
            | "spTgt" | "sldTgt" | "tn" | "cBhvr" => {}
            _ => return false,
        }
    }
    plays_media
}

#[cfg(test)]
mod tests {
    use super::*;

    const AUDIO: &str = r#"<p:audio><p:cMediaNode><p:cTn id="4"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cMediaNode></p:audio>"#;
    const CLICK: &str = r#"<p:seq><p:cTn id="5" nodeType="interactiveSeq">
        <p:stCondLst><p:cond evt="onClick"><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cond></p:stCondLst>
        <p:childTnLst><p:cmd type="call" cmd="playFrom(0.0)">
        <p:cBhvr><p:cTn id="6"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr>
        </p:cmd></p:childTnLst></p:cTn></p:seq>"#;

    #[test]
    fn drops_only_the_timing_for_the_deleted_media() -> Result<()> {
        let caption = r#"<p:animEffect><p:cBhvr><p:cTn id="7"/><p:tgtEl><p:spTgt spid="3"/></p:tgtEl></p:cBhvr></p:animEffect>"#;
        let xml = format!(
            r#"<p:sld xmlns:p="{P}"><p:timing><p:tnLst><p:par><p:cTn id="1" nodeType="tmRoot"><p:childTnLst>{AUDIO}{CLICK}{caption}</p:childTnLst></p:cTn></p:par></p:tnLst></p:timing></p:sld>"#
        );
        let doc = Document::parse(&xml)?;
        let spans = timing_spans(&doc, "2")?;
        assert_eq!(
            spans
                .into_iter()
                .map(|range| &xml[range])
                .collect::<Vec<_>>(),
            [AUDIO, CLICK]
        );
        Ok(())
    }

    #[test]
    fn preserves_timing_referenced_by_another_effect() -> Result<()> {
        let xml = format!(
            r#"<p:sld xmlns:p="{P}"><p:timing><p:tnLst>{AUDIO}
            <p:par><p:cTn id="8"><p:stCondLst><p:cond evt="end"><p:tn val="004"/></p:cond></p:stCondLst></p:cTn></p:par>
            </p:tnLst></p:timing></p:sld>"#
        );
        assert!(timing_spans(&Document::parse(&xml)?, "2").is_err());
        Ok(())
    }

    #[test]
    fn does_not_claim_a_media_node_with_nested_effects() -> Result<()> {
        let audio = AUDIO.replace(
            r#"<p:cTn id="4"/>"#,
            r#"<p:cTn id="4"><p:childTnLst><p:animEffect/></p:childTnLst></p:cTn>"#,
        );
        let xml = format!(
            r#"<p:sld xmlns:p="{P}"><p:timing><p:tnLst>{audio}</p:tnLst></p:timing></p:sld>"#
        );
        assert!(timing_spans(&Document::parse(&xml)?, "2")?.is_empty());
        Ok(())
    }
}
