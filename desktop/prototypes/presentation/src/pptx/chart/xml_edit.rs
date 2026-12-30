use crate::pptx::{Node, text_span};
use anyhow::Result;
use std::{collections::BTreeMap, ops::Range};

#[derive(Default)]
pub(super) struct XmlEdits {
    pub(super) spans: Vec<(Range<usize>, String)>,
    children: BTreeMap<(usize, usize), (Option<String>, String)>,
}

impl XmlEdits {
    pub(super) fn is_empty(&self) -> bool {
        self.spans.is_empty() && self.children.is_empty()
    }

    pub(super) fn insert_before(
        &mut self,
        xml: &str,
        parent: Node<'_, '_>,
        following: Option<Node<'_, '_>>,
        value: String,
    ) -> Result<()> {
        let (range, original) = if let Some(node) = following {
            let offset = node.range().start;
            (offset..offset, None)
        } else {
            let (range, template) = text_span(parent, xml, String::new())?;
            (range.clone(), (!range.is_empty()).then_some(template))
        };
        self.children
            .entry((range.start, range.end))
            .or_insert_with(|| (original, String::new()))
            .1
            .push_str(&value);
        Ok(())
    }

    pub(super) fn write(mut self, mut xml: String) -> String {
        self.spans.extend(
            self.children
                .into_iter()
                .map(|((start, end), (original, children))| {
                    let value = if let Some(mut expanded) = original {
                        let offset = expanded.rfind("</").expect("展开的 XML 元素");
                        expanded.insert_str(offset, &children);
                        expanded
                    } else {
                        children
                    };
                    (start..end, value)
                }),
        );
        self.spans
            .sort_by_key(|(range, _)| (range.start, range.end));
        for (range, value) in self.spans.into_iter().rev() {
            xml.replace_range(range, &value);
        }
        xml
    }
}
